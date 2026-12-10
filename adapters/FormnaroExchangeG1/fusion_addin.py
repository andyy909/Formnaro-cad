"""Fusion-Add-in-Hülle: Werkzeugleistenbefehl für den geprüften Paketimport.

Der Befehl selbst führt keinen Import aus. Er löst ein eigenes Fusion-Ereignis
aus, sodass der Import wie das bisherige Skript außerhalb des Befehlskontexts
läuft und sein neues Dokument nicht an die Transaktion des aktiven Designs
gebunden ist.
"""
import math
from pathlib import Path
from threading import Thread
import traceback

COMMAND_ID = "FormnaroExchangeG1Import"
COMMAND_NAME = "Formnaro-Paket importieren"
COMMAND_TOOLTIP = (
    "Öffnet ein Formnaro CAD-Austauschpaket (.fnexchange) als neue, "
    "ungespeicherte Fusion-Baugruppe mit nativen Gelenken."
)
EVENT_ID = "FormnaroExchangeG1ImportRequested"
WORKSPACE_ID = "FusionSolidEnvironment"
PANEL_ID = "InsertPanel"
MESSAGE_TITLE = "Formnaro CAD-Austausch"
RESOURCES = Path(__file__).resolve().parent / "resources" / "FormnaroImport"


class AddInState:
    """Hält Handler und Ereignis am Leben, solange das Add-in läuft."""

    def __init__(self):
        self.handlers = []
        self.event = None


def show_error(ui, error, detail=False):
    message = str(error) or type(error).__name__
    if detail:
        message = f"{message}\n\n{traceback.format_exc()}"
    try:
        ui.messageBox(message, MESSAGE_TITLE)
    except Exception:
        pass


def run_import(app, run):
    """Führt den Import aus und zeigt Fehler und unwirksame Bewegungsgrenzen an."""
    try:
        result = run()
    except Exception as error:
        show_error(app.userInterface, error)
        return None

    limits = getattr(result.joints, "unenforced_limits", ()) if result is not None else ()
    if limits:
        details = []
        for limit in limits:
            name = result.joints[limit["jointId"]].name
            bound = "Untergrenze" if limit["bound"] == "min" else "Obergrenze"
            value = limit["requested"]
            unit = " mm"
            if limit["kind"] == "revolute":
                value = math.degrees(value)
                unit = "°"
            details.append(f"{name}, {bound} {value:.9g}{unit}")
        app.userInterface.messageBox(
            "Das Paket wurde importiert. Fusion hat folgende Bewegungsgrenzen nicht übernommen.\n\n"
            + "\n".join(details),
            MESSAGE_TITLE,
        )
    return result


def resource_folder():
    return str(RESOURCES) if (RESOURCES / "16x16.png").is_file() else ""


def remove_ui(ui):
    """Entfernt Button und Befehlsdefinition, auch Reste eines abgebrochenen Laufs."""
    workspace = ui.workspaces.itemById(WORKSPACE_ID)
    panel = workspace.toolbarPanels.itemById(PANEL_ID) if workspace else None
    control = panel.controls.itemById(COMMAND_ID) if panel else None
    if control:
        control.deleteMe()
    definition = ui.commandDefinitions.itemById(COMMAND_ID)
    if definition:
        definition.deleteMe()


def start(app, core, state, run):
    """Registriert Ereignis, Befehl und Button. ``run`` ist der eigentliche Import."""
    ui = app.userInterface
    stop(app, state)
    try:
        # Rest eines abgestürzten Laufs: dieselbe Kennung wäre sonst belegt.
        app.unregisterCustomEvent(EVENT_ID)
    except Exception:
        pass

    class ImportRequested(core.CustomEventHandler):
        def notify(self, _args):
            run_import(app, run)

    class CommandExecuted(core.CommandEventHandler):
        def notify(self, _args):
            # Fusion delivers the import on the main thread once the command is idle.
            Thread(target=app.fireCustomEvent, args=(EVENT_ID,), daemon=True).start()

    class CommandCreated(core.CommandCreatedEventHandler):
        def notify(self, args):
            executed = CommandExecuted()
            if not args.command.execute.add(executed):
                show_error(ui, RuntimeError("Der Importbefehl konnte nicht vorbereitet werden."))
                return
            state.handlers.append(executed)

    event = app.registerCustomEvent(EVENT_ID)
    if event is None:
        raise RuntimeError("Fusion konnte das Importereignis nicht registrieren.")
    state.event = event
    requested = ImportRequested()
    if not event.add(requested):
        raise RuntimeError("Fusion konnte das Importereignis nicht anbinden.")
    state.handlers.append(requested)

    definition = ui.commandDefinitions.addButtonDefinition(
        COMMAND_ID, COMMAND_NAME, COMMAND_TOOLTIP, resource_folder(),
    )
    if definition is None:
        raise RuntimeError("Fusion konnte den Importbefehl nicht anlegen.")
    created = CommandCreated()
    if not definition.commandCreated.add(created):
        raise RuntimeError("Fusion konnte den Importbefehl nicht anbinden.")
    state.handlers.append(created)

    workspace = ui.workspaces.itemById(WORKSPACE_ID)
    panel = workspace.toolbarPanels.itemById(PANEL_ID) if workspace else None
    if panel is None:
        raise RuntimeError("Die Fusion-Werkzeugleiste »Einfügen« wurde nicht gefunden.")
    control = panel.controls.addCommand(definition)
    if control is None:
        raise RuntimeError("Fusion konnte den Importbutton nicht einfügen.")
    control.isPromoted = True
    control.isPromotedByDefault = True
    return control


def stop(app, state):
    """Gibt alles frei, was ``start`` angelegt hat. Fehlende Teile sind kein Fehler."""
    errors = []
    try:
        remove_ui(app.userInterface)
    except Exception as error:
        errors.append(error)
    if state.event is not None:
        try:
            app.unregisterCustomEvent(EVENT_ID)
        except Exception as error:
            errors.append(error)
    state.event = None
    state.handlers.clear()
    if errors:
        raise errors[0]
