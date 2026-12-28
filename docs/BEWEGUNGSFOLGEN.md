# Bewegungsfolgen in Formnaro

## Direkt im CAD-Fenster

Die Wiedergabe verwendet die gespeicherten Gelenke und Kopplungen. Sie funktioniert ohne KI-Modell, Netzwerk und aktivierte KI-Schnittstelle.

- Wenn die Installation eine Bewegungsdemo mitbringt, öffnet **▶ Play** auf der Startseite das Beispiel als eigene Arbeitskopie und startet es.
- Im 3D-Fenster spielt **▶ Play** die passende Folge erneut ab. **Stopp** oder **Esc** stellt die ursprüngliche Stellung wieder her.
- Für andere Baugruppen mit beweglichen Gelenken über **＋ Bewegungsfolge** oder **…** eine lokale JSON-Datei wählen. Sie enthält `jointIds`, `frames` und optional `fps` (Standard 24). Die Oberfläche setzt die aktuelle Modellrevision selbst ein. Die Auswahl gilt im laufenden Fenster für dieselben Gelenke und zugeordneten Teile. Die Folge wird nicht in die Projektdatei geschrieben.

## Mechanik prüfen

Neben **Play** startet **Mechanik prüfen** einen lokalen, abbrechbaren Prüflauf.
Er umfasst die Grundstellung und jede Zeile der gewählten Folge. Er prüft die
gekoppelten Gelenke, die Reserve und den Biegeradius sowie mögliche Kabelkontakte
mit Bauteilen und anderen Leitungen. Eine ungültige Stellung bricht die Prüfung ab.
Sie wird nicht zum Anzeigen erzwungen.

Die Körperprüfung sucht bewegliche Paare über räumlich ausgerichtete Hüllboxen
und Teilbereiche der Anzeigedreiecke. Pro Paar bleibt die erste mögliche
Kontaktstellung anwählbar. Der Filter unterscheidet neue Kandidaten, Kandidaten
aus der Grundstellung und getrennte Netzoberflächen. Ein vollständig eingeschlossener
Körper kann trotz getrennter Oberflächen ein anderes Volumen schneiden.
Über die Fundstelle lässt sich das Paar isoliert betrachten und in dieser
Stellung nativ auf Volumenschnitt prüfen. Ein gelber Eintrag ist keine bestätigte
Kollision. Schließen stellt Ansicht und Ausgangsstellung wieder her.

Der Prüflauf ist kein Nachweis für Zwischenstellungen, Passungen innerhalb
starrer Gruppen oder dynamische Belastungen. Die Programmierschnittstelle für
Bewegungsfolgen bleibt auf die Kinematik beschränkt.

## Lokale Programmierschnittstelle

Die folgenden Hinweise gelten für externe Programme, die eine Folge über die lokale KI-Schnittstelle übergeben.

## Aufruf

Die aktuelle Revision und die Gelenk-IDs aus `scene` lesen. Im folgenden Beispiel die Revision, die beiden IDs und die Werte an das Modell anpassen. Jede Zeile enthält absolute Sollwerte in der Reihenfolge von `jointIds`. Drehwinkel werden in Grad angegeben, Verschiebungen in Millimetern.

```json
{
  "revision": "aktuelle-revision",
  "jointIds": ["Drehachse", "Schlitten"],
  "frames": [[0, 0], [5, 10], [10, 20], [5, 10], [0, 0]],
  "fps": 2
}
```

Diesen JSON-Inhalt als `folge.json` über einen der drei Zugänge senden.

- HTTP mit lokaler Authentifizierung über `POST /v1/motion`
- MCP über `offlinecad_motion`
- Python über `python scripts/offlinecad_ai.py --connection "<Verbindungsdatei>" motion folge.json`

Ohne `fps` berechnet Formnaro die Folge ohne Anzeige. Mit `fps` übergibt es jede Stellung an die 3D-Ansicht und stellt anschließend die ursprüngliche Ansicht der Bauteile wieder her. Die tatsächliche Bildrate hängt von der Rechenleistung ab. Für weiche Übergänge die Zwischenstellungen mitsenden. Eine Folge erzeugt keinen Eintrag im Rückgängig-Verlauf.

## Ausgabe und Grenzen

- `frameCount`, `played`, `elapsedMs` und `modelChanged` beschreiben den Lauf. `finalValues` enthält auch die errechneten Werte gekoppelter Gelenke.
- Optional bis zu 64 Hauptteile mit `rootIds` auswählen. Die Liste `samples` enthält für jedes ausgegebene Bild die Bildnummer `frame` ab 1 und die Weltmatrizen `transforms` in der angegebenen Reihenfolge. Jede 4×4-Matrix steht spaltenweise in einer Liste mit 16 Zahlen. Die Verschiebung steht an den Indizes 12 bis 14 in Millimetern.
- `sampleEvery` legt den Abstand der ausgegebenen Bilder fest (Standard 1). Das erste und das letzte Bild gehören immer dazu. Auch die dazwischenliegenden Stellungen werden geprüft. Die Ausgabe ist auf 16.384 Matrizen begrenzt.
- Pro Anfrage gelten maximal 2 MiB, 256 verschiedene Gelenke, 1 bis 2.000 Stellungen und insgesamt 60.000 endliche Zahlenwerte. Die Zielrate beträgt 1 bis 120 Bilder pro Sekunde bei maximal 300 Sekunden Solldauer.
- Bei ungültigen Gelenkwerten nennt der Fehler die Bildnummer. Nach einer Modelländerung die Revision und Gelenke erneut lesen. Zum Abbruch im CAD-Fenster Esc drücken oder die laufende `jobId` aus `status` an `cancel` übergeben.
- Die Prüfung erfasst die Kinematik an den angegebenen Stellungen. Kollisionen, Passungen, Lasten und der Weg zwischen zwei Stellungen erfordern eigene Prüfungen.

## Endstellung übernehmen

Die ursprüngliche Revision und `commands: [finalCommand]` aus dem Ergebnis für eine normale `preview` verwenden. Die Vorschau prüfen und bei gewünschter Übernahme mit der zugehörigen `previewId` und Revision über `apply` bestätigen. Ein Rückgängig-Schritt stellt den vorherigen Modellzustand wieder her.
