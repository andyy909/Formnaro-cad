# Erweiterte Windows-Abnahme

## Installierte Version prüfen

Im [vorbereiteten Quellordner](BUILD.md#frischer-windows-klon) mit den zum Paket passenden Beispielen starten. EXE, Version, Revision und Ausgabeordner anpassen. Die Version wird gegen die laufende App geprüft. PowerShell kann Optionen hinter `npm run` abfangen, deshalb für die sichtbare Prüfung direkt Node verwenden.

```powershell
$exe = 'C:\Formnaro\Programmdateien\Formnaro.exe'
node scripts/verify-windows-extended.mjs "$exe" 0.161.1 r2 "$env:TEMP\Formnaro-Pruefung"
```

Ohne `--visible` laufen alle Fenster im Hintergrund. Mit diesem Schalter zeigen die erweiterten Fälle ihren aktuellen Schritt im Vordergrund. U05 bleibt wegen seiner Tastatur- und Größenprüfungen im Hintergrund. Während der Prüfung die Testfenster eigenständig arbeiten lassen. Das Programm verwendet getrennte Testprofile und Kopien der Beispiele. Die Prüfhilfen werden von außen für den jeweiligen Testprozess geladen.

Jeder Aufruf erzeugt ein eigenes Verzeichnis `release-*`. Nur Exitcode 0 und `ok: true` in `result.json` bestätigen den vollständigen Durchlauf. Bei Fehlern zuerst die Gruppe, dann deren `window.log`, `steps.json` oder `Fortschritt.json` ansehen. Bilder, Arbeitsdateien und Profile bleiben lokal.

## Native Tests mit FreeCAD und Konverter

Nach der Laufzeiteinrichtung im [Windows-Bau](BUILD.md#frischer-windows-klon) startet `npm run test:windows-runtime` die Tests mit `status: "windows-runtime"` im Manifest. Der Paketbau ruft dieselbe Gruppe auf. In einem Checkout ohne vorbereitete Laufzeit kann ein vorhandenes Paket die Laufzeiten bereitstellen.

```powershell
$resources = Join-Path (Split-Path $exe) 'resources'
node scripts/verify-windows-runtime.mjs "$resources" "$env:TEMP\Formnaro-Nativ"
```

Der zweite Aufruf prüft das vollständige FreeCAD-Manifest (1.1.4) und verwendet den mitgelieferten STL-Konverter. Die Tests laufen mit dem Quellcode des Checkouts. Eine fehlende Laufzeit wird für die Dauer des Tests über eine Windows-Verzeichnisverknüpfung eingebunden. Andere vorhandene Installationen werden nicht überschrieben. Währenddessen keinen Paketbau im selben Checkout starten.

Die erste Prüfung startet eine echte Messung über eine Verzeichnisverknüpfung und prüft die Leserechte am physischen Laufzeitordner. In einem frischen Build läuft sie vor den übrigen Integrationen. Das Ergebnis in `windows-runtime.json` erfordert erfolgreiche Prozesse und null übersprungene, abgebrochene oder offene Tests. Die normale Node-Auswahl bleibt getrennt.

## Datenerhalt und konkurrierende Prozesse

`npm run test:storage-failures` prüft die Speicherimplementierung des Quellstands. Die installierte Abnahme lädt dieselben Module aus `app.asar` in einen isolierten Testordner. Für OCAD und FNPACK laufen jeweils vier Fehlerfälle.

- Einen Schreibfehler nach sieben Bytes auslösen, ohne das Laufwerk zu füllen.
- Das Ziel mit einer echten Windows-Dateisperre blockieren.
- Den Testprozess zwischen Synchronisierung der temporären Datei und Austausch des Originals beenden. Das simuliert einen Prozessabbruch, keine physische Stromunterbrechung.
- Einen Schreiber nach der letzten Versionsprüfung anhalten und einen zweiten Prozess auf denselben Stand schreiben lassen. Genau ein Schreiber darf erfolgreich sein. Der vorherige Inhalt muss als Sicherung erhalten bleiben.

Die ersten drei Fälle prüfen Originalbytes, erneutes Lesen und anschließendes Speichern. Der Quelltest prüft zusätzlich sechs konkurrierende Paare über Electron-Hilfsprozesse. Unter Windows belegt jeder Autosicherungsprozess vor der Versionsprüfung eine lokale Named Pipe für den physischen Zielpfad. Die Sperre gilt zwischen kooperierenden Formnaro-Instanzen auf demselben Rechner und endet beim Prozessende.

## Bewegung des R6

Die Testfolge aus dem Checkout muss mit dem im Anwendungsarchiv enthaltenen R6-Film übereinstimmen. Geprüft werden die Grundstellung und alle 1.344 Bilder mit neun Leitungsbögen. Der Prüfcode nutzt die Bewegungsauswertung der Anwendung und unabhängig aus den BRep-Körpern erzeugte Dreiecksnetze.

Für jede neu auftretende verdächtige Körperpaarung wird die erste gemeldete Stellung mit einer Volumenschnittprüfung in FreeCAD untersucht. Überschneidungen über 0,00001 mm³, ungültige Gelenkstellungen und bestätigte Leitungsfehler sperren die Abnahme. `motion-summary.json` zeigt auch ungeklärte Kontakte. `motion.json` und `solids.jsonl` enthalten die Einzelbefunde. Eine Hüllboxüberdeckung allein belegt keine Kollision.

## Was den Paketbau sperrt

Vor dem ZIP prüfen beide aktuellen Windows-Paketwege die EXE mit den Vorlagen, die der ZIP-Schreiber anschließend einfügt. Beim installierten Paket werden die ausgelieferten Vorlagen verwendet.

- **Bestand** – Werkzeug-IDs und API-Operationen aus dem Anwendungsarchiv sowie Testdateien und Beispielgrößen mit `packaging/release-baseline.json` vergleichen. Der Bezug ist v0.161.0-r14. Beabsichtigte Umbenennungen oder Entnahmen einzeln prüfen und die Referenz bei einer neuen Freigabe bewusst fortschreiben.
- **Speichern** – Automatische Speicherung, externer Zeitstempelkonflikt, Schließschutz, manuelles Speichern, erneute Ansichtsänderung, 20 Bearbeitungen mit Rückgängig und Wiederholen, letzte Änderung beim Schließen. Ein zweiter Prozess öffnet gespeicherte Projekte und eine Kopie der Sicherung. Ein beschädigtes Paket muss den aktiven Stand und die Historie erhalten.
- **Beispiele** – Vier Startkarten, Modellansicht, Bauteile, Gelenke, Antriebe, Kopplungen und Leitungen. Am R6 zusätzlich Montagekontakte, lokale Überschneidungen und Start/Stopp der Bewegung. An der Tr12×3-Mutter fünf STL-Exporte mit unterschiedlichen Toleranzen, geschlossenen orientierten Kanten und Volumenkontrolle.
- **Kompatibilität und Betrieb** – Drei alte OCAD-Dateien unverändert öffnen, U05 ausführen, isolierte Profile, regulären Fensterschluss, Prozessende und unveränderte Prüfsummen kontrollieren.

`npm run package:windows` führt nach dem Build außerdem `npm run test:release-extras` (Python und Electron) und `node --test tests/cad-fonts.test.mjs` aus. Die Schriften benötigen einen längeren Lauf als das normale Zeitlimit pro Datei erlaubt. Die GitHub-Aktion hebt bei erreichter Abnahme Ergebnis- und Schrittdateien sieben Tage auf.

## Grenzen und nächste Prüfungen

`inventory.json` führt auch Dateien außerhalb der regulären Node-Auswahl auf. Ein Eintrag belegt weder einen Lauf noch einen aktuellen Fehler. Der Vergleich von Dateinamen erkennt keine entfernte Einzelprüfung innerhalb einer Datei. Ein Werkzeug im Katalog belegt noch keine erfolgreiche Ausführung.

1. Automatische Wiederherstellung beim Programmstart nach einem Abbruch mit einem eigenen Testprofil prüfen.
2. Fasen direkt im Schnitt vermessen, weitere Gewindesteigungen und alte Flächenbezüge einbeziehen.
3. Die Bewegungsprüfung löst weder Zwischenstellungen noch alle bereits in der Grundstellung verdächtigen Körperpaare mit Volumenschnitten auf. Kritische Kontakte zusätzlich über den Bewegungsverlauf verfeinern.
4. Schnelle Fokuswechsel und verschiedene Skalierungen, Grafiktreiber und Sprachen testen. Die Farbprüfung erkennt einfarbige Ansichten, aber keine falsche Geometrie. In einem längeren Lauf Speicherverbrauch und Antwortzeiten verfolgen.

Die technische Abnahme ersetzt weder den Abgleich von Versionsangaben und Downloadlinks noch die Kontrolle des fertigen ZIP-Archivs oder eine Freigabe zur Veröffentlichung.
