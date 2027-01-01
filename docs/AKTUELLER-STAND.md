# Öffentliche Windows-Ausgaben / Public Windows releases

| Ausgabe / Release | Download und Prüfung / Download and verification |
| --- | --- |
| **0.173.0-r20** · Stabil / Stable | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/Formnaro-v0.173.0-r20-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.173.0-r20) |
| **0.161.0-r14** · Vorgänger / Previous release | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/Formnaro-v0.161.0-r14-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.161.0-r14/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.161.0-r14) |
| **0.158.3-r1** · Archiv / Archive | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.3-r1/Formnaro-v0.158.3-r1-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.3-r1/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.158.3-r1) |

## 0.173.0-r20 · Stabil / Stable

Das unsignierte Windows-ZIP vollständig in einen neuen, beschreibbaren Ordner entpacken und „Formnaro starten“ öffnen. Vor dem Speichern eine Projektkopie behalten. Frühere Ausgaben können Projektformat 45 unter Umständen nicht lesen.

- **STL** · Rechtsklick auf das Netz und „Reparieren“ wählen. Formnaro probiert mehrere Reparaturschritte automatisch. Prüfe bei großen Netzen anschließend Passungen und Wandstärken.
- **Leitungen** · Kabel direkt anklicken und über das Kontextmenü bearbeiten, neu verlegen oder löschen. Beim ersten Klick lädt Formnaro das gewünschte Beispiel von formnaro.de und speichert es für die Offline-Nutzung. Das R6-Beispiel zeigt den Roboter ohne die umgebende Anlage.
- **Lokale KI** · Über die KI-Einstellungen lädst du die [16 CAD-Module](https://formnaro.de/ki-labor/#qwen) für das Trainingslabor bei Bedarf herunter. Unter „KI-Chat → Lokale KI“ kannst du Qwen3-0.6B einmalig laden oder importieren. Danach läuft es offline auf der CPU. Bei geeigneter NVIDIA-Grafikkarte bietet Formnaro CUDA separat an. Das kleine Modell eignet sich vor allem für einfache Bauteile. Prüfe die Vorschau und Maße vor der Übernahme.

Extract the unsigned Windows ZIP into a new writable directory and open “Formnaro starten”. Keep backups of your projects. Older releases may be unable to read project format 45.

- **STL** · Right-click a mesh and choose Repair. Formnaro tries several repairs automatically. Check fits and wall thickness after processing large meshes.
- **Cables** · Select a cable directly and use its context menu to edit, reroute or delete it. Clicking an example downloads it once from formnaro.de for offline use. The R6 example shows the robot without the surrounding cell.
- **Local AI** · Use AI settings to download the [16 CAD modules](https://formnaro.de/en/ai-lab/#qwen) for the training lab on demand. Download or import Qwen3-0.6B once under AI Chat → Local AI. It then runs offline on the CPU. Formnaro offers a separate CUDA download for compatible NVIDIA GPUs. This small model works best on simple parts. Check dimensions in the preview before applying changes.

[Formnaro](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/Formnaro-Quellcode-v0.173.0-r20.zip) · [CAD-Kern / CAD kernel](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/Formnaro-CAD-Quellen.zip) · [FreeCAD 1.1.4](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/Formnaro-FreeCAD-Quellen-1.1.4.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r20/SHA256SUMS.txt)

## 0.161.0-r14 · Deutsch

Windows x64, portabel und unsigniert. Das ZIP vollständig in einen beschreibbaren Ordner entpacken und „Formnaro starten“ öffnen. Die Vollversion enthält FreeCAD, STL-Konverter und lokales KI-Labor. In der Variante Kompakt kannst du diese Pakete beim ersten Gebrauch oder unter **KI-Einstellungen → Zusatzpakete** einzeln installieren. Python für Skripte ist in beiden Varianten enthalten.

- Öffne die Fräse ATLAS-5, den Roboterarm ATLAS R6 mit Kamera C und Armleitungen oder den Schraubstock mit Trapezspindel als eigene Kopie.
- Mit **Play** bewegst du den R6 direkt im CAD-Modell. Wähle den ganzen Ablauf, die Zeitlupe oder den Bodengriff. Die Bewegung läuft offline. [Eigene Bewegungsfolgen](BEWEGUNGSFOLGEN.md)
- Die Rechteckauswahl und große Baugruppen nutzen berechnete Daten weiter. Skizzenkonturen lassen sich auch nahe der Kante greifen. Beim Ausrichten prüft Formnaro die gelösten Maße.
- Auf dem [Zeichnungsblatt](TECHNISCHE-ZEICHNUNGEN.md) vor dem Bemaßen „Ansichten anordnen“ wählen. Reicht der Platz für weitere Maße nicht aus, weist Formnaro darauf hin.

Ältere Projekte vor dem ersten Speichern kopieren. Beim Öffnen können sich neu berechnete Gruppenkörper geringfügig von der gespeicherten Fassung unterscheiden.

**Eigene Python-Skripte** · Bestimmte ganzzahlige Divisionen und Restberechnungen mit `PIL.ImageMath` können den Python-Prozess zum Absturz bringen. Der normale Fotoimport verwendet einen anderen Decoder. [Pillow-Hinweis](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9)

## 0.161.0-r14 · English

Portable, unsigned Windows x64 build. Extract the entire ZIP into a writable folder and open “Formnaro starten”. The full edition includes FreeCAD, the STL converter and the local AI lab. In the compact edition, install them on first use or via **AI settings → Optional packages**. Both editions include Python scripting.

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
