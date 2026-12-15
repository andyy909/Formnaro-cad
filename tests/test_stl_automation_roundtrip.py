"""STL04: Ein konsistentes Abweichungsbudget von der Reparatur bis zur STEP.

Die End-to-End-Probe verwendet die STL02-Fixture
:func:`tests.test_stl_automation_budget.write_outer_skin_case`: eine geschlossene
40×40×20-Platte mit einer belegten Innenwand bei z = 10. Der unveränderte
Außenkörper ist die zugelassene Reparaturkopie. Die rohe Reparaturabweichung
bleibt 10 mm, die belegte Außenhaut praktisch null. Die Engine leitet daraus das
CAD-Restbudget ab und prüft den tatsächlichen STEP-Rückimport mit denselben am
Original belegten Ausschlussregionen samt Vernetzungszuschlag. Beide Messungen
bleiben im Bericht sichtbar.

Zusätzlich weist die finale STEP-Prüfung eine verschobene Außenfläche und einen
verdeckten Defekt außerhalb des belegten Bereichs zurück. Fehlt der Nachweis oder
lässt er sich am Original nicht reproduzieren, entscheidet unverändert der
Rohvergleich.

Ausführen ab dem Repository-Wurzelverzeichnis mit der Konverter-Umgebung:
  converter/.venv/Scripts/python.exe -m unittest tests.test_stl_automation_roundtrip
"""
from __future__ import annotations

import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

import numpy as np
import trimesh

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "converter"))

import stlstep.engine as engine  # noqa: E402
import stlstep.repair as repair_module  # noqa: E402
from stlstep.engine import ConversionError, Options, StepConversionError  # noqa: E402
from stlstep.outer_skin import OUTER_SKIN_BUDGET_MM  # noqa: E402
from stlstep.repair_budget import assess_repair_candidate  # noqa: E402
from tests.test_stl_automation_budget import (  # noqa: E402
    _load_like_engine,
    _outer_hull,
    write_outer_skin_case,
)

CASE_EDGE_MM = 40.0
CASE_HEIGHT_MM = 20.0
TOLERANCE_MM = OUTER_SKIN_BUDGET_MM


def _split_first_face(mesh):
    """Teile ein Dreieck in seiner Ebene und liefere den neuen Mittelpunkt."""
    face = np.asarray(mesh.faces[0])
    centroid = mesh.vertices[face].mean(axis=0)
    vertices = np.vstack((mesh.vertices, centroid))
    middle = len(mesh.vertices)
    faces = np.vstack((mesh.faces[1:], np.asarray([
        [face[0], face[1], middle],
        [face[1], face[2], middle],
        [face[2], face[0], middle],
    ])))
    repaired = trimesh.Trimesh(vertices, faces, process=False)
    repaired.fix_normals(multibody=True)
    return repaired, middle


def _shifted_hull(distance_mm):
    """Außenkörper mit einer um ``distance_mm`` verschobenen Außenfläche.

    Die Hülle bleibt geschlossen; die Verschiebung liegt außerhalb der am
    Original belegten Innenwand und darf das Budget nicht verbrauchen.
    """
    base = _outer_hull()
    candidate, middle = _split_first_face(base)
    candidate.vertices[middle] = (
        candidate.vertices[middle]
        - distance_mm * np.asarray(base.face_normals[0], dtype=float))
    return candidate


def _hull_with_hidden_wall(height_mm=5.0):
    """Außenkörper mit einer zusätzlichen Innenwand außerhalb des Belegs.

    Die Wand bei z = 5 ist im Original nicht vorhanden und liegt außerhalb der
    belegten Ausschlussregion (Innenwand bei z = 10). Sie ist ein verdeckter
    Defekt im Körperinneren.
    """
    hull = _outer_hull()
    corners = np.asarray([[0, 0, height_mm], [CASE_EDGE_MM, 0, height_mm],
                          [CASE_EDGE_MM, CASE_EDGE_MM, height_mm],
                          [0, CASE_EDGE_MM, height_mm]], dtype=float)
    first = len(hull.vertices)
    vertices = np.vstack((hull.vertices, corners))
    faces = np.vstack((hull.faces, np.asarray([
        [first, first + 2, first + 1],
        [first, first + 3, first + 2],
    ])))
    return trimesh.Trimesh(vertices, faces, process=False)


def _plate_with_square_hole(edge=10.0, thickness=2.0, hole=0.2):
    """Geschlossene Platte mit einer echten kleinen Öffnung in der Deckfläche."""
    half, rim, top = edge / 2, hole / 2, thickness
    vertices = [
        [-half, -half, 0], [half, -half, 0], [half, half, 0], [-half, half, 0],
        [-rim, -rim, top], [rim, -rim, top], [rim, rim, top], [-rim, rim, top],
        [-half, -half, top], [half, -half, top], [half, half, top], [-half, half, top],
    ]
    faces = [
        [0, 2, 1], [0, 3, 2],
        [0, 1, 9], [0, 9, 8], [1, 2, 10], [1, 10, 9],
        [2, 3, 11], [2, 11, 10], [3, 0, 8], [3, 8, 11],
        [8, 9, 5], [8, 5, 4], [9, 10, 6], [9, 6, 5],
        [10, 11, 7], [10, 7, 6], [11, 8, 4], [11, 4, 7],
    ]
    plate = trimesh.Trimesh(np.asarray(vertices, dtype=float),
                            np.asarray(faces), process=False)
    plate.fix_normals(multibody=True)
    return plate


def _cap_hole(plate):
    """Zwei koplanare Dreiecke schließen die echte Öffnung."""
    faces = np.vstack((plate.faces, np.asarray([[4, 5, 6], [4, 6, 7]])))
    mesh = trimesh.Trimesh(plate.vertices.copy(), faces, process=False)
    mesh.fix_normals(multibody=True)
    return mesh


@contextmanager
def _repaired_to(candidate):
    """Führe die vorhandene Engine-Reparatur mit einem festen Kandidaten aus.

    Der Ersatz steht an der Stelle des lokalen Reparatur-Backends; alle
    vorhandenen Prüfungen (Topologie, Öffnungen, Budget, Außenhaut) laufen
    unverändert. Damit bleibt die Probe ohne PyMeshFix und ohne Windows-Runtime
    reproduzierbar.
    """
    with mock.patch.object(repair_module, "_remove_proven_inside_faces", return_value=(None, 0)), \
            mock.patch.object(repair_module, "_windows_available", return_value=False), \
            mock.patch.object(repair_module, "_meshfix_candidate",
                              side_effect=lambda part, pymeshfix, method: candidate.copy()), \
            mock.patch.dict(sys.modules, {"pymeshfix": mock.Mock(__version__="stub")}):
        yield


def _outer_skin_evidence(reference):
    admission = assess_repair_candidate(reference, _outer_hull(),
                                        budget_mm=TOLERANCE_MM, samples=6000)
    return engine._admitted_outer_skin_evidence({"admission": admission})


class RoundtripBudgetTests(unittest.TestCase):
    """End-to-End: Reparaturbudget, STEP-Rückimport und Ablehnungen."""

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory(prefix="stl04-roundtrip-")
        self.addCleanup(self._directory.cleanup)
        self.directory = Path(self._directory.name)

    def test_inner_wall_case_reaches_a_valid_step_with_both_measurements(self):
        source = write_outer_skin_case(self.directory / "fall.stl")
        destination = self.directory / "fall.step"
        report = engine.convert(source, destination,
                                Options(tolerance=TOLERANCE_MM, repair=True))

        self.assertTrue(destination.is_file())
        self.assertTrue(report["valid"])
        self.assertEqual(report["step"]["status"], "succeeded")
        self.assertEqual(report["solids"], 1)
        shape = engine.cq.importers.importStep(str(destination)).val()
        self.assertTrue(shape.isValid())
        self.assertEqual(len(shape.Solids()), 1)
        self.assertAlmostEqual(shape.Volume(), 32000.0, places=5)
        self.assertEqual(report["repairs"]["backend"], "local.remove_proven_inside_faces")
        self.assertEqual(report["repairs"]["component_operations"][0]["removed_inside_faces"], 2)

        # Das CAD-Restbudget folgt der entscheidenden Außenhautmessung.
        budget = report["repair_budget"]
        self.assertEqual(budget["decided_by"], "outer-skin")
        self.assertAlmostEqual(budget["raw_max_mm"], 10.0, places=6)
        self.assertLessEqual(budget["decided_max_mm"], TOLERANCE_MM)
        self.assertGreater(budget["remaining_cad_budget_mm"], TOLERANCE_MM - 1e-3)
        self.assertEqual(budget["outer_skin"]["excluded_faces"], 2)
        self.assertAlmostEqual(budget["outer_skin"]["excluded_area_mm2"], 1600.0, places=6)
        self.assertAlmostEqual(report["remaining_cad_budget_mm"],
                               budget["remaining_cad_budget_mm"], places=12)

        # Die Rohmessung der Reparatur bleibt unverändert im Bericht.
        self.assertAlmostEqual(report["repairs"]["deviation"]["sampled_max_mm"],
                               10.0, places=6)
        self.assertEqual(report["repairs"]["admission"]["measurement"]["decided_by"],
                         "outer-skin")
        self.assertAlmostEqual(
            report["repairs"]["admission"]["measurement"]["raw"]["max_mm"], 10.0, places=6)

        # Der STEP-Rückimport entscheidet über dieselben belegten Ausschlüsse und
        # prüft den Vernetzungszuschlag; die Rohmessung bleibt sichtbar.
        step = report["deviation"]["outer_skin"]
        self.assertEqual(step["decided_by"], "outer-skin")
        self.assertTrue(step["proven"])
        self.assertEqual(step["excluded_faces"], 2)
        self.assertEqual(step["excluded_area_mm2"], 1600.0)
        self.assertEqual(step["excluded_face_ids"],
                         report["repairs"]["admission"]["measurement"]["outer_skin"]
                         ["excluded_face_ids"])
        self.assertEqual(step["excluded_neighbourhood_mm"], 0.5)
        self.assertAlmostEqual(step["raw_max_mm"], 10.0, places=6)
        self.assertLessEqual(step["skin_max_mm"], TOLERANCE_MM)
        self.assertGreater(step["tessellation_allowance_mm"], 0.0)
        self.assertLessEqual(step["admitted_mm"], TOLERANCE_MM)
        self.assertAlmostEqual(report["deviation"]["sampled_max_mm"], 10.0, places=6)

        # Bericht auf der Platte und Vorschau vorhanden.
        self.assertTrue(destination.with_suffix(".bericht.json").is_file())
        self.assertTrue(destination.with_suffix(".vorschau.stl").is_file())

    def test_changed_outer_face_is_refused_before_a_step(self):
        source = write_outer_skin_case(self.directory / "fall.stl")
        destination = self.directory / "fall.step"
        with _repaired_to(_shifted_hull(0.3)):
            with self.assertRaises(ConversionError) as caught:
                engine.convert(source, destination,
                               Options(tolerance=TOLERANCE_MM, repair=True, samples=600))
        self.assertNotIsInstance(caught.exception, StepConversionError)
        self.assertIn("Netzreparatur abgelehnt", str(caught.exception))
        self.assertEqual(sorted(p.name for p in self.directory.iterdir()), ["fall.stl"])

    def test_bridged_opening_is_refused_before_a_step(self):
        source = self.directory / "loch.stl"
        destination = self.directory / "loch.step"
        plate = _plate_with_square_hole()
        plate.export(source, file_type="stl")
        with _repaired_to(_cap_hole(plate)):
            with self.assertRaises(ConversionError) as caught:
                engine.convert(source, destination,
                               Options(tolerance=TOLERANCE_MM, repair=True, samples=600))
        self.assertNotIsInstance(caught.exception, StepConversionError)
        self.assertIn("opening_bridged", str(caught.exception))
        self.assertEqual(sorted(p.name for p in self.directory.iterdir()), ["loch.stl"])


class StepSurfaceGateTests(unittest.TestCase):
    """Die finale STEP-Prüfung: belegte Ausschlüsse, Rohvergleich, Defekte."""

    @classmethod
    def setUpClass(cls):
        cls._directory = tempfile.TemporaryDirectory(prefix="stl04-step-")
        cls.directory = Path(cls._directory.name)
        source = write_outer_skin_case(cls.directory / "fall.stl")
        cls.reference = _load_like_engine(source)
        cls.evidence = _outer_skin_evidence(cls.reference)

    @classmethod
    def tearDownClass(cls):
        cls._directory.cleanup()

    def options(self):
        return Options(tolerance=TOLERANCE_MM, repair=True, samples=600)

    def check(self, candidate, evidence=None, margin=0.01):
        raw = engine.compare_meshes(self.reference, candidate, 600)
        return engine._check_step_surface(self.reference, candidate, self.options(),
                                          margin, evidence, raw)

    def test_unchanged_surface_is_admitted_with_the_proven_exclusions(self):
        self.assertIsNotNone(self.evidence)
        self.assertEqual(self.evidence["excluded_face_ids"], [20, 21])
        result = self.check(_outer_hull(), self.evidence)
        step = result["outer_skin"]
        self.assertEqual(step["decided_by"], "outer-skin")
        self.assertTrue(step["proven"])
        self.assertAlmostEqual(step["raw_max_mm"], 10.0, places=6)
        self.assertLessEqual(step["admitted_mm"], TOLERANCE_MM)
        # Der Rohvergleich bleibt vollständig erhalten.
        self.assertAlmostEqual(result["sampled_max_mm"], 10.0, places=6)

    def test_shifted_surface_outside_the_proven_region_is_rejected(self):
        with self.assertRaises(ConversionError) as caught:
            self.check(_shifted_hull(0.3), self.evidence)
        self.assertIn("außerhalb der belegten Außenhaut", str(caught.exception))

    def test_hidden_defect_outside_the_proven_region_is_rejected(self):
        with self.assertRaises(ConversionError) as caught:
            self.check(_hull_with_hidden_wall(5.0), self.evidence)
        self.assertIn("außerhalb der belegten Außenhaut", str(caught.exception))

    def test_missing_proof_falls_back_to_the_raw_comparison(self):
        raw = engine.compare_meshes(self.reference, _outer_hull(), 600)
        with self.assertRaises(ConversionError) as caught:
            engine._check_step_surface(self.reference, _outer_hull(), self.options(),
                                       0.01, None, raw)
        self.assertIn("Abweichungsbudget", str(caught.exception))
        self.assertNotIn("outer_skin", raw)

    def test_unreproducible_proof_falls_back_to_the_raw_comparison(self):
        invalid = dict(self.evidence, excluded_face_ids=[0, 1])
        with self.assertRaises(ConversionError) as caught:
            self.check(_outer_hull(), invalid)
        self.assertIn("Abweichungsbudget", str(caught.exception))
        raw = engine.compare_meshes(self.reference, _outer_hull(), 600)
        self.assertAlmostEqual(raw["sampled_max_mm"], 10.0, places=6)

    def test_raw_decided_repair_offers_no_outer_skin_evidence(self):
        admission = assess_repair_candidate(self.reference, _outer_hull(),
                                            budget_mm=TOLERANCE_MM, samples=6000)
        raw_admission = {
            "accepted": True,
            "kind": "repaired",
            "measurement": admission["measurement"]["raw"],
        }
        self.assertIsNone(engine._admitted_outer_skin_evidence(
            {"admission": raw_admission}))


if __name__ == "__main__":
    unittest.main()
