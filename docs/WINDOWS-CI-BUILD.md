# Windows-Paket in GitHub Actions

Der Workflow [`windows-package.yml`](../.github/workflows/windows-package.yml)
baut und prüft die portable Windows-x64-Ausgabe auf einem echten Windows-Host.
Er ändert **keinen Produktcode** und ruft unverändert den offiziellen Einstieg
`npm run package` auf. Die bestehenden Linux-Jobs bauen weiterhin keine
Windows-Ausgabe.

## Voraussetzungen

- Ein **Fork** oder eigenes Repository mit diesem Branch.
- GitHub Actions im Fork aktiviert: **Actions → “I understand my workflows, go ahead and enable them”**.
- Ein Windows-Runner mit einer **deutschen Systemstimme (de-DE)** für die
  offizielle Speech-Abnahme. `windows-latest` hat in der Regel nur en-US.
  Der Workflow versucht die Sprachfunktion zu installieren und bricht sonst
  früh mit einer klaren Meldung ab.

## Starten

1. Fork öffnen → **Actions** → **Windows package** → **Run workflow**.
2. `revision` setzen (`r1`, `r2`, …; vorhandene Ausgabeordner werden nicht überschrieben).
3. `runner` auf `windows-latest` lassen oder das Label eines eigenen
   Windows-Runners mit de-DE-Stimme eintragen.

Lokal vorbereiten und pushen. **Der Workflow muss auf dem Default-Branch
deines Forks liegen** (meist `main`), sonst zeigt GitHub den Button
„Run workflow“ nicht an:

```bash
git remote add fork git@github.com:<dein-name>/Formnaro-cad.git
git push fork ci/windows-package:main
```

Der Branch enthält nur Workflow, Converter-Hilfsskript und Doku – keinen
Produktcode. Ein normaler Push auf `main` startet den Workflow nicht; er läuft
ausschließlich manuell über **Run workflow**.

## Was der Job macht

1. `npm ci`
2. FreeCAD-1.1.4-Runtime wiederherstellen oder mit `npm run setup:cad-runtime`
   laden (gecacht über `freecad-runtime/runtime`).
3. Gepinnten STL-Konverter bereitstellen:
   `node scripts/fetch-converter-runtime.mjs` lädt das offizielle Release-ZIP,
   prüft die veröffentlichte `SHA256SUMS.txt` und den Pin aus
   `converter/provenance.json`. Der Konverter ist ein Build-Artefakt und nicht
   im Git-Repository enthalten.
4. `pefile` für die PE-Audits installieren.
5. CAD-Kernel prüfen (`cad-kernel-build/verify-runtime.mjs`).
6. Deutsche Stimme prüfen (und ggf. installieren).
7. `npm run package -- <revision>`: Quell-Freeze, Unit-Tests, Vite-Build,
   FreeCAD-Audit, 24 EXE-Abnahmesuiten, native PE-Audits, ASAR-/Hash-Prüfung,
   signierungsfreie Ausgabe, portables ZIP und Quellen-ZIP.
8. ZIPs, `Abnahme.json`, `Starten.txt` und die Prüfprotokolle als Artifact
   hochladen; SHA256SUMS erzeugen.

## Artifacts

`formnaro-windows-<revision>-<run>` enthält:

- `Formnaro-v<version>-<revision>-Windows.zip`
- `Formnaro-FreeCAD-Quellen-1.1.4.zip`
- `Abnahme.json`
- `Starten.txt`
- `SHA256SUMS.txt`
- `work/current-release/<revision>/` mit den Protokollen der Abnahme

## Grenzen

- **Keine Signatur.** Der Lauf erzeugt einen unsignierten Test-/Release-Kandidaten.
  Authenticode braucht ein Zertifikat bzw. Microsoft Artifact Signing und einen
  geeigneten Runner; siehe `scripts/windows-signing.mjs`.
- **Keine saubere Endabnahme.** `scripts/test-integrated-cad-clean-windows.ps1`
  verlangt einen Windows-Rechner ohne externes Python/FreeCAD. Das bleibt ein
  separater Schritt.
- **Speech:** Ohne de-DE-Stimme bricht der Job vor dem Build ab. Das ist Absicht:
  die offizielle Abnahme darf nicht stillschweigend eine Suite überspringen.
- **Kosten/Zeit:** Der erste Lauf lädt ca. 1,9 GB FreeCAD und 713 MB Converter;
  mit Cache liegt der Paketlauf typischerweise bei 30–90 Minuten. Öffentliche
  Forks sind von den privaten Actions-Minuten nicht betroffen.

## Ohne GitHub Actions

Der gleiche Ablauf lokal auf Windows:

```powershell
npm ci
npm run setup:cad-runtime
node scripts/fetch-converter-runtime.mjs
python -m pip install -r scripts/requirements-packaging.txt
npm run package -- r1
```

Der Linux-Cross-Build (ohne Windows-EXE-Abnahme) ist davon getrennt und nicht
Teil dieses Workflows.
