# Formnaro CAD-Austausch in Autodesk Fusion

G1 öffnet ein Formnaro CAD-Austauschpaket in einem neuen, ungespeicherten Fusion-Dokument. Die Baugruppen und leeren Komponenten entsprechen dem geprüften Paketbaum. Wiederholte Teile referenzieren dieselbe Komponente, gleichnamige eigenständige Teile bleiben getrennt. Formnaro-IDs und ursprüngliche Vorkommensnamen stehen in Fusion-Attributen der Gruppe `FormnaroExchange`. Körper, Skizzen, Merkmale und Gelenke folgen in weiteren Karten.

## In Fusion ausführen

1. Einen lokalen Formnaro-Quellstand mit CAD-Kernel und vorhandenen Node-Abhängigkeiten verwenden. Node.js gemäß `.node-version` muss für den Fusion-Prozess im PATH liegen. Der Skriptordner bleibt im Quellstand, weil der Helfer dessen regulären Paketleser lädt.
2. In Autodesk Fusion **Dienstprogramme → Skripte und Zusatzmodule → Skripte** öffnen. Über **+** einen bestehenden Skriptordner hinzufügen und `adapters/FormnaroExchangeG1` wählen. **FormnaroExchangeG1** ausführen.
3. Das CAD-Austauschpaket auswählen. Der Filter zeigt `.fnexchange`-Pakete an. Ältere Pakete mit der Endung `.zip` lassen sich über **Alle Dateien** öffnen. Bei ungültigem Paket bleibt das bestehende Design offen. Fusion speichert das neue Design nicht automatisch.

## Abnahme

```powershell
node --test adapters/FormnaroExchangeG1/read-package.test.mjs
python -B -m unittest discover -s adapters/FormnaroExchangeG1 -p test_fusion.py
```

Der JavaScript-Test erzeugt ein echtes Paket mit doppelten Namen, verschachtelter Baugruppe und gedrehter Instanz und prüft es über denselben Prozess wie Fusion. Die Python-Tests prüfen die Komponentenaufrufe und Fehlerbehandlung mit einem nachgebildeten Fusion-Host.

Für die noch offene Abnahme in Fusion zuerst ein Testdesign offen lassen. Ein gültiges Paket mit zwei verschachtelten Vorkommen derselben Definition öffnen. In einem neuen Dokument den Baum, die gemeinsam genutzte Komponente und die Positionsdaten prüfen. Dateiauswahl erneut öffnen und abbrechen sowie eine beschädigte Paketkopie wählen. Beides lässt die bereits geöffneten Dokumente unverändert.
