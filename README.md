<p align="center">
  <a href="https://formnaro.de/en/"><img src="https://formnaro.de/apple-touch-icon.png" width="56" alt="Formnaro"></a><br>
  <a href="https://formnaro.de/en/"><b>formnaro.de</b></a> &nbsp; · &nbsp; <a href="README.de.md">Deutsch</a> &nbsp; · &nbsp; <a href="#downloads">Downloads</a> &nbsp; · &nbsp; <a href="#development">Development</a>
</p>

<h1 align="center">Formnaro · 3D CAD for your workshop.</h1>
<p align="center">
  <b>Open source &nbsp; / &nbsp; Local &nbsp; / &nbsp; No account</b><br>
  Design parts, repair STL files and plan robot motion.<br>
  Formnaro is free. You can model offline.
</p>

<p align="center">
  <b><a href="https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-Windows.zip">Windows x64 · Full edition</a></b> &nbsp; · &nbsp;
  <a href="https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-Kompakt-Windows.zip">Compact edition</a> &nbsp; · &nbsp;
  <a href="https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.0-r14/Formnaro-v0.172.0-r14-Linux-x64.tar.gz">Linux x64 · Pre-release r14 · 1.33 GB</a> &nbsp; · &nbsp;
  <a href="#downloads">Android &amp; macOS</a>
</p>

[![ATLAS R6 PRO on its linear rail in front of the Formnaro sign](https://formnaro.de/atlas-r6.webp)](https://formnaro.de/atlas-r6.mp4)

**[▶ Watch the robot film](https://formnaro.de/atlas-r6.mp4)** · [ATLAS R6 Slim 950 · 1,386 objects](https://formnaro.de/en/examples/#robot) · [Four design stages](https://formnaro.de/en/development/#r6)

<sub>We modelled everything except the background in Formnaro, from the robot to the lettering. We used Blender for post-production.</sub>

## ATLAS-5 in motion

What turns inside the mill? Open the 3D view in your browser, select the **S axis** and make the spindle housing transparent. Start the axis to see which parts turn with the rotor.

**[Move the mill in your browser](https://formnaro.de/en/#atlas)** · [Explore all four models](https://formnaro.de/en/examples/) · [Build your first part](https://formnaro.de/en/guides/)

### Example projects

Download any of the four projects and open the FNPACK file in Formnaro. In Windows 1.0.2-r1 the robot card still opens the R6 PRO. Use the link below for the Slim 950.

| [ATLAS-5 · Gantry mill](https://formnaro.de/en/examples/#atlas) | [ATLAS T6 · Lathe](https://formnaro.de/en/examples/#lathe) |
| :---: | :---: |
| [![Gantry mill with motor spindle](src/assets/welcome/atlas.png)](https://formnaro.de/en/#atlas) | [![Lathe with six-position turret](src/assets/welcome/lathe.png)](https://formnaro.de/en/examples/#lathe) |
| Follow the motion of the five axes.<br>472 parts · [FNPACK · 54 MB](https://raw.githubusercontent.com/andyy909/Formnaro-cad/v1.0.2-r1/packaging/examples/atlas-5.fnpack) | Find all six tool positions on the turret.<br>475 parts · [FNPACK · 26 MB](https://raw.githubusercontent.com/andyy909/Formnaro-cad/v1.0.2-r1/packaging/examples/atlas-t6.fnpack) |
| **[ATLAS R6 Slim 950 · Robot arm](https://formnaro.de/en/examples/#robot)** | **[Precision vise](https://formnaro.de/en/examples/#vise)** |
| [![Workstation with Hand-E K31 and OpenMV N6](src/assets/welcome/robot.png)](https://formnaro.de/en/examples/#robot) | [![Vise holding a plate](src/assets/welcome/vise.png)](https://formnaro.de/en/examples/#vise) |
| Open the robot controls to try the saved motion program.<br>1,386 objects · [FNPACK · 39 MB](https://formnaro.de/downloads/beispiele/d5314dc189b52457ca588d83fd0b9ee3730c72a448c28980b9c9627b9a909d5e/atlas-r6-slim-950.fnpack) | Turn the spindle once. How far does the jaw move?<br>36 parts · [FNPACK · 9 MB](https://raw.githubusercontent.com/andyy909/Formnaro-cad/v1.0.2-r1/packaging/examples/schraubstock.fnpack) |

## Sketch on the tablet, keep building on the PC

Select the top face of the plate in the vise. Send it to the tablet over your local network, draw a circle and send the sketch back. On the PC, use that circle to cut the third hole through the plate.

[![Transferring a sketch from the tablet to the PC](https://formnaro.de/tablet-an-pc-echt-en.webp)](https://formnaro.de/en/#tablet)

[▶ Watch the transfer](https://formnaro.de/en/#tablet) · [Connect the tablet and PC](https://formnaro.de/en/tablet/) · Edited recording using development builds.

## The AI shows you. You decide.

1. **Describe the change.** “Replace the X shaft on the ATLAS-5 with a 548 mm Tr 16×4 lead screw.”
2. **Review the preview.** Formnaro shows each step on a copy. Your open project stays as it is.
3. **Apply or discard the proposal.** The model changes only when you approve the result.

[▶ Watch the shaft replacement · 53 seconds](https://formnaro.de/en/#ai) · [Set up AI](https://formnaro.de/en/ai/) · [Compare models](https://formnaro.de/en/ai-lab/#benchmark)

**AI is optional.** Use a local model or your own AI account. Cloud providers receive your request and the CAD context needed to process it. They may charge for usage.

### AI lab · Train a model locally

When can the model place a hole, and when should it ask for a missing dimension? In the [AI lab](https://formnaro.de/en/ai-lab/#training) we train a small adapter for Qwen3-0.6B on CAD tasks. Windows 1.0.2 supports offline training with the local AI runtime.

- **[01 · Four training rounds](https://formnaro.de/en/ai-lab/#report-01)** — A different version came out on top when we tried 48 new phrasings.
- **[02 · Hole positions and tapping holes](https://formnaro.de/en/ai-lab/#report-02)** — On a fixed test plate, correct answers rose from 15 to 43 out of 44. The model solved 8 of 12 extra free-form requests on its first try.

## Downloads

| Platform | Release | Download |
| --- | --- | --- |
| **Windows x64** | 1.0.2-r1 · Stable · 4 example projects on demand | **[Full edition · 857 MB](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-Windows.zip)** · **[Compact edition · 240 MB](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-Kompakt-Windows.zip)** · [Notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v1.0.2-r1) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/SHA256SUMS.txt) |
| **Linux x64** | 0.172.0-r14 · pre-release | **[tar.gz · 1.33 GB](https://github.com/andyy909/Formnaro-cad/releases/download/v0.172.0-r14/Formnaro-v0.172.0-r14-Linux-x64.tar.gz)** · [Notes and SHA-256](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.172.0-r14) |
| **Android** | Tablet with Android 10 or later | **[Google Play](https://play.google.com/store/apps/details?id=de.formnaro.cad.tabletpilot)** · [GitHub APK 0.12.4](https://github.com/andyy909/Formnaro-Android/releases/download/v0.12.4/Formnaro-CAD-0.12.4-GitHub.apk) · [Update notes](https://github.com/andyy909/Formnaro-Android/releases/tag/v0.12.4) |
| **macOS** | Apple Silicon · test build r9103 | [ARM64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-macos-r9103-r9202-test/Formnaro-v0.157.1-r9103-macOS-arm64-mit-Test.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-macos-r9103-r9202-test/Formnaro-v0.157.1-r9103-macOS-arm64-mit-Test.zip.sha256) |
| **macOS** | Intel · test build r9202 | [x64 ZIP](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-macos-r9103-r9202-test/Formnaro-v0.157.1-r9202-macOS-x64-mit-Test.zip) · [SHA-256](https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-macos-r9103-r9202-test/Formnaro-v0.157.1-r9202-macOS-x64-mit-Test.zip.sha256) |

**Windows** · Extract the entire unsigned ZIP into a new writable folder and open **Formnaro starten**. The full edition includes FreeCAD, the STL converter and the local AI lab. In the compact edition, install them on first use or via **AI settings → Optional packages**. Automatic repair uses a matching local ZIP or downloads the affected package from GitHub. For offline repair, place the ZIP next to **Formnaro starten**. When you next use the tool, Formnaro backs up damaged package folders under `Programmdateien/resources/.recovery-*` before replacing them. Both editions include Python scripting. Back up older projects before saving. Older releases may be unable to open project format 45.

For the compact edition, you can also download the optional packages individually. Select “Choose local ZIP” during setup and open the matching archive.

[FreeCAD](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-freecad.zip) · [Converter](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-converter.zip) · [Local AI](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-v1.0.2-r1-local-ai.zip) · [Package manifest](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/compact.json)

Local AI models require a separate download. If the connection drops, retry the download.

<details>
<summary><b>Linux x64 · Verify, extract and run</b></summary>

Open a terminal in the download folder. Compare the output with the [published checksum](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.172.0-r14).

```sh
sha256sum Formnaro-v0.172.0-r14-Linux-x64.tar.gz
```

Only run these commands if the checksum matches.

```sh
tar -xzf Formnaro-v0.172.0-r14-Linux-x64.tar.gz
cd Formnaro-v0.172.0-r14-Linux/Formnaro-linux-x64 && ./Formnaro
```

**Build 14** exports separate solids in one ASCII STL file when more than 64 top-level CAD objects are visible or the union fails.

</details>

<details>
<summary><b>Android · Back up projects &nbsp; / &nbsp; macOS · Test status</b></summary>

- **Android** · You need Android System WebView based on Chromium 113 or later and WebGL 2. Back up important projects as `.fmini`. Read the [signing notes](https://github.com/andyy909/Formnaro-Android/releases/tag/v0.12.4) before switching between GitHub and Google Play. [Privacy](https://formnaro.de/en/privacy/android/)
- **macOS** · Extract the full ZIP. The apps lack an Apple Developer ID signature and have not been notarised. On a Mac mini M4 the ARM64 build ran natively and the Intel build ran under Rosetta. Testing on Intel hardware is still pending. [Launch and Gatekeeper notes](https://github.com/andyy909/Formnaro-cad/releases/tag/v0.157.1-macos-r9103-r9202-test)

</details>

<!-- formnaro-development-status:start -->
### What’s new in Windows 1.0.2-r1

- Local AI uses updated Python packages and trains offline. The optional GPU runtime requires a driver supporting CUDA 13.0. Older drivers use CPU mode.

### Since 1.0.1

- Starting a new project after a large assembly restores the initial camera so the first part is easy to see.
- Opening a damaged project now gives a readable error and keeps the current model available.
- Robot controls follow changes between English and German while a project is open.
- Formnaro loads several geometries in parallel for large assemblies. Projects with individual BRep blocks above 12 MiB require Formnaro 0.173.0-r25 or later.
- Opening times varied during two simultaneous hour-long sessions with a 1,386-object assembly. [Test details](docs/AKTUELLER-STAND.md)

- **STL** · Right-click a mesh and choose Repair. Formnaro tries several repairs automatically. Check fits and wall thickness after processing large meshes.
- **Cables** · Select a cable directly and use its context menu to edit, reroute or delete it. Clicking an example downloads it once from formnaro.de for offline use. The Slim 950 workstation uses fixed cable geometry.
- **Local AI** · Use AI settings to download the [16 CAD modules](https://formnaro.de/en/ai-lab/#qwen) for the training lab on demand. Download or import Qwen3-0.6B once under AI Chat → Local AI. It then runs offline on the CPU. Formnaro offers a separate CUDA download for compatible NVIDIA GPUs. This small model works best on simple parts. Check dimensions in the preview before applying changes.

[Release highlights](https://formnaro.de/en/development/#current-release) · [K31 · 3D inspection line](https://formnaro.de/en/development/#k31) · [Pillow ImageMath](python-runtime/security-pillow/README.md) · [All releases](https://github.com/andyy909/Formnaro-cad/releases)
<!-- formnaro-development-status:end -->

## Your first part

In **Solid**, sketch an 80 × 40 mm rectangle. Extrude it by 6 mm and cut an 8 mm hole through the centre. Flip the plate over to check the opening. **[Follow the guide](https://formnaro.de/en/guides/)**

### Which mode should I use?

You can [switch interfaces](https://formnaro.de/en/guides/#modes) and keep working on the same model.

| Mode | Try it |
| --- | --- |
| [Easy Tinker](docs/bilder/formnaro-easy-lagerhalter-dark.png) | Combine basic shapes to make a bracket. |
| [Normal](docs/bilder/formnaro-normal-schraubstock-dark.png) | Change the dimensions of a vise jaw. |
| [Solid](docs/SOLID-MODUS.md) | Dimension a sketch, extrude it and add holes. |
| [Fusion](docs/FUSION-MODUS.md) | Step through the design history of a gearbox. |

### Convert STL to STEP

| STL · Triangle mesh | STEP · CAD solid |
| :---: | :---: |
| [![Bracket as a triangle mesh](https://formnaro.de/bock-stl.webp)](https://formnaro.de/en/guides/#stl-step) | [![Reconstructed bracket](https://formnaro.de/bock-step.webp)](https://formnaro.de/en/guides/#stl-step) |

The local converter looks for planes and cylinders in the mesh and rebuilds them as CAD surfaces. Compare hole diameters and overall dimensions with the original before exporting STEP. An STL file does not contain the original design history. [Conversion guide](https://formnaro.de/en/guides/#stl-step)

<details>
<summary><b>File formats and documentation</b></summary>

| Task | Formats and guides |
| --- | --- |
| [Projects](docs/USER-GUIDE.md) | OCAD, FNPACK · [Examples](beispiele/README.md) · [Parameters and variants](docs/PROJEKTPARAMETER.md) |
| [3D models](docs/CAD-KURVEN.md) | STEP/STP, STL, OBJ, 3MF, GLB/glTF · FreeCAD (FCStd) · Fusion (FNEXCHANGE) |
| [Sketches and drawings](docs/TECHNISCHE-ZEICHNUNGEN.md) | SVG, DXF · PDF drawings |
| [Assemblies](docs/TEILE-MATERIAL-BAUGRUPPEN.md) | CSV bills of materials |
| [AI setup](docs/AI-GUIDE.md) | [CAD requests](docs/KI-AUFTRAEGE.md) · [Voice input](docs/SPRACHEINGABE.md) |

</details>

## Development

Use `main`, Git and the Node.js version in [.node-version](.node-version) for development. The Windows release tag is [v1.0.2-r1](https://github.com/andyy909/Formnaro-cad/tree/v1.0.2-r1).

```sh
git clone --branch main https://github.com/andyy909/Formnaro-cad.git
cd Formnaro-cad
npm ci
npm run build
npm start
```

Formnaro downloads Electron on first launch if needed. For native FreeCAD features, run `npm run setup:cad-runtime` on Windows or `npm run setup:cad-runtime:linux` on Linux before `npm start`. See the [build guide](docs/BUILD.md) for the converter and packaging.

- **Contribute** · [Tests and pull requests](CONTRIBUTING.md) · [Codespaces](CONTRIBUTING.md#browser-preview) · [Architecture](docs/ARCHITECTURE.md) · [Release checks](docs/AKTUELLER-STAND.md)
- **Source archives · 1.0.2-r1** · [Formnaro](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-Quellcode-v1.0.2-r1.zip) · [FreeCAD](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-FreeCAD-Quellen-1.1.4.zip) · [CAD kernel](https://github.com/andyy909/Formnaro-cad/releases/download/v1.0.2-r1/Formnaro-CAD-Quellen.zip)
- **Licence** · Formnaro’s own code uses the [MIT licence](LICENSE.txt). [Third-party components](THIRD-PARTY-LICENSES.txt) and parts of the [CAD kernel](licenses/CAD-Quellen-und-Build.txt) have their own licences.

Found a bug? [Open an issue with your version and steps to reproduce it](https://github.com/andyy909/Formnaro-cad/issues). If Formnaro helps you, you can [support development via PayPal](https://www.paypal.com/donate/?hosted_button_id=TPZ9RQ242TJES).
