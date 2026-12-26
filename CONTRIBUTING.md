# Contributing to Formnaro

[Deutsch](#deutsch) · [Architecture](docs/ARCHITECTURE.md) · [Repository instructions](AGENTS.md)

## Choose a starting point

Use `main` for development. To reproduce an existing build, check out its [release tag](https://github.com/andyy909/Formnaro-cad/releases) and use the instructions from that tag. The website lives on `gh-pages`.

| Goal | First steps |
| --- | --- |
| Desktop app | Follow the [quick start](README.md#development) with the Node.js version from [.node-version](.node-version). Run `npm run build` again after changing the UI. |
| Browser preview | Use [Codespaces](#browser-preview) or run `npm run dev` locally after `npm ci`. |
| Native FreeCAD or STL conversion on Windows | Follow the [runtime setup](docs/BUILD.md#frischer-windows-klon). Preparing the converter also requires Python and uv. |
| Portable Windows package | Run `npm run package:windows` after preparing both runtimes. The [package workflow](.github/workflows/windows-package.yml) checks the unsigned ZIP. Publishing a release is separate. |
| Formnaro Mini | From `mini/` run `npm ci`, `npm test` and `npm run build`. [Formnaro CAD for Android](https://github.com/andyy909/Formnaro-Android) has its own repository. |

## Browser preview

On GitHub, choose **Code → Codespaces** on `main` and create a codespace. Wait for the [dev container](.devcontainer/devcontainer.json) to install dependencies, verify the CAD kernel and build the UI. Run `npm run dev:cloud`, then open **Ports → 5173** with visibility set to **Private**. This previews the web UI. Test Electron dialogs, Windows services and native integrations on the desktop. Stop the codespace when finished.

## Prepare a pull request

1. Read [AGENTS.md](AGENTS.md) and create a topic branch from `main` in your clone or fork. For architecture, compatibility, CI or packaging, read the [developer context](docs/ENTWICKLER-KONTEXT.md).
2. Run the tests for your change. `npm test` runs the standard selection. `npm run build` checks the UI build. For docs, run `node scripts/check-links.mjs` and `node --test tests/check-links.test.mjs`.
3. For new tests, update [the manifest](tests/manifest.json) and record actual results. `npm run test:inventory -- --run` runs all active Node test files and writes the manifest. Review the diff. `npm run test:all -- --verify-coverage` checks test selection without executing tests.
4. Describe the change, how you verified it and any remaining limits. Keep personal projects, profiles, credentials and local test output out of commits.

## Report a problem

[Open an issue](https://github.com/andyy909/Formnaro-cad/issues/new/choose) with the full version and revision, operating system and version, architecture, workspace mode, steps to reproduce, expected result and actual result. Remove personal data and credentials from examples and screenshots. Follow the [security policy](SECURITY.md) for private reports.

## Deutsch

Für Änderungen einen eigenen Zweig von `main` anlegen. Den [Quellstart](README.de.md#entwickeln) mit der Node-Version aus [.node-version](.node-version) verwenden. Für die [Browser-Vorschau](docs/CLOUD-ENTWICKLUNG.md) genügt Codespaces. Die [Bauanleitung](docs/BUILD.md) erklärt native Laufzeiten und Windows-Pakete. Für eine vorhandene Ausgabe den zugehörigen Release-Tag verwenden. Die Website liegt auf `gh-pages`.

Vor Änderungen die [Arbeitsregeln](AGENTS.md) lesen. Für Architektur, Kompatibilität, CI und Paketbau gilt zusätzlich der [Entwicklerkontext](docs/ENTWICKLER-KONTEXT.md). Die betroffenen Funktionen gezielt prüfen und im Pull Request Ergebnis und offene Grenzen nennen. Die Befehle für Standardtests, Dokumentation und neue Testdateien stehen [oben](#prepare-a-pull-request).

Bei einer [Fehlermeldung](https://github.com/andyy909/Formnaro-cad/issues/new/choose) Version und Revision, Betriebssystem mit Version, Architektur, Arbeitsmodus, Schritte, Erwartung und tatsächliches Ergebnis angeben. Persönliche Daten und Zugangsdaten aus Beispielen und Bildschirmfotos entfernen. Sicherheitsprobleme [vertraulich melden](SECURITY.md).
