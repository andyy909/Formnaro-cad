# Aushöhlen mit Originalvergleich

Formnaro höhlt einen geschlossenen Netzkörper innen aus. Die angegebene
Mindestwandstärke und die Auflösung werden in Weltmillimetern ausgewertet. Bis zu acht
Ablauföffnungen können die neue innere Höhlung mit der Umgebung verbinden.
**Als neues Teil übernehmen** legt ein neues Objekt an; das vollständige Original bleibt erhalten.

## Bedienung

1. Im Modus **Normal** einen sichtbaren, entsperrten, geschlossenen Netzkörper
   auswählen und **Netz-Werkzeuge → Netzkörper aushöhlen …** öffnen.
2. **Wandstärke** und **Auflösung** einstellen. Eine kleinere Rasterweite erfasst
   die Innenform feiner, benötigt jedoch mehr Rechenarbeit. Dünne Bereiche werden
   erhalten, wenn sie keinen sicher nachweisbaren inneren Hohlraum erlauben.
3. Bei Bedarf **Ablauföffnung ergänzen** verwenden. Mittelpunkt und Richtung
   beziehen sich auf einen endlichen Zylinder in Weltkoordinaten: Der Mittelpunkt
   liegt in der Mitte seiner gesamten Länge. Durchmesser und Länge einstellen.
   Ein Zylinderende muss sicher außerhalb des Originals und das andere sicher in
   der neuen Höhlung liegen. Die gesamte geprüfte Endscheibenhülle muss passen;
   ein bloßer Kontakt an einem Punkt genügt nicht. Unpassende Öffnungen werden
   abgewiesen. Die Richtung lässt sich per Achse oder drei Komponenten festlegen.
4. **Vorschau** berechnen. Bericht zu Materialvolumen, Innenhöhlung, Wandstärke,
   Stichproben und Öffnungen lesen. **Original**, **Ergebnis** und
   **Überlagerung** nutzen dieselbe Kamera. Die **Schnittansicht zum Innenraum** zeigt die tatsächlich
   erzeugten Innenflächen; ihre Achse und Weltposition beeinflussen nur die
   Darstellung. Die Zylinderanzeige hilft beim Ausrichten der Ablauföffnungen.
5. **Als neues Teil übernehmen** ergänzt genau eine neue Kopie und einen Rückgängig-Schritt.
   **Abbrechen** und Escape verwerfen den Entwurf ohne Projektänderung. Original
   und Ergebnis bleiben danach sichtbar; zum Einzelvergleich ihre Sichtbarkeit
   im Objektbaum einstellen.

Zum Export nur die neue Hülle auswählen und den Exportumfang **Auswahl** wählen.
Ein Export aller Teile enthält auch das erhaltene massive Original.

## Wandstärke, Auflösung und Grenzen

Die Quelle darf bis zu 150.000 Dreiecke und 450.000 gespeicherte Punkte enthalten.
Die neue Hülle einschließlich Innenflächen darf insgesamt 150.000 Dreiecke haben.

Die eingestellte Wandstärke ist der Mindestabstand der ganzen Innenfläche zur
ursprünglichen Außenfläche vor den Ablauföffnungen. Das Werkzeug nähert die
Innenfläche dem Sollmaß an. Wo eine Fläche die Wand unterschreitet oder sich
Innenflächen an Punkten oder Kanten berühren, wird die Höhlung lokal verkleinert.
Jeder neue Entwurf wird vollständig geprüft, auch zwischen den Eckpunkten.
Nach höchstens sechs Korrekturen muss die Mindestwand einschließlich der
Rundungsreserven für die Speicherung erreicht sein. Andernfalls bricht die
Berechnung ab. Eigenständige Hohlräume unter dem Volumen einer Rasterzelle
bleiben gefüllt. Die Vorschau nennt deren Anzahl.

Neben der geprüften Untergrenze zeigt die Vorschau den Median und das
95. Perzentil von 2.048 nach Innenfläche verteilten Abstandsstichproben.
Die Werte beschreiben die typische Wandstärke. Größere lokale Abstände sind
möglich, etwa an Ecken oder im Übergang zu massiven Stegen. Die Außenflächen
bleiben ohne Abläufe exakt erhalten. Die Ablauföffnungen entfernen absichtlich
Wandmaterial. Für ihre Flächen gilt keine durchgehende Mindestwand.
Dies ist keine Druckbarkeits- oder Festigkeitsprüfung.

Das Ausgangsnetz muss ein einzelner gesunder geschlossener positiver
Materialkörper sein. Offene, beschädigte, mehrdeutige oder ungeeignet verschachtelte
Eingaben, geschützte Teile, native CAD-Teile und Lochformen werden abgewiesen.
Eine Flächenauswahl begrenzt das Werkzeug nicht. Schutzbereiche werden niemals
stillschweigend entfernt. Das Programm repariert die Quelle bei diesem Auftrag
nicht automatisch.

Zu feine Raster, überschrittene Arbeitsbudgets, ein fehlender innerer Hohlraum,
nicht verbundene Öffnungen und numerisch unklare Ergebnisse brechen sicher ab.
Das Ergebnis muss die unabhängige geschlossene positive Körperprüfung bestehen.
Das Original und alle unbeteiligten Objekte bleiben unverändert.

Die Vorschau und ihre Schnittansicht sind flüchtig und gelangen nicht in Projekt oder
Export. Für neue Einstellungen einen neuen Entwurf berechnen; nach Übernehmen
bei Bedarf Rückgängig verwenden. Das Netzquellrezept Version 3 mit `hollow`
speichert die vollständige Originalquelle und die gebundenen Maße, Lage und
Ablauföffnungen. Historische Geometrieänderungen sind gesperrt. Projektformat 8
und Arbeitsplatzformat 4 bleiben bestehen.

Ältere Rezepte mit `signed-distance-shell-v1` verwenden bei erneuter Berechnung
weiter den bisherigen Rasterzuschlag. Neue Rezepte mit `signed-distance-shell-v2`
benötigen Formnaro 0.172.2-r4 oder neuer.
