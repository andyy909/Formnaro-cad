# Formnaro · Entwicklerkontext

Dieser Überblick beschreibt den technischen Aufbau des Hauptprogramms.
[PROJEKTKONTEXT.md](PROJEKTKONTEXT.md) fasst die geltenden technischen
Verträge zusammen und verlinkt frühere Stände. [AGENTS.md](../AGENTS.md) beschreibt
die Projektregeln und den direkten Modellierauftrag.

## Architektur

- `index.html` lädt `src/cad-main.js` als Renderer-Einstieg. Er verbindet
  Oberfläche, Controller, Arbeitsbereich und CAD-Worker. `src/app/` enthält
  Einstieg, UI-Helfer, Ausrichten, Zwischenablage, Isolation, Arbeitsbereich,
  Import, Export und Wiederherstellung.
- `src/cad-controller.js` koordiniert Store, Modelltransaktionen und Worker.
  `src/cad-transactions.js` verwaltet Modellzustand, Revision, Historie und
  Vorschauen. Die Vorschau-Registry hält die an Vorschau-IDs gebundenen Belege.
  KI-Task-Helfer kapseln Analyse, Bewegung und gespeicherte Entwürfe.
- `electron.cjs` startet Fenster und verbindet Backend-Dienste, Prüfungen und
  Prozesse. `preload.cjs` stellt die begrenzte IPC-Brücke bereit. Die Fenster
  verwenden Context Isolation und Sandbox. Navigation und neue Fenster
  unterliegen den bestehenden Schutzregeln.
- `backend/practice-verification.cjs` wählt die Prüfvariante, bereitet das
  Elternmodell vor und delegiert an die passenden Module. Die Datei-, Zeichen-
  und Skizzenprüfer liegen in `backend/practice-files-verification.cjs`,
  `backend/practice-drawing-verification.cjs` und
  `backend/practice-sketch-verification.cjs`. Der gemeinsame native
  Öffnungsprüfer liegt in `backend/practice-native-verification-checks.cjs`.
- `cad-kernel-build/runtime/` enthält den versionierten CAD-WASM-Kern.
  `python-runtime/` enthält die Web-Python-Laufzeit und Pakete. Die integrierte
  FreeCAD-Laufzeit und der native STL-Konverter werden separat vorbereitet.
- Windows Kompakt nutzt denselben CAD-Kern und dieselbe Python-Skriptumgebung.
  Nach dem regulären Build erzeugt `node --experimental-vm-modules scripts/package-compact.mjs <Windows-ZIP> <neuer Zielordner>`
  die kompakte App und drei optionale Laufzeiten aus dem geprüften Vollpaket.
  Für einen Release alle vier ZIPs derselben Revision zusammenhalten.
  Der Paketkatalog in app.asar bindet Größen und SHA-256 für ZIPs und einzelne Dateien.
  Bei Schäden sucht Formnaro das passende ZIP der Sitzung oder neben Starter und EXE.
  Andernfalls lädt es das Paket vom selben GitHub-Release. Bei Downloadfehlern
  sind Wiederholung, lokale Auswahl und Abbruch möglich.
  Vor dem Austausch sichert es den alten Paketordner unter resources/.recovery-*.
  Den KI-Modulkatalog stellt es aus app.asar wieder her. Der FreeCAD-AppContainer
  nutzt für LOCALAPPDATA den Windows-Profilpfad des Benutzers. Der Hauptprozess
  installiert nach Auswahl ein Release-Asset oder ein lokales ZIP über Windows tar.exe
  in einen neuen Unterordner von resources. Das zusätzliche KI-Labor enthält keine Modelle.
  `mini/` enthält Formnaro Mini mit eigener Paketdatei und Android-Build.

Der Tablet-Transfer liefert PC-Flächenskizzen über die gekoppelte
Live-Verbindung. Der Schalter im 3D-Feld erzeugt direkt einen QR-Code
mit Live-Freigabe und startet bei einem empfangsbereiten Tablet die
Flächenauswahl. Windows verwendet den nativen CAD-Flächentreffer und die
exakte planare Konturübernahme, ausgerichtet an der Ansicht beim Klick.
Android bestätigt den Empfang nach lokalem Speichern und öffnet den
bearbeitbaren Entwurf. Der Rückweg bindet den Schnitt an den ursprünglichen
Körper und seine CAD-Fläche. Neue geschlossene Innenkonturen werden in
einem Rückgängig-Schritt durchschnitten oder bis zur angegebenen Tiefe
ausgeschnitten. Die Vorschau und Prüfung laufen intern vor der Übernahme.
Vorhandene Außenränder und Öffnungen begrenzen den Schnittbereich.

## Volumen getrimmter Freiformflächen

Nach nativer Prüfung eines einzelnen geschlossenen Körpers kann
`cad-spline-volume.js` schmale B-Spline-Parameterbereiche vom Grad 3 × 2
an den Schnittstellen zwischen Randkurve und U-Knotenlinien unterteilen.
Die innere Integration läuft in V über ein einzelnes Knotenintervall.
Für Zylinder mit dichten, nicht rationalen B-Spline-Randkurven wird der
Winkel analytisch integriert und die Randkurve an ihren Knoten unterteilt.
Zwei Gauß-Regeln vergleichen die Beiträge je Abschnitt. Für die übrigen
Flächen gilt die native Ebenenprojektion. Bei ungeeigneter Geometrie oder
fehlender Konvergenz bleibt der native Rechenweg verfügbar.
Die Rechnung verändert weder BRep noch Maße, Netzqualität oder Dateiformat.

## STEP und Körpergrenzen

Ab 0.173.0-r25 gelten 24 MiB je interner BRep-Definition, insgesamt
40 MiB pro STEP-Import und 128 MiB je STEP-Eingabedatei. Ältere Leser
können Projekte mit Einzelteilen über 12 MiB ablehnen. Die XCAF-Brücke
liefert triangulierungsfreie Geometrie. Nach nativer Prüfung kann der
Worker den Körper unter genau diesen Bytes im begrenzten Cache behalten.
Eine reine Verschiebung der bestätigten Importvorschau nutzt deren Ansicht.
Bei einzelnen Volumenkörpern darf die native Grenzberechnung B-Splines und
Torusflächen überspringen, wenn die positive Kontrollpunkthülle bzw. der
vollständige Torus innerhalb bereits exakt ermittelter Grenzen liegt.

Bei nur einem neu eingefügten STEP-Teil kann der CAD-Worker ab r26 die
Szenendaten und das Netz mit dem Import zurückgeben. Die vorhandene
Ansicht darf nur bei passender Revision, Qualität und Teileauswahl ergänzt
werden. Ab 1 MiB Eingabe, mindestens zwei erlaubten Workern und 2 GiB
gemeldetem freiem Speicher kann ein temporärer Worker das Anzeigenetz
parallel zur Volumenberechnung vorbereiten. Er erhält nach der Topologieprüfung
eine unabhängige Kopie einer einzelnen Definition ab 512 KiB. Nur bei
identischem abschließendem BRep und passender Netzqualität ist das Ergebnis
nutzbar. Fehler und fehlende Kapazität führen zur normalen Netzerstellung.
Der Hauptworker behält die Prüfung von Volumen und Geometrie.

## Öffnen großer CAD-Pakete

Bei geeigneten FNPACK-Baugruppen teilen sich bis zu drei temporäre Worker
die sichtbaren, geladenen Hauptteile. Ab 120 unterschiedlichen Geometrien und
8 MiB Geometriedaten sind bei mindestens 12 logischen Prozessoren und
16 GiB gemeldetem Arbeitsspeicher sechs Worker möglich. Ab 240 Blöcken
und 16 MiB können Rechner mit mindestens 24 GiB RAM bei 7 bzw. 9 GiB
freiem Speicher acht bzw. zwölf Worker nutzen. Ohne aktuelle Speicherangabe
bleibt es bei höchstens sechs. Bei knappem Speicher kann die Anzahl sinken.
Ausgeblendete Teile behalten reine Katalogdaten ohne native Messfreigabe. Die Worker bereiten Anzeige und
Szenendaten zusammen vor. Das Ladeset und die Projektqualität gelten schon
für die erste Ansicht. Der Controller darf innerhalb derselben Sitzung eine
geprüfte Ansicht nur für übereinstimmende Projekte, Anzeigequalität und
Teilemengen nach erneutem Lesen und Prüfen der benötigten Blöcke verwenden.

Nach dem Einfügen nativer Teile und geeigneten Importen vergleicht der
Controller die vollständigen Hauptteile einschließlich ihrer Sichtbarkeit
mit der bestätigten Ansicht. Bei gleicher Qualität und erhaltenen Ebenen
und Ordnern kann er Anzeigedaten und Szenenobjekte unveränderter Teile
übernehmen. Die native Auswertung der Änderung bleibt vorgeschaltet.

Beim Speichern und bei der Autosicherung können direkt aufeinanderfolgende
Blöcke derselben Quelle gemeinsam bis 1 MiB gelesen werden. Jeder Block
behält seine eigene Prüfsumme. Neue Daten und größere Einzelblöcke laufen
weiter über die bisherigen Schreibwege.

Die getrennte 3D-Vorschau zeigt zuerst farbige Hüllkörper. IndexedDB hält
im lokalen Browserprofil die Anzeigepuffer der letzten geeigneten Baugruppe
bis 128 MiB unter dem Prüfsummenwert des Paketindex. Sie dienen nur der
Vorschau während der Prüfung. Fehlt der Cache, bleibt die grobe Ansicht
bis zur Übernahme des Modells sichtbar. Das Dateiformat bleibt unverändert.

## Kompatibilität und lokale Daten

Der Produktname ist Formnaro. Bestehende Kennungen wie OfflineCAD und
`offlinecad_*`, Dateiformate und Profilpfade bleiben aus Kompatibilitätsgründen
erhalten. Das reguläre Windows-Profil liegt in `%APPDATA%/offlinecad`.
Prüf- und Übungsläufe verwenden eigene Profile.

Portable Daten liegen unter `Daten/`, Projekte unter `Projekte/` und
Layouts unter `Layouts/`. Bei der gepackten Anwendung liegen sie neben der
EXE und im Quellbetrieb am Repository-Stamm. `work/` enthält lokale Historie
und Belege außerhalb von Git. Bestehende Nutzerdateien und Arbeitsdaten
bei Prüfungen schützen.

Für OCAD- und FNPACK-Autosicherungen belegt der Windows-Speicherprozess
eine Named Pipe je physischem Zielpfad. Die Sperre umfasst Versionsprüfung,
Vorgängersicherung und Dateiaustausch. Externe Änderungen erfordern weiterhin
die Dateiprüfung. Die [Windows-Abnahme](WINDOWS-ABNAHME.md) prüft
Schreibkonflikte und führt native Integrationstests getrennt vom Node-Lauf aus.

Die lokale KI-Schnittstelle verwendet die in Formnaro angezeigte
`ai-bridge.json`. Die Verbindung und der Python-Fallback stehen in
[AGENTS.md](../AGENTS.md). Verbindungsdatei und Token bleiben vertraulich.

Beim ersten Start des portablen Windows-Pakets speichert Formnaro die Entscheidung
zur KI-Einrichtung im lokalen PC-Profil. Das vorhandene Einstellungsfenster
„KI / API“ kann die Einrichtung erneut öffnen. Die ChatGPT-Auswahl nutzt die
bestehende Browseranmeldung.

Die lokale Text-KI lädt Modell und CPU-Laufzeit erst auf Anforderung nach
`Daten/KI-Modelle`. Der Electron-Hauptprozess prüft beide Downloads und startet
`llama-server` mit einem Sitzungsschlüssel auf der Loopback-Adresse. Der
Dateidialog kann zusätzlich einzelne GGUF-Textmodelle importieren. Formnaro
kopiert sie unter `Daten/KI-Modelle/Eigene Modelle` und aktiviert sie nach einem
erfolgreichen Start. Die Modellliste des lokalen Anbieters zeigt die vorhandenen
Modelle. Die Kataloglinks öffnen Hugging Face und ModelScope im Standardbrowser.
Der vorhandene Chat-Anbieterpfad verwendet den Prozess bis zum Programmende.
Für das kleine Modell enthält die Anfrage einen kurzen Projektzustand mit
Auswahl und Grundkörperbefehlen. Änderungsvorschläge nutzen dieselbe native
Vorschau und Maßprüfung wie die anderen Chat-Zugänge.

## Lokale CAD-Module unter Windows

Der Windows-Bau lädt das geprüfte Python-Archiv und übernimmt die Prüfsummen der 16 Adapter aus
`packaging/ai-modules`. `scripts/stage-local-ai.mjs` legt die CPU-Laufzeit und die
Laborprozesse in `resources/local-ai` ab. Der Bau prüft den Katalog,
die Paketversionen und die Lizenzdateien. Ein persönlicher Trainingskatalog ist
keine Build-Eingabe. Qwen, die Adapter von formnaro.de und die optionale CUDA-Erweiterung bleiben im lokalen
Profil unter `Formnaro/LocalAI`. Der Desktop-Prozess prüft Downloads und wählt
den Gerätepfad für Chat und Training. Siehe `ai/training/README.md`.

## Private Laborupdates auf Windows

Aus dem sauberen Kandidatenstand: `node scripts/build-lab-test-patch.mjs <Programmordner> <Ausgabe.zip> <Basiscommit> [vorherige.zip.basis.json]`. Als letzte Angabe das eigene Buildprotokoll verwenden, wenn ein Laborpatch die installierte Basis bildet. Der Builder prüft EXE und Anwendungsarchiv, baut die Weboberfläche und verpackt neue Archivbereiche. Für den Tester die drei gleichnamigen Dateien ZIP, ZIP.ps1 und ZIP.cmd zusammen ablegen. Formnaro schließen, die CMD starten und den privaten Programmordner auswählen oder als Argument übergeben. Für den Rückweg unterstützt dieselbe PS1 `-Mode Rollback` mit Programmordner, ZIP und dem im Starter hinterlegten ZIP-Hash. Aufgaben und ihre Prüfer können damit gemeinsam versioniert werden. Geänderte native Komponenten oder Abhängigkeiten benötigen eine passende Programmbasis.

## Schutz und Laufzeiten

- Bei Modelländerungen bestehende Quellen, Parameter, Sperren und
  unbeteiligte Teile erhalten. Für Desktopprüfungen einen eigenen Arbeitsordner
  und ein isoliertes Profil verwenden.
- `ai/benchmark-core-v1.json` und `ai/benchmark-advanced-v2.json` binden ihre
  Abhängigkeiten per SHA-256. Änderungen an diesen Pfaden mit den betroffenen
  Benchmarks abgleichen. `scripts/portable-runtime-policy.mjs` überprüft die
  Bindungen beim Kopieren der Anwendung.
- Die Build- und Prüfpfade verwenden Herkunfts- und Integritätsdaten für
  Kernel, Python-Pakete, Konverter und Beispieldaten. Geänderte Laufzeiten
  zusammen mit ihren Nachweisen bewerten.
- Unter Windows bestimmt `runtimeDirectory` in `converter/provenance.json`
  den Konverterpfad für Quellstart und Paketbau. `npm run setup:converter-runtime`
  erzeugt die Laufzeit aus der Python-Lockdatei. Der Paketbau überprüft ihren
  Quell- und Dateinachweis. Für bestehende Referenzlaufzeiten gilt der EXE-Pin.
  Die Buildvoraussetzungen stehen in [BUILD.md](BUILD.md).

## Entwicklung und Prüfungen

Die Node-Version steht in `.node-version`. Nach `npm ci` baut
`npm run build` die Oberfläche. `npm test` führt die Standardauswahl aus
`package.json` aus. Für einzelne Änderungen die betroffenen Tests und
bei Bedarf die zugehörigen Desktopprüfungen wählen.

`npm run test:inventory` schreibt `tests/manifest.json`. Der lesende Befehl
`npm run test:all -- --verify-coverage` vergleicht den Dateibestand mit dem
Manifest und prüft die vollständige Gruppenzuordnung für Windows und Linux.
Neue Node-Tests brauchen außerdem einen Status. Der vollständige Lauf
`npm run test:inventory -- --run` ermittelt Status und Laufzeiten. Änderungen am
Manifest und die Begründungen eventueller Ausnahmen vor dem Commit prüfen.
`npm run test:all` führt die passenden Node-Tests aus. Mit
`npm run test:all -- --include-failing` lassen sich dokumentierte
Fehler und Zeitüberschreitungen gezielt diagnostizieren.

Die [CI](../.github/workflows/build.yml) läuft bei Pull Requests zu allen
Zielbranches sowie bei Pushes auf `main` oder Tags. Windows und Linux
verwenden je zwei nach Laufzeiten verteilte Testgruppen. Jede Gruppe prüft
die tatsächlich erfolgreich ausgeführten Dateien. Der erste Windows-Job
prüft zusätzlich Links, Lint, Kernel-Runtime, Build und
Standardtests. Der eigene Job `release-checks` prüft Formatliste, Benchmark-Bindungen und Versionsangaben. Vor der Veröffentlichung prüft `node scripts/check-windows-release.mjs <Pages-Verzeichnis> <Download-Verzeichnis>` auch die öffentlichen Windows-Links und Dateien. Der Job `mini-web` installiert die eigenen Abhängigkeiten in `mini/`, führt die Tests aus und baut die Weboberfläche für Android.
[Wartbarkeit Phase 3](WARTBARKEIT-PHASE3.md) dokumentiert die CI-Befehle
und die sechs Formatausnahmen.

## Paket und Veröffentlichung

[BUILD.md](BUILD.md) ist der Einstieg für Laufzeitvorbereitung und
Paketabnahme. `npm run test:cad-release` prüft Quelle und Start im Umfang
des Release-Prüfprogramms. `npm run package -- r1` baut ein Paket und
führt die vorgesehenen Paketprüfungen aus. Die Skripte verwenden die
Versionsnummer aus `package.json` und schreiben Nachweise unter
`work/current-release/`.

Für eine weitere Testausgabe derselben Version die nächste freie
Paketrevision verwenden. Bei der EXE-Abnahme im isolierten Profil die
Paketidentität festhalten, das Fenster regulär schließen und das
Prozessende prüfen. Die Veröffentlichung ist ein eigener Auftrag.
