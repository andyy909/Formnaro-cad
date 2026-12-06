# Formnaro CAD-Austausch in Autodesk Fusion

G1 ist ein Fusion-Add-in. Es öffnet ein Formnaro CAD-Austauschpaket in einem neuen, ungespeicherten Fusion-Dokument. Die Baugruppen und Komponenten entsprechen dem geprüften Paketbaum. Wiederholte Teile referenzieren dieselbe Komponente, gleichnamige eigenständige Teile bleiben getrennt. Formnaro-IDs und ursprüngliche Vorkommensnamen stehen in Fusion-Attributen der Gruppe `FormnaroExchange`. Körper werden aus den STEP-Definitionen importiert. Native Gelenke und Schraubkopplungen entstehen aus den Bewegungsdaten des Pakets.

## In Fusion einrichten

1. Einen lokalen Formnaro-Quellstand mit CAD-Kernel und vorhandenen Node-Abhängigkeiten verwenden. Node.js gemäß `.node-version` muss für den Fusion-Prozess im PATH liegen. Der Add-in-Ordner bleibt im Quellstand, weil der Helfer dessen regulären Paketleser lädt. Den Ordner nicht in den AddIns-Ordner von Fusion kopieren.
2. In Autodesk Fusion **Dienstprogramme → Skripte und Zusatzmodule** öffnen und den Reiter **Zusatzmodule** wählen. Über **+** den Ordner `adapters/FormnaroExchangeG1` hinzufügen. **FormnaroExchangeG1** markieren und **Ausführen** wählen. **Beim Start ausführen** kann aktiviert bleiben.
3. Im Arbeitsbereich Konstruktion erscheint in der Werkzeugleiste **Einfügen** der Button **Formnaro-Paket importieren**.

## Importieren

1. **Einfügen → Formnaro-Paket importieren** wählen.
2. Das CAD-Austauschpaket auswählen. Der Filter zeigt `.fnexchange`-Pakete an. Ältere Pakete mit der Endung `.zip` lassen sich über **Alle Dateien** öffnen. Bei ungültigem Paket bleibt das bestehende Design offen, und Fusion zeigt die Ursache unter dem Titel „Formnaro CAD-Austausch“ an. Fusion speichert das neue Design nicht automatisch.

Der Button startet den Import über ein eigenes Fusion-Ereignis außerhalb des Befehlskontexts. Das neue Dokument ist dadurch nicht an die Transaktion des aktiven Designs gebunden. Beim Stoppen entfernt das Add-in Button, Befehl und Ereignis. Reste eines abgebrochenen Laufs räumt der nächste Start auf. Eine in Fusion gespeicherte F3D öffnet sich ohne Add-in. Das Add-in wird nur für den Import gebraucht.

## Bewegung in Fusion

Dreh- und Schubgelenke erhalten als Anker eine fixierte, ausgeblendete Konstruktionslinie in einer eigenen Skizze der Wurzelkomponente. Fusion heftet das erste Vorkommen einer neuen Komponente automatisch an den Elternteil. Ist dieses Vorkommen ein Gelenkendpunkt, löst der Import die Heftung, sonst blockiert sie den Mechanismus. Die Schraubkopplung wird mit Einheiten als `360 deg` zu Steigung in `mm` angelegt.

Fusion fährt ein Drehgelenk höchstens bis ±360° und wählt dabei den Winkel, der dem aktuellen am nächsten liegt. ±360° als Einzelbefehl ab 0° ändert daher nichts. Mehrere Umdrehungen entstehen über das gekoppelte Schubgelenk: Beim Schraubstock ergeben 21 mm Schlittenhub −2520° an der Spindel. Die Anschläge des Schubgelenks begrenzen damit auch die Spindel. Kann Fusion eine Bewegungsgrenze nicht übernehmen, zeigt der Menüimport nach dem Öffnen das Gelenk und die betroffene Grenze an. Programmatische Aufrufer finden den Befund in `ImportResult.joints.unenforced_limits`.

## Abnahme

```powershell
node --test adapters/FormnaroExchangeG1/read-package.test.mjs
python -B -m unittest discover -s adapters/FormnaroExchangeG1 -p "test_fusion*.py"
```

Der JavaScript-Test erzeugt ein echtes Paket mit doppelten Namen, verschachtelter Baugruppe und gedrehter Instanz und prüft es über denselben Prozess wie Fusion. Die Python-Tests prüfen Komponenten, Gelenke, Bewegungskopplung und Fehlerbehandlung mit einem nachgebildeten Fusion-Host. Die Add-in-Tests bilden Button, Klick, verzögerte Ereigniszustellung, Fehlermeldung und vollständiges Aufräumen nach.

Für die noch offene Abnahme in Fusion zuerst ein Testdesign offen lassen. Das Add-in starten und den Button unter **Einfügen** prüfen. Über den Button ein gültiges Paket mit zwei verschachtelten Vorkommen derselben Definition öffnen. In einem neuen Dokument den Baum, die gemeinsam genutzte Komponente und die Positionsdaten prüfen. Dateiauswahl erneut öffnen und abbrechen sowie eine beschädigte Paketkopie wählen. Beides lässt die bereits geöffneten Dokumente unverändert. Danach das Add-in stoppen, das Verschwinden des Buttons prüfen und das Add-in erneut starten.
