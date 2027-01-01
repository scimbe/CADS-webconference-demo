# Sicherheit der Familienruf-Anwendung

Stand: Dezember 2026. Für alle, die den Dienst betreiben oder wissen wollen, worauf sie sich verlassen. Grundlage sind die
beiden öffentlichen Quelltext-Ablagen (Webseite mit Brücke, Android-App). Dies ist **kein Zertifikat, kein Audit und keine
Aussage zur Konformität** mit BSI- oder NSA-Vorgaben. Der Server selbst, der Tunnel und die Anmeldung (CADS-Tunnel,
Keycloak) wurden dafür nicht geprüft.

## Die Teile

Browser oder App → Tunnel-Eingang (TLS endet dort) → Agent → Caddy (Webseite, Anmeldeprüfung) → Brücke (Verzeichnis,
Klingeln, Postfach). Bild und Ton laufen möglichst direkt zwischen den Geräten, sonst über ein TURN-Relais oder den Tunnel.

## Was geschützt ist, und wie

- **Gespräche** sind zwischen den Geräten verschlüsselt. Die Verbindungsdaten werden über einen Noise_IK-Kanal ausgetauscht
  (X25519, ChaCha20-Poly1305, BLAKE2s), Bild und Ton über WebRTC (DTLS-SRTP) oder denselben Kanal.
- **Nachrichten, Bilder und Videos** im Postfach werden auf dem Gerät für die Geräte des Empfängers verschlüsselt. Die
  Brücke löscht sie nach der Zustellung, spätestens nach 30 Tagen.
- **Gruppen** haben keinen gemeinsamen Schlüssel. Jede Nachricht wird einmal hochgeladen, der Schlüssel dazu einzeln für jedes
  Gerät jedes Mitglieds versiegelt. Wer aus der Gruppe genommen wurde, bekommt keinen mehr, sobald das Gerät des Absenders
  von der Änderung weiß. Name, Symbol und Mitglieder sind von der Person unterschrieben, die die Gruppe angelegt hat; nur sie
  kann etwas ändern. Eine unehrliche Brücke könnte sich mit einem neuen Schlüssel als sie ausgeben, so wie bei jedem Kontakt;
  das ergibt die Zeile aus Punkt 2 unten.
- **Reaktionen** (Herz, Daumen hoch und so weiter) sind versiegelt und unterschrieben wie Nachrichten. Ohne gültige
  Unterschrift werden sie verworfen. Die Brücke sieht nur Zeit, Größe und wer sie wem schickt.
- **Kinder und Gruppen:** Eine Gruppe erscheint auf dem Kinder-Tablet erst, wenn ein Erwachsener sie dort hinter der PIN
  erlaubt hat. Auch dann sieht das Kind nur Nachrichten von Kontakten dieses Tablets und schreibt nur an sie. Das wird jedes
  Mal geprüft: Kommt später eine fremde Person in die Gruppe, erreicht sie das Kind nicht. Die Erlaubnis gilt nur für dieses
  Gerät und kommt auch beim Koppeln nicht mit. Endet die Anmeldung des Geräts (abgelaufen oder gesperrt), ist auch die PIN
  weg. Nach dem neuen Anmelden fragt ein Gerät im Kinder-Modus einmal nach einer neuen.
- **Neue oder fremde Geräte** eines Kontakts fallen auf: siehe Punkt 2 unten und `peer-keys.js`.
- **Zugang** hat nur, wen ein Verwalter eingeladen hat und wer sich anmeldet. Caddy entfernt jede Identität, die ein Client
  selbst behauptet. Die Brücke verlangt eine bestätigte Identität (`WEBCONFERENCE_REQUIRE_LOGIN`) und, wenn gesetzt, den
  Nachweis, dass die Anfrage von Caddy kommt (`WEBCONFERENCE_PROXY_SECRET`).
- **Handys und Tablets** bleiben mit einem Gerätepass angemeldet. Er öffnet nur Anrufe und Nachrichten, endet nach
  90 Tagen ohne Nutzung und lässt sich im Browser unter „Handys und Tablets“ sperren. Der Server kennt nur seinen Hash.
  Ohne gültigen Pass klingelt ein Gerät nicht mehr; der Anrufer erfährt, dass niemand erreichbar ist.
- **App-Updates** sind signiert; Android lehnt eine fremde Signatur ab.
- **Der Server** gibt den Diensten wenig Rechte: keine Rechte-Ausweitung, Webseite und Brücke ohne nicht benötigte
  Capabilities (beim Agent noch nicht erprobt), Speichergrenzen, die Brücke läuft nicht als root. Basis-Images und der Agent sind mit Prüfsummen festgelegt.
  Speichergrenze und `no-new-privileges` gelten beim Agent erst, wenn sein Container neu angelegt wurde; die README zeigt unter
  „The tunnel agent“, wie man nachsieht.

## Was nicht geschützt ist

1. **Wer den Webserver beherrscht, beherrscht die Anwendung.** Er liefert das Programm aus und kann es austauschen. Die
   Verschlüsselung hilft dann nicht. Das gilt auch für die App, denn sie zeigt dieselbe Webseite.
2. **Der allererste Kontakt ist Vertrauenssache.** Jedes Gerät merkt sich ab dann die Schlüssel eines Kontakts und
   unterschreibt Nachrichten und Anrufe. Ein unbekannter Schlüssel oder eine fehlende Unterschrift ergibt eine Zeile im
   Chat, wird aber nie abgewiesen; im Kinder-Modus erscheint sie nicht. Nur eine falsche Unterschrift in einer Gruppe wird
   verworfen. Wer Brücke oder Tunnel-Eingang schon vor dem ersten Kontakt beherrscht, bleibt unbemerkt. Dem neuen Gerät beim Koppeln könnte die Brücke noch ein selbst gemachtes Konto geben.
3. **Verbindungsdaten sind sichtbar.** Die Brücke weiß, wer wann mit wem spricht oder schreibt und wie groß Dateien sind.
   Im Abgleich zwischen eigenen Geräten stehen Kontakte, Dateinamen und Zeiten im Klartext.
   Bei Gruppen sieht sie, an wen eine Nachricht geht, und ein Kennzeichen je Person und Gruppe, das nichts über die Gruppe
   sagt. Name und Symbol sieht sie nicht. Wer die Gruppe verwaltet, kann sie erraten: Änderungen gehen als stille Nachricht
   an alle, ein Austritt nur an diese Person. In Gruppen steht im Abgleich vor dem Dateinamen auch, von wem die Datei ist.
4. **Kein Schutz gegen Quantencomputer.** Wer heute mitschneidet, könnte es später entschlüsseln.
5. **Ein gestohlenes, entsperrtes Gerät** ist offen. Sperren beendet den Zugang, holt aber nichts zurück, was dort liegt.
   Schlüssel, die durch Koppeln auf zwei Geräten liegen, lassen sich nicht einzeln ersetzen.
6. **Geheimnisse des Betriebs** stehen in `.env.selfservice` und in der Umgebung der Container. Wer auf dem Server root ist
   oder Docker bedienen darf, kann sie lesen. Caddy und der Agent laufen im Container als root, Caddy mit wenigen Rechten.
7. **Mitglieder einer Gruppe sehen einander**, auch die Adressen. Wer sie verlässt oder herausgenommen wird, behält, was
   schon angekommen ist. Wer für dich kein Kontakt ist, erscheint in der Gruppe mit der ganzen Adresse. Mit einer älteren
   Version der Webseite erscheinen Gruppennachrichten im Einzelchat mit dem Absender.
8. **Ausfall:** Es gibt genau einen Server. Fällt er aus, ist niemand erreichbar. **Kein Ersatz für den Notruf.**

## Einordnung: BSI IT-Grundschutz

Eigene Einschätzung anhand des Quelltexts, keine Prüfung nach IT-Grundschutz.

| Baustein | Stand | Was da ist, was fehlt |
|---|---|---|
| CON.1 Kryptokonzept | teilweise | Verfahren beschrieben (hier); keine geregelten Laufzeiten und Wechsel der Schlüssel |
| CON.3 Datensicherung | teilweise | Skripte mit Prüfung und Test; Einrichten, Auslagern und Üben liegt beim Betreiber |
| CON.8 Software-Entwicklung | teilweise | Automatische Tests der Webseite; für die App in der CI eingerichtet, dort noch nicht erprobt |
| OPS.1.1.3 Patch- und Änderungsmanagement | teilweise | Festgelegte Versionen, wöchentliche Vorschläge; eingespielt wird von Hand |
| OPS.1.1.5 Protokollierung | teilweise | Fehlerberichte ohne Inhalte, begrenzte Protokolle; keine zentrale Auswertung |
| APP.1.4 Mobile Anwendungen | teilweise | Signierte App, geprüfte Updates; keine unabhängige Prüfung |
| APP.3.1 Webanwendungen | weitgehend | Anmeldung, Content-Security-Policy, Begrenzung der Anfragen; kein Penetrationstest |
| APP.3.2 Webserver | teilweise | Wenig Angriffsfläche, HSTS, wenige Rechte; Caddy läuft als root im Container |
| SYS.1.6 Containerisierung | teilweise | Siehe oben; Dateisysteme nicht schreibgeschützt, Geheimnisse in der Umgebung |
| DER.1 Erkennung von Ereignissen | in Ansätzen | Zustandsprüfung mit Meldung; keine Erkennung von Angriffen |

## Einordnung: Kryptografie

| Zweck | Verwendet | BSI TR-02102-1 (2026-01) | CNSA 2.0 |
|---|---|---|---|
| Schlüsselaustausch | X25519; beim Koppeln P-256 | X25519 nicht aufgeführt; P-256 lang genug, aber nicht unter den genannten Kurven | nein, verlangt ML-KEM-1024 |
| Signaturen | Ed25519 | nicht aufgeführt | nein, verlangt ML-DSA-87 |
| Kanal | ChaCha20-Poly1305 | nicht aufgeführt, empfohlen ist AES | nein, verlangt AES-256 |
| Hash | BLAKE2s, SHA-256 | BLAKE2s nicht aufgeführt, SHA-256 ja | nein, verlangt SHA-384 oder SHA-512 |
| Gespeicherte Inhalte | AES-256-GCM | ja | ja |
| Schutz vor Quantencomputern | keiner | klassischer Austausch allein nur noch bis Ende 2031 | nein |

Die Verfahren gelten heute als sicher; die Lücke ist fehlende Konformität und fehlender Schutz für die Zukunft. Die
Angaben zur TR stammen aus der Durchsicht vom Dezember 2026, die zu CNSA 2.0 aus allgemeiner Kenntnis. Die von den Browsern
ausgehandelte Verschlüsselung der Medien wurde nicht gemessen.

## Betrieb

**Updates.** Nichts wird von allein eingespielt. Vorschläge für neue Images und Agent-Versionen kommen als Pull Request. Den
Ablauf samt Rückweg beschreibt die README unter „Updating a running deployment“. Vor jedem Update eine Sicherung anlegen.
Mindestens einmal im Monat einspielen, bei Sicherheitslücken in Caddy, Node oder dem Agent sofort. Auch das Betriebssystem
und Docker auf dem Server brauchen Updates.

**Sicherung.** Einmalig auf einem anderen Rechner `age-keygen -o familienruf.key` ausführen und die Datei dort sicher
aufbewahren: Ohne sie ist jede Sicherung wertlos. Die Zeile `age1…` daraus kommt auf den Server, zum Beispiel in
`/etc/familienruf-backup.pub`. Dann täglich per cron:

    15 3 * * * /pfad/zum/repo/scripts/backup.sh -k /etc/familienruf-backup.pub /mnt/sicherung

Das Skript läuft im Betrieb, prüft jedes Archiv und behält die letzten 14. Das Ziel muss auf einem anderen Gerät liegen. Eine
Sicherung enthält auch wartende verschlüsselte Nachrichten und den lesbaren Abgleich (Punkt 3), also nie unverschlüsselt aus
der Hand geben. **Nicht enthalten** und getrennt aufzubewahren, etwa im Passwort-Manager: `.env.selfservice`, die
Firebase-Datei und der Signaturschlüssel der App. Geht nur die Kennung des Agents verloren, genügt ein neues Token aus dem
Portal.

**Wiederherstellen.** Den privaten Schlüssel kurz auf den Server bringen und danach wieder löschen:

    scripts/restore.sh -k familienruf.key /mnt/sicherung/bridge-state-….tar.gz.age

Die Brücke ist dabei kurz aus. Der alte Stand bleibt im Ordner `before-restore-…` erhalten. Geräte, die nach der Sicherung
angemeldet wurden, müssen sich neu anmelden; **ein seitdem gesperrtes Gerät ist wieder zugelassen und muss erneut gesperrt
werden**. Danach gleichen alle Geräte ihre Chats einmal vollständig mit der Brücke ab. Einmal im Halbjahr üben: mit `-s <leerer Ordner>` landet die Sicherung dort statt im Betrieb.

**Überwachung.** `scripts/check-host.sh` alle fünf Minuten per cron meldet Ausfälle und das Ende eines Ausfalls. Eine
Brücke, die gar nicht mehr antwortet, startet es einmal je Störung neu. Weil es auf
demselben Server läuft, bemerkt es dessen Totalausfall nicht; dafür braucht es eine Prüfung von außen.

Mit `WEBCONFERENCE_ADMIN_NOTICES=1` meldet sich zusätzlich die Familien-App bei den Verwaltern: bei einer Störung, einer
fehlenden Sicherung, einer fast vollen Platte, wenn alles wieder läuft, und höchstens einmal in der Stunde, wenn jemand um
Zugang bittet. Übertragen wird nur ein Stichwort, verschlüsselt wie bei Anrufen, ohne Namen. **Steht die Brücke oder der ganze
Server, kann diese Meldung nicht ankommen.** `NOTIFY_CMD` oder eine Prüfung von außen bleiben also nötig.

**Verdacht auf Einbruch.** Dienst stoppen, `.env.selfservice` komplett erneuern (Betreiberschlüssel, Zugangsdaten, TURN,
Tunnel), alle Geräte sperren, Server neu aufsetzen und eine Sicherung von vor dem Einbruch einspielen.
