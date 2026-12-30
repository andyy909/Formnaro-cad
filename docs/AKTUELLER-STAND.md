# Öffentliche Windows-Ausgaben / Public Windows releases

| Ausgabe / Release | Download und Prüfung / Download and verification |
| --- | --- |
| **0.172.1-r2** · Stabil / Stable | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/Formnaro-v0.172.1-r2-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.172.1-r2) |
| **0.161.0-r14** · Vorgänger / Previous release | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/Formnaro-v0.161.0-r14-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.161.0-r14) |
| **0.158.3-r1** · Archiv / Archive | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.3-r1/Formnaro-v0.158.3-r1-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.3-r1/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.158.3-r1) |

## 0.172.1-r2 · Stabil / Stable

Das unsignierte Windows-ZIP vollständig in einen neuen, beschreibbaren Ordner entpacken und „Formnaro starten“ öffnen. Vor dem Speichern eine Projektkopie behalten. Frühere Ausgaben können Projektformat 45 unter Umständen nicht lesen.

Vier Beispiele einschließlich der Drehbank ATLAS T6 stehen bereit. Beim R6 haben die Leitungen an A3 und A5 eigene Ausgänge. In der Demo ergaben 12.105 Leitungsprüfungen in 1.345 Stellungen keine Kabelwarnung. Das ist eine Simulation ohne mechanische Freigabe. Weitere Änderungen betreffen [Bahnplanung](BAHNPLANUNG.md), Bewegungsprogramme, Kaufteile und die Autosicherung.

Bei beschädigten CAD-Qualitätseinstellungen startet Formnaro mit Standardwerten und behält die Datei bis zur bewussten Korrektur. Die Python-Analyse und das mitgelieferte FreeCAD enthalten die [ImageMath-Korrektur](../python-runtime/security-pillow/README.md) für CVE-2026-137940. Die Pillow-Versionsnummern bleiben unverändert.

Extract the unsigned Windows ZIP into a new writable directory and open “Formnaro starten”. Keep backups of your projects. Older releases may be unable to read project format 45.

The four examples include the ATLAS T6 lathe. Dedicated cable outlets at A3 and A5 on the R6 resolved both demo warnings in 12,105 checks across 1,345 sampled positions. This simulation does not certify a real machine. Other changes cover path planning, motion programs, the parts catalog and autosave.

If CAD quality settings are damaged, Formnaro starts with defaults and preserves the file until you explicitly repair it. Python analysis and bundled FreeCAD include the [ImageMath fix](../python-runtime/security-pillow/README.md) for CVE-2026-137940. Pillow version numbers are unchanged.

[Formnaro](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/Formnaro-Quellcode-v0.172.1-r2.zip) · [CAD-Kern / CAD kernel](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/Formnaro-CAD-Quellen.zip) · [FreeCAD 1.1.4](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/Formnaro-FreeCAD-Quellen-1.1.4.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.1-r2/SHA256SUMS.txt)

## 0.161.0-r14 · Deutsch

Windows x64, portabel und unsigniert. Das ZIP vollständig in einen beschreibbaren Ordner entpacken und „Formnaro starten“ öffnen. FreeCAD und Python sind enthalten.

- Öffne die Fräse ATLAS-5, den Roboterarm ATLAS R6 mit Kamera C und Armleitungen oder den Schraubstock mit Trapezspindel als eigene Kopie.
- Mit **Play** bewegst du den R6 direkt im CAD-Modell. Wähle den ganzen Ablauf, die Zeitlupe oder den Bodengriff. Die Bewegung läuft offline. [Eigene Bewegungsfolgen](BEWEGUNGSFOLGEN.md)
- Die Rechteckauswahl und große Baugruppen nutzen berechnete Daten weiter. Skizzenkonturen lassen sich auch nahe der Kante greifen. Beim Ausrichten prüft Formnaro die gelösten Maße.
- Auf dem [Zeichnungsblatt](TECHNISCHE-ZEICHNUNGEN.md) vor dem Bemaßen „Ansichten anordnen“ wählen. Reicht der Platz für weitere Maße nicht aus, weist Formnaro darauf hin.

Ältere Projekte vor dem ersten Speichern kopieren. Beim Öffnen können sich neu berechnete Gruppenkörper geringfügig von der gespeicherten Fassung unterscheiden.

**Eigene Python-Skripte** · Bestimmte ganzzahlige Divisionen und Restberechnungen mit `PIL.ImageMath` können den Python-Prozess zum Absturz bringen. Der normale Fotoimport verwendet einen anderen Decoder. [Pillow-Hinweis](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9)

## 0.161.0-r14 · English

Portable, unsigned Windows x64 build. Extract the entire ZIP into a writable folder and open “Formnaro starten”. FreeCAD and Python are included.

- Open an independent copy of the ATLAS-5 mill, ATLAS R6 robot with camera and arm cabling, or vise with a trapezoidal lead screw.
- Press **Play** to run the R6 motion sequence in the CAD model offline. Choose full speed, slow motion or just the floor pickup.
- Rectangle selection and large assemblies reuse computed data. Sketch contours can be selected close to an edge. Alignment checks the solved dimensions.
- Choose “Arrange views” before dimensioning a drawing. Formnaro reports when space for additional dimensions runs out.

Keep a copy of older projects before saving. Group solids recalculated when opening a project can differ slightly from the saved version.

**Custom Python scripts** · Certain integer division and remainder operations in `PIL.ImageMath` can crash the Python process. Standard photo import uses a different decoder. [Pillow advisory](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9)

[Tests](https://github.com/andyy909/Formnaro-cad/actions/runs/52307748872) · [Paketbau / Windows package](https://github.com/andyy909/Formnaro-cad/actions/runs/52307748811) · [Quellstand / Source](https://github.com/andyy909/Formnaro-cad/tree/v0.161.0-r14)

## Quellen für r14 / r14 sources

[Formnaro](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/Formnaro-Quellcode-v0.161.0-r14.zip) · [CAD-Kern / CAD kernel](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/Formnaro-CAD-Quellen.zip) · [FreeCAD 1.1.4](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/Formnaro-FreeCAD-Quellen-1.1.4.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/SHA256SUMS.txt)

[Frühere Ausgaben / Previous releases](https://github.com/andyy909/Formnaro-cad/releases)
