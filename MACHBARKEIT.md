# Machbarkeitsbericht: Smartphone als Host ohne Server und ohne Internet

Stand: 20.12.2026 · Prototyp: `prototypes/p2p-machbarkeit/` · Status: **simuliert getestet, auf echten Geräten noch nicht getestet**

## Kurzfazit

| Anforderung | Bewertung |
|---|---|
| Smartphone-Browser als Host, Handys als Team-Controller, Kommunikation nur im WLAN | **Machbar** mit WebRTC-DataChannels – aber nur mit **manuellem QR-Austausch in beide Richtungen** pro Gerät. In der Simulation funktioniert es, auf echten Geräten noch offen. |
| Keine Internetverbindung erforderlich | **Nicht vollständig erfüllbar.** Die Webapp muss auf jedem Gerät **einmal mit Internet** geladen werden (danach offline). Ohne Server kann kein Gerät die Seite zum ersten Mal bekommen. |
| Automatische Geräteerkennung im WLAN | **Nicht machbar** im Browser. Kein Browser darf einen Server öffnen oder das Netz durchsuchen. |
| Host bleibt dauerhaft erreichbar | **Nur, solange die Seite auf dem Host im Vordergrund und der Bildschirm an ist.** Sperren oder App-Wechsel kann alle Verbindungen trennen. Ein Wiederverbinden braucht neue QR-Scans. |
| TV-Browser als Anzeige | **Nicht zuverlässig.** TV hat keine Kamera → 120-stelliger Code per Fernbedienung; WebRTC- und Offline-Unterstützung der TV-Browser ist herstellerabhängig. |
| Spielleitung spielt im eigenen Team mit | **Machbar** (läuft auf derselben Seite, simuliert getestet). |
| Keine Installation zusätzlicher Programme | **Erfüllt** (normaler Browser; „Zum Home-Bildschirm“ ist optional). |

**Empfehlung:** Den Gerätetest mit dem Prototyp durchführen. Er entscheidet, ob die reine Browser-Lösung
trägt. Bei Problemen ist die **kleinste Änderung**: eine kleine Host-App nur auf dem Spielleitungs-Handy
(siehe Abschnitt „Kleinste notwendige Änderung“). Laptop oder Bildschirmspiegelung statt TV-Browser
für die Anzeige.

---

## 1. Warum das Grundproblem schwierig ist

Ein Webbrowser kann **keine eingehenden Verbindungen annehmen**: kein HTTP- oder WebSocket-Server, keine
rohen TCP/UDP-Sockets, kein Bonjour/mDNS-Suchen. Das gilt für iOS Safari, Android Chrome und TV-Browser.
Daraus folgen drei harte Grenzen:

1. **Auslieferung der Webapp:** Ohne Server und ohne Internet hat ein Gerät keine Quelle für die Seite.
   → Einmal mit Internet laden, danach Service Worker (Offline-Cache).
2. **Signaling:** WebRTC braucht vor der Verbindung den Austausch von zwei Beschreibungen
   (Angebot und Antwort, mit Zugangsdaten, DTLS-Fingerabdruck und IP-Adressen). Normalerweise macht das
   ein Server. Ohne Server bleibt nur ein Weg „außerhalb des Netzes“: **QR-Code hin und QR-Code zurück**.
3. **Geräteerkennung:** Ein Browser kann den Host nicht im WLAN finden. Jedes Gerät muss ihm „gezeigt“ werden.

## 2. WebRTC-DataChannels

- iOS Safari (seit iOS 11) und Android Chrome unterstützen RTCPeerConnection und DataChannels.
  Chrome, Firefox und Edge auf dem iPhone nutzen WebKit und haben dieselben Grenzen wie Safari.
- Im selben WLAN reichen **lokale Host-Kandidaten**; STUN/TURN (Internet) wird nicht gebraucht.
  Der Prototyp nutzt ausdrücklich `iceServers: []`.
- Zuverlässigkeit: DataChannels sind standardmäßig geordnet und verlustfrei (SCTP). Simulation:
  6 × 200 Nachrichten, alle vollständig und in Reihenfolge, Laufzeit (RTT) ca. 3 ms.
- **Datenschutz-Verschleierung (mDNS):** Browser verstecken die eigene WLAN-IP hinter einem Namen wie
  `abc…-….local`, solange die Seite keinen Kamera-/Mikrofonzugriff hat ([Chrome-Ankündigung](https://groups.google.com/g/discuss-webrtc/c/6stQXi72BEU?pli=1), [IETF-Entwurf](https://www.ietf.org/archive/id/draft-ietf-mmusic-mdns-ice-candidates-03.html)).
  Der Prototyp nutzt das gezielt: Der Host hat die Kamera ohnehin an (zum Scannen) und legt damit seine
  echte IP offen. Die Team-Handys melden sich bei dieser IP; der Host lernt ihre Adresse dabei
  automatisch (ICE „peer-reflexive“). So muss niemand `.local`-Namen auflösen.
  **In der Simulation bestätigt** (Host-Angebot mit echter IPv4, Clients nur mit mDNS → Verbindung steht).
  **Auf iPhone/Android noch zu prüfen.**
- Router: **Gast-WLAN bzw. „Client-Isolation“ blockiert** Verbindungen zwischen Geräten. Normales WLAN verwenden.
  Mesh und 2,4/5 GHz gemischt sind normalerweise kein Problem.

## 3. Signaling und Geräteerkennung ohne Internet (Lösung im Prototyp)

- Das SDP (ca. 660 Zeichen) wird auf das Nötigste gekürzt: **75 Byte** Angebot, **75–87 Byte** Antwort.
  Das passt in kleine, gut scanbare QR-Codes (41×41 bis 49×49 Module).
- Angebot als Link `https://…/#o=…` → mit der **normalen Kamera-App** scanbar, die Seite öffnet sich
  direkt (aus dem Offline-Cache). Die Team-Handys brauchen keinen Kamerazugriff im Browser.
- Antwort als QR-Code auf dem Team-Handy → der Host scannt mit der Kamera in der Webseite (jsQR).
- Nach jeder Verbindung erzeugt der Host sofort das nächste Angebot. Pro Gerät: **2 Scans, ca. 10–20 s**.
- Für Geräte ohne Kamera: Angebot als Code zum Abtippen (Base32, Groß/klein egal): **120 Zeichen**.
  Für Laptop-Tastatur okay, für TV-Fernbedienung praktisch untauglich.
- Eine echte automatische Erkennung („Raumcode eintippen“) ist ohne Server **nicht möglich**.

## 4. Erreichbarkeit des Hosts und Hintergrundverhalten

- Alle Verbindungen laufen über den Host (Stern). Fällt er aus, sind alle Geräte getrennt.
- **iOS:** Wird Safari in den Hintergrund geschickt oder der Bildschirm gesperrt, friert iOS die Seite
  nach kurzer Zeit ein; Netzwerkverbindungen werden beendet. Laut Apple stoppt bei angehaltenen Apps
  jede Low-Level-Netzwerkkommunikation ([Apple-Forum, DTS](https://developer.apple.com/forums/thread/799259)).
  Es gibt keine Webseiten-Ausnahme für DataChannels ([Diskussion](https://developer.apple.com/forums/thread/774239)).
- **Android Chrome:** Hintergrund-Tabs werden gedrosselt und können eingefroren werden. Erwartung
  (nicht getestet): kurzes Wechseln übersteht die Verbindung eher als bei iOS, längeres Sperren nicht.
  Das Verhalten hängt vom Hersteller und vom Akkusparmodus ab.
- **Gegenmaßnahme:** Screen Wake Lock hält den Bildschirm an (Safari ab 16.4, in Home-Bildschirm-Web-Apps
  erst ab iOS 18.4 behoben; [caniuse](https://caniuse.com/wake-lock), [WebKit-Bug](https://bugs.webkit.org/show_bug.cgi?id=254545)). Der Prototyp nutzt ihn.
  Ein Anruf, eine gesperrte Taste oder ein App-Wechsel bleibt ein Risiko.
- **Wiederverbinden:** Eine abgerissene WebRTC-Verbindung kann ohne Server nicht neu ausgehandelt werden.
  Alle betroffenen Geräte müssen neu scannen. Kurze Pausen (wenige Sekunden) übersteht die Verbindung
  eventuell – das misst der Gerätetest.
- Der Prototyp protokolliert Sichtbarkeitswechsel, eingefrorene Timer und stumme Verbindungen,
  damit man das Verhalten auf echten Geräten nachvollziehen kann.

## 5. Offline-Betrieb und iOS-Speicherregeln

- Service Worker (Safari ab 11.1, Chrome) cacht alle Dateien; in der Simulation lädt die Seite nach
  Abschalten des Webservers vollständig aus dem Cache.
- **iOS löscht Website-Daten inkl. Service Worker nach 7 Tagen ohne Nutzung** in Safari
  ([WebKit](https://webkit.org/?p=10218)). Als Home-Bildschirm-Web-App gilt das nicht. Folge: Wer die Seite
  länger nicht genutzt hat, braucht vor dem Spiel noch einmal Internet.
- Achtung: Home-Bildschirm-App und Safari haben **getrennte Speicher**. Der QR-Link aus der Kamera-App
  öffnet Safari – Safari muss die Seite also selbst im Cache haben.
- Android: WLAN ohne Internet → Android fragt evtl. „Trotzdem verbinden?“ und nutzt sonst mobile Daten
  für das Internet. Lokale Verbindungen gehen trotzdem über WLAN. Für einen ehrlichen Test mobile Daten ausschalten.

## 6. TV-Browser

- Samsung (Tizen) und LG (webOS) unterstützen WebRTC je nach Modelljahr und Browser-Version unterschiedlich;
  DataChannels und Service Worker sind nicht für alle Geräte zugesichert ([webOS-Forum](https://forum.webostv.developer.lge.com/t/webrtc-support-in-webos-tv/2306), [Tizen-Forum](https://developer.tizen.org/?p=9296)).
- Ohne Kamera kann der TV den Host-QR-Code nicht scannen → 120 Zeichen per Fernbedienung.
- Bewertung: **nicht zuverlässig erfüllbar**. Ergebnis hängt vom konkreten Fernseher ab.
- Kleinste Alternativen ohne neue Hardware:
  1. **Laptop als Anzeige**: Browser mit Webcam oder Tastatur – funktioniert mit dem Prototyp.
  2. **Bildschirmspiegelung** (AirPlay, Chromecast/Google Cast, Miracast) eines Laptops oder eines weiteren
     Handys, das die Anzeige-Seite öffnet. Nutzt nur das WLAN; ob ohne Internet, hängt vom TV ab.
  3. HDMI-Kabel vom Laptop (kein zusätzlicher Server, aber ein Kabel).

## 7. Was getestet wurde – und was nicht

**Getestet (Simulation in diesem Container, Desktop-Chrome 158, vier getrennte Browserprofile auf einem Rechner):**

| Prüfung | Ergebnis |
|---|---|
| Seite per Service Worker gecacht, Webserver beendet, alle Geräte laden offline neu | ✓ |
| Host-QR-Code mit jsQR lesbar, enthält Beitritts-Link (126 Zeichen) | ✓ |
| Android B / iPhone C (simuliert) treten per Link bei, Antwort-QR lesbar | ✓ |
| Verbindung steht 20–60 ms nach dem Scan | ✓ |
| Scan erst **30 s** nach Anzeige der Antwort → Verbindung steht trotzdem | ✓ |
| TV (simuliert) tritt per abgetipptem Code bei; Host liest Antwort über den **echten Kamera-Scanner-Pfad** (Videobild) | ✓ |
| Host-Angebot mit echter IPv4, Clients nur mDNS → Verbindung steht | ✓ |
| Nachrichten B→Host, Host→B, Weiterleitung an C/TV, Host→alle, TV→Host, Host→C direkt | ✓ |
| Spielleitung sendet als eigenes Team, erscheint auf dem TV | ✓ |
| Stresstest 6 × 200 Nachrichten (jede Richtung, jedes Gerät): vollständig, in Reihenfolge, 4–9 ms | ✓ |
| RTT-Messung zu allen Geräten (ca. 3 ms) | ✓ |
| Host-Ausfall wird von Clients sofort erkannt | ✓ |
| Codec-Unit-Tests (Hin-/Rückweg, mDNS, Abtipp-Code, beschädigte Codes) | 5/5 ✓ |

Insgesamt **25 von 25** Prüfungen der Simulation und **5 von 5** Unit-Tests bestanden.

**Nicht getestet (nicht möglich in dieser Umgebung):**
- Echte iPhones, Android-Handys, Fernseher, echtes WLAN, echte Kameras.
- Safari/WebKit: Die WebKit-Testversion ließ sich hier nicht herunterladen (Netzwerksperre).
- Hintergrund, Bildschirmsperre, Akkusparmodi, Router-Eigenheiten.

**Fehler während der Entwicklung (dokumentiert, behoben):**
- Playwrights Offline-Simulation (`setOffline`) blockiert in Chrome auch WebRTC → Test simuliert „kein Internet“
  stattdessen durch Abschalten des Webservers.
- Öffnet ein Browser den QR-Link im schon offenen Tab, kam das Angebot nicht an (nur `#`-Wechsel) →
  `hashchange` wird jetzt ausgewertet.

## 8. Kleinste notwendige Änderung, falls der Gerätetest scheitert

Je nach Fehlerbild:

| Problem im Gerätetest | Kleinste Änderung |
|---|---|
| Doppel-Scan pro Gerät ist zu umständlich, aber Verbindung stabil | Architektur beibehalten, Ablauf optimieren (großer QR-Code, Ton bei Erfolg, mehrere Geräte nacheinander ohne Tippen). |
| Host verliert Verbindungen bei kurzer Ablenkung | Regeln für die Spielleitung („Seite offen lassen“) + Wiederverbinden durch erneuten Scan; ggf. Home-Bildschirm-Web-App. |
| TV-Browser klappt nicht | Laptop-Browser oder Bildschirmspiegelung als Anzeige. |
| Einmaliges Laden mit Internet nicht akzeptabel **oder** iPhone-Host instabil | **Host-App nur auf dem Spielleitungs-Handy**, die einen lokalen Web- und WebSocket-Server startet. Team-Handys und TV bleiben reine Browser: Kamera-App scannt `http://192.168.x.y:port`, TV tippt eine kurze Adresse. Kein Internet, kein Doppel-Scan, keine zusätzliche Hardware. Nachteil: eine Installation auf genau einem Gerät (iOS: App Store/TestFlight, Android: APK) und Abkehr von „nur Browser“. |

Hinweis zur bestehenden Architektur: PR 1–3 setzen einen Socket.IO-Server auf einem Gerät im WLAN voraus
(ADR-015). Dieser Prototyp ändert daran nichts. Die Entscheidung fällt nach dem Gerätetest.
