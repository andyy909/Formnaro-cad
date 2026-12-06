# Aktuelle Windows-Ausgabe bauen

Der reproduzierbare Paketlauf auf einem Windows-Runner ist in
[WINDOWS-CI-BUILD.md](WINDOWS-CI-BUILD.md) beschrieben. Der Linux-CI-Job baut
weiterhin keine Windows-Ausgabe.

## Native Linux-Ausgabe

Formnaro lässt sich ohne Wine als natives Linux-x64-Paket bauen. Der Bau lädt
die offizielle FreeCAD-1.1.4-AppImage einmalig, entpackt sie und erzeugt eine
eigene Integritätsliste. Die Windows-Paketierung bleibt davon unberührt.

```
npm ci
npm run build
node scripts/setup-freecad-runtime-linux.mjs
npm run package:linux -- r1
```

`setup:cad-runtime:linux` ist die Kurzform des zweiten Schritts. Die Ausgabe
liegt unter `output/Formnaro-v<VERSION>-r<N>-Linux/`. Das Programm wird mit
`Formnaro-linux-x64/Formnaro` oder `Formnaro starten.sh` gestartet. Die
FreeCAD-Laufzeit läuft mit einer Bubblewrap-Sandbox, sofern der Rechner
unprivilegierte Namespaces erlaubt; andernfalls mit einem isolierten
temporären Benutzerverzeichnis. Der separate STL-Konverter wird für Linux
getrennt gebaut und in `resources/converter` abgelegt.

Die Linux-Buildnummer steht im Argument, zum Beispiel `r10`. Fenster und
Anleitung zeigen dann **Formnaro 0.157.1 · Linux Build 10**. Das Paket wird
zusätzlich als `output/Formnaro-v<VERSION>-r<N>-Linux-x64.tar.gz` mit einer
gleichnamigen `.sha256`-Datei und einem Baubericht geschrieben. Für die
Abnahme wird das Archiv in einen neuen Ordner mit Leerzeichen im Pfad entpackt.

### FreeCAD- und Konverter-Paket

Die FreeCAD-Laufzeit stammt aus der offiziellen
`FreeCAD_1.1.4-Linux-x86_64-py311.AppImage`. Das Einrichtungsskript prüft die
SHA-256-Prüfsumme, entpackt die AppImage und legt Manifest, Quellenhinweis und
den Quelltext unter `freecad-runtime/linux/` ab. Der Paketbau übernimmt nur
die Laufzeitdateien und entfernt Entwicklerwerkzeuge, ungenutzte Workbenches
und die beiden toten `ld`-Buildlinks.

Der Linux-Konverter wird mit Python 3.11 oder neuer in einer eigenen Umgebung
gebaut. Die Engine-Quellen und Abhängigkeiten sind in
`converter/provenance.json` gebunden.

```
cd converter
python3 -m venv .venv-linux
.venv-linux/bin/pip install uv
UV_PROJECT_ENVIRONMENT=.venv-linux .venv-linux/bin/uv sync --frozen --extra dev
.venv-linux/bin/python -m PyInstaller --noconfirm \
  --distpath runtime-v010-linux-build \
  --workpath ../work/converter-linux/pyinstaller \
  Formnaro-Konverter-linux.spec
mkdir -p runtime-v010-linux
cp -a runtime-v010-linux-build/Formnaro-Konverter/. runtime-v010-linux/
cp README.md provenance.json runtime-v010-linux/
cp -a runtime-v010-outerskin/Lizenzen runtime-v010-linux/
cp -a examples runtime-v010-linux/
```

Der Paketbau erkennt `converter/runtime-v010-linux/Formnaro-Konverter` und
kopiert den Konverter samt Beispielen nach `resources/converter`. Fehlt er,
läuft der Bau mit einer Warnung weiter; die STL-zu-STEP-Funktion meldet die
fehlende Laufzeit dann beim Aufruf.

### Entpacktes Paket prüfen

```
node scripts/verify-linux-package.mjs "<Pfad mit Leerzeichen>/Formnaro-v0.157.1-r10-Linux" \
  --report work/linux-build/r10/verifikation.json
cd "<Pfad mit Leerzeichen>/Formnaro-v0.157.1-r10-Linux"
sha256sum -c SHA256SUMS.txt
```

Der Prüfer vergleicht jede Datei und jeden relativen Symlink mit dem
FreeCAD-Manifest, prüft Startskript, Beispiele, Konverter, Lizenzen und das
Quellenarchiv. Die Dateien dieses Linux-Ports verwenden in den vorhandenen
Dateien CRLF-Zeilen; vor einem Commit läuft `git -c core.whitespace=cr-at-eol
diff --check` daher ohne die falschen Leerzeichenmeldungen durch.

## Native macOS-Ausgabe (unsignierter Testkandidat)

Die macOS-Ausgabe ist ein eigener Port. Sie ist auf Apple Silicon (arm64)
ausgelegt und wird nicht signiert oder notarisiert. Vorgesehen sind CAD,
STEP/STL, Projektverwaltung und die integrierte FreeCAD-Python-Laufzeit;
OrcaSlicing, lokale KI, Sprache und Windows-Diktat bleiben vorerst
Windows/Linux vorbehalten.

Voraussetzungen: macOS 14 oder neuer, Xcode Command Line Tools (für `sips`,
`iconutil`, `hdiutil`, `codesign`), Python 3.13 und Node 22.23.4.

```
npm ci
npm run build
node scripts/setup-freecad-runtime-macos.mjs
cd converter
python3 -m venv .venv-macos
.venv-macos/bin/pip install uv
UV_PROJECT_ENVIRONMENT=.venv-macos .venv-macos/bin/uv sync --frozen --extra dev
.venv-macos/bin/python -m PyInstaller --noconfirm \
  --distpath runtime-v010-macos-build \
  --workpath ../work/converter-macos/pyinstaller \
  Formnaro-Konverter-macos.spec
mkdir -p runtime-v010-macos
cp -a runtime-v010-macos-build/Formnaro-Konverter/. runtime-v010-macos/
cp README.md provenance.json runtime-v010-macos/
.venv-macos/bin/python collect-licenses.py runtime-v010-macos/Lizenzen
cp -a examples runtime-v010-macos/
cd ..
npm run package:macos -- r1
node scripts/verify-macos-package.mjs \
  "output/Formnaro-v0.157.1-r1-macOS-arm64" \
  --report work/macos-build/r1/verifikation.json
```

`setup:cad-runtime:macos` lädt die offizielle
`FreeCAD_1.1.4-macOS-arm64-py311.dmg`, prüft die SHA-256-Prüfsumme, bindet das
Image mit `hdiutil` ein und kopiert `FreeCAD.app` **unverändert** mit `ditto`.
Die vorhandene Developer-ID-Signatur von FreeCAD bleibt dadurch gültig; die
Laufzeit wird nicht beschnitten. Die FreeCAD-Quellen liegen als separates ZIP
neben dem Paket. Das entpackte ZIP wird als Ganzes in einen eigenen Ordner
gelegt; enthalten sind `Formnaro.app`, `LIES-MICH-MACOS.txt`,
`NICHT-FREIGEGEBEN.txt`, `SHA256SUMS.txt` und das Quellen-ZIP.

Die unsignierte Ausgabe blockiert macOS beim ersten Start. Einmalig:

```
xattr -dr com.apple.quarantine "Formnaro.app"
```

Danach startet `Formnaro.app` normal; alternativ Rechtsklick → Öffnen. Auf
fremden Rechnern die App zuerst aus dem Quarantäneordner (z. B. Downloads)
herausbewegen, weil macOS sie sonst read-only und zufällig versetzt startet
(App Translocation).

macOS speichert eigene Daten unter
`~/Library/Application Support/offlinecad` (`Daten`, `Projekte`, `Layouts`).
Die Beispiele werden beim ersten Start aus dem App-Bundle dorthin kopiert.
Der FreeCAD-Python-Prozess läuft mit privatem `HOME`/`TMPDIR` und minimaler
Umgebung (`macos-subprocess`); eine Kernel-Sandbox wie AppContainer oder
bubblewrap gibt es in dieser Testausgabe nicht.

Derselbe Ablauf läuft im Workflow
[macos-package.yml](../.github/workflows/macos-package.yml) auf einem
GitHub-gehosteten Apple-Silicon-Runner. Pushes auf `macos-build-1` bauen
Revision `r1` auf `macos-15`. Der Workflow kann auch manuell gestartet werden
(`workflow_dispatch`) und benötigt keine Apple-Developer-Anmeldung. Sobald
eine signierte Verteilung gewünscht ist, kommen Developer-ID-Zertifikat,
Hardened Runtime, `codesign` für die verschachtelte FreeCAD.app und
`notarytool` als eigene Schritte hinzu.

### OrcaSlicer unter Linux

Die 3D-Druck-Vorbereitung nutzt unter Linux dieselbe Brücke wie unter Windows.
„OrcaSlicer portabel einrichten“ lädt die offizielle Linux-AppImage von GitHub,
prüft die SHA-256-Prüfsumme und entpackt sie unter `tools/orca-slicer`. Eine
vorhandene Installation oder eine ausgewählte AppImage kann ebenfalls verwendet
werden. Slicing läuft headless mit `QT_QPA_PLATFORM=offscreen`; das Öffnen des
Modells startet OrcaSlicer normal. Eine bereits vorhandene AppImage wird für
die Profilerkennung einmalig nach `Daten/orca-resources` entpackt.

Orca 2.5 legt die mitgelieferten Herstellerprofile in OPC-Caches ab. Formnaro
liest deren vollständige Tabelle und zeigt Drucker sowie die zum gewählten
Drucker passenden Prozess- und Filamentprofile. Druckerstandardwerte aus dem
Cache werden für die Vorauswahl verwendet. Direkt nach der portablen
Einrichtung ist der Profilordner noch leer; der 3D-Druck-Dialog nennt dann den
Profilordner und den nächsten Schritt. Nach dem Orca-Einrichtungsassistenten
lädt **Profile neu laden** die gespeicherten Profile erneut, ohne Formnaro zu
starten.

Die AppImage benötigt die Systembibliothek WebKitGTK 4.1. Unter Debian/Ubuntu:
`libwebkit2gtk-4.1-0` und `libopengl0`, unter Fedora `webkit2gtk4.1`, unter Arch
`webkit2gtk-4.1`. Fehlt sie, zeigt Formnaro die konkreten Paketnamen an und
blockiert das Slicen, bis die Bibliothek installiert ist.

Die Standardbefehle verwenden die Version aus package.json:

Die folgenden Befehle dienen der großen Release-/Abschlussabnahme. Sie werden
gemäß [Prüfstrategie im Ausbauplan](AUSBAUPLAN-AB-0.106.md) nicht automatisch
nach jedem Einzelpunkt ausgeführt. Während der Umsetzung stattdessen die
zum jeweiligen Punkt passenden Tests und Bedienprüfungen auswählen.

```
npm ci
npm run package -- r1
```

Soll zunächst nur die große Quell-/Startabnahme erfolgen, ist
`npm run test:cad-release` die Alternative. Sie muss nicht routinemäßig direkt
vor einem Paketlauf wiederholt werden, der seine erforderlichen Prüfungen
bereits selbst ausführt. Für einzelne Arbeitspunkte die betroffenen Testdateien
und passenden Verifikationsflags aus scripts/all-functions-catalog.mjs auswählen.

Jeder Lauf friert eigene Quellen ein und erzeugt eigene Prüfprotokolle unter
work/current-release. Ein vorhandener Ausgabeordner wird nicht überschrieben;
für einen weiteren Paketlauf r2, r3 usw. angeben. Die Ausgabe liegt unter
output/Formnaro-v<VERSION>-r<N>. Frühere Releases sind keine
Buildvoraussetzung. Wenn die letzte lokale Freigabe vorhanden ist, werden deren
geschützte Programmdateien zusätzlich vor und nach dem Bau auf Änderungen geprüft.

Der Quelltest führt die aktuelle explizite Release-Testauswahl einschließlich
der Speicher-, Layout-, Katalog-, Schrift- und Startregressionen aus und baut
die Oberfläche. Anschließend wird der Startfehler samt System-Theme im echten
Electron-Fenster mit isolierten Daten geprüft. Der Paketbefehl führt diese
Prüfungen erneut gegen eingefrorene Quellen und die vorhandenen 23 fachlichen
EXE-Suiten sowie die neue Startprüfung gegen die tatsächliche neue EXE aus.
Ein Paketlauf ist erst bei erfolgreicher technischer Abnahme abgeschlossen.
Der anschließende Start des entpackten Pakets mit frischem Windows-Profil
und die Sichtprüfung werden separat belegt. Den veröffentlichten Prüfstand
verzeichnet [AKTUELLER-STAND.md](AKTUELLER-STAND.md).

Für den begrenzten letzten Nachlauf der Wartung 0.113.1 wurde eine geprüfte
Basis wiederverwendet: scripts/release-test-scope.mjs vergleicht die eingefrorenen
Dateien, akzeptiert ausschließlich die ausdrücklich geprüfte Änderungsliste und
protokolliert 687 Basistests sowie 82 neue gezielte Tests getrennt. Unbekannte
Abweichungen blockieren diese Wiederverwendung. Alle 24 EXE-Läufe wurden am
endgültigen Paket neu ausgeführt. Das ist keine allgemeine Skip-Option.

Die Quell-CI gleicht die Testdateien mit dem Manifest ab und führt die
zugeordneten Node-Tests aus:

```
npm run test:all -- --verify-coverage
npm run test:all
```

Der separate [Funktionskatalog](../scripts/test-all-functions.mjs) bietet
gezielte Läufe nach Funktion und für bereits gebaute Windows-Pakete.

## Laufzeiten und Werkzeuge

Benötigt werden Windows x64, die Node-Version aus [`.node-version`](../.node-version),
der versionierte WASM-Kern unter `cad-kernel-build/runtime` und die folgenden
lokalen Laufzeiten:

- Nativer STL-Konverter einschließlich Lizenzen. Der Paketbau verwendet den
  in [converter/provenance.json](../converter/provenance.json) angegebenen
  Laufzeitordner und prüft den Hash der Konverter-EXE. Der Build ist in
  [converter/README.md](../converter/README.md) beschrieben. Seine Abhängigkeiten
  sind in `converter/uv.lock` festgeschrieben. Der Laufzeitordner ist ein lokales
  Buildartefakt.
- Die integrierte CAD-Laufzeit mit `npm run setup:cad-runtime` vorbereiten.
  Dies lädt beim Bau das fest gepinnte offizielle FreeCAD-1.1.4-Paket und
  dessen Quellarchiv. Native Tests verwenden diese Laufzeit. Allgemeine
  Paketläufe liefern sie ebenfalls mit. Die gezielte Windows-Abnahme von
  Paket 6a ist in [INTEGRIERTE-CAD-LAUFZEIT.md](INTEGRIERTE-CAD-LAUFZEIT.md)
  dokumentiert.
- Eine lokale deutsche Windows-Systemstimme für die synthetische Sprachprüfung.
  Die Testaufnahme wird pro Lauf erzeugt; keine Datei aus einem alten work-Ordner
  und keine Mikrofonaufnahme des Nutzers sind erforderlich.

Ein frischer Klon benötigt damit explizite Laufzeitvorbereitung, aber keine
historischen Prüfberichte oder Ausgaben von einem anderen Rechner.

Ältere versionsgebundene Paketskripte bleiben für die Nachvollziehbarkeit
historischer Ausgaben erhalten. Sie sind keine aktuellen Standard-Einstiege.
Die früheren allgemeinen Einstiege `scripts/run-cad-release-gates.mjs` und
`scripts/package-cad-release.mjs` leiten dagegen auf `current-release.mjs`
weiter, auch bei direktem Aufruf. Sie verwenden damit die Version aus
`package.json` und erzeugen aktuelle Prüfbelege selbst; historische
`work/cad-v011`-Berichte, Quellarchive oder generierte Bindings sind keine
Eingaben mehr. `work/` bleibt lediglich ein lokal erzeugter Arbeits-/Belegordner.
Die oben beschriebene Laufzeitvorbereitung bleibt erforderlich; ein bytegleiches
Nachbauen des veröffentlichten ZIPs wird dadurch nicht zugesichert.


## Frühere Paketstände

Die [Build-Historie](BUILD-HISTORY.de.md#gezielte-paket-8-ausgabe-01150) enthält die versionsgebundenen Paketbefehle und Abnahmen von 0.115 bis 0.119.

## Formnaro-Programmsymbol

Das blau-limettengrüne F liegt als transparente PNG-Datei in
`public/formnaro-icon.png` und als Windows-ICO mit 16/24/32/48/64/128/256 Pixeln
in `public/formnaro-icon.ico`. Vite übernimmt beide Dateien nach `dist`.
Kopfzeile, Favicon und Electron-Fenster verwenden dieselbe PNG-Datei.
Der aktuelle Windows-Paketweg friert `public` mit ein und übergibt die ICO-Datei
aus dem Stage-Verzeichnis an Electron Packager, damit neue EXE-Dateien das
Programmsymbol enthalten. Das Quellmanifest erfasst auch die Originalassets.

Bestehende freigegebene EXE-/ASAR-Dateien werden dafür nicht nachträglich
verändert. Lokale Windows-Verknüpfungen können separat eine dauerhafte
ICO-Datei verwenden; ihre Startziele und Argumente bleiben dabei erhalten.


## Portable-Ausgabe ab 0.121.0

Die Standardausgabe enthält keine lokale Sprachlaufzeit und kein herunterladbares Sprachmodell.

`scripts/portable-runtime-policy.mjs` definiert die enge Streichliste für
Debugsymbole, Linker-/CMake-/Qt-Buildmetadaten und benannte Qt-Entwicklungsprogramme.
Die benannten optionalen BIM-/FEM-/CAM-/Idf-/OpenSCAD-/Robot-/ReverseEngineering-/Inspection-/AddonManager-/Test-/Tux-Workbenches sowie deren ausdrücklich gelistete native Module werden ausgelassen. Kern-DLLs, Python-Abhängigkeiten, Qt-Plugins und Lizenztexte bleiben erhalten. Upstream-Testverzeichnisse und FreeCAD-Beispieldaten werden nicht benötigt.
Die CAD-Dateiliste und ihr ASAR-Pin werden nach der Auswahl neu erstellt.
Das Quellenarchiv `Formnaro-FreeCAD-Quellen-1.1.4.zip` wird separat erzeugt und muss
bei einer Veröffentlichung neben dem Windows-Paket angeboten werden.
Die App erhält das Benutzerhandbuch; Bridgeclient, Build-, Release- und
Diagnoseskripte bleiben im Quellrepository. Auch Backend-Verifikationen und
Testfixtures gehören nicht in das ASAR. `scripts/verify-portable.mjs` lädt sie
nur während der expliziten Entwicklerabnahme über einen kurzlebigen lokalen
Inspector in die echte gepackte EXE. Produktionsmodule werden dabei immer aus
deren unverändertem ASAR aufgelöst. Dieses Prüfwerkzeug wird nicht ausgeliefert.

Vor der Laufzeitauswahl prüft `scripts/audit-freecad-imports.py` die tatsächlichen AST-Imports der Worker gegen die ausgelassenen Workbenches und protokolliert dynamische Importstellen. Die Prüfung verwendet den eingebetteten Python-Interpreter als Buildwerkzeug. Statische Imports allein beweisen keine vollständige Abhängigkeitshülle; native GUI-/Python-/Dokumenttests bleiben erforderlich.

Nach erfolgreicher Paketprüfung erzeugt `scripts/package-portable-zip.py` eine
neue Windows-ZIP mit drei relativen Start-/Ordnerlinks und leeren portablen
Daten-/Projektordnern. Das Skript blockiert Entwicklerordner, persönliche
Konfigurationsdateien und liest jeden ZIP-Eintrag
zur SHA256-Prüfung zurück. Lizenzverzeichnisse behalten ihre Upstream-Pfade.
Der Paketlauf verwendet dafür den eingebetteten Python-Interpreter; dieses
Buildskript und seine Linkvorlagen werden nicht in die Anwendung kopiert.

Die drei ausdrücklich gewählten Endnutzerbeispiele liegen versioniert unter `packaging/examples`: gekoppelte ATLAS-5-Fräse, großes 6:1-Schräggetriebe und Präzisionsschraubstock. Der ZIP-Schritt prüft ihre Manifest-SHAs und legt sie unter `Projekte/Beispiele` ab. Sie gehören nicht zu den entfernten Entwickler-Testdaten. Die Python-Buildwerkzeuge werden mit `-B`/`PYTHONDONTWRITEBYTECODE=1` gestartet, damit sie keine Bytecode-Caches in der fertig zusammengestellten Laufzeit erzeugen.


## Vertieftes Laufzeitprofil ab 0.122.0

`scripts/portable-freecad-profile.json` enthält die geprüften Paketgrenzen und
SHA256-gepinnten zusätzlichen nativen Auslassungen für FreeCAD 1.1.4/Python 3.11.
Ein anderer Hash verlangt ein neues Audit. Kern-EXEs, Kern-Pythonmodule, der
Software-OpenGL-Rückfall und benötigte VC-/ICU-/OCCT-Bibliotheken sind geschützt.
Die Python-OCC-Wrapper sind zusätzliche Bindings, nicht FreeCADs nativer Part-
Kernel. Sie werden mit unbenutzten IFC-/VTK-/SciPy-/pandas-/SymPy-/Matplotlib-
Paketen im nativen CAD-Prozess entfernt. Die separate wissenschaftliche
Pyodide-Analyse bleibt unverändert verfügbar.

`scripts/audit-native-dependencies.py` untersucht PE-Imports, verzögerte Imports
und weitergeleitete Exporte. Die expliziten dynamischen Wurzeln umfassen Qt-
Plugins, native Pythonmodule, OCCT-TK-Bibliotheken, VC/ICU und Software-OpenGL.
OpenBLAS bleibt erhalten, weil libblas/libcblas ihre Exporte dorthin weiterleiten.
Zusätzlich werden geladene Bibliothekspfade und reale native Funktionen geprüft.
Das Audit benötigt das Entwicklungswerkzeug `pefile`; es gehört nicht ins Paket.
Statische PE-Tabellen beweisen nicht jeden dynamischen Bibliotheksaufruf.
Die aktuelle Release-Pipeline führt die vier nativen Prüfungen automatisch aus.
Build-Abhängigkeit: `python -m pip install -r scripts/requirements-packaging.txt`.
Ein anderer Entwicklungsinterpreter kann mit `FORMNARO_NATIVE_AUDIT_PYTHON`
ausgewählt werden; der Endnutzer benötigt weder pip noch diesen Interpreter.

```
python -B scripts/audit-native-dependencies.py --runtime <FreeCAD-Laufzeit> --output work/freecad-dependencies.json
python -B scripts/audit-native-dependencies.py --kind converter --runtime <Konverter-Laufzeit> --output work/converter-dependencies.json
python -B scripts/audit-native-dependencies.py --kind electron --runtime <Electron-Laufzeit> --output work/electron-dependencies.json
```

Der Konverter nutzt seinen separat vorbereiteten minimalen Build und die
geprüfte Auswahl aus `converter/provenance.json`; Anleitung unter converter/README.md.
Konverter-Prüfdateien bleiben bei den externen Prüfhelfern. Electron enthält
nur `de`, `en-US`, `en-GB`; ein Start mit `--lang=fr-FR` prüft den Rückfall.
Die DLLs für Grafik-/Software-Rendering werden nicht als Compilerballast entfernt.
Java/JRE/JDK ist keine Formnaro-Laufzeitkomponente. `node_modules` bleibt komplett
außerhalb der portablen App; benötigter Frontendcode ist im Vite-Build gebündelt.

Für vollständige Neubauten ist
die vollständige, gepinnte FreeCAD-Eingabe einschließlich Quellen erforderlich;
eine bereits gekürzte Portable-Ausgabe ersetzt diese Build-Eingabe nicht.

### Windows-Diktat

`npm run setup:windows-dictation` kompiliert `backend/windows-dictation.cs` mit dem vorhandenen Windows-.NET-Framework-Compiler für x64 und erzeugt `backend/windows-dictation.exe` sowie den SHA-256-Pin. `npm run build` und der aktuelle Paketierungseinstieg bereiten den Helfer automatisch vor. Der normale Backend-Kopiervorgang nimmt die kleine EXE und den Pin in das ASAR auf; `child_process.execFile` nutzt Electrons temporäre Extraktion. Endnutzer benötigen keinen Compiler. Die C#-Quelle und Prüfhilfen gehören nicht ins portable Anwendungsarchiv.

Gezielt prüfen: `node --test tests/windows-dictation.test.cjs tests/speech.test.mjs`. Der native Prüffänger in `tests/fixtures/windows-dictation-capture.cs` kann Win+H abfangen, sodass für diesen Test keine Mikrofonaufnahme startet. Die Funktion verlangt eine aktivierte Windows-Spracheingabe, Mikrofon und Internet; Formnaro übernimmt deren Einrichtung und Spracherkennung nicht.

Quellen: [Windows-Spracheingabe](https://support.microsoft.com/en-us/accessibility/windows/use-voice-typing-to-talk-instead-of-type-on-your-pc), [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput), [Electron-ASAR](https://www.electronjs.org/docs/latest/tutorial/asar-archives).
