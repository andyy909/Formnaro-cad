"""Fusion-Skript für den Komponentenbaum eines geprüften Formnaro-Pakets."""
import json
from pathlib import Path
import shutil
import subprocess

ATTR_GROUP = "FormnaroExchange"
READER = Path(__file__).resolve().with_name("read-package.mjs")


def read_plan(filename):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js wurde im PATH nicht gefunden.")
    try:
        result = subprocess.run(
            [node, str(READER), filename],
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


def add_components(core, parent, nodes, definitions):
    for node in nodes:
        if "children" in node:
            group = parent.occurrences.addNewComponent(core.Matrix3D.create())
            if group is None:
                raise RuntimeError(f"Baugruppe konnte nicht erzeugt werden: {node['name']}")
            group.component.name = node["name"]
            add_components(core, group.component, node["children"], definitions)
            continue

        key = node["definitionId"]
        matrix = make_transform(core, node["worldTransform"])
        if key in definitions:
            occurrence = parent.occurrences.addExistingComponent(definitions[key], matrix)
        else:
            occurrence = parent.occurrences.addNewComponent(matrix)
            if occurrence is not None:
                component = occurrence.component
                component.name = node["definitionName"]
                set_attribute(component, "definitionId", key)
                definitions[key] = component
        if occurrence is None:
            raise RuntimeError(f"Vorkommen konnte nicht erzeugt werden: {node['occurrenceId']}")
        set_attribute(occurrence, "occurrenceId", node["occurrenceId"])
        set_attribute(occurrence, "occurrenceName", node["name"])


def import_selected(app, core, read=read_plan):
    ui = app.userInterface
    dialog = ui.createFileDialog()
    dialog.title = "CAD-Austauschpaket öffnen"
    dialog.filter = "Formnaro-Austauschpaket (*.fnexchange);;Alle Dateien (*.*)"
    dialog.isMultiSelectEnabled = False
    if dialog.showOpen() != core.DialogResults.DialogOK:
        return

    nodes = read(dialog.filename)
    document = app.documents.add(core.DocumentTypes.FusionDesignDocumentType)
    if document is None:
        raise RuntimeError("Fusion konnte kein neues Dokument öffnen.")
    try:
        design = document.products.itemByProductType("DesignProductType")
        if design is None:
            raise RuntimeError("Fusion konnte das neue Design nicht öffnen.")
        add_components(core, design.rootComponent, nodes, {})
    except Exception as error:
        try:
            if not document.close(False):
                raise RuntimeError("Fusion hat das Schließen abgelehnt.")
        except Exception as close_error:
            raise RuntimeError(
                f"{error}\nDas neu angelegte Teildokument konnte nicht geschlossen werden: {close_error}"
            ) from error
        raise


def run(_context):
    import adsk.core

    app = adsk.core.Application.get()
    try:
        import_selected(app, adsk.core)
    except Exception as error:
        app.userInterface.messageBox(str(error), "Formnaro CAD-Austausch")
