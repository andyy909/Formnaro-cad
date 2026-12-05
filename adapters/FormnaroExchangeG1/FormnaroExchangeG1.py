"""Fusion-Skript für den nativen Geometrieimport eines geprüften Formnaro-Pakets."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from fusion_geometry import build_plan, referenced_steps

ATTR_GROUP = "FormnaroExchange"
READER = SCRIPT_DIR / "read-package.mjs"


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

    workspace = Path(make_workspace(prefix="formnaro-fusion-"))
    document = None
    try:
        package = read(dialog.filename, workspace)
        if not isinstance(package, dict):
            raise RuntimeError("Das CAD-Austauschpaket lieferte keinen gültigen Plan.")
        plan = build_plan(package.get("nodes", []), package.get("definitions", []))
        check_step_files(plan, workspace)

        document = app.documents.add(core.DocumentTypes.FusionDesignDocumentType)
        if document is None:
            raise RuntimeError("Fusion konnte kein neues Dokument öffnen.")
        design = document.products.itemByProductType("DesignProductType")
        if design is None:
            raise RuntimeError("Fusion konnte das neue Design nicht öffnen.")
        return add_components(
            app, core, design.rootComponent, plan, {}, {}, workspace, None,
        )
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


def run(_context):
    import adsk.core

    app = adsk.core.Application.get()
    try:
        import_selected(app, adsk.core)
    except Exception as error:
        app.userInterface.messageBox(str(error), "Formnaro CAD-Austausch")
