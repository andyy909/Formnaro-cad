# Öffentliche Windows-Ausgaben / Public Windows releases

| Ausgabe / Release | Download und Prüfung / Download and verification |
| --- | --- |
| **0.158.1-r1** · Regulär / Stable | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/Formnaro-v0.158.1-r1-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.158.1-r1) |
| **0.157.1-r5** · Vorgänger / Previous release | [Windows x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-r5/Formnaro-v0.157.1-r5-Windows.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-r5/SHA256SUMS.txt) · [Versionshinweise / Release notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.157.1-r5) |

## Deutsch

Windows x64, portabel und unsigniert. Das ZIP vollständig in einen beschreibbaren Ordner entpacken und **Formnaro starten** öffnen. FreeCAD und Python sind enthalten.

- Die Rechteckauswahl und die Aktualisierung großer Baugruppen verwenden bereits berechnete Daten weiter.
- **Ansichten anordnen** verteilt die drei Standardansichten vor dem Bemaßen auf dem Blatt und passt bei Bedarf den Papiermaßstab an. Die automatische Bemaßung meldet Platzmangel.
- Korrekturen betreffen unter anderem die Skizzenbearbeitung, die Netzprüfung und das Schließen des Fensters.

Bei der lokalen Windows-Prüfung blieben drei Baugruppen nach Speichern und Wiederöffnen identisch zum Modellstand vor dem Speichern. Ein A3-Blatt behielt nach dem Neustart alle drei Ansichten und 54 Maße. Bei älteren Projekten können beim ersten Öffnen neu berechnete Gruppenkörper geringfügig abweichen. Vor dem Überschreiben wichtiger Projekte eine Kopie behalten.

Die [GitHub-Prüfung am Tag](https://github.com/andyy909/Formnaro-cad/actions/runs/49626715866) meldet einen Formatierungsfehler in fünf Dateien. Im [Folgecommit](https://github.com/andyy909/Formnaro-cad/commit/d3e05e2c00d4af97201294812ad22b2f8fd46aaf) bestehen lokal alle 510 Formatprüfungen. Alle 268 erzeugten Vite-Dateien stimmen bytegenau mit der ausgelieferten Version überein.

## English

Portable, unsigned Windows x64 build. Extract the complete ZIP to a writable folder and open **Formnaro starten**. FreeCAD and Python are bundled.

- Rectangle selection and large assembly updates reuse previously computed data.
- **Arrange views** positions the three standard views before dimensioning and adjusts the sheet scale when needed. Automatic dimensioning reports insufficient space.
- Fixes cover sketch editing, mesh inspection and window shutdown.

In local Windows checks, three assemblies matched their pre-save model state after reopening. An A3 drawing retained all three views and 54 dimensions across a restart. Rebuilding groups when first opening older projects can introduce small differences. Keep a copy before overwriting important projects.

The [tag workflow](https://github.com/andyy909/Formnaro-cad/actions/runs/49626715866) reports a formatting failure in five files. All 510 formatting checks passed locally after the [follow-up commit](https://github.com/andyy909/Formnaro-cad/commit/d3e05e2c00d4af97201294812ad22b2f8fd46aaf). All 268 generated Vite files matched the shipped version byte for byte.

[Quellstand / Source](https://github.com/andyy909/Formnaro-cad/tree/v0.158.1-r1) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/SHA256SUMS.txt) · [Vorherige Ausgabe / Previous release](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.157.1-r5)

## Quellen für r1 / r1 sources

[Formnaro](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/Formnaro-Quellcode-v0.158.1-r1.zip) · [CAD-Kern / CAD kernel](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/Formnaro-CAD-Quellen.zip) · [FreeCAD 1.1.4](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/Formnaro-FreeCAD-Quellen-1.1.4.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.158.1-r1/SHA256SUMS.txt)

[Frühere Ausgaben / Previous releases](https://github.com/andyy909/Formnaro-cad/releases)
