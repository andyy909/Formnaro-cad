# Lokale KI und Training in Formnaro

## Lokale KI im Windows-Paket

Über **KI-Chat → Lokale KI** lässt sich Qwen3-0.6B einmalig herunterladen oder aus einem Modellordner übernehmen. Die sechs Dateien einschließlich Lizenz werden unter `%LOCALAPPDATA%/Formnaro/LocalAI/Qwen3-0.6B` gespeichert. Der Download versucht die festgelegte Revision und bei Verbindungsproblemen auch den Hauptzweig desselben Anbieters. Nur die in `backend/local-ai-files.json` festgelegten Dateien mit passender Länge und SHA-256 werden akzeptiert. Die Anfragen laufen lokal. Bei Grundkörpern führt die CAD-Vorschau zur ausdrücklichen Übernahme. Andere Ergebnisse bleiben Vorschläge.

Der Windows-Bau mit `npm run package:windows` prüft den Katalog der 16 optionalen Formnaro-Adapter in `packaging/ai-modules` und das eingebettete Python 3.12.10 von python.org. `node scripts/setup-local-ai.mjs` führt diese Prüfung separat aus. Python, uv und curl werden zum Bauen benötigt. Die CPU-Pakete sind in `requirements-cpu.txt` festgelegt. Eine fehlende oder beschädigte Eingabe stoppt den Bau. Adaptergewichte, Beispielpakete, persönliche Trainingskataloge, Qwen und CUDA gehören nicht ins Archiv.

Unter **KI-Einstellungen → Qwen und 16 CAD-Module einrichten** lassen sich die Module (294 MB) von formnaro.de und das Hauptmodell von Hugging Face separat laden. Nach der Prüfung stehen beide im lokalen Profil für die Offline-Nutzung zur Verfügung.

## Eigenes Training mit automatischer Geräteauswahl

Unter **KI-Chat → Lokale KI** erscheint **CUDA herunterladen** bei geeigneten NVIDIA-Karten (CUDA-Treiber ab 13.0, unterstützte Architektur ab Ampere, mindestens 2304 MiB Speicher). Die CPU funktioniert auch ohne Download. Für den optionalen Download von PyTorch 2.14.1 mit CUDA 13.0 werden 1,99 GB übertragen und während der Einrichtung bis zu 9 GB freier Speicher benötigt. Der Download kann abgebrochen und fortgesetzt werden. Formnaro prüft Größe und SHA-256 und aktiviert die Erweiterung nach einer erfolgreichen Testrechnung unter %LOCALAPPDATA%/Formnaro/LocalAI/CUDA für Chat und Training. Der Grafiktreiber bleibt unverändert. Die bisherige CUDA-12.8-Erweiterung wird nicht übernommen. Mit älteren Treibern läuft die lokale KI auf der CPU.

1. **KI-Chat → Lokale KI → Trainingslabor öffnen** wählen. Falls Qwen fehlt, zuerst herunterladen oder den Modellordner auswählen.
2. **Formnaro 14e · Grundkörper** auswählen und unter **Eigene Beispiele** einen Satz und die passenden Maße eintragen. Im Labor lassen sich Quader, Kugeln, Zylinder und Anfragen ohne Einzelbefehl als Beispiele speichern. Für die Weiterarbeit an Fachmodulen gibt es außerdem das Paket **Formnaro 14e · DE/EN**.
3. Der Probelauf trainiert mit vier generierten Beispielen und den ausgewählten Wiederholungen eigener Beispiele. Vier getrennte Aufgaben prüfen den gespeicherten Stand vor und nach dem Training. Für eine breitere Prüfung einen größeren Lauf auswählen. Bei 400 oder mehr Grundkörperbeispielen prüft das Labor 80 feste und 32 zusätzliche Kontrollaufgaben. Größere Läufe können Stunden dauern.
4. Jeder abgeschlossene Trainingslauf erzeugt eine eigene Version im Datenordner unter `KI-Training`. Im Dialog **Lokale KI** lässt sich diese Version auswählen. Eigene Module ersetzen dort die entsprechenden Teile des mitgelieferten Pakets. Die übrigen Fachmodule bleiben aktiv. **Formnaro 14e · Original** verwendet wieder den Auslieferungsstand.

Beim Laden und beim Training prüft Formnaro CUDA, nativen BF16-Support und freien Grafikspeicher. Eine Testrechnung prüft das Gerät mit dem meisten freien Speicher zuerst. Für das Training werden mindestens 2304 MiB frei vorausgesetzt, für Anfragen 1792 MiB. Bei fehlender Unterstützung läuft das Modell auf der CPU in FP32. Bei erkannten CUDA-Laufzeitfehlern wird der Auftrag einmal auf der CPU neu gestartet. Im portablen Trainingslabor bleibt es auf beiden Geräten bei einem Beispiel je Lernschritt. Das Gerät wird im Lauf angezeigt. Modellgewichte und CAD-Prüfungen laufen lokal. Ein abgebrochener Lauf wird nicht als Version veröffentlicht.

## Separates CUDA-Diagnoselabor

Der Windows-Quellstart mit `--formnaro-diagnostics` und der Umgebungsvariable `FORMNARO_TRAINING_HOME` aktiviert im KI-Testlabor „KI trainieren“. Für die lokale Vorschau auf einem anderen PC ist folgende externe Laufzeit nötig.

- Das Trainingsverzeichnis enthält `.venv/Scripts/python.exe` mit Python 3.12 und den Paketen in requirements.txt. Die getestete CUDA-Ausgabe von PyTorch stammt aus dem cu130-Index. Die GPU muss CUDA und BF16 unterstützen.
- Im Unterordner `Qwen3-0.6B` steht das vollständige lokale Basismodell mit Tokenizer und Lizenz. Erprobt wurde [Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B/tree/c1899de289a04d12100db370d81485cdf75e47ca). Das Labor lädt keine Gewichte selbst herunter. Die Laufzeit muss aus vertrauenswürdiger Quelle stammen.
- `FORMNARO_DIAGNOSTIC_HOME` auf ein eigenes, beschreibbares Testprofil setzen. Den Renderer aus dem Repository mit Vite bauen und Electron mit dem genannten Argument starten. Ein Profil nur in einer Instanz öffnen.

Lokale Windows-Testpakete können nach `copyPortableApp` und vor dem Packen von `app.asar` mit `stageLocalTraining({ source, stage, resources, home })` aus `scripts/stage-local-training.mjs` ergänzt werden. Den Paketbau mit Node und `--experimental-vm-modules` ausführen. Die vier absoluten Pfade bezeichnen Quellordner, vorbereiteten App-Ordner, den Ressourcenordner der separaten Installation und das lokale Trainingsverzeichnis. Python und das Basismodell bleiben extern. Die lokalen CAD-Worker liegen mit ihren Abhängigkeiten unter `resources/local-training`. Diese Rechnerkonfiguration und das Testprofil gehören in keine öffentliche Ausgabe. Das Diagnoseprofil bleibt vom persönlichen CPU-Labor getrennt.

Die kombinierte Ausgabe startet in der CAD-Ansicht. Über das Zahnrad im KI-Chat und **KI-Testlabor öffnen** gelangt man zu **KI trainieren**. Erst beim Öffnen lädt das Labor das Modell. Die Adapter liegen im Diagnoseprofil unter `data/KI-Training`. Mit einem eigenen Profil bleiben spätere Trainingsläufe von anderen Installationen getrennt.

Der Renderer übergibt eine eingeschränkte Auswahl an das Hauptfenster-IPC. Es startet den festen Trainer isoliert ohne Shell, mit lokaler Transformers-Ausführung. Trainings- und Prüfsätze sowie Modelle bleiben unter `data/KI-Training` im Diagnoseprofil. Einzelanfragen werden nur vorübergehend für die Ausführung abgelegt. Beispieltexte können vertrauliche Angaben enthalten. Beim Weitergeben eines Adapters nur die beabsichtigten Dateien auswählen.

## Bedienung

Ein Ausgangsmodell auswählen, die neue Version benennen und die Anzahl automatisch erzeugter Beispiele sowie die Zahl der Durchgänge festlegen. Gespeicherte eigene Beispiele werden mit der gewählten Häufigkeit pro Durchgang beigemischt. „Auslassen“ deaktiviert sie für einen Lauf. Keine automatisierte Übernahme von Projektinhalten. Ein Beispiel für eine Importdatei ist

```json
[
  {"text":"Aufspannblock 331 x 25 x 48", "type":"box", "size":[331,25,48]},
  {"text":"Distanzbolzen Ø13, Länge 133", "type":"cylinder", "size":[13,13,133]},
  {"text":"Erzeuge einen Hohlkörper", "type":"skip"}
]
```

Die Eingabeprüfung kontrolliert die Struktur und sperrt doppelte Sätze, reservierte Prüftexte und positive Prüfkörper. Die fachliche Richtigkeit eigener Trainingslabels bleibt beim Nutzer. Die Funktion ist auf einen neuen Einzelkörper in ganzen Millimetern begrenzt. Ein Auftrag außerhalb dieser Spezialisierung soll `null` ergeben. Das ändert die Modellierfreiheit des allgemeinen CAD-Agenten nicht.

## Wachsende Modelle ab r3

Unter „Ausgangsmodell“ einen fertig trainierten Grundkörper-Adapter auswählen. Unter „Was soll die KI lernen?“ entweder weitertrainieren oder ein verfügbares Modul ergänzen. Beim ersten Anbau trainiert das Labor jedes Fachmodul auf einer frischen Kopie der lokalen Qwen-Gewichte und speichert nur den neuen Adapter. Es übernimmt dazu keine persönlichen Grundkörperbeispiele. Für den zweiten Anbau den Stand mit dem ersten Modul auswählen. Die Reihenfolge ist frei. „Neu trainieren“ erstellt eine neue Kombination mit einer frisch trainierten Version nur des gewählten Fachmoduls. Der bisherige Zweig bleibt verfügbar. Pro Art wird die jeweils letzte Version genutzt. Eine Kombination benötigt neben Qwen den gewählten Grundkörper-Adapter und alle referenzierten Fachadapter. Die Ordner müssen zusammen erhalten bleiben.

Zwei Fachmodule behandeln Durchgangsbohrungen und Sacklöcher an einer 100 × 80 × 30 mm großen Laborplatte. Der Schnitt liegt mittig und verläuft von oben nach unten. Zulässig sind ganze Millimeter, Ø 2–24 und Sacklochtiefe 1–29. Die Laborantwort enthält `op=drill`, `diameter` und `depth` (0 bedeutet Durchgang). Das Format ist ein Prüfauftrag für den isolierten CAD-Kern. Mit „Antwort erzeugen“ wird ausschließlich die Ausgabe angezeigt.

Das Gewindemodul ab r4 modelliert wahlweise einen Gewindestab oder eine Rundmutter mit Innengewinde. Die Antwort enthält `op=thread`, `kind` (external oder nut), `diameter`, `pitch`, `length` und `hand` (left oder right). Die zulässigen Größen und Steigungen in Millimetern stehen in `thread-pitches.json`. Ohne Steigungsangabe ist der erste Wert das Lernziel. Länge bzw. Höhe 4–24 mm in ganzen Millimetern, ein Gang, Außendurchmesser der Mutter zweimal Nenndurchmesser. Keine Fase, keine Passungszugabe und kein Schneiden in vorhandene Teile. Die Prüffälle aus `threads.json` sind von den Übungen getrennt. Auch ihre gültigen Parameterkombinationen werden ausgespart.

Die Eingabeprüfung verwirft Ausgabeformate und Maße außerhalb des Bereichs sowie erkennbare Widersprüche zu ausdrücklichen Angaben. Eine verworfene Antwort bleibt ein Fehler, sie zählt auch bei negativen Aufgaben nicht als korrektes `null`. Die Erkennung ist unvollständig. Der CAD-Prüfer vergleicht Volumen, Außenmaße und Profilradien an sechs Winkel- und Höhenpositionen. Bei M8 × 1,25 bevorzugt er die linke Helix, da das direkte rechte Profil im Labor fehlschlagen kann. Falls nötig spiegelt er einen Gegenlauf an der XZ-Ebene. Die fertige Geometrie muss dieselben Prüfungen einschließlich Drehrichtung bestehen. Das ist keine Norm- oder Fertigungsprüfung. Die interaktive Einzelfrage zeigt nur eine Modellantwort.

Das Hauptprogramm rekonstruiert die aktiven Module aus der gespeicherten Elternkette. Jede Version hat höchstens ein Modul je Art. Die Worterkennung in `module_runner.py` prüft bei aktivem Positionsmodul zuerst auf Kernlöcher und Koordinaten, danach auf benannte Gewindeschnitte und belässt gewöhnliche Bohrungen bei den Bohrmodulen. Sonst wählt sie bei entsprechendem Auftrag den Gewindeadapter und für die übrigen Aufgaben den Grundkörper-Adapter. Nur der zuständige Adapter erzeugt den Befehl mit den Maßen. Die Auswahl ist regelbasiert und kann Formulierungen missverstehen. Bei Erweiterungen zusätzlich zum Trainingsgenerator die Zuordnung, Typ- und Werteprüfung, den nativen Geometrieprüfer, unabhängige Aufgaben und den Eintrag in Backend und Ansicht ergänzen. Es gibt keinen freien Code-Import.

Beim Anbau vergleicht das Labor die bisherige mit der erweiterten Kombination. „Nur prüfen“ vergleicht bei einem modularen Stand den Grundkörper-Adapter allein mit der ausgewählten Kombination. Beide Prüfungen umfassen 80 feste Aufgaben, 48 zusätzliche gültige Grundkörper und 24 Fälle je beteiligtem Fachmodul. Das Labor zählt exakt gleiche Ausgaben sowie verlorene und neue Treffer. Beim Bohren prüft der CAD-Kern am realen Differenzkörper Volumen, Außenmaße, freien Bohrkanal, Lochrand und Restboden bzw. Durchbruch. Treffer und Geometrienachweis werden separat ausgewiesen. Die Laborergebnisse geben keine Projektänderungen frei.

### Gewindeschnitte ab r5

Die Erweiterung `tap` steht für ein mit Gewinde versehenes Durchgangs- oder Sackloch im bezeichneten Teil. Sie verwendet zwei vorhandene, versetzt platzierte Volumenkörper aus `tap-parts.json` mit einer außermittigen Durchgangsbohrung. `node ai/training/build-tap-parts.mjs` erzeugt diese Prüfdaten aus den CAD-Rezepten neu. Die Angabe „Platte“ oder „Block“ zusammen mit einem Gewindehinweis hat Vorrang vor den übrigen Modulen. Der Adapter lernt `op`, `target`, `diameter`, `pitch`, `depth` und `hand`. Bei Widersprüchen verwirft der Prüfer den Vorschlag. Das zählt als Fehler. Bei Einzelaufträgen prüft das Labor einen gültigen Vorschlag an einer Kopie. Nur die Modellantwort, die Messung und der Prüfstatus werden angezeigt.

- M4, M5, M6, M8, M10 und M12 mit den Steigungen der Gewindetabelle. Ein Gang, mittig von oben. Tiefe 0 bezeichnet Durchgang. Sacklöcher ab 4 mm in ganzen Millimetern, mit mindestens 1 mm Restboden. Das sind Laborgrenzen.
- Der native CAD-Kern lädt nur den adressierten Körper, zieht den positionierten Gewindeschneider ab und prüft das Ergebnis. Prüfgrößen sind Körperzahl, Lage, Außenmaße, abgetragenes Volumen, sechs Profilproben, Restboden, Öffnung und Erhalt der vorhandenen Bohrung. Das zweite Bauteil bleibt im Speicher unverändert. Kein Schreibzugriff auf Projekte. Die Stichproben sind keine vollständige Prüfung beliebiger Modelle.
- Bei aktivem Schnittmodul laufen für jede Kombination zusätzliche Sprachprüfungen in `transfer.py`. Alle fünf Adapter zusammen ergeben 224 Laboraufgaben und 104 weitere Formulierungen vor und nach dem Training. Unter „Nur prüfen“ bleibt der Vergleich mit dem Grundkörper-Adapter erhalten. Die zusätzlichen Formulierungen werden nicht als CAD-Tests gewertet.
- Bei einer neuen Version des Schnittmoduls steuert die Verteilung der Fehler aus der Vorprüfung die Häufigkeit von Durchgangsgewinden, Sacklöchern und Grenzfällen. Die Beispiele werden frisch erzeugt, die Prüftexte und positiven Zielkombinationen aus beiden Sätzen sind ausgeschlossen. `tap-focus.json` enthält die Verteilung und die abschließenden Fehlerzahlen. Das Labor trainiert keinen weiteren Lauf ohne Startauftrag.
- Die Ergebnisansicht vergleicht bei direkt aufeinanderfolgenden Versionen die alten Aufgaben zusätzlich mit dem Stand vor dem Anbau des Moduls. `transfer.json` wird nur bei übereinstimmenden Aufgaben einbezogen. So bleiben auch von einem Vorgänger geerbte Fehler sichtbar.
- Nächste Ausbaustufen sind positionsbezogene Schnitte, bestehende Kernlöcher, ausgewählte Flächen und eine Vorschau für echte Projektteile. Vor Projektänderungen müssen Ziel, Sperren, Revision, Geometrie, Rückgängig und unabhängige Freigabe geprüft werden.

### Bohrpositionen und Kernlöcher ab r6

Das Fachmodul `xy` liest absolute X- und Y-Werte in ganzen Millimetern auf der Oberseite der Prüfplatte (80 × 60 × 10 mm, Ursprung links unten). Die Datei `xy-part.json` enthält den Volumenkörper, der sich mit `node ai/training/build-xy.mjs` neu erzeugen lässt. Es gibt keinen Zugriff auf das geöffnete Projekt.

- `bore` enthält x, y, diameter (2–12) und depth (0 für Durchgang, 1–9 für Sackloch). Zum Rand und zu Nachbarbohrungen bleibt mindestens 1 mm Material.
- `pilot` enthält x, y, diameter (6, 8, 10) und hand (left oder right). Die Prüfplatte verwendet für diese Regelgewinde die Kernlochdurchmesser 5, 6,8 und 8,5 mm. Die vierte Bohrung mit Ø6 passt zu keinem dieser drei Fälle. Nur Durchgangsgewinde sind vorgesehen.
- Das Modell liefert einen Vorschlag oder null. Der Parser gleicht Maße und Angaben ab. Erst der CAD-Kern misst die vorhandenen zylindrischen Bohrungen am tatsächlichen Körper und prüft den Auftrag. Er kontrolliert nach dem Schnitt u. a. Materialabtrag, Profil und Nachbarbohrungen. Die Laborwerte sind keine Fertigungsfreigabe.
- Mit den ersten sechs CAD-Modulen laufen 248 Laboraufgaben und 124 zusätzliche Sprachtests. Bei mindestens vier aufwendigen Gewindeoperationen verteilt der Geometrieprüfer die Arbeit je nach freiem Speicher und CPU auf bis zu vier unabhängige Kernel. Jede Antwort wird ihrer ursprünglichen Aufgabe zugeordnet.

### Plattenbezug ab r7i

Unter „Ausgewähltes Modell ausprobieren“ wählt man „Plattenbezug“. Das Fachmodul datum bekommt erst den Auftrag, dann die gemessenen Abstände und Kennungen der drei parallelen Flächenpaare und bei Bedarf eine nach lokalem X sortierte Liste der Achsen. Die KI wählt Werkzeug, Bezugsfläche und Ziel. Bei gleichem Abstand zweier Paare ist eine eindeutige Orientierung nicht gesichert. In diesem Fall folgt eine Rückfrage. Die Software prüft die Auswahl unabhängig. Es gibt keinen Schreib- oder Vorschaubefehl in diesem Modus.

Der CAD-Worker liest STEP-Einzelteile bis 2 MiB. Unterstützt sind Rechteckplatten mit sechs ebenen Außenflächen, unterschiedlichen Seitenlängen und höchstens vier vollständigen, getrennten zylindrischen Durchgängen durch die beiden Breitseiten. Der Winkel zum Lot liegt zwischen 0 und 60 Grad. Blindlöcher, Stufen und Ausschnitte sind in diesem Messmodus ausgeschlossen. Die Richtung der Messung von oben nach unten ist eine Konvention, die Fertigungsrichtung wird aus STEP nicht abgeleitet.

Lokales +Z zeigt entlang der Normalen zur Breitseite mit positiver Welt-Z-Komponente. Bei Gleichstand entscheidet Y, dann X. Lokales +X folgt der langen Kante mit positiver X-Komponente, dann Y, dann Z. +Y ergibt sich aus dem Kreuzprodukt Z × X. Nullpunkt ist die untere Ecke mit den kleinsten lokalen Koordinaten. Die Öffnungen werden durch Schnitt der Zylinderachse mit den Plattenebenen ermittelt. Kontrolliert werden auch die seitliche Materialgrenze, Innen- und Außenpunkte der Zylinder sowie das analytisch erwartete Volumen. Die UI zeigt die Achsen im lokalen XY-System mit dem Eintritt als Ellipse und gestricheltem Austritt. Für Tests siehe datum.test.mjs.

### Bauteilprüfung ab r7h

Bei einem lokalen Paket mit „survey“ steht im Trainingsbereich die Bauteilprüfung zur Wahl. Sechs Muster werden im CAD-Worker gebaut, als STEP geschrieben und wieder eingelesen. Alternativ kann man eine einzelne lokale STEP-Datei bis 2 MiB über die Dateiauswahl als Kopie einlesen. Geometrie, Pfad, Name und Musterkennung gelangen nicht in den Modellauftrag. Das Labor speichert keine Eingabedatei und kann weder das geöffnete Projekt noch die Quelle bearbeiten.

Das Modell wählt anhand des freien Texts zunächst Außenmaße, Lochbild, Wandstärke oder die Messung eines bestimmten Merkmals. Bei einem Zielauftrag erhält es die nach X sortierten Achsen mit Kennung, Durchmesser und Lage der Öffnung. Es fordert daraufhin eine Messung des Profils oder Stegs, eine radiale oder axiale Änderungsprüfung, eine Rückfrage oder einen Stopp an. Für Änderungen folgt die Messung von Zuwachs, Sperre und Reserven. Die Reserve ist der Abstand zur Laborgrenze von 1 mm. Negative Werte unterschreiten die Grenze. Das Modell kann einen Stopp mit Grund oder die Vorschau am gewählten Ziel vorschlagen. Der Worker prüft die Auswahl und jede Grenze unabhängig.

Außenmaße gelten für einen einzelnen Volumenkörper. Der Profilvergleich unterstützt achsparallele Rechteckplatten mit höchstens fünf vollständigen, zur Z-Achse parallelen zylindrischen Bohrungen und einfache stehende Hülsen. Als Steg gilt der kleinste projizierte XY-Abstand zum Rand oder zu einer weiteren Bohrung. Die Geometrie wird über Volumen und Schnittmenge gegen einen aus Messwerten rekonstruierten Körper geprüft. An der Vorschau werden die Achsen, die offene Seite, der Boden, die übrigen Löcher und das Abtragsvolumen nachgemessen. Die Grenzen des Versuchs sind keine Fertigungsfreigabe. STEP enthält hier keine bearbeitbare Projekt- oder Sperrhistorie. Die Sperre wird in der Oberfläche für die Laborkopie gesetzt.

Die bisherige Aufgabenreihe läuft unverändert. Separate Prüfwerte liegen pro Modell unter survey-score.json und survey-results.json. Mit node --test ai/training/survey.test.mjs lassen sich die Werkzeuge ohne Modell testen.

### Szenenübungen ab r7g

Ein Modell mit dem Adapter `workshop` bietet beim Einzelauftrag 54 editierbare Übungen in sechs Gruppen. Die Auswahl gibt nur eine Ausgangsszene und den änderbaren Auftrag vor. Der Adapter sieht den Szenentext und den Auftrag. Er liefert eine JSON-Liste mit der Operation und den gelesenen Zahlen oder `null`. Der reguläre Einzelauftrag behält seine Modulwahl. Bei einer offenen Hülsenfrage trägt der nächste Auftrag Außenmaß und Länge mit. Ein Szenenwechsel setzt die Rückfrage zurück.

`workshop.py` übergibt den Vorschlag an einen eigenen Worker. `workshop.mjs` prüft unter anderem die Szene, die Reihenfolge der Zahlen und Einheiten. `workshop-geometry.mjs` erzeugt temporäre CAD-Körper und misst unter anderem Bohrungen, Abträge, Profile und STEP-Rückimporte. Bewegungen sind vereinfachte Rechenmodelle. Quellen, Änderungsverlauf, Sperren und Revisionen sind Übungsdaten. Es gibt keine Verbindung zu offenen Projekten oder Geräten.

Die 54 Aufgaben gehören nicht zur bisherigen Vergleichsreihe. Die gespeicherten Werte eines Modells kommen aus `workshop-score.json`. Die zugehörigen Einzelfälle stehen im jeweiligen Modellordner in `workshop-results.json`. Die Prüfwerkzeuge lassen sich unabhängig vom Modell mit `node --test ai/training/workshop.test.mjs` prüfen.

### Distanzhülsen ab r7f

Das optionale Modul `sleeve` erkennt eine offene, zylindrische Hülse aus einem deutschen oder englischen Auftrag. Die Beispielknöpfe zeigen Innenmaß und Wandstärke. Erlaubt sind ganze Millimeter mit Außen-Ø 12–60, Länge 5–80, Innen-Ø ab 4 und mindestens 1 mm radialer Wand. Mit expliziter Wandstärke berechnet der CAD-Prüfer den Innendurchmesser als Außenmaß minus doppelte Wandstärke. Das Modell liefert die angegebenen Felder. Bei der Kurzform Ø24/16 × 32 steht das Außenmaß zuerst.

Die Eingabeprüfung vergleicht Feldwerte und Einheit mit dem Originaltext. Nur einzelne einfache Hülsen sind vorgesehen. Unbekannte Zusätze, Maßkonflikte oder fehlende Angaben können den Vorschlag blockieren. Keine Projektänderung oder automatische Rückfrage für Hülsen. Die Geometrieprüfung misst einen separaten Differenzkörper, kontrolliert Außenmaße, Volumen, die offene Achse und Material beiderseits der Mantelflächen. Zum bisherigen Satz kommen 24 feste Aufgaben hinzu, mit allen CAD-Modulen insgesamt 272 sowie 124 Sprachtests. Ein abgelehnter Modellfehler zählt separat von einem korrekt erlernten Stopp.

### Freie Formulierungen ab r7

Beim Ersetzen von `xy` lädt der Trainer den aktuell ausgewählten Positionsadapter trainierbar auf dem lokalen Basismodell. Er schreibt eine eigenständige Folgeversion mit niedrigerer Lernrate in einen neuen Ordner. Alle Vorgänger bleiben unverändert. Die übrigen Modularten behalten ihr bisheriges Trainingsverfahren.

Die erste Hälfte der Prüfung verwendet die aktiven Adapter vor dem Training, die zweite die neue Kombination. Ab 1.600 Übungen verwenden 30 % der Aufgaben die bisherigen Aufgabentypen mit neu erzeugten Werten. Die restlichen 70 % verteilen sich auf freier formulierte Befehle und Beispiele für unvollständige oder widersprüchliche Eingaben. Bei 400 Übungen verwendet das Labor eine kurze Korrekturrunde. 160 Beispiele stammen aus der regulären Mischung, 240 wiederholen Kurzformen, geänderte Wortstellung und Konflikte zwischen Bohrtiefe und Durchgang. Das Antwortformat bleibt JSON oder null. Eine ungültige oder vom Parser abgefangene Antwort zählt als Fehler.

Zusätzlich zu den 372 Aufgaben ohne Hülsen bleiben 44 Texte in `xy-language.json` einzeln abfragbar. Die ersten zwölf sind Wiederholungen, danach folgen 16 ausführbare und 16 unklare Aufträge. Weder die Texte noch die gültigen Zielkombinationen dürfen im Übungssatz enthalten sein. Bei einer neuen XY-Version vergleicht das Labor die Antworten einzeln mit dem direkten Vorgänger und speichert das Ergebnis separat in `xy-language.json` im jeweiligen Laufordner. Die getrennte Wertung enthält keine CAD-Punkte. Der Vergleich mit den anderen Modulen bleibt unverändert.

### Gezielte Rückfragen ab r7a

Der separate LoRA-Adapter `clarify` wählt bei Bohrungen und vorhandenen Kernlöchern ein Feld (X, Y, Durchmesser, Tiefe, Durchgang oder Sackloch, Gewindegröße oder Widerspruch) oder null. Er liefert keine Geometriebefehle. Die deutschen Fragen sind in `clarify.py` hinterlegt. Bei vollständigen Aufträgen bleiben die bisherigen Fachmodule zuständig. Vor einer Rückfrage prüft `gaps`, ob die vorgeschlagene Angabe wirklich fehlt. Bei unsicherer Ausgabe hält das Labor den Befehl zurück. Eine Antwort ergänzt den sichtbaren Einzelauftrag. Die KI prüft ihn erneut. Widersprüche sind im Auftrag selbst zu korrigieren. Keine automatische Projektänderung.

Die 48 separaten Fälle in `clarify.json` bewerten die direkte Ausgabe vor der Eingabeprüfung. Ohne Rückfragemodul gilt „keine Frage“ als Ausgangszustand. `clarification.json` enthält den Vergleich je Stand. Die CAD-Bewertung bleibt davon unabhängig und vergleicht die direkten Ausgaben der bisherigen Module. Beim Anbau an ein Positionsmodul werden auch die bisherigen 44 einzeln formulierten Aufgaben wiederholt. Die neue Funktion ist nur im lokalen Diagnosestart verfügbar.

### Mehrere Rückfragen ab r7b

Das separate LoRA-Modul `dialog` setzt `clarify`, `xy`, `through` und `blind` voraus. Es gibt eine geordnete Liste fehlender Angaben zurück. Das Labor prüft die Menge gegen den Auftrag, fragt einzeln und ergänzt nur validierte Antworten. Bei ausdrücklich freier Position werden die beiden eingegebenen Koordinaten anstelle des Platzhalters eingesetzt. Erst der vollständige Auftrag geht an das CAD-Modul. Bearbeiten, Modellwechsel oder Abbrechen beendet die Fragerunde, Abbrechen stellt den Ausgangstext wieder her.

Bei einer unpassenden Liste darf `clarify` nur übernehmen, wenn es dieselben Lücken erkennt. Andernfalls bleibt der Auftrag stehen. Die 32 Fälle aus `dialog.json` bewerten die direkte Feldauswahl vor den Prüfungen. Die Dialoge im Laborfenster bestehen aus einzelnen Antworten. Eine gleichzeitige Korrektur mehrerer Angaben erfolgt im Auftragsfeld. Das Labor arbeitet mit Prüfkörpern.

### Kombinierte Antworten ab r7c

Das zusätzliche Modul `reply` setzt `dialog` voraus. Es verarbeitet Antworten innerhalb einer offenen Fragerunde. Der lokale Aufruf mit `mode: "ask", reply: true` liefert ausschließlich die vorgeschlagenen Felder als JSON. Hier steht `depth: 0` für Durchgang und `thread` für die Gewindegröße. Findet das Modell bei zwei ausdrücklich benannten Achsen keine Werte, kann es dieselben Koordinaten einmal mit einem Komma als Trennzeichen lesen. Die Prüfung verwendet immer den ursprünglichen Wortlaut. Der Aufruf kann selbst keine Geometrie erzeugen. Das erneute Trainieren dieses Moduls setzt den gewählten Adapter mit reduzierter Lernrate fort. Ein Viertel der Übungen verwendet die allgemeine Mischung. Der Rest übt kurze Antworten, Korrekturen und mehrdeutige Angaben.

- Ein einzelner Wert zur aktuellen Frage darf wie bisher direkt übernommen werden. Bei mehreren Angaben werden die Modellwerte mit den tatsächlich genannten Maßen und ihren Bezeichnungen abgeglichen. Fehler verwerfen die gesamte neue Antwort. Die bisherige Eingabe bleibt erhalten.
- Offene Felder ergeben sich aus dem Frageplan und den bereits bestätigten Antworten. Bei zusätzlich genannten freien Koordinaten auf einer Platte sind beide Achsen nötig. Die Reihenfolge der Antworten spielt keine Rolle. Erst nach der letzten Angabe wird der Auftrag an das CAD-Modul weitergegeben.
- Der Zusatz „Korrektur“ kann im laufenden Dialog eine frühere Antwort ersetzen. Schon im ursprünglichen Auftrag festgelegte Maße werden im Auftragsfeld bearbeitet. Eine manuelle Änderung beendet die bisherige Fragerunde.
- `reply.json` misst 48 direkte Modellantworten, auch solche, die die Eingabeprüfung nachträglich abweist. Bei mehreren Versionen vergleicht das Labor gleiche Aufgaben mit dem Vorgänger. Die lokalen Dialogtests laufen mit `node --test ai/training/reply.test.mjs ai/training/clarification.test.mjs`.

## Zweisprachige Einzelaufträge

Die lokale Kombination DE/EN versteht deutsche und englische Einzelaufträge für Grundkörper, Bohrungen, Gewindeteile, Gewindeschnitte und Bohrpositionen. Die sechs CAD-Adapter werden mit beiden Sprachen nachtrainiert. Die Systemanweisung und das JSON-Format bleiben gleich. `module_runner.tool_terms` vereinheitlicht englische Fachbegriffe nur für die Auswahl des Werkzeugs und die bestehenden Eingabeprüfungen. Die Adapter sehen den Originalsatz. Die Hilfsfunktion liefert weder Maße noch eine fertige Aktion.

Das optionale englische Dialogpaket setzt auf vorhandenen Modulen für Durchgang, Sackloch und Bohrposition auf. Seine Adapter heißen `clarifyEn`, `dialogEn` und `replyEn` und werden in dieser Reihenfolge als eigene Modulstände ergänzt. Die bisherigen drei deutschen Dialogadapter bleiben erhalten. Die regulären Übungsgeneratoren im Labor sind deutschsprachig. Die englischen Adapter kommen als lokal trainiertes Paket über die Modellaktualisierung.

Für englische Bohrungen und Kernlöcher wählt `english_dialog.py` einen Adapter für eine oder mehrere fehlende Angaben. Der vollständige Originaltext geht an das Modell. Die Antwort muss mit allen erkannten Lücken übereinstimmen. Der Dialog erhält `language: "en"` und formuliert die Fragen aus festen Texten. Einfache Antworten wie „5 mm“ werden direkt geprüft. Bei kombinierten Antworten müssen die erkannten Zahlen und ihre Zuordnung mit einer unabhängigen Prüfung übereinstimmen. Bei Änderungen an früheren Antworten „Correction“ verwenden. Die letzte Antwort vervollständigt den Auftrag. Bei frei gewählten Koordinaten setzt das Labor beide Werte ein und kann einen einfachen Satz kürzer formulieren. Bei einer erfolglosen einfachen Kernloch-Anfrage kann das XY-Modul dieselben Werte noch einmal mit deutschem Wortlaut erhalten. Die Eingabeprüfung verwendet den englischen Auftrag. Die übrige Oberfläche und die allgemeinen CAD-Meldungen sind deutsch.

`english-dialog.json` enthält den getrennten Vergleich der englischen Rohantworten. Die zugehörigen Gespräche und Geometrieergebnisse stehen im letzten Modul unter `english-flows.json`. Diese Prüfung ist nicht Teil der wiederholbaren CAD-Aufgaben. Maße in ganzen Millimetern angeben. Die Laborgrenzen der Werkzeuge gelten für beide Sprachen.

`test_bilingual.py` prüft die Übergabe des Originaltexts, die Werkzeugwahl und das Abweisen widersprüchlicher Angaben. Bei Vergleichen alte Gewichte und bisherige Modulwahl, alte Gewichte mit erweiterter Modulwahl und nachtrainierte Gewichte getrennt auswerten. Ein blockierter ungültiger Befehl gilt weiterhin als Modellfehler.

## Lokale Modellupdates

Der Starter und das Diagnoseprofil bleiben gleich. Beim ersten Öffnen wird wie bisher der jüngste lokal verfügbare Modellstand ausgewählt. Im offenen Trainingsbereich prüft das Labor im Leerlauf alle zehn Sekunden den Profilordner. „KI-Updates suchen“ löst die Suche sofort aus. Die Suche lädt nichts aus dem Internet. Ein bereits im Labor abgeschlossenes Training erscheint direkt.

„Update übernehmen“ lädt den angebotenen Stand mit dem vorhandenen Modellprozess. Erst nach erfolgreichem Laden ändert sich die Auswahl. Bei offenen Rückfragen oder laufenden Aufträgen ist der Wechsel über das Update gesperrt. Unter „Ausgangsmodell“ bleibt der vorherige Stand zum Vergleich verfügbar. Die Auswahl gilt für das laufende Labor.

Bei externer Bereitstellung im eigenen Diagnoseprofil erhält jeder Lauf eine neue UUID. Vorhandene Gewichte und Elternordner erhalten. Zuerst Gewichte, Konfiguration und Prüfdateien ablegen, dann die fertige `record.json` atomar sichtbar machen. Bei einer zusammengehörigen Modulkette die neuen Datensätze von der jüngsten Version rückwärts bereitstellen, den ersten neuen Elternstand zuletzt. So kann die Suche alle neuen Abhängigkeiten gemeinsam auflösen. Sie prüft u. a. Kennung, Dateigröße, Prüfdaten und die Modulzuordnung. Die eigentliche Kompatibilität der Gewichte prüft der Modellprozess beim Laden. Nur lokale, vertrauenswürdige Trainingsstände verwenden.

Geänderte Gewichte der unterstützten Module benötigen keinen Programmneustart. Neue Werkzeugtypen, Änderungen an der Eingabeprüfung oder am Trainer können ein Update der Laborsoftware erfordern. Der Windows-Paketstarter und die stabile Installation sind davon unabhängig.

## Gezielte Korrektur eines Modellpakets ab r7e

Ein nachtrainierter Grundkörper kann in einem gespeicherten Trainingsdatensatz mit `inheritModules: true` auf das bisherige Paket zeigen. Seine eigene Kennung ersetzt den Grundkörper. Die übrigen Adapter werden wie bisher über die Elternkette aufgelöst. Die Auswahl der bisherigen Version bleibt unverändert. Ein Paket mit dieser Markierung braucht die Laborversion r7e oder neuer. Die Schaltfläche „Nur prüfen“ vergleicht weiterhin den Grundkörper allein mit dem Paket. Für einen direkten Vorher-Nachher-Vergleich sind die gespeicherten Läufe heranzuziehen.

Beim Nachtraining pro Fachgebiet die ursprünglichen Prüfsätze aussparen, neue Beispiele und Gegenbeispiele mit bisherigen Aufgabenarten mischen, die gespeicherte Version neu laden und gewonnene und verlorene Treffer getrennt zählen. Eine erfolgreiche Geometrieprüfung allein bestätigt noch keine Übereinstimmung mit dem Auftrag.

## Speicher für Einzelaufträge ab r7d

Beim Öffnen der Trainingsansicht und bei der Modellauswahl lädt `prepare` die Gewichte der ausgewählten Adapter in fixierten Arbeitsspeicher. Gemeinsame Versionen bleiben beim Wechsel erhalten. `backend/ai-resident.cjs` spricht über Standardein- und -ausgabe mit `runner.py --resident`. Der Prozess hält das Grundmodell auf der GPU. Für `ask` kopiert `resident.py` nur bei einem Wechsel die passenden Gewichte aus dem RAM in den wiederverwendeten GPU-Speicher für einen Adapter. Formate und Abmessungen müssen passen. Geänderte Gewichte bekommen eine neue Modellkennung.

Die Anzeige misst die Gewichte und die letzte Übertragung. Der gesamte Prozess benötigt zusätzlichen Speicher. Beim Schließen der Trainingsansicht beendet `release` den Prozess. Trainings- und Testreihen warten auf dessen Ende und laufen separat. Skripte mit `createTraining` und Einzelanfragen rufen in `finally` immer `await lab.release()` auf.

## Auswertung für Grundkörper ohne Fachmodule

Ein Trainingslauf misst den Ausgangszustand, optimiert LoRA-Gewichte und lädt sie für die Schlussprüfung von der Platte neu. Ein neuer Adapter übernimmt gegebenenfalls den Elternadapter, nicht den Optimierer. Erst das abgeschlossene record.json macht die Version auswählbar. Jede Version hat einen separaten Ordner. Eigene Beispiele und die tatsächlich verwendete Reihenfolge vor dem Mischen stehen in plan.json bzw. examples.json. Die Wiederholungen zählen zu den verarbeiteten Beispielen. Das Vortraining von Qwen ist in den Zählern nicht enthalten.

48 Grundaufgaben und 16 Paare ergeben 80 bekannte Entwicklungsaufgaben. Hauptmetrik ist exakt passendes JSON nach dem Parsen. Kein Befehl zählt nur als korrektes JSON-null. Ein Paar zählt nur bei zwei Treffern. Der Worker konstruiert strukturkonforme Vorschläge aus Typ und Größe im CAD-Kern und prüft Körperzahl, Volumen und Außenmaße. Die Projekt- oder Befehlstransaktion wird nicht ausgeführt. Die Entwicklungsaufgaben eignen sich zur Fehlersuche. Für Aussagen über Generalisierung einen unveröffentlichten, getrennten Prüfsatz mit anderen Formulierungen vorsehen.

Ab r2 fließen etwa 40 % der automatisch erzeugten Übungssätze in Paare ein. Zu einem erlaubten Auftrag kommt jeweils ein ähnlicher Auftrag außerhalb der Spezialisierung. Die übrigen Sätze decken weiterhin die Grundlagen ab. Das Labor zählt zuordenbare Fehler des gewählten Ausgangsmodells in 16 Gruppen. Das Gewicht pro Gruppe ist 1 plus 3 je Fehler bis maximal 13. Bei einem neuen Grundmodell erhalten alle Gruppen dasselbe Gewicht. Das Verfahren passt die Mischung der Beispiele an. Es gibt keine Garantie für einen Leistungsgewinn.

Pro Training kommen 32 neue Kontrollaufgaben aus getrennten Vorlagen hinzu. Beide Modelle erhalten dieselben Aufgaben. Die Texte und positiven Zielkörper sind von den Beispielen des Laufs und der festen Prüfung getrennt. Auch die Kontrollaufgaben des direkten Vorgängers werden bei der Erzeugung ausgespart. Die Anzeige vergleicht die JSON-Antworten separat. Die CAD-Prüfung bleibt auf die 80 festen Aufgaben beschränkt. Einzelergebnisse liegen in fresh-before.json und fresh-after.json. adaptive.json enthält die Fehlergruppen und die Verteilung der Übungspaare. „Nur prüfen“ verwendet weiterhin die 80 festen Aufgaben. Die Vorlagen bleiben ähnlich und ersetzen keinen unabhängigen Praxistest.

Die 20 weiteren Gewindeaufgaben in `thread-control.json` und die je 32 ergänzenden Bohrfälle in `drill-control.json` und `through-control.json` bleiben bei der Erzeugung der Übungssätze ausgespart. Sie dienen einer separaten Sprachkontrolle und zählen nicht zur festen Wertung. Die automatische Prüfung bündelt bis zu acht Eingaben. Bei Einzelabfragen kann das Modell im Grenzfall anders antworten.

Die Größenangaben zählen die Datei model.safetensors des gemeinsamen Basismodells und die einzelnen Dateien adapter_model.safetensors. Das Weitertraining passt bei festem LoRA-Rang 16 die Werte der vorhandenen Adaptermatrizen an. Eine neue Version enthält einen vollständigen Adapter. Für die Nutzung genügt das Basismodell mit dem ausgewählten Adapter. Die vorherigen Versionen bleiben als Rücksprungpunkte liegen.

Die Generatorprüfungen laufen ohne GPU mit `python -B ai/training/test_adaptive.py`.

Die 24 Aufgaben in roadmap.json erfordern andere Fähigkeiten, teils eine existierende Szene und zusätzliche Prüfer. Sie fließen in keine Punktzahl ein. Die lokalen Prüfungen laufen mit `node --test ai/training/check.cjs ai/training/modules.test.cjs` und `python -B -m unittest discover -s ai/training`.
