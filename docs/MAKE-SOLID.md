# Make Solid mit Originalvergleich

Make Solid erzeugt ein neues geschlossenes Netz. Das vollständige Original
bleibt als eigenes Objekt erhalten. In der Vorschau steht, ob die Oberfläche
direkt übernommen, eine Öffnung geschlossen oder ein Raster verwendet wurde.

## Bedienung

1. Im Modus **Normal** ein sichtbares, entsperrtes Netzteil auswählen.
2. **Netz-Werkzeuge → Make Solid …** öffnen.
3. Für maßhaltige Teile **Schließradius** und **Versatz** bei **0 mm** belassen.
   **Immer im Raster neu aufbauen** nur aktivieren, wenn die Oberfläche auch
   bei einem intakten Netz neu erzeugt werden soll. Ein positiver Schließradius
   oder ein Versatz erzwingt ebenfalls den Rasteraufbau. Positiver Versatz
   vergrößert das Ergebnis, negativer Versatz verkleinert es.
4. **Vorschau** berechnen. **Original**, **Ergebnis** und **Überlagerung** aus
   derselben Kameralage vergleichen. Blau zeigt das Original, Orange die neue
   Oberfläche; violette Linien markieren vorhandene offene Originalkanten.
5. Verfahrenshinweis, Dreiecke, Außenmaße und Ergebnisvolumen prüfen.
   Im Rastermodus die beidseitigen Abweichungsstichproben vergleichen.
   Kleinere Zellen benötigen mehr Rechenarbeit.
6. **Übernehmen** fügt genau ein neues Objekt und einen Rückgängig-Schritt hinzu.
   Original und Annäherung sind danach beide sichtbar. Für die getrennte Ansicht
   eines Objekts die Sichtbarkeit im Objektbaum verwenden. **Abbrechen** oder
   Escape verwirft die Vorschau ohne Modelländerung.

Zum Export der Annäherung nur das neue Objekt auswählen und **Auswahl** als
Exportumfang wählen. Ein Export aller Teile enthält auch das erhaltene Original.

## Schutz und Annäherung

Teile mit Schutzbereichen werden ausdrücklich abgewiesen. Make Solid kann
Schutzflächen nicht exakt in eine neue Rasteroberfläche übernehmen. Es entfernt
keinen Schutz stillschweigend und ändert keine geschützte Quelle. Das Werkzeug
verarbeitet ein ganzes Teil; eine Flächenauswahl begrenzt seinen Umfang nicht.
Gesperrte, ausgeblendete, native CAD- oder als Loch markierte Teile sind ungeeignet.

Die Automatik prüft eine einzelne geschlossene Schale auf Topologie,
Selbstschnitte und Materialrichtung. Bei positivem Ergebnis bleiben die
Dreiecksflächen exakt erhalten. Identische Koordinaten können sich danach
einen Punktindex teilen. Bei einem einzigen einfachen ebenen Rand mit bis zu
32 Kanten versucht die Automatik, ausschließlich die fehlende Fläche zu ergänzen.
Auch dafür muss der gesamte Körper die Prüfung bestehen. Die neue Fläche
am markierten Rand auf beabsichtigte Öffnungen prüfen.

In allen anderen Fällen wird die Oberfläche in einem Raster in Weltmaßen erfasst.
Dreiecke sperren die geschnittenen Rasterzellen. Ein begrenzter Schließschritt und eine Außenfüllung
bestimmen anschließend Material. Wo Innen- und Außenseite erkennbar sind,
wird die Grenzfläche anhand der Abstände zu den Originaldreiecken innerhalb
der Zellen bestimmt. Bei Punkt- oder Kantenkontakten kann das Werkzeug
dasselbe Feld mit versetzten Abtastpunkten erneut auswerten.
Bereits die Rasterauflösung kann kleine Öffnungen schließen, auch bei
Schließradius null. Große Lücken oder offene Blätter können eine dünne geschlossene
Hülle ergeben. Das Verfahren rekonstruiert keine unbekannte ursprüngliche Form.
Es ist kein Aushöhlen und garantiert keine Wandstärken oder Detailerhaltung.

Einzelne Öffnungsprüfpunkte zeigen Material, Luft oder einen unklaren Befund an
geeigneten ebenen offenen Randringen. Ein solcher Punkt beweist niemals, dass
die gesamte Öffnung geschlossen oder erhalten ist. Geschlossene Netze mit echten
Durchgangsbohrungen besitzen dort oft keinen offenen Netzrand. Auch diese
Bohrungen müssen deshalb im Formvergleich geprüft werden.

Die angezeigte Oberflächenabweichung ist eine begrenzte beidseitige Stichprobe,
kein garantierter globaler Maximalfehler. Ein beschädigtes Original hat häufig
kein zuverlässig nachweisbares Volumen; dann bleibt dessen Volumenänderung
ausdrücklich unbekannt. Die neue Annäherung muss die geschlossene positive
Körperprüfung unabhängig bestehen. Dies ist kein allgemeiner Druckbarkeits-,
Kollisions- oder Festigkeitsnachweis.

## Grenzen, Speicherung und Ausgabe

Bis 150.000 Eingangsdreiecke, 450.000 Punkte und 500.000 Rasterpunkte, höchstens
160 Punkte pro Rasterachse. Schließradius und Betrag des Versatzes dürfen jeweils
höchstens drei Rasterweiten betragen. Weitere feste Arbeitsbudgets begrenzen
Erfassung, Füllung und Oberflächenerzeugung. Das Ergebnis darf höchstens 150.000
Dreiecke enthalten. Zu feine, numerisch unklare oder nicht sicher prüfbare Fälle
brechen ab und erhalten das Projekt unverändert.

Die neue Kopie übernimmt Lage, Darstellung und Organisation. Ihre Herkunft
verweist auf das unveränderte Original, das zusätzlich vollständig im Rezept
gespeichert wird. Projektformat 8 und Netzquellformat 3 bleiben erhalten.
Alte Rezepte mit `voxel-wrap-v1` verwenden weiter die bisherige Rechnung.
Neue Rezepte mit `precision-wrap-v2` (Automatik) oder `voxel-wrap-v2`
(Raster erzwungen) benötigen Formnaro 0.172.2-r3 oder neuer.
Historische Geometrieänderungen am archivierten Original sind gesperrt.
Für andere Parameter Rückgängig verwenden und neu berechnen.
