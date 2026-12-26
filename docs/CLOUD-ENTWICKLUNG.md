# Formnaro in GitHub Codespaces entwickeln

Mit Codespaces kannst du die Weboberfläche im Browser ändern und Node-Tests
ausführen. Für native Dateidialoge, lokale Windows-Dienste, FreeCAD und die
Abnahme der gepackten App brauchst du den [Desktop-Aufbau](BUILD.md).

## Vorschau öffnen

1. Im [öffentlichen Repository](https://github.com/andyy909/Formnaro-cad)
   den Zweig `main` oder deinen davon abgeleiteten Arbeitszweig auswählen.
   Unter **Code → Codespaces** einen Codespace für diesen Zweig erstellen.
2. Die [Einrichtung](../.devcontainer/setup.sh) abwarten. Sie wählt die
   Node-Version aus [.node-version](../.node-version), installiert mit `npm ci`
   die Abhängigkeiten, prüft den CAD-Kern und baut die Oberfläche.
3. Im Terminal `npm run dev:cloud` ausführen. Im Bereich **Ports** für
   **5173** die Sichtbarkeit **Private** prüfen und den Browser-Link öffnen.
   Die Vorschau läuft auf der lokalen Schnittstelle des Containers.
4. Bei einer Änderung an der Oberfläche im Browser neu prüfen. Für einen
   kurzen Test im zweiten Terminal `npm test` ausführen.

Fehlt die Vorschau, zuerst die Terminalausgabe prüfen. Bei belegtem Port 5173
eine eigene laufende Vorschau mit **Strg+C** beenden. Im selben Codespace
erneut starten. Der konfigurierte Port bleibt fest, damit die Weiterleitung
und der erlaubte Host zusammenpassen. Nach einer Änderung der
[Containerkonfiguration](../.devcontainer/devcontainer.json) den Container neu
erstellen lassen.

## Änderungen weitergeben

In einem eigenen Arbeitszweig mit `git status` und `git diff` die Änderungen
prüfen. Nur die beabsichtigten Dateien committen. Ein lokaler Windows-Klon
und ein Codespace haben getrennte Arbeitsverzeichnisse. Für die Übergabe den
Arbeitszweig im eigenen Fork oder mit Schreibzugriff im Repository bereitstellen
und einen Pull Request gegen `main` öffnen. [Hinweise für Mitwirkende](../CONTRIBUTING.md#deutsch)

Persönliche Modelle, Profile, Schlüssel und lokale Prüfberichte bleiben außerhalb
von Git. Den Codespace nach der Arbeit stoppen und Nutzungslimits im Blick behalten.
[GitHub erklärt die Portweiterleitung](https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace).
