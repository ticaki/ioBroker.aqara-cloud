![Logo](../../admin/aqara-cloud.png)
# ioBroker.aqara-cloud

## Aqara-Cloud-Adapter für ioBroker

**[English description](../../README.md)**

Dieser Adapter verbindet ioBroker über die Aqara Open API v3 mit der Cloud von [Aqara](https://www.aqara.com). Er

- zeigt die Geräte deines Kontos mit den Werten ihrer Ressourcen und schreibt die schreibbaren,
- startet Szenen,
- schaltet Automationen ein und aus.

Szenen und Automationen lassen sich damit nicht anlegen oder bearbeiten; das bleibt in der Aqara-App.

Der Adapter ist ein privates Projekt. Er steht in keiner Verbindung zu Aqara und ist kein offizielles Produkt von Aqara.

### Voraussetzungen

- Ein Aqara-Konto mit Geräten in der Aqara-App
- Zugang zur [Aqara-Entwicklerkonsole](https://developer.aqara.com/console)
- Internetzugang für den ioBroker-Server

### App ID, Key ID und App Key holen

Benötigt werden drei Werte. Alle stammen aus der Entwicklerkonsole.

1. In der [Aqara-Entwicklerkonsole](https://developer.aqara.com/console) anmelden und **Manage Project** öffnen. Die
   Spalte **appId** zeigt die App ID jedes Projekts.

   ![Liste der Projekte mit ihrer App ID](../img/console-projects.png)

2. Ein Projekt mit **Details** am Ende seiner Zeile öffnen. Das in der Konsole bereits vorhandene Projekt „DEMO APPLICATION“ funktioniert und ist
   freigegeben. Ein eigenes Projekt muss erst eine Prüfung durchlaufen, was mehrere Wochen dauern kann; bis dahin
   werden seine Keys abgelehnt.

   ![Ein Projekt mit den Reitern Overview und Key management](../img/console-project.png)

3. Den Reiter **Key management** öffnen und bei **Server** den Server deines Aqara-Kontos wählen, zum Beispiel Europe.
   Die Tabelle darunter zeigt die **Key Id** (beginnt mit `K.`) und den **Key**, das ist der App Key. Die Keys gelten
   nur an dem hier gewählten Server; im Adapter dieselbe Region wählen.

   ![Key management mit der Wahl des Servers](../img/console-keys.png)

### Adapter einrichten

1. Eine Instanz anlegen und sicherstellen, dass sie läuft; nur dann funktionieren die Schaltflächen der Einstellungen.
2. Server-Region wählen und App ID, Key ID, App Key und dein Aqara-Konto (E-Mail-Adresse oder Telefonnummer) eintragen.
3. **Zugangsdaten prüfen** drücken.
4. **Code anfordern** drücken. Aqara schickt einen Code an dein Konto.
5. Den Code eintragen und **Verbinden** drücken.
6. Die Einstellungen speichern.

Die Cloud meldet auch dann Erfolg, wenn es das Konto nicht gibt. Kommt kein Code an, prüfe das Konto.

| Fehler | Bedeutung |
| --- | --- |
| 106 | Die Keys gelten an diesem Server nicht: falscher Wert, falsche Region oder das Projekt ist nicht freigegeben. |
| 108 | Die Keys sind gültig, aber der Access-Token fehlt, ist falsch oder abgelaufen. Mit einem neuen Code anmelden. |

### Einstellungen

| Einstellung | Bedeutung |
| --- | --- |
| Abfrageintervall | Sekunden zwischen zwei Abfragen der Werte, 10 bis 86400. Vorgabe: 300. `0` schaltet die Abfrage aus: Der Adapter liest alles einmal beim Start und beim Drücken von `refresh` und erneuert die Anmeldung alle 29 Tage, deutlich bevor sie ablaufen würde. Das genügt, um Szenen zu starten und Buttons zu nutzen. |
| Alle Ressourcen anlegen | Auch States für Ressourcen anlegen, für die die Cloud noch keinen Wert geliefert hat. |

### States

| State | Bedeutung |
| --- | --- |
| `info.connection` | Der Adapter ist mit der Aqara-Cloud verbunden. |
| `info.tokenExpires` | Wann der aktuelle Access-Token abläuft. |
| `refresh` | Button: Geräte, Szenen und Automationen neu einlesen. |
| `devices.<did>` | Das Gerät, benannt wie in der Aqara-App. Es lässt sich umbenennen; der Adapter behält den Namen bei, und nur ein nicht umbenanntes Gerät folgt einem neuen Namen aus der App. |
| `devices.<did>.unreach` | Das Gerät ist nicht erreichbar (offline). |
| `devices.<did>.model` | Modell des Geräts. |
| `devices.<did>.firmware` | Firmware-Version des Geräts. |
| `devices.<did>.localConnected` | Die lokale Verbindung zum gekoppelten FP2 steht. |
| `devices.<did>.<Ressourcen-ID>` | Wert einer Ressource, schreibbar, wenn die Ressource das erlaubt. Punkte der Ressourcen-ID werden durch `_` ersetzt. Einstellungen eines Geräts haben eine Rolle mit `.setting`; eine Ressource, die nur etwas auslöst, ist ein Button. Diese States lassen sich umbenennen, der Adapter behält den Namen bei. |
| `scenes.<sceneId>` | Button: Szene starten. Der Name des States ist der Name der Szene. |
| `automations.<linkageId>.enabled` | Automation ein- oder ausschalten. |

### FP2: lokale Verbindung

Der Präsenzsensor Aqara FP2 hat eine lokale Schnittstelle im WLAN. Der Adapter kann sich damit koppeln. Präsenz, Zonen
und Helligkeit kommen dann direkt vom Sensor: sofort, ohne Cloud und ohne das Anfragekontingent zu belasten. Schreiben,
auch das Zurücksetzen der Präsenz, geht weiterhin über die Cloud. Mit lokaler Kopplung kannst du das Abfrageintervall
auf `0` stellen, wenn du sonst nichts regelmäßig aus der Cloud brauchst.

> [!IMPORTANT]
> **Entkopple den Sensor, bevor du die Instanz oder den Adapter löschst** (oder die Objekte der Instanz auf andere Weise
> entfernst). Der Sensor gibt seinen Token erst wieder heraus, wenn er entkoppelt oder auf Werkseinstellungen
> zurückgesetzt wurde, und der Adapter bewahrt den Token in seinen Objekten auf. Ohne Entkoppeln musst du den Sensor
> zurücksetzen und in der Aqara-App samt Zonen neu einrichten, bevor er sich wieder koppeln lässt. Das ist lästig,
> schadet dem Sensor aber nicht. Dasselbe gilt für eine Kopplung mit SmartThings.

Voraussetzungen:

- Ein FP2 (Modell `lumi.motion.agl001`). Für andere Geräte wird die Kopplung nicht angeboten.
- ioBroker und der Sensor sind im selben Netz.
- Die automatische Suche braucht mDNS (Multicast). In Docker ist das oft nicht verfügbar; dann die IP-Adresse von Hand
  eintragen.

Schritte (die Instanz muss laufen):

1. In den Einstellungen unter **FP2 lokal koppeln** den Sensor wählen oder seine IP-Adresse eintragen, zum Beispiel
   `192.168.1.50`.
2. **Koppeln** drücken und bestätigen.

Das Feld **Token** bleibt leer, außer der Sensor wurde schon einmal gekoppelt und du hast den Token aufbewahrt.

**Entkoppeln** gibt den Token sauber frei: Der Sensor gibt wieder einen neuen heraus, und die lokalen Werte kommen nicht
mehr an. Ist der Sensor nicht erreichbar, bleibt der Token gespeichert; versuche es später erneut.

Aqara dokumentiert diese Schnittstelle nicht. Ein Firmware-Update des Sensors kann sie ändern.

### Hinweise

- Die Cloud fragt der Adapter nur ab. Sie schickt ihm keine Änderungen, ein neuer Wert erscheint also spätestens mit
  der nächsten Abfrage. Ein lokal gekoppelter FP2 liefert seine Werte sofort.
- Geräte, Szenen und Automationen werden alle 30 Minuten neu eingelesen und wenn `refresh` gedrückt wird. Neue Szenen
  und der Zustand einer in der Aqara-App geschalteten Automation erscheinen dann.
- Aqara begrenzt die Zahl der Anfragen eines Kontos. Jede Abfrage kostet eine Anfrage je 20 Geräte, wähle das
  Intervall also nicht kürzer als nötig.
- Der Access-Token gilt 7 Tage und wird automatisch erneuert. Schlägt das fehl, melde dich mit einem neuen Code an.
- Szenen und schreibbare Ressourcen haben echte Auswirkungen in deinem Zuhause.
