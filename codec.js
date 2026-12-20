// Kompakte Kodierung einer WebRTC-Sitzungsbeschreibung (nur DataChannel),
// damit Angebot und Antwort in einen QR-Code oder einen abtippbaren Code passen.
//
// Übertragen wird nur, was die Gegenseite wirklich braucht:
//   ICE-ufrag, ICE-pwd, DTLS-Fingerabdruck (SHA-256), setup-Rolle, mid,
//   UDP-Host-Kandidaten (IPv4 oder mDNS-Name <uuid>.local) mit Port.
// Daraus wird auf der Gegenseite wieder ein vollständiges SDP gebaut.
//
// Läuft im Browser (globales QaCodec) und in Node (module.exports) für Tests.
(function (root) {
  'use strict';

  const VERSION = 1;
  const SETUPS = ['actpass', 'active', 'passive'];
  const ROLES = ['team', 'display', 'host'];
  const CAND_IPV4 = 4;
  const CAND_MDNS = 16;
  const MAX_CANDIDATES = 6;

  function parseSdp(sdp) {
    const lines = sdp.split(/\r?\n/);
    const out = { candidates: [] };
    for (const line of lines) {
      let m;
      if ((m = /^a=ice-ufrag:(.+)$/.exec(line))) out.ufrag = m[1].trim();
      else if ((m = /^a=ice-pwd:(.+)$/.exec(line))) out.pwd = m[1].trim();
      else if ((m = /^a=fingerprint:(\S+) (.+)$/.exec(line))) {
        out.fpAlg = m[1].toLowerCase();
        out.fp = m[2].trim();
      } else if ((m = /^a=setup:(\S+)$/.exec(line))) out.setup = m[1].trim();
      else if ((m = /^a=mid:(\S+)$/.exec(line))) out.mid = m[1].trim();
      else if ((m = /^a=candidate:(.+)$/.exec(line))) {
        const c = parseCandidate(m[1]);
        if (c) out.candidates.push(c);
      }
    }
    return out;
  }

  // "842163049 1 udp 2122260223 192.168.1.5 54321 typ host generation 0 ..."
  function parseCandidate(s) {
    const p = s.trim().split(/\s+/);
    if (p.length < 8) return null;
    const [, component, proto, , addr, port, , type] = p;
    if (component !== '1' || proto.toLowerCase() !== 'udp' || type !== 'host') return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) return { kind: 'ipv4', addr, port: Number(port) };
    if (/^[0-9a-f-]{36}\.local$/i.test(addr)) return { kind: 'mdns', addr: addr.toLowerCase(), port: Number(port) };
    return null; // IPv6 und Sonstiges bewusst weggelassen (Platz im QR-Code)
  }

  /** Liste der Kandidaten, die in einer Beschreibung landen würden (für die Diagnose). */
  function describeCandidates(sdp) {
    return parseSdp(sdp).candidates.slice(0, MAX_CANDIDATES);
  }

  function encode({ sdp, type, slot, role }) {
    const d = parseSdp(sdp);
    if (!d.ufrag || !d.pwd || !d.fp) throw new Error('SDP unvollständig (ufrag/pwd/fingerprint fehlt)');
    if (d.fpAlg !== 'sha-256') throw new Error('Nur SHA-256-Fingerabdruck unterstützt, gefunden: ' + d.fpAlg);
    const fp = d.fp.split(':').map((h) => parseInt(h, 16));
    if (fp.length !== 32) throw new Error('Fingerabdruck hat falsche Länge');
    const setup = SETUPS.indexOf(d.setup || (type === 'offer' ? 'actpass' : 'active'));
    if (setup < 0) throw new Error('Unbekannte setup-Rolle: ' + d.setup);
    const roleIdx = ROLES.indexOf(role || 'team');
    const bytes = [];
    bytes.push(VERSION);
    bytes.push((type === 'answer' ? 1 : 0) | (setup << 1) | (roleIdx << 3));
    bytes.push(slot & 0xff);
    pushStr(bytes, d.ufrag);
    pushStr(bytes, d.pwd);
    pushStr(bytes, d.mid || '0');
    bytes.push(...fp);
    const cands = d.candidates.slice(0, MAX_CANDIDATES);
    bytes.push(cands.length);
    for (const c of cands) {
      if (c.kind === 'ipv4') {
        bytes.push(CAND_IPV4, ...c.addr.split('.').map(Number));
      } else {
        bytes.push(CAND_MDNS, ...hexToBytes(c.addr.slice(0, 36).replace(/-/g, '')));
      }
      bytes.push((c.port >> 8) & 0xff, c.port & 0xff);
    }
    return Uint8Array.from(bytes);
  }

  function decode(bytes) {
    let i = 0;
    const need = (n) => {
      if (i + n > bytes.length) throw new Error('Code ist zu kurz oder beschädigt');
    };
    need(3);
    const ver = bytes[i++];
    if (ver !== VERSION) throw new Error('Unbekannte Code-Version ' + ver);
    const flags = bytes[i++];
    const slot = bytes[i++];
    const readStr = () => {
      need(1);
      const n = bytes[i++];
      need(n);
      let s = '';
      for (let k = 0; k < n; k++) s += String.fromCharCode(bytes[i++]);
      return s;
    };
    const ufrag = readStr();
    const pwd = readStr();
    const mid = readStr();
    need(32);
    const fp = Array.from(bytes.slice(i, i + 32));
    i += 32;
    need(1);
    const n = bytes[i++];
    const candidates = [];
    for (let k = 0; k < n; k++) {
      need(1);
      const kind = bytes[i++];
      let addr;
      if (kind === CAND_IPV4) {
        need(4);
        addr = Array.from(bytes.slice(i, i + 4)).join('.');
        i += 4;
      } else if (kind === CAND_MDNS) {
        need(16);
        const h = bytesToHex(bytes.slice(i, i + 16));
        addr = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
        i += 16;
      } else throw new Error('Unbekannter Kandidatentyp ' + kind);
      need(2);
      const port = (bytes[i] << 8) | bytes[i + 1];
      i += 2;
      candidates.push({ kind: kind === CAND_IPV4 ? 'ipv4' : 'mdns', addr, port });
    }
    if (i !== bytes.length) throw new Error('Code enthält überzählige Daten');
    const type = flags & 1 ? 'answer' : 'offer';
    const setup = SETUPS[(flags >> 1) & 3];
    const role = ROLES[(flags >> 3) & 3];
    return { type, slot, role, ufrag, pwd, mid, fp, setup, candidates };
  }

  function buildSdp(d) {
    const fp = d.fp.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
    const sessId = String(Math.floor(Math.random() * 1e15));
    const L = [
      'v=0',
      `o=- ${sessId} 2 IN IP4 127.0.0.1`,
      's=-',
      't=0 0',
      `a=group:BUNDLE ${d.mid}`,
      'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
    ];
    d.candidates.forEach((c, k) => {
      const prio = (126 << 24) + ((65535 - k) << 8) + 255;
      L.push(`a=candidate:${k + 1} 1 udp ${prio} ${c.addr} ${c.port} typ host generation 0`);
    });
    L.push(
      `a=ice-ufrag:${d.ufrag}`,
      `a=ice-pwd:${d.pwd}`,
      'a=ice-options:trickle',
      `a=fingerprint:sha-256 ${fp}`,
      `a=setup:${d.setup}`,
      `a=mid:${d.mid}`,
      'a=sctp-port:5000',
      'a=max-message-size:262144'
    );
    return L.join('\r\n') + '\r\n';
  }

  // ---- Textformen ----
  // base64url: für QR-Codes und URLs
  function toB64url(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    const b64 = typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64url(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const s = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  }

  // Crockford-Base32: zum Abtippen (keine Groß-/Kleinschreibung, keine Verwechslung O/0, I/1)
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function toB32(bytes) {
    let bits = 0, val = 0, out = '';
    for (const b of bytes) {
      val = ((val << 8) | b) & 0xffff;
      bits += 8;
      while (bits >= 5) {
        out += B32[(val >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
  }
  function fromB32(str) {
    const clean = str.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    let bits = 0, val = 0;
    const out = [];
    for (const ch of clean) {
      const v = B32.indexOf(ch);
      if (v < 0) throw new Error('Ungültiges Zeichen im Code: ' + ch);
      val = ((val << 5) | v) & 0xffff;
      bits += 5;
      if (bits >= 8) {
        out.push((val >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return Uint8Array.from(out);
  }
  function groupCode(s, n = 4) {
    return s.match(new RegExp(`.{1,${n}}`, 'g')).join(' ');
  }

  // Kennungen in QR-Inhalten
  const ANSWER_PREFIX = 'QA1:';

  function hexToBytes(h) {
    const out = [];
    for (let k = 0; k < h.length; k += 2) out.push(parseInt(h.slice(k, k + 2), 16));
    return out;
  }
  function bytesToHex(b) {
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  function pushStr(arr, s) {
    if (s.length > 255) throw new Error('Feld zu lang');
    arr.push(s.length);
    for (const ch of s) arr.push(ch.charCodeAt(0) & 0xff);
  }

  const api = {
    parseSdp, describeCandidates, encode, decode, buildSdp,
    toB64url, fromB64url, toB32, fromB32, groupCode, ANSWER_PREFIX,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QaCodec = api;
})(typeof self !== 'undefined' ? self : this);
