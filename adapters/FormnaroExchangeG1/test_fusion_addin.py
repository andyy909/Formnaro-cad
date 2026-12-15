import json
import math
from pathlib import Path
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import FormnaroExchangeG1
import fusion_addin
from fusion_addin import COMMAND_ID, DISPATCH_ERROR, EVENT_ID, FAILURE_PREFIX, PANEL_ID, WORKSPACE_ID, AddInState
from fusion_joints import JointResult

HERE = Path(__file__).resolve().parent


class Handler:
    def notify(self, args):
        raise NotImplementedError


class Event(list):
    def __init__(self, accept=True):
        super().__init__()
        self.accept = accept

    def add(self, handler):
        if not self.accept:
            return False
        self.append(handler)
        return True


class Item:
    def __init__(self, owner, item_id):
        self.owner = owner
        self.id = item_id
        self.isPromoted = False
        self.isPromotedByDefault = False

    def deleteMe(self):
        del self.owner[self.id]
        return True


class Collection(dict):
    def itemById(self, item_id):
        return self.get(item_id)


class Definitions(Collection):
    def __init__(self):
        super().__init__()
        self.calls = []

    def addButtonDefinition(self, item_id, name, tooltip, resources):
        if item_id in self:
            raise RuntimeError("Befehl existiert bereits")
        self.calls.append((item_id, name, tooltip, resources))
        definition = Item(self, item_id)
        definition.commandCreated = Event()
        self[item_id] = definition
        return definition


class Controls(Collection):
    def addCommand(self, definition):
        if definition.id in self:
            raise RuntimeError("Button existiert bereits")
        control = Item(self, definition.id)
        self[definition.id] = control
        return control


class FakeApp:
    def __init__(self):
        self.messages = []
        self.worker_ui_accesses = []
        self.in_worker = False
        self.controls = Controls()
        panel = SimpleNamespace(controls=self.controls)
        workspace = SimpleNamespace(toolbarPanels=Collection({PANEL_ID: panel}))
        self.definitions = Definitions()
        self.ui = SimpleNamespace(
            commandDefinitions=self.definitions,
            workspaces=Collection({WORKSPACE_ID: workspace}),
            messageBox=lambda text, title: self.messages.append((title, text)),
        )
        self.events = {}
        self.fired = []
        self.fire_attempts = []
        self.fire_results = []
        self.event_queued = threading.Event()

    @property
    def userInterface(self):
        if self.in_worker or threading.current_thread() is not threading.main_thread():
            self.worker_ui_accesses.append("userInterface")
        return self.ui

    def registerCustomEvent(self, event_id):
        if event_id in self.events:
            raise RuntimeError("Ereignis existiert bereits")
        self.events[event_id] = Event()
        return self.events[event_id]

    def unregisterCustomEvent(self, event_id):
        if event_id not in self.events:
            raise RuntimeError("Ereignis unbekannt")
        del self.events[event_id]
        return True

    def fireCustomEvent(self, event_id, payload):
        message = (event_id, payload)
        self.fire_attempts.append(message)
        accepted, queued = self.fire_results.pop(0) if self.fire_results else (True, True)
        if isinstance(accepted, Exception):
            raise accepted
        if queued:
            self.fired.append(message)
            self.event_queued.set()
        return accepted


CORE = SimpleNamespace(
    CustomEventHandler=Handler,
    CommandEventHandler=Handler,
    CommandCreatedEventHandler=Handler,
)


def click(app):
    """Bildet den Klick nach: Fusion erzeugt den Befehl und führt ihn aus."""
    definition = app.definitions[COMMAND_ID]
    command = SimpleNamespace(execute=Event())
    for handler in definition.commandCreated:
        handler.notify(SimpleNamespace(command=command))
    for handler in command.execute:
        handler.notify(SimpleNamespace(command=command))
    return command


def deliver(app):
    """Bildet Fusions spätere Zustellung des eigenen Ereignisses nach."""
    fired = app.fired.copy()
    app.fired.clear()
    for event_id, payload in fired:
        for handler in list(app.events.get(event_id, [])):
            handler.notify(SimpleNamespace(additionalInfo=payload))


class AddInTests(unittest.TestCase):
    def setUp(self):
        self.app = FakeApp()
        self.state = AddInState()
        self.imports = []
        self.addCleanup(self.assertEqual, self.app.worker_ui_accesses, [])
        timeout = patch.object(fusion_addin, "DISPATCH_ACK_TIMEOUT", 0)
        timeout.start()
        self.addCleanup(timeout.stop)
        thread = patch.object(fusion_addin, "Thread", side_effect=self.make_worker)
        self.worker = thread.start()
        self.addCleanup(thread.stop)

    def make_worker(self, *, target, args, daemon):
        self.assertTrue(daemon)

        def execute_worker():
            self.app.in_worker = True
            try:
                target(*args)
            finally:
                self.app.in_worker = False

        return SimpleNamespace(start=execute_worker)

    def start(self, run=None):
        return fusion_addin.start(
            self.app, CORE, self.state, run or (lambda: self.imports.append("import")),
        )

    def test_start_places_promoted_button_in_insert_panel(self):
        control = self.start()
        self.assertIs(self.app.controls[COMMAND_ID], control)
        self.assertTrue(control.isPromoted)
        self.assertTrue(control.isPromotedByDefault)
        (item_id, name, _tooltip, resources), = self.app.definitions.calls
        self.assertEqual(item_id, COMMAND_ID)
        self.assertEqual(name, "Formnaro-Paket importieren")
        self.assertEqual(Path(resources), HERE / "resources" / "FormnaroImport")
        self.assertIn(EVENT_ID, self.app.events)
        self.assertEqual(self.imports, [])

    def test_icons_exist_for_all_fusion_sizes(self):
        folder = HERE / "resources" / "FormnaroImport"
        for name in ("16x16.png", "32x32.png", "16x16@2x.png", "32x32@2x.png"):
            self.assertTrue((folder / name).read_bytes().startswith(b"\x89PNG"), name)

    def test_click_imports_only_after_custom_event(self):
        self.start()
        click(self.app)
        self.assertEqual(len(self.app.fired), 1)
        self.assertEqual(self.app.fired[0][0], EVENT_ID)
        self.assertEqual(self.imports, [], "Import darf nicht im Befehlskontext laufen")
        deliver(self.app)
        self.assertEqual(self.imports, ["import"])
        click(self.app)
        deliver(self.app)
        self.assertEqual(self.imports, ["import", "import"])
        self.assertEqual(self.app.messages, [])

    def test_import_warns_about_unenforced_limits(self):
        joints = JointResult()
        joints["spindle"] = SimpleNamespace(name="Spindel")
        joints["slide"] = SimpleNamespace(name="Schlitten")
        joints.unenforced_limits.extend([
            {"jointId": "spindle", "kind": "revolute", "bound": "min", "requested": -14 * math.pi},
            {"jointId": "slide", "kind": "prismatic", "bound": "max", "requested": 21},
        ])
        self.start(lambda: FormnaroExchangeG1.ImportResult({}, joints))

        click(self.app)
        self.assertEqual(self.app.messages, [])
        deliver(self.app)

        self.assertEqual(len(self.app.messages), 1)
        title, message = self.app.messages[0]
        self.assertEqual(title, "Formnaro CAD-Austausch")
        self.assertIn("Paket wurde importiert", message)
        self.assertIn("Spindel", message)
        self.assertIn("Untergrenze -2520°", message)
        self.assertIn("Schlitten", message)
        self.assertIn("Obergrenze 21 mm", message)

    def test_import_without_unenforced_limits_has_no_warning(self):
        for joints in ({}, JointResult()):
            with self.subTest(joints=type(joints)):
                self.start(lambda: FormnaroExchangeG1.ImportResult({}, joints))
                click(self.app)
                deliver(self.app)
                self.assertEqual(self.app.messages, [])

    def test_import_error_is_shown_in_fusion(self):
        def failing():
            raise RuntimeError("Paket beschädigt")

        self.start(failing)
        click(self.app)
        deliver(self.app)
        self.assertEqual(self.app.messages, [("Formnaro CAD-Austausch", "Paket beschädigt")])

    def test_event_dispatch_runs_in_worker_and_import_waits_for_delivery(self):
        self.start()
        click(self.app)
        self.worker.assert_called_once()
        self.assertEqual(len(self.app.fire_attempts), 1)
        self.assertEqual(self.app.messages, [])
        self.assertEqual(self.imports, [])
        self.app.fired.append(self.app.fired[0])
        deliver(self.app)
        self.assertEqual(self.imports, ["import"])

    def test_false_return_can_still_deliver_import_without_warning(self):
        self.start()
        self.app.fire_results = [(False, True), (True, True)]
        click(self.app)
        self.assertEqual(len(self.app.fired), 2)
        deliver(self.app)
        self.assertEqual(self.imports, ["import"])
        self.assertEqual(self.app.messages, [])

    def test_rejected_import_event_is_reported_at_main_thread_delivery(self):
        self.start()
        self.app.fire_results = [(False, False), (True, True)]
        click(self.app)
        self.assertEqual(self.app.messages, [])
        self.assertEqual(self.app.fired[0][1], FAILURE_PREFIX + self.app.fire_attempts[0][1])
        deliver(self.app)
        self.assertEqual(self.app.messages, [("Formnaro CAD-Austausch", DISPATCH_ERROR)])
        self.assertEqual(self.imports, [])

    def test_late_import_event_does_not_run_or_claim_the_next_request(self):
        self.start()
        self.app.fire_results = [(False, False), (True, True)]
        click(self.app)
        late = self.app.fire_attempts[0]
        deliver(self.app)
        self.assertEqual(self.imports, [])

        self.app.fired.append(late)
        click(self.app)
        deliver(self.app)
        self.assertEqual(self.imports, ["import"])
        self.assertEqual(self.app.messages, [("Formnaro CAD-Austausch", DISPATCH_ERROR)])

    def test_rejected_error_event_surfaces_on_next_click(self):
        self.start()
        self.app.fire_results = [(False, False), (False, False)]
        with self.assertLogs(fusion_addin.LOG, level="WARNING"):
            click(self.app)
        self.assertEqual(self.app.messages, [])
        self.assertEqual(self.app.fired, [])

        click(self.app)
        self.assertEqual(self.app.messages, [("Formnaro CAD-Austausch", DISPATCH_ERROR)])
        self.worker.assert_called_once()
        click(self.app)
        deliver(self.app)
        self.assertEqual(self.imports, ["import"])

    def test_failed_dispatch_exception_is_reported_on_main_thread(self):
        self.start()
        self.app.fire_results = [(RuntimeError("blocked"), False), (True, True)]
        with self.assertLogs(fusion_addin.LOG, level="ERROR"):
            click(self.app)
        self.assertEqual(self.app.messages, [])
        deliver(self.app)
        self.assertEqual(self.app.messages, [("Formnaro CAD-Austausch", DISPATCH_ERROR)])
        self.assertEqual(self.imports, [])

    def test_stop_removes_everything_and_restart_works(self):
        self.start()
        click(self.app)
        fusion_addin.stop(self.app, self.state)
        self.assertEqual(dict(self.app.controls), {})
        self.assertEqual(dict(self.app.definitions), {})
        self.assertEqual(self.app.events, {})
        self.assertEqual(self.state.handlers, [])
        self.assertIsNone(self.state.event)
        self.start()
        self.assertIn(COMMAND_ID, self.app.controls)
        deliver(self.app)
        self.assertEqual(self.imports, [])

    def test_start_cleans_leftovers_of_crashed_run(self):
        self.start()
        self.state = AddInState()
        self.start()
        self.assertEqual(list(self.app.controls), [COMMAND_ID])
        self.assertEqual(list(self.app.events), [EVENT_ID])
        self.assertEqual(len(self.app.events[EVENT_ID]), 1)

    def test_stop_without_start_is_harmless(self):
        fusion_addin.stop(self.app, self.state)
        self.assertEqual(self.app.messages, [])

    def test_missing_panel_fails_start(self):
        self.app.userInterface.workspaces.clear()
        with self.assertRaisesRegex(RuntimeError, "Einfügen"):
            self.start()


class EntryPointTests(unittest.TestCase):
    def setUp(self):
        self.app = FakeApp()
        self.addCleanup(self.assertEqual, self.app.worker_ui_accesses, [])
        self.adsk = SimpleNamespace(core=SimpleNamespace(
            Application=SimpleNamespace(get=lambda: self.app), **vars(CORE),
        ))
        self.addCleanup(setattr, FormnaroExchangeG1, "ADDIN_STATE", FormnaroExchangeG1.ADDIN_STATE)
        FormnaroExchangeG1.ADDIN_STATE = AddInState()
        modules = {"adsk": self.adsk, "adsk.core": self.adsk.core}
        patcher = patch.dict("sys.modules", modules)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_run_registers_button_and_click_calls_import_core(self):
        calls = []
        with patch.object(FormnaroExchangeG1, "import_selected",
                          lambda app, core: calls.append((app, core))):
            FormnaroExchangeG1.run({"IsApplicationStartup": True})
            click(self.app)
            self.assertTrue(self.app.event_queued.wait(2))
            deliver(self.app)
        self.assertEqual(calls, [(self.app, self.adsk.core)])
        FormnaroExchangeG1.stop({})
        self.assertEqual(dict(self.app.controls), {})
        self.assertEqual(self.app.events, {})
        self.assertEqual(self.app.messages, [])

    def test_real_worker_stops_waiting_when_false_delivery_is_acknowledged(self):
        calls = []
        workers = []
        self.app.fire_results = [(False, True)]

        def capture_worker(**kwargs):
            worker = threading.Thread(**kwargs)
            workers.append(worker)
            return worker

        with patch.object(fusion_addin, "Thread", side_effect=capture_worker):
            fusion_addin.start(self.app, self.adsk.core, FormnaroExchangeG1.ADDIN_STATE,
                               lambda: calls.append(threading.current_thread()))
            click(self.app)
            self.assertTrue(self.app.event_queued.wait(2))
            deliver(self.app)
            workers[0].join(2)

        self.assertFalse(workers[0].is_alive())
        self.assertEqual(calls, [threading.main_thread()])
        self.assertEqual(len(self.app.fire_attempts), 1)
        self.assertEqual(self.app.messages, [])

    def test_failed_run_reports_and_leaves_nothing_behind(self):
        self.app.userInterface.workspaces.clear()
        FormnaroExchangeG1.run({})
        self.assertEqual(len(self.app.messages), 1)
        self.assertIn("Einfügen", self.app.messages[0][1])
        self.assertEqual(dict(self.app.definitions), {})
        self.assertEqual(self.app.events, {})

    def test_manifest_declares_startup_addin(self):
        manifest = json.loads((HERE / "FormnaroExchangeG1.manifest").read_text(encoding="utf-8"))
        self.assertEqual(manifest["type"], "addin")
        self.assertTrue(manifest["runOnStartup"])


if __name__ == "__main__":
    unittest.main()
