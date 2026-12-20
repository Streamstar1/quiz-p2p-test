# Prototyp: Smartphone als Host (P2P im WLAN)

Machbarkeitstest, **keine Spielfunktionen**. Getrennt von der bestehenden Architektur
(`apps/`, Socket.IO-Server aus PR 1–3 bleibt unberührt). Ergebnisse und Bewertung: [MACHBARKEIT.md](MACHBARKEIT.md).

## Wie es funktioniert

- Reine statische Webseite (HTML/JS/CSS, kein Build-Schritt, keine Abhängigkeit aus dem Internet).
- Das Host-Smartphone hält zu jedem Gerät eine eigene **WebRTC-DataChannel**-Verbindung (Stern).
  Nachrichten anderer Geräte leitet der Host weiter.
- **Kein Signaling-Server**: Verbindungsdaten werden per QR-Code ausgetauscht.
  1. Host zeigt einen QR-Code (Angebot, ~75 Byte, als Link auf diese Seite).
  2. Team-Handy scannt ihn mit der normalen Kamera-App → Seite öffnet sich (offline aus dem Cache).
  3. Team-Handy zeigt seinen Antwort-QR-Code; der Host scannt ihn mit der Kamera in der Seite.
  4. Verbindung steht. Der Host zeigt sofort den nächsten QR-Code für das nächste Gerät.
- Geräte ohne Kamera (TV, Laptop) können das Angebot als 120-stelligen Code abtippen.
- Kein STUN/TURN: nur lokale Adressen im WLAN.
- Service Worker: nach dem ersten Laden mit Internet läuft die Seite offline.

## Dateien

| Datei | Zweck |
|---|---|
| `index.html`, `style.css`, `app.js` | Oberfläche Host / Team / Anzeige, Protokoll, Messwerte |
| `codec.js` | Kompakte Kodierung des WebRTC-SDP (QR-Code und Abtipp-Code) |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | Offline-Betrieb |
| `vendor/` | QR-Erzeugung (qrcode-generator, MIT) und QR-Erkennung (jsQR, Apache-2.0) |
| `test/` | Unit-Tests (Codec) und simulierter 4-Geräte-Test im Desktop-Chrome |

## Bereitstellen für den Gerätetest

Kamera und Service Worker funktionieren nur über **HTTPS**. Der Ordner muss deshalb einmal auf einem
HTTPS-Webspace liegen (z. B. GitHub Pages, Netlify, eigener Webspace). Jedes Gerät öffnet die Adresse
**einmal mit Internet**; danach ist sie offline nutzbar (Badge „Offline bereit“).

## Testanleitung auf echten Geräten

Vorbereitung (mit Internet):
1. Alle vier Geräte öffnen die HTTPS-Adresse und warten auf „Offline bereit“. iPhones: Safari, Android: Chrome, TV: eingebauter Browser.
2. Seite auf jedem Gerät einmal neu laden.

Ohne Internet testen:
3. Internet am Router trennen (WAN-Kabel ziehen) **oder** auf jedem Handy Flugmodus an, dann nur WLAN wieder an, mobile Daten aus.
4. Auf dem TV: prüfen, ob die Seite noch lädt. Falls nicht: Ergebnis notieren (TV-Browser ohne Offline-Cache).

Verbinden:
5. **iPhone A**: Name eintragen → „Spielleitung starten“ → „Gerät hinzufügen“ → Kamerazugriff erlauben.
6. **Android B**: QR-Code auf iPhone A mit der Kamera-App scannen, Link öffnen → „Als Team beitreten“.
7. **iPhone A**: Kamera auf den QR-Code von B richten. B zeigt „✓ Verbunden“.
8. **iPhone C**: wie Schritt 6–7 mit dem neuen QR-Code auf A.
9. **TV**: „Mit Code beitreten“ → auf A „Code zum Abtippen anzeigen“ → Code eintippen →
   „Als Anzeige (TV) beitreten“ → A scannt den QR-Code auf dem Fernseher.

Prüfen:
10. B und C senden je eine Nachricht → erscheint auf A, wird bestätigt und auf C/B/TV weitergeleitet.
11. A sendet „Nachricht an alle“ → erscheint auf B, C, TV. A sendet „Als mein Team senden“ → erscheint auf TV.
12. Bei jedem Gerät auf A „Stresstest 200“ und auf jedem Gerät „Stresstest“ → überall „200/200 ✓“.
13. Belastungsproben (je einzeln, danach Status auf allen Geräten ablesen):
    - A: Bildschirm 2 Minuten liegen lassen (bleibt er an?).
    - A: 5 s in eine andere App wechseln und zurück.
    - A: 30 s in eine andere App wechseln und zurück.
    - A: Bildschirm sperren 10 s, entsperren.
    - B: Bildschirm sperren 30 s, entsperren.
14. Auf jedem Gerät „Protokoll kopieren“ und den Text zurückschicken.

## Automatisierte Tests (nur Simulation)

```bash
cd prototypes/p2p-machbarkeit/test
npm install
npm test     # Codec-Unit-Tests + 4-Geräte-Simulation (Chrome unter /usr/bin/google-chrome oder CHROME=…)
```

Die Simulation läuft in **einem** Desktop-Chrome mit vier getrennten Profilen auf **einem** Rechner.
Sie beweist, dass Protokoll, QR-Codes, Offline-Cache und Nachrichtenfluss funktionieren –
**nicht**, dass es auf iPhone, Android und TV funktioniert.
