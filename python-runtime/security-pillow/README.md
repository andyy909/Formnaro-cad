# Pillow in der Python-Analyse und im portablen FreeCAD

## Python-Analyse

Die offizielle Pyodide-Laufzeit 314.0.7 enthält Pillow 12.2.0. Für Formnaro
wurde ein eigenes Pillow-13.0.0-Wheel für dieselbe CPython-3.14-/2026_0-ABI
gebaut. Es bleibt in der bestehenden Sandbox und erhält keine Hostrechte.

`source-lock.json` enthält URLs und SHA256 der unveränderten offiziellen
Quellarchive. Die Rezepte stammen von `pyodide/pyodide-recipes`; angepasst
wurden die Versionen/Hashes von Pillow, libwebp (1.6.0) und libtiff (4.7.2).
Nicht benötigte libtiff-Werkzeuge und fremde Host-Codecs werden nicht gebaut.
Emscripten 5.0.3, pyodide-build 0.39.2 und xbuildenv 314.0.7 sind festgelegt.
Die übrigen Grafikbibliotheken stammen aus den Ports dieses Emscripten-SDKs.

Unter Linux/WSL mit Python 3.14, make, cmake, ninja, pkg-config und C-Compiler:

```sh
bash python-runtime/security-pillow/build.sh /absolute/new-build-directory
```

Der Build verändert keine vorhandene Ausgabe. Das Ergebnis liegt unter
`recipes/Pillow/dist/` des neuen Verzeichnisses. Quellarchive werden anhand der
Rezept-SHAs geprüft. Das Wheel, sein Buildnachweis und die Lizenzen werden nach
Prüfung gemeinsam aktualisiert. Ein abweichender neuer Wheel-Hash muss erklärt
und erneut geprüft werden; der erwartete Hash wird niemals automatisch gelockert.

Der aktuelle Binär-Pin liegt in `../packages/security-overrides.json`, das
geprüfte Wheel im selben Paketordner. `scripts/setup-analysis-runtime.mjs`
verwendet diese Pins und fällt bei einem fehlenden lokalen Security-Wheel
nicht auf die alte Upstream-Version zurück. Das vollständige originale
`pyodide-lock.json` bleibt als Upstream-Referenz erhalten; zur Laufzeit werden
ausschließlich die Paketversionen und SHAs aus dem Formnaro-Manifest geladen.
Auch setuptools wird dort mit dem offiziellen PyPI-Wheel auf 84.2.1 aktualisiert.

Pillow-Version, PNG/JPEG/WebP/TIFF-Rundlauf mit Text sowie Matplotlib-Ausgabe
werden in der tatsächlichen isolierten Python-Laufzeit geprüft. Bibliotheks-
versionen und erfolgreiche Bilder sind ein Integrationsnachweis, keine Zusage,
dass alle möglichen Fehler oder Sicherheitslücken ausgeschlossen sind.

Quellen: [Pillow 13](https://pillow.readthedocs.io/en/stable/releasenotes/13.0.0.html),
[Pyodide-Rezepte](https://github.com/pyodide/pyodide-recipes),
[Pyodide 314.0.7](https://github.com/pyodide/pyodide/releases/tag/314.0.7).

## ImageMath und CVE-2026-137940

[Die Pillow-Korrektur](https://github.com/python-pillow/Pillow/commit/f1d7ae17507a9131ee5f7599dd045a6ef4d40e08)
ist in `recipes/Pillow/imagemath.patch` auf die Änderung an `src/_imagingmath.c`
beschränkt. Das Rezept wendet sie bei einem vollständigen Neubau an.
Die vorhandenen Pakete verwenden dieselbe Korrektur als Backport. Die
Versionsnummern 13.0.0 und 12.0.0 bleiben erhalten. Versionsbasierte Scanner
können daher weiterhin anschlagen. Der STL-Konverter enthält das Modul nicht.

Zum Nachbau jeweils das geprüfte Quellarchiv entpacken und im Stamm des
entpackten Pillow-Verzeichnisses `git apply /pfad/zu/imagemath.patch`
ausführen. Die folgenden Befehle laufen im gemeinsamen Elternverzeichnis.

### Pyodide

Grundlage sind Pillow 13.0.0 aus `source-lock.json`, Emscripten 5.0.3 und die
[Header von Pyodide 314.0.7](https://github.com/pyodide/pyodide/releases/download/314.0.7/xbuildenv-314.0.7.tar.gz)
(SHA-256 `682bc46d63b860cbc17af17531718dd741d0b9e68de598874280f06706f7d58d`).
`base.whl` ist das unveränderte Pillow-Wheel aus Formnaro v0.172.0-r9.
`repack-imagemath.py` prüft dieses Wheel und ersetzt ausschließlich die
Erweiterung und ihren RECORD-Eintrag. Der neue Dateiname im Paket bleibt
der originale Wheel-Name. Prüfsumme und Größe stehen in beiden Paketlisten.

```sh
emcc -O2 -fPIC -sSIDE_MODULE=1 -DNDEBUG \
  -Ixbuildenv/pyodide-root/cpython/installs/python-3.14.2/include/python3.14 \
  pillow-13.0.0/src/_imagingmath.c -o _imagingmath.cpython-314-wasm32-emscripten.so
python /pfad/zu/repack-imagemath.py base.whl _imagingmath.cpython-314-wasm32-emscripten.so patched.whl
```

### FreeCAD

[Pillow 12.0.0](https://files.pythonhosted.org/packages/5a/b0/cace85a1b0c9775a9f8f5d5423c8261c858760e2466c79b2dd184638b056/pillow-12.0.0.tar.gz)
(SHA-256 `87d4f8125c9988bfbed67af47dd7a953e2fc7b0cc1e7800ec6d2080d490bb353`),
[CPython 3.11.9 x64](https://api.nuget.org/v3-flatcontainer/python/3.11.9/python.3.11.9.nupkg)
(SHA-256 `9283876d58c017e0e846f95b490da3bca0fc0a6ee1134b2870677cfb7eec3c67`,
nur `tools/include` und `tools/libs/python311.lib`) und MSVC 19.29.30159 x64.

```bat
cl /O2 /MD /DNDEBUG /Itools\include /LD pillow-12.0.0\src\_imagingmath.c /link /Brepro /LIBPATH:tools\libs /OUT:_imagingmath.cp311-win_amd64.pyd
```

Das geprüfte Modul liegt neben dieser Anleitung. `copyPortableCAD` prüft
Originaldateien und Ersatzmodul, aktualisiert RECORD und erstellt das neue
Manifest. Die ursprüngliche FreeCAD-Distribution bleibt unverändert.
`scripts/verify-imagemath.py` prüft die geladenen Binärdateien und die
Rechenergebnisse beim Windows-Paketbau und im Pyodide-Test
(`node --test tests/security-dependencies.test.mjs`). Bei einem späteren
Upstream-Wechsel die Korrektur je Laufzeit und die zugehörigen Pins prüfen.
