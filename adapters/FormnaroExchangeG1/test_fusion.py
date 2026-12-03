from types import SimpleNamespace
import unittest

from FormnaroExchangeG1 import ATTR_GROUP, import_selected

IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
TURNED = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 30, 20, -10, 1]


class Matrix:
    def __init__(self):
        self.cells = [IDENTITY[i:i+4] for i in range(0, 16, 4)]

    def setCell(self, row, column, value):
        self.cells[row][column] = value
        return True


class Attributes(dict):
    def add(self, group, key, value):
        self[group, key] = value
        return object()


class Occurrences(list):
    def addNewComponent(self, matrix):
        return self.addExistingComponent(component(), matrix)

    def addExistingComponent(self, definition, matrix):
        occurrence = SimpleNamespace(component=definition, matrix=matrix, attributes=Attributes())
        self.append(occurrence)
        return occurrence


def component():
    return SimpleNamespace(name="", occurrences=Occurrences(), attributes=Attributes())


def leaf(key, occurrence, matrix):
    return {"definitionId": key, "definitionName": "Läger", "occurrenceId": occurrence,
            "name": occurrence.title(), "worldTransform": matrix}


class FusionTests(unittest.TestCase):
    def setUp(self):
        self.root = component()
        self.closed = []
        self.created = []
        self.document = SimpleNamespace(
            products=SimpleNamespace(itemByProductType=lambda _: SimpleNamespace(rootComponent=self.root)),
            close=lambda save: self.closed.append(save) or True,
        )
        self.dialog = SimpleNamespace(showOpen=lambda: "ok", filename="Geprüftes Paket.fnexchange")
        self.app = SimpleNamespace(
            activeDocument=object(),
            userInterface=SimpleNamespace(createFileDialog=lambda: self.dialog),
            documents=SimpleNamespace(add=lambda kind: self.created.append(kind) or self.document),
        )
        self.core = SimpleNamespace(
            DialogResults=SimpleNamespace(DialogOK="ok"),
            DocumentTypes=SimpleNamespace(FusionDesignDocumentType="design"),
            Matrix3D=SimpleNamespace(create=Matrix),
        )

    def test_components_and_occurrences_keep_stable_ids_and_placement(self):
        package = [{
            "name": "Antrieb",
            "children": [
                {"name": "Links", "children": [leaf("a", "left", IDENTITY)]},
                {"name": "Rechts", "children": [leaf("a", "right", TURNED)]},
                leaf("b", "spare", IDENTITY),
            ],
        }]
        original = self.app.activeDocument
        seen = []
        import_selected(self.app, self.core, lambda filename: seen.append(filename) or package)
        self.assertEqual(self.created, ["design"])
        self.assertEqual(seen, ["Geprüftes Paket.fnexchange"])
        self.assertFalse(self.dialog.isMultiSelectEnabled)
        drive = self.root.occurrences[0].component
        left_group, right_group, spare = drive.occurrences
        left = left_group.component.occurrences[0]
        right = right_group.component.occurrences[0]
        self.assertEqual([drive.name, left_group.component.name, right_group.component.name], ["Antrieb", "Links", "Rechts"])
        self.assertIs(left.component, right.component)
        self.assertIsNot(left.component, spare.component)
        self.assertEqual(left.component.attributes[ATTR_GROUP, "definitionId"], "a")
        self.assertEqual(spare.component.attributes[ATTR_GROUP, "definitionId"], "b")
        self.assertEqual(right.attributes[ATTR_GROUP, "occurrenceId"], "right")
        self.assertEqual(right.attributes[ATTR_GROUP, "occurrenceName"], "Right")
        self.assertEqual(right.matrix.cells, [[0, -1, 0, 3], [1, 0, 0, 2], [0, 0, 1, -1], [0, 0, 0, 1]])
        self.assertIs(self.app.activeDocument, original)
        self.assertEqual(self.closed, [])

    def test_cancel_does_not_read_or_create_document(self):
        self.dialog.showOpen = lambda: "cancel"
        import_selected(self.app, self.core, lambda _: self.fail("Paket trotz Abbruch gelesen"))
        self.assertEqual(self.created, [])

    def test_package_failure_does_not_create_document(self):
        def reject(_filename):
            raise RuntimeError("SHA-256 stimmt nicht")

        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            import_selected(self.app, self.core, reject)
        self.assertEqual(self.created, [])

    def test_host_failure_closes_only_new_document_without_saving(self):
        self.root.occurrences.addNewComponent = lambda _: None
        original = self.app.activeDocument
        with self.assertRaisesRegex(RuntimeError, "Vorkommen"):
            import_selected(self.app, self.core, lambda _: [leaf("a", "left", IDENTITY)])
        self.assertEqual(self.created, ["design"])
        self.assertEqual(self.closed, [False])
        self.assertIs(self.app.activeDocument, original)
