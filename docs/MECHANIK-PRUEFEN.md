# Baugruppen prüfen

**Entwicklungsstand.** Diese Werkzeuge sind noch nicht Teil der [regulären Windows-Ausgabe](AKTUELLER-STAND.md).

Unter **CAD-Werkzeuge → Gelenke und Bewegung** den Abschnitt **Maschinenbau und Prüfung** öffnen.

1. Zum Bauen eine der [zehn Baugruppen](MECHANISCHE-BAUTEILE.md) wählen, Maße, Ausrichtung und Position eingeben. **Vorschau berechnen** zeigt ein Bild der neuen Teile. **Einfügen** übernimmt die Baugruppe in einem Schritt.
2. Für die Inspektionskamera vor dem Öffnen die gewünschten Hauptteile markieren. Ohne Auswahl nutzt die Kamera die beiden Teile aus der Kollisionsprüfung. **Teile anzeigen** erstellt eine Momentaufnahme. Nach einer Bewegung erneut aufnehmen.
3. Unter **Passung und Antrieb** zwei Teile wählen. **Antrieb verfolgen** beginnt am ersten Teil. **Passung prüfen** erkennt geeignete Wellen und Bohrungen sowie Gewindepaare aus den CAD-Quellen. **Abstand messen** prüft die aktuelle Reglerstellung.
4. Zum Prüfen eines Fahrwegs das Paar auswählen und die Gelenkregler verstellen. **Gesamte Strecke** prüft den Weg vom gespeicherten Stand zur eingestellten Stellung. **Einzelne Stellungen** prüft nur die Stützstellen. Bei acht Intervallen sind es einschließlich der Endpunkte neun Stellungen. Die Prüfung speichert keine Bewegung.
5. Unter **Leitung verlegen** zwei Anschlussteile wählen. Außendurchmesser, Biegeradius der Mittellinie und Abstand zu Hindernissen festlegen. **Verlauf berechnen** arbeitet auch bei verstellten Reglern. Für **CAD-Vorschau** erst die gewünschte Stellung übernehmen oder zurücksetzen. Anschlusspunkte im Bild prüfen und die Leitung mit **Einfügen** als einen bearbeitbaren Körper übernehmen.
6. Unter **Mitlaufende Leitung** die beiden Anschlussteile wählen. Reserve, Durchmesser, Mindestradius und Abstand einstellen. Die Anschlusspunkte bei Bedarf als Weltkoordinaten festlegen. **Leitung anzeigen** erzeugt die Vorschau, **Leitung übernehmen** speichert sie. Für eine gespeicherte Leitung einen oder mehrere Regler bewegen und **Bis zur Reglerstellung prüfen** wählen.
7. Unter **Statische Belastung** das Bauteil auswählen und die Beispielwerte für freie Länge, Lagerung, Last und Material ersetzen. Bei einer Gewindespindel bedeutet positive Kraft Druck und negative Kraft Zug. Bei einer Welle wirkt die Querkraft in der Mitte oder am freien Ende.
8. Unter **Fertigungstoleranzen** für Welle und Bohrung jeweils unteres und oberes Abmaß mit Vorzeichen eingeben. Versatz, Winkel und gegebenenfalls Gewindeabweichungen als Beträge eintragen. Das geforderte Spiel ist radial.

## Ergebnisse richtig lesen

**Passung.** Achsversatz, Winkelfehler und Radialspiel beziehen sich auf die gewählten
Nennmaße. Die Gewindeprüfung berücksichtigt auch die Richtung, die Steigung,
die Lage der Gewindegänge zueinander und den Eingriff ohne Fasen. **Zusätzlich
Körper messen** prüft die tatsächlichen CAD-Körper auf Kontakt und Überschneidung.
Bei mehrdeutigen Quellen bleibt die Passung ungeklärt. Fertigungstoleranzen,
Verformung und Tragfähigkeit sind gesondert zu beurteilen.

**Fahrweg.** Die Streckenprüfung vergleicht native Abstände mit einer oberen Grenze
der möglichen Bewegung. Abschnitte mit zu wenig Abstand werden weiter unterteilt.
Ein Treffer bezeichnet eine gemessene Verletzung. Der erste offene Abschnitt kann
früher liegen. Ungeklärte Intervalle, ein erschöpftes Prüfbudget oder eine
nichtlineare Antriebskopplung erlauben keine Freigabe. Die Aussage gilt nur für die
gewählten Teile. Die Schraffur im Schnittbild dient der Ansicht.

**Starre Leitung.** Die Suche verwendet achsparallele Hüllboxen einschließlich ausgeblendeter
Materialteile. Bei engen Durchgängen kann sie deshalb keinen Weg finden, obwohl die
reale Form Platz ließe. Automatisch gewählte Flächenpunkte können neben einem
realen Anschluss liegen. Eine übernommene Leitung behält ihre Form, auch wenn
sich danach eine Achse bewegt.

**Mitlaufende Leitung.** Die Endpunkte sind fest mit den beiden Hauptteilen verbunden.
Die Mittellinie ist ein Kreisbogen konstanter Länge. Reserve ist die Länge abzüglich
des geraden Anschlussabstands. Bei negativer Reserve zeigt die rote Gerade die
fehlende Reichweite an. Mögliche Hüllboxkontakte und zu enge Bogenradien werden
ebenfalls rot markiert. Die Wegprüfung umfasst 21 Stellungen einschließlich der
beiden Endlagen. Zwischenstellungen, andere mitlaufende Leitungen, Steckeraustritte,
Torsion und Schlauchkräfte bleiben ungeprüft. Die Anzeige erzeugt keinen exportierbaren
Volumenkörper.

**Belastung.** Formnaro entnimmt den Querschnitt und bei Gewinden den Vorschub
den Quellen. Für die Spindel gelten das [Antriebsmoment unter Last](https://tech.thk.com/en/products/pdf/en_b15_006.pdf#page=2),
die [axiale Verformung](https://web.mit.edu/16.unified/www/FALL/materials/Lectures/M1.5-Unified08.pdf#page=9)
und bei Druck die ideale [Euler-Knicklast](https://gab.wallawalla.edu/~louie.yaw/Documents/PinnedFixedColumn.pdf#page=6).
Das Wellenmodell berechnet die [Balkendurchbiegung](https://www.ce.memphis.edu/4122/notes/pdfs/beam_deflections_and_slopes.pdf#page=1).
Das Verhältnis von eingegebener Streckgrenze zu Vergleichsspannung beschreibt
den rechnerischen Abstand zum Fließbeginn. Das lineare Modell erfasst weder
Kerben und Ermüdung noch dynamische Lasten und erteilt keine Festigkeitsfreigabe.

**Grenzmaße.** Die [Passungsart](https://mitcalc.com/doc/tolerances/help/en/tolerances.htm)
folgt den Durchmessergrenzen. Die radiale Grenzrechnung berücksichtigt zusätzlich
den Versatz sowie die Neigung ab Eingriffsbeginn. Bei Gewinden verschieben die
Durchmesserabmaße die Profile radial um jeweils das halbe Abmaß. Phasenfehler
am Anfang und Steigungsdifferenz je Teilung wirken axial. Die Reserve bezieht
sich auf die gewählten Grenzen. Ein negativer Wert zeigt eine mögliche Verletzung.
Formnaro wählt keine Normtoleranz und prüft hier nur die angefragte Stellung.

## Lokale KI-Schnittstelle

Die aktuelle Revision, Hauptteil- und Gelenk-IDs aus der Szene einsetzen.
Alle Längen werden in Millimetern, Winkel in Grad angegeben. Ein Beispiel für
`offlinecad_simulate_motion` mit einem Werkzeug und dem zu prüfenden Gegenstück folgt.

```json
{
  "revision": "<Revision>",
  "options": {
    "axes": [{"jointId":"<Schubachse>", "from":0, "to":10}],
    "pairs": [{"leftId":"<Werkzeug>", "rightId":"<Gegenstück>"}],
    "continuous": true,
    "steps": 4,
    "maxTests": 128,
    "minimumDistance": 0.1
  }
}
```

Mehrere Einträge in `axes` bewegen die Achsen gleichzeitig. Gekoppelte Achsen
über eine Seite ansteuern. Bei `continuous: true` explizite `pairs` angeben.
`status` ist `clear`, `violation` oder `inconclusive`. Die erste gemessene
Verletzung steht unter `firstViolation`. `firstInterval` nennt den frühesten
nicht freigegebenen Bereich auf der normierten Strecke von 0 bis 1.
Bei diskreten Fahrten ohne `continuous` enthalten `lastClear` und `firstViolation`
die Stellungen und nullbasierte Indizes. Bei `complete: false` den Grund unter
`reason` beachten. Die diskrete Option `engagement` prüft nur die axiale
Überdeckung der Hüllkörper.

Für eine Leitung berechnet `offlinecad_route_cable` den Weg aus `options`.
Zum Einfügen einen separaten Vorschaubefehl in der bestätigten Stellung senden.
Ein Beispiel für zwei freie Weltpunkte ist

```json
{"op":"routeCable","as":"supply","start":[0,0,20],"end":[120,80,20],"diameter":6,"bendRadius":12,"clearance":2}
```

Statt der Weltpunkte sind `leftId` und `rightId` für automatische Anschlüsse möglich.
Bei der Analyse können `values` eine andere Gelenkstellung vorgeben.

| MCP-Werkzeug mit Präfix `offlinecad_` | Zweck |
|---|---|
| `inspect_part`, `inspect_section` | `inspection.ids` grenzt die Anzeige ein. `section` im Objekt `inspection` enthält `point` und `normal`. `labels` blendet Nummern ein. Mit `previewId` die Vorschau betrachten. |
| `check_fit` | `leftId` und `rightId` prüfen. Optional `maxOffset`, `angleTolerance` in Grad, `minOverlap`, `minimumDistance` und `maxClearance` für das Radialspiel, `exact: true` für die Körpermessung. `passed: null` bleibt ungeklärt. |
| `follow_cable` | Mit `{}` gespeicherte Leitungen auflisten. Mit `id` und optionalen `values` prüfen. `steps` von 1 bis 60 tastet den Weg zu den Zielwerten ab. Entwurf über `leftId`, `rightId`, optional `start`, `end`, `direction`, `diameter`, `bendRadius`, `clearance`, `reserve` oder `length`. |
| `check_load` | `targetId`, `spanMm`, `support`, `youngModulusMPa`, optional `yieldStrengthMPa`. Für `loadCase: "screw"` zusätzlich `axialForceN`, `efficiency`. Für `"shaft"` die Größen `transverseForceN` und/oder `torqueNm`. Lagerung `pinned-pinned` oder `fixed-free`, bei Spindeln auch `fixed-pinned` und `fixed-fixed`. |
| `check_tolerances` | `leftId`, `rightId`, `shaftLower`, `shaftUpper`, `boreLower`, `boreUpper`, optional `offsetDeviation`, `angleDeviation`, `phaseDeviation`, `pitchDeviation`, `minimumDistance`, `maxClearance`, `values`. `exact` misst nur die Nennkörper. |
| `trace_drive` | Gelenkpfad, direkte Übersetzungen und wirksame Grenzen für `targetId` oder `jointId`. |
| `measure_clearance` | Abstand oder Überschneidung für `leftId`, `rightId` und optional `values`. |
| `find_contacts`, `find_interferences` | Kontakte bis `threshold` bzw. Überschneidungen ermitteln. `pairs` benennt konkrete Paare, `ids` schränkt die Suche auf Paare mit mindestens einem dieser Teile ein. |
| `find_unconnected`, `inspect_assembly` | Gelenklose Teile finden. Mit `physical: true` auch auf fehlenden Materialkontakt prüfen. Kontakt allein belegt keine Befestigung. Die Baugruppenprüfung ermittelt zusätzlich Überschneidungen und Antriebe. |
| `performance_estimate` | Gespeicherte Geometriedaten, Wiederholungen und freie Gelenkplätze abschätzen. Die tatsächliche Laufzeit und der Speicherbedarf hängen zusätzlich vom CAD-Kern und der Anzeige ab. |
| `preview_patch` | Mit `patchPreviewId`, unveränderter `revision` und neuen `commands` eine fertige Geometrievorschau fortsetzen. Aliasse und Prüfungen bleiben erhalten. Nur die gewünschte letzte Vorschau übernehmen. |

Eine Leitung als einzigen Befehl mit `op: "followCable"` und `action: "add"` samt
Entwurfsparametern in der bestätigten Stellung zur Vorschau senden. Zum Entfernen
`action: "remove"` und `id` verwenden. Die Vorschau vor der Übernahme prüfen.

Für den HTTP-Client entsprechen die Mechanikprüfungen je einer Abfrage in
`analysis.queries` mit `engine: "app"`, eigener `id`, dem Werkzeugnamen ohne
Präfix als `kind` und den Parametern in `options`. Kamera und Nachtrag laufen
über `screenshot` und `preview`.
