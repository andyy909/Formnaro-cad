# Bahnplanung in Formnaro

Die lokale Analyse `app/planJointPath` arbeitet auf dem bestätigten CAD-Stand.
Sie führt keine Bewegung aus. Der Assistent kann die zurückgegebenen Punkte in
`joint/move`-Befehle für eine separate Vorschau übernehmen.

## XY-Schlitten

Das Modell enthält einen XY-Schlitten und zwei über eine Außenverzahnung
gekoppelte Drehachsen um +Z. Die Drehzentren liegen jeweils in der Mitte
einer Last. Die Achsen stehen auf null, die Zahnradphase ist null. Schlitten,
Träger, Lasten und bis zu 64 feste Hindernisse sind native, anfangs
achsparallele Quader. Die Höhen der Träger müssen von der Arbeitsebene und
voneinander getrennt sein. Der Planer verlangt genügend Abstand zwischen
den Umkreisen der Lasten. Er berücksichtigt die Anschläge beider Zahnräder.

### Beispiel für eine Analyse

```json
{
  "id": "weg",
  "engine": "app",
  "kind": "planJointPath",
  "options": {
    "goal": [120, 0, 0],
    "clearance": 1,
    "maxSteps": 12,
    "stops": [[60, 12, 0]],
    "speeds": [60, 32, 180],
    "maxSeconds": 10
  }
}
```

Jeder Punkt enthält absolute Werte für X und Y in Millimetern sowie A in Grad.
Die Ausgabefolge `axes` enthält die entsprechenden Gelenk-IDs. B folgt dem
Übersetzungsverhältnis. Das Ziel ist erforderlich. Optional sind bis zu sechs
Zwischenhalte, ein Mindestabstand (Standard 1 mm), die Schrittzahl (Standard
32, höchstens 64) und ein Zeitlimit. Zum Prüfen einer vorhandenen Bahn
`points` als Liste aller Wegpunkte einschließlich des Ziels ohne Startpunkt
ergänzen. Der Zeitbedarf pro Schritt ist das Maximum der Achswege geteilt
durch die jeweiligen Geschwindigkeiten (Standard 60 mm/s, 32 mm/s und 180°/s).
Die Achsen fahren linear und gleichzeitig. Beschleunigung, Bremsweg, Lasten
und Fertigungstoleranzen sind nicht Teil des Modells.

## Prüfung und Grenzen

Die Suche verwendet freie Intervalle zwischen vergrößerten Hindernissen
und Drehstellungen mit kleiner gemeinsamer Projektionsbreite. Wo der
Schwenkraum reicht, können Drehung und Vorschub überlappen.
Diese Suche garantiert weder Vollständigkeit noch die kürzeste Fahrzeit.

Die abschließende Prüfung begrenzt die Abstandsänderung pro Zeitintervall
durch die projizierte Verschiebung und den maximalen Weg einer rotierenden
Ecke. Unklare Intervalle werden unterteilt. Nur `clear` bestätigt den
geforderten Abstand für den gesamten Weg im Modell. `lowerBound` ist die
konservative Untergrenze für die geprüften Last-Hindernis-Paare. Bei
`collision` oder `clearanceViolation` benennen `step`, `at`, `load` und
`wall` den Abschnitt ab 1, den relativen Zeitpunkt von 0 bis 1 und die
beteiligten Körper. `unresolved` und `noPathFound` erlauben keine Aussage
zur Unmöglichkeit. `jointLimit`, `missingTarget`, `stepLimit` und
`timeLimit` kennzeichnen nicht eingehaltene Vorgaben.

## Robotersteuerung → Bahn

Bei einem passenden Projekt unten die Robotersteuerung öffnen und **Bahn**
wählen. Die Rechnung läuft lokal, auch ohne Zugang zu einem KI-Modell.
X und Y in Millimetern sowie A in Grad sind absolute Gelenkwerte ab Null.
Die zweite Drehachse folgt über die Verzahnung.

1. Ziel, positiven Mindestabstand und bei Bedarf bis zu sechs Zwischenziele
   eingeben. Die Zwischenziele werden in der angegebenen Reihenfolge angefahren.
2. **Nur prüfen** verbindet die Punkte direkt. **Bahn berechnen** sucht
   zusätzliche Wegpunkte. Die Prüfung umfasst die Abschnitte zwischen den
   Stellungen. Jede Eingabeänderung verwirft das vorige Ergebnis.
3. **Als neuen Entwurf öffnen** erzeugt ein eigenes Bewegungsprogramm.
   Mit **Start** die Bewegung ansehen, mit **Übernehmen** ins Projekt
   einfügen. Vorhandene Programme bleiben erhalten. Projekt separat speichern.

Alle Achsen nutzen je PTP-Schritt denselben Bewegungsfortschritt. Die
ideale Fahrzeit setzt konstante Achsgeschwindigkeiten voraus. Die angezeigte
Programmdauer enthält Anfahren, Abbremsen und das Zeitraster des Pults.
Es gelten die Längen- und Bildgrenzen des Bewegungsprogramms. Eine
nachträgliche Änderung an Zielen, Werkstücken oder Hindernissen erfordert
eine neue Prüfung. Die Tischprüfung läuft separat. Dies ist eine Prüfung
im CAD-Modell ohne Freigabe für eine reale Maschine.

## Räumliche Gelenkbahnen

**Robotersteuerung → Bahn → Raumbahn · 3D** startet am gespeicherten
Gelenkstand. Beim ATLAS R6 sind A1 bis A6 vorgewählt. A7 kann als weitere
Antriebsachse eingetragen werden. Die Ziele sind absolute Drehwinkel in
Grad und lineare Wege in Millimetern. Pro Zahnrad- oder Schraubgruppe
nur einen Antrieb angeben. Die anderen folgen ihrer Kopplung.

**+ Teil** nimmt einen während der Fahrt unbewegten Körper als Hindernis
auf. **+ Sperrraum** definiert einen weltachsparallelen Quader mit Mitte und
Größe in mm. Eigenpaare vergleichen zwei bewegte Achsgruppen. Im Pult
gelten ausschließlich die gewählten Teile, Zonen und Eigenpaare. Eine
Zone gehört zur Berechnung und wird im Bewegungsprogramm nicht gespeichert.
Das Programm speichert die Gelenkziele. Bei Änderungen neu prüfen.

Die KI aktiviert diesen Modus mit `axes` in `app/planJointPath`.
Beispiel für das mitgelieferte ATLAS-R6-Modell aus der Nullstellung

```json
{
  "id":"arm", "engine":"app", "kind":"planJointPath",
  "options":{
    "axes":["A1","A2","A3","A4","A5","A6"],
    "goal":[65,21,-24,24,7,45], "clearance":5,
    "obstacles":[], "zones":[{"center":[460,415,1050],"size":[85,90,320]}],
    "selfPairs":[["A1","A6"],["A2","A6"],["A1","A5"]]
  }
}
```

Ohne `obstacles` prüft die API alle ruhenden Körper, mit `[]` nur die
expliziten Zonen und Eigenpaare. Bis zu zwölf unabhängige Achsen,
64 Hindernisse einschließlich Zonen und 64 Eigenpaare sind möglich.
`points` prüft einen vorgegebenen Weg. Ohne Punkte versucht der Planer
die direkte Verbindung, Ausweichpunkte und eine begrenzte Suche von
beiden Enden aus. Die Standardgeschwindigkeiten sind 45 °/s und 120 mm/s.

Die Prüfung fasst starr zusammen bewegte Körper in Hüllquadern der
Ausgangslage zusammen. Sie berechnet an jedem Intervallmittelpunkt einen
Trennabstand und begrenzt die mögliche Annäherung anhand aller wirksamen
Dreh- und Schubachsen. Unklare Intervalle werden unterteilt. Nur `clear`
bestätigt den Abstand im gewählten Umfang. `envelopeBlocked` kann auch
einen tatsächlich freien Weg ablehnen. `unresolved` und `noPathFound`
sind kein Nachweis der Unmöglichkeit. Keine Prüfung ungewählter Paare,
flexibler Leitungen, Kräfte oder nichtlinearer Antriebe.

## KI-Labor

**Roboterarm 3D · R6** (v26) verwendet ein vereinfachtes Sechsachsmodell
mit den Achslagen, Grenzwinkeln und gerundeten Hüllen des R6-Beispiels.
Zwei neue Aufgaben prüfen eine Sperre und einen Engpass mit Überbau.
Je Versuch gibt es höchstens zwei Modellaufrufe und eine optionale
Bahnabfrage. Ziele und Prüfumfang sind fest. Nur die eingereichten
Gelenkbefehle zählen. Überprüft werden der Weg, die Endlage der sechs
Körper im CAD-Modell und die Wiederherstellung des Ursprungszustands.


In **Modellvergleich Bewegung** und **Bewegungsfinale** bietet der Prüfplan
v25 zwei Einstellungen. **Nur eigene Wegpunkte** erlaubt der KI, einen
vollständigen Weg lokal prüfen zu lassen. Eine Anfrage ohne eigene Punkte
wird vor der Berechnung abgewiesen, auch in Sammelabfragen. **Mit Bahnplaner**
erlaubt zusätzlich automatische Routensuche. In beiden Einstellungen kann
die KI unmittelbar Gelenkbefehle einreichen.

Für den Vergleich dieselbe Variante, Auftragsart, Denkstufe und Versuchszahl
wählen. Das Labor bewertet nur die tatsächlich eingereichten Befehle. Es
zeichnet den Modus im Prüfplan, Werkzeuganfragen in der Anfragehistorie
und erhaltene Bahnberichte bei regulärem Abschluss in `input.pathReports`
auf. Die Auswertung trennt die Modi und die älteren Prüfpläne v23 (ohne
Bahnwerkzeug) und v24 (mit optionaler Planung). Das Werkzeug bekommt
weder eine Aufgabenkennung noch eine Referenzfahrt.

## Werkzeugposition und Werkstücktransport

**Robotersteuerung → Bahn → Raumbahn · 3D** enthält zwei zusätzliche Bereiche.

- **Werkzeugposition** bestimmt die Gelenkziele zur gewünschten Position und
  Orientierung. Werkzeugpunkt im gespeicherten Stand und Ziel sind Weltkoordinaten
  in mm. Drehung ab diesem Stand in Grad, Euler-Reihenfolge XYZ. Die letzte
  Antriebsachse trägt das Werkzeug. Die eingegebenen Gelenkziele dienen als
  Startwerte für den iterativen Löser. Nach der Berechnung die Bahn prüfen.
- **ATLAS R6 · Werkstücktransport** prüft virtuelle Transporte am R6 in
  Nullstellung. Messöffnung oder blockierte Zelle auswählen und je Transport
  `Teil>Ziel@Griff` eingeben, durch Leerzeichen getrennt. Ausklappbare Schritte
  zeigen Greifen, Ablegen, Rückkehr und die Achsstellungen. Die Gesamtzeit
  enthält zusätzlich je 0,5 s für Greifen und Lösen. Die Simulation verändert
  das Projekt nicht und speichert keine Maschinenbefehle.

### Lokale Abfrage

`app/planJointPath` verarbeitet weiter die bisherigen XY- und Gelenkziele.
Für die inverse Kinematik sind beispielsweise folgende Optionen möglich.

```json
{
  "axes":["A1","A2","A3","A4","A5","A6"], "obstacles":[],
  "toolTarget":{"axis":"A6","home":[875,100,1060],"position":[-100,875,1060],
                "rotation":[0,0,90],"seed":[85,0,0,0,0,0]}
}
```

`pose` liefert die Stellung `q` ohne Bahnprüfung. `unresolved` ist kein
Unmöglichkeitsnachweis. Die Werkzeugpunkte der Prüfstationen sind synthetisch.

Für die Transportprüfung sind mindestens Achsen, Zelle und Transporte nötig.

```json
{
  "axes":["A1","A2","A3","A4","A5","A6"],"obstacles":[],
  "selfPairs":[["A1","A6"],["A2","A6"],["A1","A5"]],
  "clearance":5,"maxSeconds":25,
  "cell":{
    "axis":"A6","dwell":0.5,
    "grips":{"K":{"center":[875,100,1060],"rotation":[0,0,0]}},
    "stations":{"Quelle":{"poses":{"K":[25,0,0,0,0,0]}},
                "Ziel":{"poses":{"K":[70,0,0,0,0,0]}}},
    "parts":{"W":{"from":"Quelle","to":"Ziel","size":[96,150,60]}}
  },
  "transfers":["W>Ziel@K"]
}
```

Jeder Griff beschreibt Mitte und XYZ-Orientierung der Last im gespeicherten
Stand. Alle Griffe einer Station müssen dieselbe Werkstücklage ergeben.
`parts[id].grips` kann die Wahl einschränken. `stations[id].blockedBy` nennt
sperrende Plätze, `cell.via["Quelle>Ziel"][Griff]` verbindliche Zwischenhalte.
Die Werkstückhülle folgt zwischen Greifen und Lösen starr der Werkzeugachse.
Sie wird gegen alle mitgeführten Achsgruppen außer dem tragenden Werkzeug,
feste Prüfhindernisse und ruhende Werkstücke geprüft. Ruhende Werkstücke
bleiben Hindernisse. Greifkräfte, Fingerbewegungen, Werkstückverformung und
Anfahrdynamik sind ausgenommen. Der Prüfwert ist die ideale synchrone Fahrzeit.
Der Bericht enthält die Endbelegung, Zeit und Teilbahnen in `legs`.

## KI-Labor v27 · R6-Arbeitszelle

Der Vergleich enthält Stufe 4 (Greiffalle) und 7 (blockierte Zelle).
Beide stehen auch als Einzelprüfung bereit. Unter **R6 · Stufen 1–2**
sind Schwenk und Engpass gemeinsam oder einzeln mit und ohne automatische
Planung wählbar. **R6 · Stufen 3–10** enthält die Arbeitsabläufe mit Planer.
Eine einzelne Stufe benötigt bei einem Versuch höchstens zwei Aufrufe.
Gespeicherte Auswertungen trennen Prüfplan, Auswahl und Variante.
Einzelaufgaben für 3 (Transport), 5 (Sortieren), 6 (Umgreifen) und
8 (Unmöglichkeitsnachweis) sind separat wählbar. Stufen 1 und 2 bleiben
in v26. Eine optionale Werkzeugmessung prüft die gewählte Transportfolge.
Die endgültige Antwort wird separat berechnet. Die Referenzsuche enumeriert
lokal die möglichen Belegungen und Griffe bis zur Transportgrenze.
Eine unklare geometrische Prüfung bleibt offen.

Die Transportwertung verteilt 35 Punkte auf Zielbelegung, 25 auf eine
vollständig geprüfte Rückfahrt einschließlich aller vorherigen Fahrten,
20 auf Strategie, 10 auf Zeit und 10 auf Werkzeugnutzung und Korrektur.
Eine verfehlte Pflichtbedingung verhindert das Bestehen unabhängig vom
Punktestand. Stufe 8 verlangt den überprüfbaren Widerspruch der Griffmengen.

Pro Profilrunde sind zwei unterschiedliche Modelle, dieselbe Variante und
Denkstufe und höchstens acht reservierte Aufrufe zulässig. Keine Wiederholung.
Vor jedem Versand wird anhand der Modellpreise der voraussichtliche Verbrauch
geprüft, danach der gemeldete API-Gegenwert verrechnet. 0,25 € sind ein
Richtwert. Die letzte Antwort kann den Wert überschreiten. Bei fehlenden
Verbrauchsdaten bleibt die Runde gesperrt. **Neue Runde** setzt das lokale
Budget bewusst zurück, ohne alte Ergebnisse zu entfernen.

## KI-Labor v28 · R6-Expertenvergleich

Unter **R6 · Arbeitszelle** sind die Stufen 9 und 10 gemeinsam oder einzeln
verfügbar. Der frühere Vergleich 4 und 7 bleibt v27. Beide Prüfpläne teilen
die Rundenbegrenzung. Ein Wechsel der Aufgabe beginnt keine neue Runde.

- Stufe 9 verlangt neun Transporte mit drei Teilen durch zwei gemeinsame
  Stationen und Rückkehr in höchstens 76 Sekunden.
- Stufe 10 koppelt zwei Platzwechsel mit vier Teilen und drei Stationen.
  Alle zwölf Transporte einschließlich Rückkehr haben zusammen 106 Sekunden.
- Variante 2 spiegelt Grundwinkel und Griffzuordnungen. Die Drehung von
  und zur Nullstellung verändert die Leerfahrzeiten.

Die Modellantwort nennt nur die Transporte. Die lokale Prüfung bestimmt
automatisch Leerfahrten und Hübe. Die Reihenfolge jedes Teils steht in
`parts[id].work`. Jeder Eintrag gibt Platz `station`, früheste und späteste
Entnahme `min` und `max` in Sekunden sowie Griffwechsel `turn` an. Bei 90
ist eine Vierteldrehung der Handachse in einer der beiden Richtungen nötig.
0 lässt den Griff frei. Zwischenablagen außerhalb der Folge sind gesperrt.
Die Zeit beginnt mit dem Ende der Ablage und endet vor dem nächsten Greifen.
Während einer Bearbeitung kann der Arm andere Aufträge erledigen. Bei früher
Ankunft wartet er vor dem Griff. Die Wartezeit steht separat in `legs[].wait`.

Bei `cell.exactRoute` werden die vorgegebenen Hübe und Schwenks samt aller
Zwischenstellungen geprüft. Die Zelle lässt keine automatischen Umwege zu.
Die Leerfahrt dauert max(|ΔA1|, |ΔA6|) / 45 Sekunden. Ein Transport dauert
2,6 + |ΔA1| / 45 Sekunden, inklusive zwei Hüben um je 36° und Greifen und
Lösen. Zeitgrenzen gelten einschließlich der Grenze. Die getrennte lokale
Referenzsuche prüft diskrete Abläufe und Zeiten. Erst die kontinuierliche
Hüllprüfung bestätigt eine Referenzfahrt. Die Zählung der zeitlich möglichen
Abläufe allein sagt nichts über die Erfolgsquote eines Modells aus.

Zum manuellen Nachrechnen in **Raumbahn · 3D → ATLAS R6 · Werkstücktransport**
Stufe 9 oder 10 wählen. Dort gilt jeweils Variante 1 in Nullstellung.
