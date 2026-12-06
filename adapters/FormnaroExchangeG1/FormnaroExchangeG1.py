"""Fusion-Add-in für den nativen Geometrieimport eines geprüften Formnaro-Pakets."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import fusion_addin
from fusion_geometry import build_plan, referenced_steps
from fusion_joints import build_joints
from fusion_motion import build_screw_links

ATTR_GROUP = "FormnaroExchange"
READER = SCRIPT_DIR / "read-package.mjs"


class ImportResult:
    """Ergebnis des Imports: Instanzen, native Gelenke und Schraubkopplungen."""

    __slots__ = ("instances", "joints", "screw_links", "fixed_base_id")

    def __init__(self, instances, joints=None, screw_links=None, fixed_base_id=None):
        self.instances = instances
        self.joints = {} if joints is None else joints
        self.screw_links = {} if screw_links is None else screw_links
        self.fixed_base_id = fixed_base_id


def read_plan(filename, directory):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js wurde im PATH nicht gefunden.")
    try:
        result = subprocess.run(
            [node, str(READER), str(filename), str(directory)],
            capture_output=True, encoding="utf-8", errors="replace", timeout=120,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("Die Prüfung des CAD-Austauschpakets hat zu lange gedauert.") from error
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Das CAD-Austauschpaket konnte nicht geprüft werden.")
    return json.loads(result.stdout)


def make_transform(core, world):
    matrix = core.Matrix3D.create()
    # Formnaro: spaltenweise, mm. Fusion: Zugriff Zeile/Spalte, cm.
    for row in range(3):
        for column in range(4):
            value = world[column * 4 + row]
            if not matrix.setCell(row, column, value / 10 if column == 3 else value):
                raise RuntimeError("Eine Platzierung konnte nicht nach Fusion übertragen werden.")
    return matrix


def set_attribute(entity, key, value):
    if entity.attributes.add(ATTR_GROUP, key, value) is None:
        raise RuntimeError(f"Die Formnaro-Kennung {key} konnte nicht gespeichert werden.")


def root_proxy(occurrence, parent_proxy, label):
    """Liefert das Vorkommen in der Wurzelbaugruppe, bei Bedarf als Proxy."""
    if parent_proxy is None:
        return occurrence
    proxy = occurrence.createForAssemblyContext(parent_proxy)
    if proxy is None:
        raise RuntimeError(f"Für {label} konnte kein Vorkommen im Wurzelkontext erzeugt werden.")
    return proxy


def import_definition(app, component, step_path, definition_id):
    manager = app.importManager
    options = manager.createSTEPImportOptions(str(step_path))
    if options is None:
        raise RuntimeError(f"Fusion konnte den STEP-Import für die Definition {definition_id} nicht vorbereiten.")
    options.isViewFit = False
    if not manager.importToTarget(options, component):
        raise RuntimeError(f"Die STEP-Definition {definition_id} konnte nicht importiert werden.")


def check_step_files(plan, workspace):
    root = workspace.resolve()
    for definition_id, step_file in referenced_steps(plan):
        path = (root / step_file).resolve()
        if path.parent != root or not path.is_file():
            raise RuntimeError(
                f"Die STEP-Datei der Definition {definition_id} fehlt im Arbeitsordner."
            )


def motion_sections(package):
    """Liest die validierten Bewegungsdaten aus dem Node-Plan."""
    joints = package.get("joints", [])
    screw_drives = package.get("screwDrives", [])
    fixed_base_id = package.get("fixedBaseId")
    if not isinstance(joints, (list, tuple)):
        raise RuntimeError("Die Gelenkliste des CAD-Austauschpakets ist ungültig.")
    if not isinstance(screw_drives, (list, tuple)):
        raise RuntimeError("Die Schraubantriebsliste des CAD-Austauschpakets ist ungültig.")
    if fixed_base_id is not None and (
            not isinstance(fixed_base_id, str) or not fixed_base_id):
        raise RuntimeError("Die feste Basis des CAD-Austauschpakets ist ungültig.")
    return list(joints), list(screw_drives), fixed_base_id


def add_components(app, core, parent, nodes, components, instances, workspace, parent_proxy):
    for node in nodes:
        matrix = make_transform(core, node.local)
        if node.kind == "group":
            occurrence = parent.occurrences.addNewComponent(matrix)
            if occurrence is None:
                raise RuntimeError(f"Baugruppe konnte nicht erzeugt werden: {node.name}")
            occurrence.component.name = node.name
            if node.id is not None:
                set_attribute(occurrence, "groupId", node.id)
                set_attribute(occurrence.component, "groupId", node.id)
            proxy = root_proxy(occurrence, parent_proxy, node.id or node.name)
            if node.id is not None:
                instances[node.id] = proxy
            add_components(
                app, core, occurrence.component, node.children,
                components, instances, workspace, proxy,
            )
            continue

        definition = components.get(node.definition_id)
        if definition is None:
            occurrence = parent.occurrences.addNewComponent(matrix)
            if occurrence is None:
                raise RuntimeError(f"Vorkommen konnte nicht erzeugt werden: {node.occurrence_id}")
            definition = occurrence.component
            definition.name = node.definition_name
            set_attribute(definition, "definitionId", node.definition_id)
            import_definition(app, definition, workspace / node.step_file, node.definition_id)
            components[node.definition_id] = definition
        else:
            occurrence = parent.occurrences.addExistingComponent(definition, matrix)
            if occurrence is None:
                raise RuntimeError(f"Vorkommen konnte nicht erzeugt werden: {node.occurrence_id}")
        set_attribute(occurrence, "occurrenceId", node.occurrence_id)
        set_attribute(occurrence, "occurrenceName", node.name)
        instances[node.occurrence_id] = root_proxy(occurrence, parent_proxy, node.occurrence_id)
    return instances


def import_selected(app, core, read=read_plan, make_workspace=tempfile.mkdtemp,
                    release_workspace=shutil.rmtree):
    ui = app.userInterface
    dialog = ui.createFileDialog()
    dialog.title = "CAD-Austauschpaket öffnen"
    dialog.filter = "Formnaro-Austauschpaket (*.fnexchange);;Alle Dateien (*.*)"
    dialog.isMultiSelectEnabled = False
    if dialog.showOpen() != core.DialogResults.DialogOK:
        return None
    return import_package(app, core, dialog.filename, read, make_workspace, release_workspace)


def import_package(app, core, filename, read=read_plan, make_workspace=tempfile.mkdtemp,
                   release_workspace=shutil.rmtree):
    """Importiert ein Paket ohne Dialog in ein neues Dokument (Button und Prüfläufe)."""
    workspace = Path(make_workspace(prefix="formnaro-fusion-"))
    document = None
    try:
        package = read(filename, workspace)
        if not isinstance(package, dict):
            raise RuntimeError("Das CAD-Austauschpaket lieferte keinen gültigen Plan.")
        plan = build_plan(package.get("nodes", []), package.get("definitions", []))
        check_step_files(plan, workspace)
        joints, screw_drives, fixed_base_id = motion_sections(package)

        document = app.documents.add(core.DocumentTypes.FusionDesignDocumentType)
        if document is None:
            raise RuntimeError("Fusion konnte kein neues Dokument öffnen.")
        design = document.products.itemByProductType("DesignProductType")
        if design is None:
            raise RuntimeError("Fusion konnte das neue Design nicht öffnen.")
        root = design.rootComponent
        # First every body and instance, then the joints on the complete
        # instance map. FU09 fixes fixedBaseId before the first joint, so the
        # motion coupling in FU10 sees the finished native joints.
        instances = add_components(app, core, root, plan, {}, {}, workspace, None)
        joints_by_id = {}
        screw_links = {}
        if joints or screw_drives or fixed_base_id is not None:
            joints_by_id = build_joints(root, instances, joints, fixed_base_id)
            screw_links = build_screw_links(root, joints_by_id, screw_drives)
        return ImportResult(instances, joints_by_id, screw_links, fixed_base_id)
    except Exception as error:
        if document is not None:
            try:
                if not document.close(False):
                    raise RuntimeError("Fusion hat das Schließen abgelehnt.")
            except Exception as close_error:
                raise RuntimeError(
                    f"{error}\nDas neu angelegte Teildokument konnte nicht geschlossen werden: {close_error}"
                ) from error
        raise
    finally:
        release_workspace(workspace, ignore_errors=True)


ADDIN_STATE = fusion_addin.AddInState()


def run(_context):
    """Startet das Add-in: legt den Importbutton in »Einfügen« an."""
    import adsk.core

    app = adsk.core.Application.get()
    try:
        fusion_addin.start(app, adsk.core, ADDIN_STATE, lambda: import_selected(app, adsk.core))
    except Exception as error:
        try:
            fusion_addin.stop(app, ADDIN_STATE)
        except Exception:
            pass
        fusion_addin.show_error(app.userInterface, error, detail=True)


def stop(_context):
    """Beendet das Add-in und entfernt Button, Befehl und Ereignis."""
    import adsk.core

    app = adsk.core.Application.get()
    try:
        fusion_addin.stop(app, ADDIN_STATE)
    except Exception as error:
        fusion_addin.show_error(app.userInterface, error, detail=True)
