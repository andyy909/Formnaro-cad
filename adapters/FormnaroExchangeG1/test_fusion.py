import math
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import fusion_joints
from FormnaroExchangeG1 import ATTR_GROUP, import_package, import_selected
from fusion_geometry import checked_world, local_transform, multiply

IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def transform(degrees=0.0, translation=(0.0, 0.0, 0.0)):
    angle = math.radians(degrees)
    cosine, sine = round(math.cos(angle), 12), round(math.sin(angle), 12)
    return [
        cosine, sine, 0, 0,
        -sine, cosine, 0, 0,
        0, 0, 1, 0,
        translation[0], translation[1], translation[2], 1,
    ]


class Matrix:
    def __init__(self):
        self.cells = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]

    def setCell(self, row, column, value):
        self.cells[row][column] = value
        return True

    def getCell(self, row, column):
        return self.cells[row][column]


class Attributes(dict):
    def add(self, group, key, value):
        self[group, key] = value
        return object()


class Proxy:
    def __init__(self, native, context):
        self.native = native
        self.context = context
        self.isGrounded = False

    @property
    def transform(self):
        return self.native.transform


class Occurrence:
    def __init__(self, component, matrix):
        self.component = component
        self.matrix = matrix
        self.transform = matrix
        self.isGrounded = False
        self.attributes = Attributes()

    def createForAssemblyContext(self, context):
        return Proxy(self, context)


class Occurrences(list):
    def __init__(self):
        super().__init__()
        self.fail_new = False
        self.fail_existing = False

    def addNewComponent(self, matrix):
        if self.fail_new:
            return None
        occurrence = Occurrence(component(), matrix)
        self.append(occurrence)
        return occurrence

    def addExistingComponent(self, definition, matrix):
        if self.fail_existing:
            return None
        occurrence = Occurrence(definition, matrix)
        self.append(occurrence)
        return occurrence


def component():
    return SimpleNamespace(name="", occurrences=Occurrences(), attributes=Attributes())


class ImportManager:
    def __init__(self, fail=False):
        self.fail = fail
        self.prepared = []
        self.imported = []

    def createSTEPImportOptions(self, path):
        self.prepared.append(path)
        return SimpleNamespace(filename=path, isViewFit=True)

    def importToTarget(self, options, target):
        self.imported.append((options.filename, target))
        return not self.fail


def leaf(definition, occurrence, world, name=None):
    return {
        "definitionId": definition,
        "definitionName": f"Definition {definition}",
        "occurrenceId": occurrence,
        "name": name or occurrence.title(),
        "worldTransform": world,
    }


class FusionTests(unittest.TestCase):
    def setUp(self):
        self.root = component()
        self.closed = []
        self.created = []
        self.read_calls = []
        self.workspace = None
        self.workspace_was_empty = None
        self.foreign = SimpleNamespace(name="Fremdes Dokument", close=self.fail)
        self.document = SimpleNamespace(
            products=SimpleNamespace(itemByProductType=lambda _: SimpleNamespace(rootComponent=self.root)),
            close=lambda save: self.closed.append(save) or True,
        )
        self.import_manager = ImportManager()
        self.dialog = SimpleNamespace(showOpen=lambda: "ok", filename="Geprüftes Paket.fnexchange")
        self.app = SimpleNamespace(
            activeDocument=self.foreign,
            userInterface=SimpleNamespace(createFileDialog=lambda: self.dialog),
            documents=SimpleNamespace(add=lambda kind: self.created.append(kind) or self.document),
            importManager=self.import_manager,
        )
        self.core = SimpleNamespace(
            DialogResults=SimpleNamespace(DialogOK="ok"),
            DocumentTypes=SimpleNamespace(FusionDesignDocumentType="design"),
            Matrix3D=SimpleNamespace(create=Matrix),
        )

    def reader(self, package):
        def read(filename, directory):
            self.read_calls.append((filename, directory))
            self.workspace = directory
            self.workspace_was_empty = not any(Path(directory).iterdir())
            for definition in package["definitions"]:
                (Path(directory) / definition["stepFile"]).write_text(
                    "ISO-10303-21;", encoding="utf-8",
                )
            return package

        return read

    def package(self, nodes, definitions, joints=None, screw_drives=None,
                fixed_base_id=None):
        return {
            "version": 1,
            "nodes": nodes,
            "definitions": definitions,
            "joints": joints or [],
            "screwDrives": screw_drives or [],
            "fixedBaseId": fixed_base_id,
        }

    def test_local_transform_removes_parent_rotation_and_translation(self):
        parent = checked_world(transform(90, (10, 20, 30)), "Eltern")
        world = checked_world(transform(180, (40, 50, 60)), "Kind")
        local = local_transform(parent, world)
        for actual, expected in zip(multiply(parent, local), world):
            self.assertAlmostEqual(actual, expected, places=9)

    def test_imports_each_definition_once_and_builds_world_instance_map(self):
        group_world = transform(0, (10, 0, 0))
        nodes = [
            {
                "name": "Maschine",
                "children": [
                    {
                        "name": "Antrieb",
                        "groupId": "g1",
                        "worldTransform": group_world,
                        "children": [
                            leaf("a", "links", transform(0, (13, 0, 0)), "Links"),
                            leaf("a", "rechts", transform(90, (10, 3, 0)), "Rechts"),
                            {
                                "name": "Tief",
                                "children": [
                                    leaf("b", "tief", transform(0, (13, 0, 0))),
                                ],
                            },
                        ],
                    },
                ],
            },
            leaf("b", "spare", IDENTITY),
        ]
        definitions = [
            {"id": "a", "stepFile": "definition-1.step"},
            {"id": "b", "stepFile": "definition-2.step"},
        ]
        package = self.package(nodes, definitions)

        result = import_selected(self.app, self.core, self.reader(package))
        instances = result.instances
        self.assertEqual(result.joints, {})
        self.assertEqual(result.screw_links, {})
        self.assertIsNone(result.fixed_base_id)

        self.assertEqual(self.created, ["design"])
        self.assertEqual(self.read_calls, [("Geprüftes Paket.fnexchange", self.workspace)])
        self.assertTrue(Path(self.workspace).is_absolute())
        self.assertTrue(self.workspace_was_empty)
        self.assertFalse(Path(self.workspace).exists())
        self.assertEqual(self.closed, [])
        self.assertIs(self.app.activeDocument, self.foreign)

        self.assertEqual([Path(path).name for path in self.import_manager.prepared],
                         ["definition-1.step", "definition-2.step"])
        self.assertEqual(len(self.import_manager.imported), 2)
        self.assertEqual(set(instances), {"g1", "links", "rechts", "tief", "spare"})

        machine = self.root.occurrences[0]
        drive = instances["g1"]
        self.assertIs(drive.context, machine)
        self.assertEqual(drive.native.matrix.cells,
                         [[1, 0, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
        self.assertEqual(drive.native.component.name, "Antrieb")
        self.assertEqual(drive.native.component.attributes[ATTR_GROUP, "groupId"], "g1")

        left, right = instances["links"], instances["rechts"]
        self.assertIs(left.context, drive)
        self.assertIs(right.context, drive)
        self.assertIsNot(left, right)
        self.assertIs(left.native.component, right.native.component)
        self.assertEqual(left.native.matrix.cells,
                         [[1, 0, 0, 0.3], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
        self.assertEqual(right.native.matrix.cells,
                         [[0, -1, 0, 0], [1, 0, 0, 0.3], [0, 0, 1, 0], [0, 0, 0, 1]])
        self.assertEqual(left.native.attributes[ATTR_GROUP, "occurrenceId"], "links")
        self.assertEqual(left.native.attributes[ATTR_GROUP, "occurrenceName"], "Links")

        self.assertIs(instances["tief"].native.component, instances["spare"].component)
        self.assertEqual(instances["tief"].native.matrix.cells,
                         [[1, 0, 0, 0.3], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
        self.assertNotIn("Tief", instances)
        self.assertIs(instances["spare"], self.root.occurrences[1])

    def test_import_package_runs_without_file_dialog(self):
        package = self.package(
            [leaf("a", "einzeln", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )
        self.app.userInterface.createFileDialog = self.fail
        result = import_package(self.app, self.core, "Direkt.fnexchange", self.reader(package))
        self.assertEqual(self.read_calls, [("Direkt.fnexchange", self.workspace)])
        self.assertEqual(self.created, ["design"])
        self.assertEqual(list(result.instances), ["einzeln"])
        self.assertFalse(Path(self.workspace).exists())

    def test_cancel_does_not_read_create_document_or_workspace(self):
        self.dialog.showOpen = lambda: "cancel"
        import_selected(
            self.app, self.core,
            read=lambda *_: self.fail("Paket trotz Abbruch gelesen"),
            make_workspace=lambda **_: self.fail("Arbeitsordner trotz Abbruch angelegt"),
        )
        self.assertEqual(self.created, [])
        self.assertEqual(self.closed, [])

    def test_package_failure_does_not_create_or_touch_documents(self):
        def reject(_filename, directory):
            self.workspace = directory
            raise RuntimeError("SHA-256 stimmt nicht")

        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            import_selected(self.app, self.core, reject)
        self.assertEqual(self.created, [])
        self.assertEqual(self.closed, [])
        self.assertIs(self.app.activeDocument, self.foreign)
        self.assertFalse(Path(self.workspace).exists())

    def test_import_failure_closes_only_new_document_and_releases_workspace(self):
        self.import_manager.fail = True
        package = self.package(
            [leaf("a", "links", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        with self.assertRaisesRegex(RuntimeError, "Definition a"):
            import_selected(self.app, self.core, self.reader(package))
        self.assertEqual(self.created, ["design"])
        self.assertEqual(self.closed, [False])
        self.assertIs(self.app.activeDocument, self.foreign)
        self.assertFalse(Path(self.workspace).exists())

    def test_missing_definition_is_rejected_before_new_document(self):
        package = self.package(
            [leaf("fehlt", "links", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        with self.assertRaisesRegex(RuntimeError, "Definition fehlt"):
            import_selected(self.app, self.core, self.reader(package))
        self.assertEqual(self.created, [])
        self.assertEqual(self.closed, [])
        self.assertFalse(Path(self.workspace).exists())

    def test_missing_step_file_is_rejected_before_new_document(self):
        package = self.package(
            [leaf("a", "links", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        def read(_filename, directory):
            self.workspace = directory
            return package

        with self.assertRaisesRegex(RuntimeError, "STEP-Datei"):
            import_selected(self.app, self.core, read)
        self.assertEqual(self.created, [])
        self.assertEqual(self.closed, [])
        self.assertFalse(Path(self.workspace).exists())

    def test_double_placement_is_rejected_before_new_document(self):
        package = self.package(
            [leaf("a", "doppelt", IDENTITY), leaf("b", "doppelt", IDENTITY)],
            [
                {"id": "a", "stepFile": "definition-1.step"},
                {"id": "b", "stepFile": "definition-2.step"},
            ],
        )

        with self.assertRaisesRegex(RuntimeError, "mehrfach platziert"):
            import_selected(self.app, self.core, self.reader(package))
        self.assertEqual(self.created, [])
        self.assertEqual(self.closed, [])
        self.assertFalse(Path(self.workspace).exists())

    def test_registered_group_without_world_transform_is_rejected(self):
        package = self.package(
            [{"name": "Antrieb", "groupId": "g1", "children": [leaf("a", "links", IDENTITY)]}],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        with self.assertRaisesRegex(RuntimeError, "Weltmatrix"):
            import_selected(self.app, self.core, self.reader(package))
        self.assertEqual(self.created, [])
        self.assertFalse(Path(self.workspace).exists())

    def test_host_failure_closes_only_new_document_without_saving(self):
        self.root.occurrences.fail_new = True
        package = self.package(
            [leaf("a", "links", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        with self.assertRaisesRegex(RuntimeError, "Vorkommen"):
            import_selected(self.app, self.core, self.reader(package))
        self.assertEqual(self.created, ["design"])
        self.assertEqual(self.closed, [False])
        self.assertIs(self.app.activeDocument, self.foreign)
        self.assertFalse(Path(self.workspace).exists())

    # ------------------------------------------------------------------
    # v2: Bewegungsrekonstruktion nach der vollständigen Geometrie
    # ------------------------------------------------------------------

    def motion(self, events):
        """Ersetzt nur die nativen Schreibzugriffe, nicht die FU09-Logik."""
        original_fix = fusion_joints._fix_base

        def fix(occurrence, base_id):
            events.append(("fix", base_id))
            return original_fix(occurrence, base_id)

        def joint(_api, _root, plan):
            events.append(("joint", plan.id))
            return SimpleNamespace(id=plan.id)

        def limits(_joint, plan, result):
            result.limits[plan.id] = {"kind": plan.kind}

        class Patches:
            def __enter__(self):
                self.stack = [
                    patch.object(fusion_joints, "_fix_base", side_effect=fix),
                    patch.object(fusion_joints, "native_api", return_value=None),
                    patch.object(fusion_joints, "_create_joint", side_effect=joint),
                    patch.object(fusion_joints, "_apply_limits", side_effect=limits),
                ]
                for item in self.stack:
                    item.start()
                return self

            def __exit__(self, *_):
                for item in reversed(self.stack):
                    item.stop()
                return False

        return Patches()

    def test_v2_fixes_base_once_before_joints_and_links_screw_drive(self):
        events = []
        nodes = [
            leaf("base", "basis", IDENTITY, "Basis"),
            {
                "name": "Maschine",
                "children": [
                    {
                        "name": "Antrieb",
                        "groupId": "g1",
                        "worldTransform": IDENTITY,
                        "children": [leaf("shared", "teil", IDENTITY, "Teil")],
                    },
                ],
            },
        ]
        definitions = [
            {"id": "base", "stepFile": "definition-1.step"},
            {"id": "shared", "stepFile": "definition-2.step"},
        ]
        frame = {"origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0]}
        joints = [
            {
                "id": "j1", "name": "Drehen", "kind": "revolute",
                "parentOccurrenceId": "basis", "childOccurrenceId": "g1",
                "parentFrame": frame, "childFrame": frame,
                "limits": {"min": -1.0, "max": 1.0},
            },
            {
                "id": "j2", "name": "Schieben", "kind": "prismatic",
                "parentOccurrenceId": "g1", "childOccurrenceId": "teil",
                "parentFrame": frame, "childFrame": frame,
                "limits": {"min": -5.0, "max": 5.0},
            },
        ]
        drives = [{
            "id": "d1", "rotaryJointId": "j1", "linearJointId": "j2",
            "leadMmPerTurn": 3.0, "direction": -1,
        }]
        package = self.package(
            nodes, definitions, joints=joints, screw_drives=drives,
            fixed_base_id="basis",
        )

        import FormnaroExchangeG1 as adapter

        def links(_root, joints_by_id, screw_drives):
            events.append(
                ("links", tuple(joints_by_id), tuple(d["id"] for d in screw_drives))
            )
            return {"d1": object()}

        with self.motion(events), patch.object(
                adapter, "build_screw_links", side_effect=links):
            result = import_selected(self.app, self.core, self.reader(package))

        self.assertEqual(events, [
            ("fix", "basis"),
            ("joint", "j1"),
            ("joint", "j2"),
            ("links", ("j1", "j2"), ("d1",)),
        ])
        self.assertEqual(sum(event[0] == "fix" for event in events), 1)
        self.assertEqual(result.fixed_base_id, "basis")
        self.assertEqual(set(result.joints), {"j1", "j2"})
        self.assertEqual(set(result.screw_links), {"d1"})
        self.assertTrue(result.instances["basis"].isGrounded)

        # Nested groups stay distinct root-context proxies with their own
        # occurrence per instance, exactly as FU05 provided them.
        machine = self.root.occurrences[1]
        self.assertIs(result.instances["g1"].context, machine)
        self.assertIs(result.instances["teil"].context, result.instances["g1"])
        self.assertIsNot(result.instances["g1"], result.instances["teil"])

    def test_v2_joints_without_drive_and_without_base_do_not_ground(self):
        events = []
        frame = {"origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0]}
        package = self.package(
            [leaf("a", "basis", IDENTITY), leaf("b", "arm", IDENTITY)],
            [
                {"id": "a", "stepFile": "definition-1.step"},
                {"id": "b", "stepFile": "definition-2.step"},
            ],
            joints=[{
                "id": "j1", "name": "Drehen", "kind": "revolute",
                "parentOccurrenceId": "basis", "childOccurrenceId": "arm",
                "parentFrame": frame, "childFrame": frame,
                "limits": {"min": None, "max": 2.0},
            }],
        )

        import FormnaroExchangeG1 as adapter

        calls = []
        with self.motion(events), patch.object(
                adapter, "build_screw_links",
                side_effect=lambda *args: calls.append(args) or {}):
            result = import_selected(self.app, self.core, self.reader(package))

        self.assertEqual(events, [("joint", "j1")])
        self.assertIsNone(result.fixed_base_id)
        self.assertFalse(result.instances["basis"].isGrounded)
        self.assertEqual(calls, [(self.root, result.joints, [])])

    def test_v2_optional_base_is_grounded_when_present_without_drives(self):
        events = []
        frame = {"origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0]}
        package = self.package(
            [leaf("a", "basis", IDENTITY), leaf("b", "arm", IDENTITY)],
            [
                {"id": "a", "stepFile": "definition-1.step"},
                {"id": "b", "stepFile": "definition-2.step"},
            ],
            joints=[{
                "id": "j1", "name": "Schieben", "kind": "prismatic",
                "parentOccurrenceId": "basis", "childOccurrenceId": "arm",
                "parentFrame": frame, "childFrame": frame,
                "limits": {"min": 0.0, "max": 10.0},
            }],
            fixed_base_id="basis",
        )

        with self.motion(events):
            result = import_selected(self.app, self.core, self.reader(package))

        self.assertEqual(events, [("fix", "basis"), ("joint", "j1")])
        self.assertTrue(result.instances["basis"].isGrounded)

    def test_v1_remains_geometry_only_without_motion_modules(self):
        package = self.package(
            [leaf("a", "links", IDENTITY)],
            [{"id": "a", "stepFile": "definition-1.step"}],
        )

        import FormnaroExchangeG1 as adapter

        with patch.object(adapter, "build_joints", side_effect=AssertionError), \
                patch.object(adapter, "build_screw_links", side_effect=AssertionError):
            result = import_selected(self.app, self.core, self.reader(package))

        self.assertEqual(set(result.instances), {"links"})
        self.assertEqual(result.joints, {})
        self.assertEqual(result.screw_links, {})
        self.assertIsNone(result.fixed_base_id)
        self.assertEqual(self.closed, [])

    def test_motion_failure_closes_partial_document_and_names_the_id(self):
        frame = {"origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0]}
        package = self.package(
            [leaf("a", "basis", IDENTITY), leaf("b", "arm", IDENTITY)],
            [
                {"id": "a", "stepFile": "definition-1.step"},
                {"id": "b", "stepFile": "definition-2.step"},
            ],
            joints=[{
                "id": "j1", "name": "Drehen", "kind": "revolute",
                "parentOccurrenceId": "basis", "childOccurrenceId": "arm",
                "parentFrame": frame, "childFrame": frame,
                "limits": {"min": -1.0, "max": 1.0},
            }],
        )

        def reject(*_args):
            raise fusion_joints.JointError("Gelenk j1: native Achse fehlt.")

        with patch.object(fusion_joints, "native_api", return_value=None), \
                patch.object(fusion_joints, "_create_joint", side_effect=reject):
            with self.assertRaisesRegex(RuntimeError, "j1"):
                import_selected(self.app, self.core, self.reader(package))

        self.assertEqual(self.created, ["design"])
        self.assertEqual(self.closed, [False])
        self.assertIs(self.app.activeDocument, self.foreign)
        self.assertFalse(Path(self.workspace).exists())


if __name__ == "__main__":
    unittest.main()
