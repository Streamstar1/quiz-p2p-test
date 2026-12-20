// Machbarkeitstest: Smartphone-Browser als Host, Verbindung per WebRTC-DataChannel,
// Signaling ohne Server über QR-Codes (bzw. abtippbaren Code für Geräte ohne Kamera).
// Keine Spielfunktionen, nur Verbindung, Nachrichten, Messwerte und Protokoll.
(function () {
  'use strict';

  const C = window.QaCodec;
  const $ = (id) => document.getElementById(id);
  const RTC_CONFIG = { iceServers: [], bundlePolicy: 'max-bundle' }; // kein STUN/TURN: nur lokales WLAN
  const GATHER_TIMEOUT_MS = 3000;
  const PING_EVERY_MS = 2000;
  const SILENT_AFTER_MS = 6000;
  const STRESS_N = 200;

  const state = {
    role: null, // 'host' | 'team' | 'display'
    name: '',
    // Host
    peers: new Map(),
    pending: null,
    nextSlot: 1,
    camStream: null,
    scanTimer: null,
    scanHandler: null,
    // Client
    client: null, // { pc, dc, lastSeen, rtt, hostName }
    stressIn: new Map(),
    stressRun: 0,
    lastQr: '',
    lastOfferCode: '',
  };

  // ---------- Protokoll ----------
  function log(msg) {
    const now = new Date();
    const line = `${now.toLocaleTimeString('de-DE')}.${String(now.getMilliseconds()).padStart(3, '0')} ${msg}`;
    const el = $('log');
    el.textContent = line + '\n' + el.textContent;
    console.log('[QA] ' + msg);
  }
  log(`Start. ${navigator.userAgent}`);
  log(`Sicherer Kontext: ${window.isSecureContext ? 'ja' : 'NEIN (Kamera/Service Worker gehen nicht)'}; ` +
      `RTCPeerConnection: ${'RTCPeerConnection' in window ? 'ja' : 'NEIN'}; ` +
      `Wake Lock: ${'wakeLock' in navigator ? 'ja' : 'nein'}; ` +
      `Kamera-API: ${!!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) ? 'ja' : 'nein'}`);

  $('btn-copy-log').addEventListener('click', async () => {
    const text = $('log').textContent;
    try {
      await navigator.clipboard.writeText(text);
      log('Protokoll in die Zwischenablage kopiert.');
    } catch {
      const r = document.createRange();
      r.selectNodeContents($('log'));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      log('Kopieren nicht erlaubt: Text ist markiert, bitte manuell kopieren.');
    }
  });

  // ---------- Ansichten / Badges ----------
  function show(id) {
    document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== id));
  }
  const badges = { sw: ['Offline: ?', ''], wl: ['Wachhalten: aus', ''], net: [navigator.onLine ? 'Internet: ja' : 'Internet: nein', ''] };
  function setBadge(key, text, cls) {
    badges[key] = [text, cls || ''];
    $('badges').innerHTML = '';
    for (const [t, c] of Object.values(badges)) {
      const s = document.createElement('span');
      s.className = 'badge ' + c;
      s.textContent = t;
      $('badges').appendChild(s);
    }
  }
  setBadge('net', badges.net[0]);

  // ---------- Offline (Service Worker) ----------
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').then(
      () => navigator.serviceWorker.ready.then(() => setBadge('sw', 'Offline bereit', 'ok')),
      (e) => { setBadge('sw', 'Offline: Fehler', 'warn'); log('Service Worker Fehler: ' + e.message); }
    );
  } else {
    setBadge('sw', 'Offline: nicht möglich', 'warn');
  }
  addEventListener('online', () => { setBadge('net', 'Internet: ja'); log('Browser meldet: online'); });
  addEventListener('offline', () => { setBadge('net', 'Internet: nein'); log('Browser meldet: offline'); });

  // ---------- Bildschirm wachhalten ----------
  let wakeLock = null;
  async function keepAwake() {
    if (!('wakeLock' in navigator)) { setBadge('wl', 'Wachhalten: nicht unterstützt', 'warn'); return; }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      setBadge('wl', 'Wachhalten: an', 'ok');
      wakeLock.addEventListener('release', () => { setBadge('wl', 'Wachhalten: aus', 'warn'); log('Wake Lock wurde freigegeben'); });
    } catch (e) {
      setBadge('wl', 'Wachhalten: Fehler', 'warn');
      log('Wake Lock Fehler: ' + e.message);
    }
  }

  // ---------- Hintergrund / Einfrieren erkennen ----------
  let lastTick = Date.now();
  document.addEventListener('visibilitychange', () => {
    log('Sichtbarkeit: ' + document.visibilityState);
    if (document.visibilityState === 'visible' && state.role) keepAwake();
  });
  addEventListener('pagehide', (e) => log('pagehide (persisted=' + e.persisted + ')'));
  addEventListener('pageshow', (e) => log('pageshow (persisted=' + e.persisted + ')'));
  addEventListener('freeze', () => log('freeze-Ereignis'));
  addEventListener('resume', () => log('resume-Ereignis'));
  setInterval(() => {
    const now = Date.now();
    const gap = now - lastTick;
    if (gap > 3000) log(`Seite war ca. ${(gap / 1000).toFixed(1)} s pausiert (Timer liefen nicht)`);
    lastTick = now;
    tick(now);
  }, 1000);

  let lastPing = 0;
  function tick(now) {
    if (now - lastPing >= PING_EVERY_MS) {
      lastPing = now;
      if (state.role === 'host') for (const p of state.peers.values()) send(p.dc, { t: 'ping', ts: Date.now() });
      if (state.client) send(state.client.dc, { t: 'ping', ts: Date.now() });
    }
    if (state.role === 'host') renderPeers();
    if (state.client) renderClientStatus();
  }

  // ---------- QR-Code anzeigen ----------
  function renderQr(el, text, cell) {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    el.innerHTML = '';
    const img = document.createElement('img');
    img.alt = 'QR-Code';
    img.src = qr.createDataURL(cell || 6, 2);
    el.appendChild(img);
    state.lastQr = text;
    return qr.getModuleCount();
  }

  // ---------- Kamera + QR-Scanner ----------
  async function startCamera(video) {
    if (state.camStream) {
      video.srcObject = state.camStream;
      await video.play().catch(() => {});
      return state.camStream;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    state.camStream = stream;
    video.srcObject = stream;
    await video.play().catch(() => {});
    log('Kamera läuft');
    return stream;
  }
  function stopCamera() {
    stopScan();
    if (state.camStream) {
      state.camStream.getTracks().forEach((t) => t.stop());
      state.camStream = null;
      log('Kamera aus');
    }
  }
  function startScan(video, statusEl, onText) {
    stopScan();
    state.scanHandler = onText;
    const canvas = $('scan-canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let last = '';
    statusEl.textContent = 'Suche QR-Code …';
    state.scanTimer = setInterval(() => {
      if (video.readyState < 2 || !video.videoWidth) return;
      const scale = Math.min(1, 800 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
      if (r && r.data && r.data !== last) {
        last = r.data;
        statusEl.textContent = 'QR-Code erkannt';
        onText(r.data);
      }
    }, 200);
  }
  function stopScan() {
    if (state.scanTimer) clearInterval(state.scanTimer);
    state.scanTimer = null;
    state.scanHandler = null;
  }

  // ---------- WebRTC-Helfer ----------
  function waitGathering(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve('complete');
      const done = (why) => { pc.removeEventListener('icegatheringstatechange', onChange); clearTimeout(to); resolve(why); };
      const onChange = () => { if (pc.iceGatheringState === 'complete') done('complete'); };
      const to = setTimeout(() => done('timeout'), GATHER_TIMEOUT_MS);
      pc.addEventListener('icegatheringstatechange', onChange);
    });
  }
  function candSummary(cands) {
    if (!cands.length) return 'keine Host-Kandidaten (Verbindung nur möglich, wenn die Gegenseite eine echte IP liefert)';
    return cands.map((c) => (c.kind === 'ipv4' ? `${c.addr}:${c.port}` : `mDNS ${c.addr.slice(0, 8)}….local:${c.port}`)).join(', ');
  }
  // Prüft, ob unter den Kandidaten eine typische Heim-WLAN-Adresse ist (RFC 1918).
  // 192.0.0.x ist auf iPhones die Mobilfunk-Schnittstelle (464XLAT), nicht das WLAN.
  function lanWarning(cands) {
    const lan = cands.some((c) => c.kind === 'mdns' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.addr));
    if (lan) return '';
    const cell = cands.some((c) => /^192\.0\.0\./.test(c.addr));
    return '⚠ Keine WLAN-Adresse gefunden' + (cell ? ' (192.0.0.x = Mobilfunk)' : '') +
      '. Mobile Daten ausschalten, WLAN prüfen, Seite neu laden.';
  }
  function send(dc, obj) {
    if (dc && dc.readyState === 'open') {
      try { dc.send(JSON.stringify(obj)); return true; } catch (e) { log('Senden fehlgeschlagen: ' + e.message); }
    }
    return false;
  }
  function baseUrl() {
    return location.href.split('#')[0];
  }

  // ---------- Stresstest (beide Richtungen nutzbar) ----------
  function runStress(dc, label) {
    const run = ++state.stressRun + Math.floor(Math.random() * 1e6) * 1000;
    const started = Date.now();
    let sent = 0;
    for (let i = 0; i < STRESS_N; i++) if (send(dc, { t: 'seq', run, i, n: STRESS_N, ts: started })) sent++;
    log(`Stresstest an ${label} gestartet: ${sent}/${STRESS_N} Nachrichten abgeschickt`);
  }
  function onSeq(dc, msg) {
    let s = state.stressIn.get(msg.run);
    if (!s) { s = { count: 0, last: -1, ooo: 0 }; state.stressIn.set(msg.run, s); }
    s.count++;
    if (msg.i !== s.last + 1) s.ooo++;
    s.last = msg.i;
    if (msg.i === msg.n - 1) {
      send(dc, { t: 'seqack', run: msg.run, count: s.count, n: msg.n, ooo: s.ooo, ms: Date.now() - msg.ts });
      state.stressIn.delete(msg.run);
    }
  }
  function onSeqAck(label, msg) {
    const ok = msg.count === msg.n && msg.ooo === 0;
    log(`Stresstest ${label}: ${msg.count}/${msg.n} angekommen, ${msg.ooo} außer Reihenfolge, ${msg.ms} ms ` + (ok ? '✓' : '✗'));
    feed(state.role === 'host' ? 'host-feed' : state.role === 'display' ? 'display-feed' : 'client-feed',
      `Stresstest ${label}: ${msg.count}/${msg.n}, ${msg.ms} ms ${ok ? '✓' : '✗'}`);
  }

  function feed(id, text) {
    const el = $(id);
    const d = document.createElement('div');
    d.textContent = `${new Date().toLocaleTimeString('de-DE')} ${text}`;
    el.prepend(d);
    while (el.childNodes.length > 50) el.lastChild.remove();
  }

  // =====================================================================
  // HOST
  // =====================================================================
  function startHost() {
    state.role = 'host';
    state.name = $('name').value.trim() || 'Spielleitung';
    show('v-host');
    keepAwake();
    log(`Host gestartet als „${state.name}“`);
    renderPeers();
  }

  async function addDevice() {
    $('add-panel').hidden = false;
    $('offer-code').hidden = true;
    // Kamera zuerst: (1) zum Scannen der Antwort, (2) mit aktiver Kamera legen Safari/Chrome
    // die echte WLAN-IP im Angebot offen statt eines mDNS-Namens. Das macht die Verbindung robuster.
    try {
      await startCamera($('cam'));
    } catch (e) {
      log('Kamera nicht verfügbar: ' + e.message + ' → Antwort muss manuell eingefügt werden');
      $('scan-state').textContent = 'Kamera nicht verfügbar. Antwort-Code unten einfügen.';
    }
    await createOffer();
    if (state.camStream) startScan($('cam'), $('scan-state'), onHostScanned);
  }

  async function createOffer() {
    if (state.pending) { try { state.pending.pc.close(); } catch {} }
    const slot = state.nextSlot;
    state.nextSlot = (state.nextSlot % 250) + 1;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const dc = pc.createDataChannel('qa', { ordered: true });
    const pending = { slot, pc, dc, createdAt: Date.now() };
    state.pending = pending;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const how = await waitGathering(pc);
    const sdp = pc.localDescription.sdp;
    const bytes = C.encode({ sdp, type: 'offer', slot, role: 'host' });
    const b64 = C.toB64url(bytes);
    const url = baseUrl() + '#o=' + b64;
    const modules = renderQr($('offer-qr'), url, 5);
    const cands = C.describeCandidates(sdp);
    const warn = lanWarning(cands);
    $('offer-diag').textContent = `${warn ? warn + ' · ' : ''}Gerät Nr. ${slot} · ${bytes.length} Byte · QR ${modules}×${modules} · Kandidaten: ${candSummary(cands)}`;
    if (warn) log(warn);
    state.lastOfferCode = C.groupCode(C.toB32(bytes));
    $('offer-code').textContent = state.lastOfferCode;
    log(`Angebot Nr. ${slot} erstellt (Sammeln: ${how}, ${sdp.length} Zeichen SDP → ${bytes.length} Byte). Kandidaten: ${candSummary(cands)}`);
    pc.addEventListener('connectionstatechange', () => log(`Gerät Nr. ${slot}: Verbindung ${pc.connectionState}`));
    pc.addEventListener('iceconnectionstatechange', () => log(`Gerät Nr. ${slot}: ICE ${pc.iceConnectionState}`));
  }

  function onHostScanned(text) {
    if (!text.startsWith(C.ANSWER_PREFIX)) {
      log('Gescannter Code ist keine Antwort eines Geräts (ignoriert)');
      return;
    }
    acceptAnswer(text.slice(C.ANSWER_PREFIX.length));
  }

  async function acceptAnswer(b64) {
    const pending = state.pending;
    if (!pending) { log('Kein offenes Angebot – zuerst „Gerät hinzufügen“'); return; }
    let d;
    try { d = C.decode(C.fromB64url(b64)); } catch (e) { log('Antwort unlesbar: ' + e.message); return; }
    if (d.type !== 'answer') { log('Code ist kein Antwort-Code'); return; }
    if (d.slot !== pending.slot) {
      log(`Antwort gehört zu Angebot Nr. ${d.slot}, offen ist Nr. ${pending.slot} (ignoriert – Gerät muss den aktuellen Code scannen)`);
      $('scan-state').textContent = `Falscher Code (Nr. ${d.slot}). Gerät muss den aktuellen QR-Code scannen.`;
      return;
    }
    state.pending = null;
    const peer = {
      slot: pending.slot, pc: pending.pc, dc: pending.dc, role: d.role,
      name: (d.role === 'display' ? 'Anzeige ' : 'Gerät ') + pending.slot,
      rtt: null, lastSeen: 0, answeredAt: Date.now(), openedAt: null, msgsIn: 0, msgsOut: 0,
    };
    state.peers.set(peer.slot, peer);
    wireHostPeer(peer);
    log(`Antwort von Gerät Nr. ${d.slot} (${d.role}) übernommen. Kandidaten der Gegenseite: ${candSummary(d.candidates)}`);
    try {
      await pending.pc.setRemoteDescription({ type: 'answer', sdp: C.buildSdp(d) });
    } catch (e) {
      log('setRemoteDescription fehlgeschlagen: ' + e.message);
      return;
    }
    $('scan-state').textContent = `Gerät Nr. ${d.slot} verbindet … Nächstes Gerät kann den neuen Code scannen.`;
    // Gleich das nächste Angebot bereitstellen, damit weitere Geräte ohne weiteres Tippen beitreten können.
    await createOffer();
    renderPeers();
  }

  function wireHostPeer(peer) {
    const { dc, pc } = peer;
    dc.addEventListener('open', () => {
      peer.openedAt = Date.now();
      peer.lastSeen = Date.now();
      log(`Gerät Nr. ${peer.slot}: Datenkanal offen nach ${peer.openedAt - peer.answeredAt} ms`);
      send(dc, { t: 'welcome', host: state.name, slot: peer.slot });
      broadcastRoster();
    });
    dc.addEventListener('close', () => { log(`${peer.name}: Datenkanal geschlossen`); broadcastRoster(); });
    dc.addEventListener('error', (e) => log(`${peer.name}: Datenkanal-Fehler ${e.error ? e.error.message : ''}`));
    dc.addEventListener('message', (e) => {
      peer.lastSeen = Date.now();
      peer.msgsIn++;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      hostOnMessage(peer, msg);
    });
    pc.addEventListener('connectionstatechange', () => renderPeers());
  }

  function hostOnMessage(peer, msg) {
    switch (msg.t) {
      case 'hello':
        peer.name = String(msg.name || peer.name).slice(0, 20);
        peer.role = msg.role === 'display' ? 'display' : 'team';
        log(`Gerät Nr. ${peer.slot} heißt „${peer.name}“ (${peer.role}) · ${String(msg.ua || '').slice(0, 120)}`);
        broadcastRoster();
        break;
      case 'ping': send(peer.dc, { t: 'pong', ts: msg.ts }); break;
      case 'pong': peer.rtt = Date.now() - msg.ts; break;
      case 'chat': {
        const text = String(msg.text || '').slice(0, 200);
        feed('host-feed', `${peer.name} → Host: ${text}`);
        log(`Nachricht von ${peer.name}: ${text}`);
        send(peer.dc, { t: 'ack', text });
        for (const p of state.peers.values()) if (p !== peer) send(p.dc, { t: 'chat', from: peer.name, text });
        break;
      }
      case 'seq': onSeq(peer.dc, msg); break;
      case 'seqack': onSeqAck(`Host → ${peer.name}`, msg); break;
    }
  }

  function broadcast(obj) {
    let n = 0;
    for (const p of state.peers.values()) if (send(p.dc, obj)) { n++; p.msgsOut++; }
    return n;
  }
  function roster() {
    const list = [{ name: state.name, role: 'host', state: 'open' }];
    for (const p of state.peers.values()) list.push({ name: p.name, role: p.role, state: p.dc.readyState });
    return list;
  }
  function broadcastRoster() {
    broadcast({ t: 'roster', list: roster() });
    renderPeers();
  }

  function renderPeers() {
    const el = $('peers');
    const now = Date.now();
    const open = [...state.peers.values()].filter((p) => p.dc.readyState === 'open').length;
    $('host-status').textContent = `Host „${state.name}“ · ${open} von ${state.peers.size} Geräten verbunden`;
    // Nur neu aufbauen, wenn sich die Anzahl ändert; sonst Werte aktualisieren (Buttons bleiben bedienbar).
    if (el.childElementCount !== state.peers.size) {
      el.innerHTML = '';
      for (const p of state.peers.values()) {
        const d = document.createElement('div');
        d.className = 'peer';
        d.dataset.slot = p.slot;
        d.innerHTML = '<div class="info"></div>';
        const b1 = document.createElement('button');
        b1.className = 'small'; b1.textContent = 'Testnachricht';
        b1.addEventListener('click', () => {
          const text = `Hallo ${p.name}, Test ${new Date().toLocaleTimeString('de-DE')}`;
          if (send(p.dc, { t: 'direct', text })) { p.msgsOut++; feed('host-feed', `Host → ${p.name}: ${text}`); }
          else log(`${p.name}: nicht verbunden, Nachricht nicht gesendet`);
        });
        const b2 = document.createElement('button');
        b2.className = 'small'; b2.textContent = 'Stresstest 200';
        b2.addEventListener('click', () => runStress(p.dc, p.name));
        d.append(b1, b2);
        el.appendChild(d);
      }
    }
    for (const d of el.children) {
      const p = state.peers.get(Number(d.dataset.slot));
      if (!p) continue;
      const silent = p.lastSeen ? Math.round((now - p.lastSeen) / 1000) : null;
      const ok = p.dc.readyState === 'open' && silent !== null && now - p.lastSeen < SILENT_AFTER_MS;
      d.querySelector('.info').innerHTML = '';
      const info = d.querySelector('.info');
      const b = document.createElement('b'); b.textContent = p.name;
      const s = document.createElement('span');
      s.className = ok ? 'state-ok' : 'state-bad';
      s.textContent = ` ${p.role === 'display' ? 'Anzeige' : 'Team'} · ${ok ? 'verbunden' : p.dc.readyState === 'open' ? 'stumm seit ' + silent + ' s' : p.pc.connectionState}`;
      const m = document.createElement('div');
      m.className = 'small';
      m.textContent = `RTT ${p.rtt ?? '–'} ms · zuletzt vor ${silent ?? '–'} s · ein ${p.msgsIn} / aus ${p.msgsOut}`;
      info.append(b, s, m);
    }
  }

  // =====================================================================
  // CLIENT (Team oder Anzeige)
  // =====================================================================
  let offerFromHost = null;

  function receiveOffer(b64OrBytes) {
    let d;
    try {
      d = C.decode(typeof b64OrBytes === 'string' ? C.fromB64url(b64OrBytes) : b64OrBytes);
    } catch (e) {
      log('Angebot unlesbar: ' + e.message);
      return false;
    }
    if (d.type !== 'offer') { log('Code ist kein Angebot der Spielleitung'); return false; }
    offerFromHost = d;
    $('join-info').textContent = `Angebot Nr. ${d.slot} · Kandidaten der Spielleitung: ${candSummary(d.candidates)}`;
    $('join-name').value = $('name').value;
    log(`Angebot Nr. ${d.slot} erhalten. Kandidaten: ${candSummary(d.candidates)}`);
    show('v-join');
    return true;
  }

  async function join(role) {
    const d = offerFromHost;
    if (!d) return;
    state.role = role;
    state.name = $('join-name').value.trim() || (role === 'display' ? 'Anzeige' : 'Team');
    keepAwake();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const client = { pc, dc: null, lastSeen: 0, rtt: null, hostName: '?', slot: d.slot, answeredAt: null };
    state.client = client;
    pc.addEventListener('connectionstatechange', () => { log(`Verbindung zur Spielleitung: ${pc.connectionState}`); renderClientStatus(); });
    pc.addEventListener('iceconnectionstatechange', () => log(`ICE: ${pc.iceConnectionState}`));
    pc.addEventListener('datachannel', (e) => wireClientChannel(e.channel));
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: C.buildSdp(d) });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
    } catch (e) {
      log('Antwort konnte nicht erzeugt werden: ' + e.message);
      return;
    }
    const how = await waitGathering(pc);
    const sdp = pc.localDescription.sdp;
    const bytes = C.encode({ sdp, type: 'answer', slot: d.slot, role });
    const text = C.ANSWER_PREFIX + C.toB64url(bytes);
    const modules = renderQr($('answer-qr'), text, 8);
    const cands = C.describeCandidates(sdp);
    const warn = lanWarning(cands);
    if (warn) log(warn);
    $('answer-diag').textContent = `${warn ? warn + ' · ' : ''}Antwort für Nr. ${d.slot} · ${bytes.length} Byte · QR ${modules}×${modules} · eigene Kandidaten: ${candSummary(cands)}`;
    log(`Antwort erzeugt (Sammeln: ${how}). Eigene Kandidaten: ${candSummary(cands)}`);
    client.answeredAt = Date.now();
    show('v-answer');
  }

  function wireClientChannel(dc) {
    const client = state.client;
    client.dc = dc;
    dc.addEventListener('open', () => {
      client.lastSeen = Date.now();
      log(`Datenkanal zur Spielleitung offen (${Date.now() - client.answeredAt} ms nach Anzeige der Antwort)`);
      send(dc, { t: 'hello', name: state.name, role: state.role, ua: navigator.userAgent });
      if (state.role === 'display') show('v-display'); else show('v-client');
      $('client-title').textContent = `Verbunden als Team „${state.name}“`;
      renderClientStatus();
    });
    dc.addEventListener('close', () => { log('Datenkanal zur Spielleitung geschlossen'); renderClientStatus(); });
    dc.addEventListener('message', (e) => {
      client.lastSeen = Date.now();
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      clientOnMessage(msg);
    });
  }

  function clientFeedId() { return state.role === 'display' ? 'display-feed' : 'client-feed'; }

  function clientOnMessage(msg) {
    const c = state.client;
    switch (msg.t) {
      case 'welcome': c.hostName = msg.host; log(`Spielleitung „${msg.host}“ begrüßt uns als Nr. ${msg.slot}`); break;
      case 'ping': send(c.dc, { t: 'pong', ts: msg.ts }); break;
      case 'pong': c.rtt = Date.now() - msg.ts; break;
      case 'roster': renderRoster(msg.list); break;
      case 'chat': feed(clientFeedId(), `${msg.from}: ${msg.text}`); log(`Nachricht von ${msg.from}: ${msg.text}`); break;
      case 'direct': feed(clientFeedId(), `Spielleitung → mich: ${msg.text}`); log(`Direktnachricht: ${msg.text}`); send(c.dc, { t: 'chat', text: `Empfangen: „${msg.text}“` }); break;
      case 'ack': feed(clientFeedId(), `Host hat empfangen: ${msg.text}`); break;
      case 'seq': onSeq(c.dc, msg); break;
      case 'seqack': onSeqAck(`${state.name} → Host`, msg); break;
    }
  }

  function renderRoster(list) {
    const text = list.map((p) => `${p.role === 'host' ? '👑 ' : p.role === 'display' ? '📺 ' : ''}${p.name}${p.state === 'open' ? '' : ' (getrennt)'}`).join(' · ');
    $('client-roster').textContent = 'Im Spiel: ' + text;
    $('display-roster').textContent = text;
  }

  function renderClientStatus() {
    const c = state.client;
    if (!c) return;
    const now = Date.now();
    const silent = c.lastSeen ? Math.round((now - c.lastSeen) / 1000) : null;
    const open = c.dc && c.dc.readyState === 'open';
    const ok = open && now - c.lastSeen < SILENT_AFTER_MS;
    const text = ok
      ? `✓ Verbunden mit „${c.hostName}“ · RTT ${c.rtt ?? '–'} ms`
      : open ? `⚠ Spielleitung antwortet seit ${silent} s nicht` : `✗ Nicht verbunden (Datenkanal ${c.dc ? c.dc.readyState : 'fehlt'}, Verbindung ${c.pc.connectionState})`;
    $('client-status').textContent = text;
    $('display-status').textContent = text;
  }

  // ---------- Bedienelemente ----------
  $('btn-host').addEventListener('click', startHost);
  $('btn-add').addEventListener('click', addDevice);
  $('btn-add-cancel').addEventListener('click', () => {
    $('add-panel').hidden = true;
    stopCamera();
    if (state.pending) { try { state.pending.pc.close(); } catch {} state.pending = null; }
  });
  $('btn-show-code').addEventListener('click', () => { $('offer-code').hidden = !$('offer-code').hidden; });

  // Manuelles Einfügen einer Antwort (Fallback ohne Kamera, z. B. Laptop als Host beim Entwickeln)
  {
    const wrap = document.createElement('div');
    wrap.className = 'row';
    const inp = document.createElement('input');
    inp.id = 'answer-paste';
    inp.placeholder = 'Antwort-Code manuell einfügen (Fallback)';
    const b = document.createElement('button');
    b.textContent = 'Übernehmen';
    b.addEventListener('click', () => { onHostScanned(inp.value.trim()); inp.value = ''; });
    wrap.append(inp, b);
    $('btn-add-cancel').before(wrap);
  }

  $('btn-host-send').addEventListener('click', () => {
    const text = $('host-msg').value.trim();
    if (!text) return;
    const n = broadcast({ t: 'chat', from: state.name + ' (Spielleitung)', text });
    feed('host-feed', `Host → alle (${n}): ${text}`);
    log(`An alle gesendet (${n} Geräte): ${text}`);
    $('host-msg').value = '';
  });
  $('btn-own-send').addEventListener('click', () => {
    const text = $('own-team-msg').value.trim();
    if (!text) return;
    const team = state.name + ' (Team der Spielleitung)';
    const n = broadcast({ t: 'chat', from: team, text });
    feed('host-feed', `${team}: ${text} (an ${n} Geräte verteilt)`);
    log(`Eigenes Team sendet: ${text}`);
    $('own-team-msg').value = '';
  });

  $('btn-join-scan').addEventListener('click', async () => {
    show('v-scan');
    try {
      await startCamera($('cam2'));
      startScan($('cam2'), $('scan2-state'), (text) => {
        const m = /#o=([A-Za-z0-9_-]+)/.exec(text);
        const ok = receiveOffer(m ? m[1] : text);
        if (ok) stopCamera();
      });
    } catch (e) {
      $('scan2-state').textContent = 'Kamera nicht verfügbar: ' + e.message;
      log('Kamera nicht verfügbar: ' + e.message);
    }
  });
  $('btn-scan2-cancel').addEventListener('click', () => { stopCamera(); show('v-start'); });
  $('btn-join-code').addEventListener('click', () => show('v-code'));
  $('btn-code-ok').addEventListener('click', () => {
    $('code-err').textContent = '';
    try {
      if (!receiveOffer(C.fromB32($('code-input').value))) $('code-err').textContent = 'Code nicht lesbar. Bitte prüfen.';
    } catch (e) {
      $('code-err').textContent = e.message;
    }
  });
  $('btn-as-team').addEventListener('click', () => join('team'));
  $('btn-as-display').addEventListener('click', () => join('display'));

  $('btn-client-send').addEventListener('click', () => {
    const text = $('client-msg').value.trim();
    if (!text || !state.client) return;
    if (send(state.client.dc, { t: 'chat', text })) feed('client-feed', `Ich → Host: ${text}`);
    else log('Nicht verbunden, Nachricht nicht gesendet');
    $('client-msg').value = '';
  });
  $('btn-client-stress').addEventListener('click', () => state.client && runStress(state.client.dc, 'Host'));
  $('btn-display-stress').addEventListener('click', () => state.client && runStress(state.client.dc, 'Host'));
  $('btn-display-ack').addEventListener('click', () => {
    if (state.client && send(state.client.dc, { t: 'chat', text: 'Anzeige meldet sich' })) feed('display-feed', 'Rückmeldung gesendet');
  });

  // ---------- Start: Angebot in der Adresse? ----------
  // Auch bei hashchange: Manche Browser öffnen den gescannten Link im schon offenen Tab.
  function offerFromHash() {
    const m = /^#o=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, '', baseUrl()); // altes Angebot nicht beim Neuladen wiederverwenden
    if (state.role) { log('Neues Angebot ignoriert: Dieses Gerät ist schon ' + state.role + '. Seite neu laden, um neu beizutreten.'); return; }
    receiveOffer(m[1]);
  }
  addEventListener('hashchange', offerFromHash);
  offerFromHash();

  // Für automatisierte Tests: dieselben Funktionen, die der Scanner aufruft.
  window.__qa = {
    state,
    lastQr: () => state.lastQr,
    lastOfferCode: () => state.lastOfferCode,
    hostScanned: (text) => onHostScanned(text),
    receiveOfferFromUrl: (url) => { const m = /#o=([A-Za-z0-9_-]+)/.exec(url); return receiveOffer(m ? m[1] : url); },
    decodeQrFromImage: async (img) => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height);
      const r = jsQR(d.data, d.width, d.height);
      return r ? r.data : null;
    },
  };
})();
