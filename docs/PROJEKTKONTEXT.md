# Technischer Projektkontext

## Geltungsbereich

Dieser Kontext beschreibt den aktiven Quellstand des öffentlichen
Formnaro-CAD-Repositories. Die [Architektur](ARCHITECTURE.md) und der
[Entwicklerkontext](ENTWICKLER-KONTEXT.md) beschreiben den Programmaufbau.
[Der Dokumentationsindex](README.md) führt zu den Fachanleitungen.
Die [Arbeitsregeln](../AGENTS.md) gelten für Änderungen am Repository.

[Frühere Entwicklungsstände und Prüfbelege im vollständigen Projektkontext](https://github.com/andyy909/Formnaro-cad/blob/18069b5f17d3e5afc31afc6d10422473e9060ae9/docs/PROJEKTKONTEXT.md)

## Anwendung und Laufzeiten

- Electron startet die lokale Vite-Oberfläche. `electron.cjs` und `preload.cjs`
  verbinden sie über begrenzte IPC-Aufrufe mit Diensten in `backend/`.
  Der Einstieg des Renderers liegt in `src/cad-main.js`.
- Easy Tinker, Normal, Solid und Fusion verwenden denselben Modellzustand.
  Der CAD-Kern bearbeitet native BReps. Netz-Werkzeuge arbeiten mit Dreiecksnetzen.
  Das zur Darstellung erzeugte Netz eines CAD-Körpers lässt sich ausdrücklich
  als bearbeitbare Netzkopie übernehmen.
- Der versionierte OCCT-WASM-Kern liegt in `cad-kernel-build/runtime/`.
  FreeCAD und der native STL-Konverter werden für die portable Desktop-Ausgabe
  separat vorbereitet. `python-runtime/` enthält die Web-Python-Laufzeit.
- `mini/` enthält den Android-Web-Build und die Gradle-App. Die öffentliche
  Android-Distribution führt ein [eigenes Repository](https://github.com/andyy909/Formnaro-Android).
  Der gekoppelte Flächenskizzentransfer bindet die Rückgabe an Ausgangskörper
  und CAD-Fläche. Geschlossene Innenkonturen lassen sich im selben bestätigten
  Modellierschritt als Durchbruch oder bis zur gewählten Tiefe ausschneiden.
- Der Produktname lautet Formnaro. Bestehende technische OfflineCAD-Kennungen
  und Profilpfade bleiben aus Kompatibilitätsgründen erhalten.

## Modellzustand und Dateiformate

- Der CAD-Controller koordiniert Modelltransaktionen und Worker-Aufträge.
  Vorschauen sind an eine bestätigte Revision und ihre Modellbezüge gebunden.
  Eine veraltete oder ungültige Vorschau darf den bestätigten Zustand nicht
  ändern. Native Prüfung, Sperren und Undo gehören zum Übernahmeweg.
- Projekt- und Bibliotheksformate werden versioniert. Die gespeicherten
  Konstruktionsquellen und Modellbezüge bleiben beim Laden älterer Projekte
  erhalten. Das [FNPACK-Format](FNPACK-FORMAT.md) versioniert seinen Container
  unabhängig vom Projektmodell und lädt Geometrie bedarfsgerecht.
  Teilenummern sind optionale Eigenschaften einzelner Körper. Gleichnamige
  Körper können unterschiedliche Teilenummern haben.
- Persistierte [Skizzenbedingungen](SKIZZENBEDINGUNGEN.md) verwenden stabile
  Element- und Punktbezüge. [Technische Zeichnungen](TECHNISCHE-ZEICHNUNGEN.md)
  referenzieren den Modellzustand. Projektformat 40 speichert die Explosionslage
  pro Ansicht. Format 41 bindet Positionsballons an Vorkommen und projizierte
  Kanten. Geht ein Bezug verloren, sperrt das Blatt den technischen Export bis
  zur Behebung.
- [Bewegungsaufnahmen](BEWEGUNG-AUFNAHME-UND-ANTRIEBE.md) mit `motionClips`
  benötigen Projektformat 42. Das Containerformat von FNPACK bleibt bei 1.
- Projektformat 45 speichert benannte, bearbeitbare Gelenkprogramme in
  `motionPrograms`. Das Pult und `POST /v1/motion_program` nutzen dieselbe
  Berechnung für koordinierte Achsen, senkrechte Werkzeughübe und Werkstücke.
  `list` liefert Vorlage und Revision. `check` und `play` ändern das Modell
  nicht. `save` und `remove` gehen über Modelltransaktion und Undo. Die
  Projektdatei separat speichern. Defekte Gelenkbezüge bleiben reparierbar.
  Pult und lokale Programm-API prüfen vor dem Start pro Bild bewegte
  Netze und Werkstücke gegen die horizontale Tischebene. Bei aktivierter
  Prüfung sperren fehlende Flächen oder eine Unterschreitung den Start.
  `tableZ` und `tableGap` sind Millimeterwerte pro API-Aufruf (Vorgabe 0).
  Das Pult hält die Werte lokal. Die Prüfung deckt weder Zwischenlagen
  zwischen Bildern noch Eigenkollisionen oder Lasten ab.
  Die Wiedergabe dient der Simulation und sendet keine Motorbefehle.
- Projektformat 44 speichert mitlaufende Leitungen in `followCables`. Für
  jedes Projekt bestimmt der gespeicherte Inhalt die erforderliche Version.
  [Mechanikprüfungen](MECHANIK-PRUEFEN.md) verwenden dieselben Berechnungen
  in der Bedienoberfläche und über die lokale KI-Schnittstelle.
- Große CAD-Pakete können beim vollständigen Öffnen bis zu drei temporäre
  Worker nutzen. Erst nach vollständiger Prüfung werden Anzeige und Szene
  in Projektfolge zusammengeführt. Teilmengen und Mischprojekte laufen
  weiterhin über den regulären Ladeweg.
- STEP-Baugruppen transportieren Geometrie, Hierarchie und wiederverwendete
  Teile. Der [CAD-Austauschvertrag](CAD-EXCHANGE-MANIFEST.md) ergänzt feste
  Identitäten und optionale Modelldaten. Das
  [Fusion-Add-in](../adapters/FormnaroExchangeG1/README.md) liest diesen Vertrag.
  Der Fusion-Arbeitsmodus in Formnaro ist davon unabhängig.

## CAD-Vereinigung und Kernfehler (verbindlich)

- `cadFuseMany` zerlegt Verbünde in Einzelkörper und gruppiert nach nativen
  Grenzen. Jede einzelne Vereinigung hat genau einen Körper pro Operand.
  Körper ohne Kontakt verbleiben getrennt im Ergebnisverbund.
- Eine Vereinigung muss mit der Toleranz aus
  [`cad-native-kernel.js`](../src/cad-native-kernel.js) sowohl innerhalb der
  Operandgrenzen bleiben als auch ein Volumen zwischen dem größeren Operanden
  und der Summe beider Operanden haben. Die Reparatur verwendet die exakte
  duale Mengenidentität. Eine Fuzzy-Toleranz ist für diese Reparatur unzulässig.
- Bei `retryExactUnion` ersetzt der Worker-Client den Worker nach laufenden
  Aufträgen und versucht die exakte Rechnung zuerst. Das gilt auch beim
  Initialisieren gespeicherter Gruppen. Aufträge mit Host-Rückfragen sind
  ausgenommen. Die Obergrenze steht im
  [Worker-Client](../src/cad-worker-client.js).
- Der [Speicherwächter](../src/cad-memory-guard.js) begrenzt boolesche
  `Build`-Aufrufe auf 2 GiB reservierten WASM-Speicher. Er meldet das
  erschöpfte Budget als `CAD_MEMORY_BUDGET`.
  Ein beschädigter Kern oder `kernelLost` beendet auch dort wartende
  Aufträge. Auf einem gesperrten Kern laufen keine nativen Destruktoren.
  Der [Kern-Loader](../src/cad-kernel-loader.js) gibt den Speicher gesunder
  boolescher Builder über `Clear()` frei.

## Lokale KI und KI-Labor

- Die [KI-Anbindung](AI-GUIDE.md) und [lokale Schnittstelle](PYTHON-SCHNITTSTELLE.md)
  verwenden dieselben Modelltransaktionen, Messungen und nativen Prüfungen
  wie die Anwendung. Bei unbestimmten Maßen oder Entwurfsdetails gilt die
  Modellierfreiheit aus der lokalen Verbindungsbeschreibung. Der Arbeitsablauf
  für Vorschau und Übernahme steht in [AGENTS.md](../AGENTS.md).
- Externe Werkzeuge können mit `offlinecad_execute` einen geprüften Auftrag
  in einem Rückgängig-Schritt übernehmen. Gebundene Projektmaße werden dabei
  automatisch nachgeführt. Unabhängige FreeCAD-Skripte dürfen sich für
  diesen Auftrag einen Prozess teilen. Vorführungen mit dem Mauszeiger
  sperren konkurrierende Direktaufträge. Die Chat-Auswahl bleibt getrennt.
- `backend/cad-capacity.json` legt 2.000 Hauptteile, 20.000 Knoten inklusive
  Quellen und 64 MiB Paketindex fest. Für STEP gelten zusätzlich 4.000 Einträge
  im XCAF-Baum. Bei einer Grenzänderung auch den nativen Wrapper neu bauen.
  Ein Gelenkbaum erlaubt 1.999 Verbindungen mit höchstens 256 beweglichen Achsen.
  Gleiche Platzierungen teilen unveränderliche Anzeigepuffer. Gemeinsame Änderungen
  setzen eine explizite Verknüpfung voraus. Bei Speicherdruck sinkt vorübergehend
  die Anzeigequalität. Modell, Export und gespeicherte Präferenzen bleiben erhalten.
  Große Szenen über `rootsOnly`, `limit` und `offset` mit gleicher Revision lesen.
- Der lokale Kaufteilkatalog in `src/cad-purchase-catalog.js` versorgt die
  Vorlagenbibliothek und acht `catalog_*`-Werkzeuge. Suche, Favoriten und
  Prüfdaten sind offline verfügbar. `catalog_search` unterstützt Bereich,
  Quelle, Maß- und Leistungsfilter sowie Seiten über `offset` und `limit`.
  `scripts/refresh-purchase-index.py` aktualisiert den komprimierten Index
  von STEP.parts, FreeCAD Library und Mosrac samt Quellenhinweisen.
  `node scripts/verify-purchase-library.mjs --network --write` aktualisiert
  die Prüfdaten erst nach erfolgreicher Prüfung aller ausgewählten Dateien.
  Roboterteile benötigen eine passende Dateiprüfsumme und geometrisch freien
  axialen Durchgang. Achsen und Lochkreise sind geometrische Vorschläge.
  `catalog_acquire` öffnet auf Anforderung ein Herstellerportal oder lädt
  eine registrierte Datei. Der Hauptprozess prüft Herkunft und Inhalt.
  Dateien werden je Profil dedupliziert. Entfernen der Zuordnung lässt bereits
  eingesetzte Geometrie im Projekt. `catalog_insert_step` behält die
  Dateiausrichtung bei. Maßmodelle haben getrennte Körper und Gelenke.
  FHA-Varianten mit Bremse haben eigene Katalogkennungen und Einbaulängen.
  Das Skript `scripts/build-atlas-industrial.mjs` erzeugt die native Baugruppe
  in einem neuen Zielordner. `scripts/check-atlas-industrial.mjs <Ordner> all`
  prüft diskrete Stellungen und benötigt die zugehörigen Layoutdaten.
  Einsetzen, Montieren und Wechseln nutzen Revision und Undo. Stücklisten
  übernehmen bekannte Massen einmal pro vollständiger, unveränderter Platzierung.
  Die Einbauprüfung betrifft die aktuelle Stellung. Traglast und Kabeltorsion
  erfordern weitere Prüfungen.
- Die lesende KI-Abfrage `app/planJointPath` plant oder prüft eine Bahn
  für einen XY-Schlitten in Nullstellung mit zwei außenverzahnten, zentrisch
  drehenden Quadern und festen Quaderhindernissen. Siehe [Bahnplanung](BAHNPLANUNG.md).
  Mit `axes` prüft oder plant dieselbe Abfrage räumliche Gelenkbahnen
  mit starren Hüllen gegen gewählte Hindernisse und Eigenpaare.
  **Robotersteuerung → Bahn** übernimmt geprüfte Wege als PTP-Entwurf.
  Im KI-Labor trennen v25 (XY) und v26 (R6-Hüllmodell) automatische
  Planung und Prüfung selbst gewählter Wege. Mit `toolTarget` bestimmt die
  Abfrage eine Zielpose, mit `cell` und `transfers` simuliert sie
  Werkstücktransporte. v27 bewertet Transportentscheidungen mit Bahnplaner, v28 ergänzt
  parallele Bearbeitung, Greifwechsel und feste Entnahmefenster.
  Zwei Modelle teilen sich je Runde acht Aufrufe im Testprofil.
- Das KI-Labor trennt Live-Modellvergleiche und
  [Wiedergaben](KI-LABOR-WIEDERGABE.md). Die Wiedergabe verwendet gespeicherte
  Antworten und prüft das zugehörige Ausgangsmodell vor der Ausführung.
  Bei einer fehlenden oder abweichenden Grundlage lautet der Befund
  `not-comparable`. Entscheidungsrelevante Werkzeug- und Prüfrückmeldungen
  werden erneut ermittelt. Ein angeschlossener Ereigniskanal stoppt eine
  abweichende Wiedergabe vor der nächsten gespeicherten Antwort.
- Wiedergaben verbrauchen keine Modell-Tokens, zählen nicht als Modellerfolg
  und werden nicht erneut als Originallauf verwendet. Berichte je Wiedergabe
  bleiben getrennt. Infrastrukturfehler erhalten bereits abgeschlossene
  Ergebnisse und führen zu einem ausdrücklich unvollständigen Bericht.

## Bauen, Prüfen und Veröffentlichen

- [Build-Anleitung](BUILD.md) und [Testmanifest](../tests/manifest.json)
  beschreiben Quellbau und CI. Gezielte Tests, Paketprüfung und tatsächlich
  gestartete App sind unterschiedliche Prüfstände.
- Das portable Windows-Paket bündelt Programm, Laufzeiten, Lizenzhinweise
  und Startanleitung. Passende App-, CAD-Kern- und FreeCAD-Quellen gehören als
  getrennte Assets zur Veröffentlichung. Die
  [Paketregel](PORTABLE-PAKETE.md) und die
  [Windows-Signaturhinweise](WINDOWS-SIGNATUR.md) regeln die Paketprüfung.
- Die native Linux-Ausgabe wird mit `scripts/setup-freecad-runtime-linux.mjs`,
  `scripts/setup-converter-runtime-linux.py`, `scripts/package-linux.mjs` und
  `scripts/verify-linux-package.mjs` gebaut und geprüft. Die FreeCAD-Laufzeit
  nutzt ein eigenes Linux-Manifest mit SHA-256-Pin und läuft mit Bubblewrap,
  sofern unprivilegierte Namespaces verfügbar sind; sonst isoliert sie nur
  über ein temporäres Benutzerverzeichnis. Der Linux-Konverter bindet Quellen
  und Dateien über `source-build.json` und eine eigene Laufzeit-Provenance.
  OrcaSlicer ist auf Linux mit portabler AppImage und Linux-Profilen
  unterstützt; das lokale GGUF-Modell bleibt Windows x64 vorbehalten.
- Die [öffentlichen Ausgaben](AKTUELLER-STAND.md) verweisen auf Downloads
  und Prüfstatus. Persönliche Modelle, Profile, Schlüssel und lokale
  Arbeitsbelege bleiben außerhalb der Veröffentlichung.
