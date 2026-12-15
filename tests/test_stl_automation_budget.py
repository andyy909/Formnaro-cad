"""STL02: Beleg für Außenhautbudget und rohe Reparaturabweichung.

Auf Basis des vorhandenen N03-Innenwandfalls (geschlossene 40×40×20-Platte mit
einer Innenwand bei z = 10) schreibt :func:`write_outer_skin_case` eine
deterministische STL. Der unveränderte Außenkörper ist die Reparaturkopie: Die
zugelassene Außenhaut ``outer-skin-v1`` misst praktisch null Abweichung, die
rohe Reparaturabweichung bleibt bei 10 mm und damit weit über dem Budget von
0,15 mm. Beide Werte bleiben im Bericht sichtbar.

Zusätzlich prüft die Klasse ``BudgetEvidenceTests`` eine echte Öffnung (sie darf
nicht still geschlossen werden) und eine über das Budget geänderte Außenfläche.
Der auf origin/main beobachtete STEP-Status wird mit derselben Toleranz als
Momentaufnahme protokolliert. Er ist ausdrücklich keine Soll-Eigenschaft: Ein
späterer gültiger STEP-Aufbau ist erlaubt und wird als Fortschritt vermerkt.

Ausführen ab dem Repository-Wurzelverzeichnis mit der Konverter-Umgebung:
  converter/.venv/Scripts/python.exe -m unittest tests.test_stl_automation_budget.BudgetEvidenceTests
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import trimesh

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "converter"))

from stlstep.outer_skin import (  # noqa: E402
    OUTER_SKIN_BUDGET_MM,
    build_outer_skin_reference,
    evaluate_outer_skin,
)
from stlstep.repair_budget import (  # noqa: E402
    assess_repair_candidate,
    topology_summary,
)


BUDGET_MM = OUTER_SKIN_BUDGET_MM
CASE_EDGE_MM = 40.0
CASE_HEIGHT_MM = 20.0

# Momentaufnahme vom 2026-12-05 auf origin/main (0d49b17), gemessen mit
# derselben Toleranz wie das Reparaturbudget. Der STEP-Aufbau wird dort nicht
# versucht, weil die rohe Reparaturabweichung (10 mm) das Budget (0,15 mm)
# bereits verbraucht. Diese Aufzeichnung ist ein Beleg, keine Anforderung:
# STL04 darf und soll einen gültigen STEP erreichen, ohne diesen Test zu brechen.
BASE_STEP_OBSERVATION = {
    "revision": "origin/main 0d49b17",
    "tolerance_mm": 0.15,
    "report_status": "repair_only",
    "step_status": "not_attempted",
    "raw_repair_deviation_mm": 10.0,
    "admitted_outer_skin_deviation_mm": 2.5e-14,
    "note": ("Der STEP-Aufbau wurde auf der Basis nicht versucht, weil die rohe "
             "Reparaturabweichung das Budget verbraucht. Ein späterer gültiger "
             "STEP-Status ist kein Testfehler."),
}

EVIDENCE_PATH = Path(os.environ.get(
    "FORMNARO_STL02_EVIDENCE",
    ROOT / "work" / "rueckgabe" / "stl02-step-status.json",
))


def _split_side_plate():
    """Geschlossene 40×40×20-Platte mit einer Innenwand bei z = 10 (N03)."""
    verts = [
        [0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0],
        [0, 0, 10], [40, 0, 10], [40, 40, 10], [0, 40, 10],
        [0, 0, 20], [40, 0, 20], [40, 40, 20], [0, 40, 20],
    ]
    faces = [
        [0, 2, 1], [0, 3, 2],                                  # Boden
        [8, 9, 10], [8, 10, 11],                               # Deckel
        [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],            # Seiten unten
        [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
        [4, 5, 9], [4, 9, 8], [5, 6, 10], [5, 10, 9],          # Seiten oben
        [6, 7, 11], [6, 11, 10], [7, 4, 8], [7, 8, 11],
        [4, 6, 5], [4, 7, 6],                                  # Innenwand z = 10
    ]
    mesh = trimesh.Trimesh(np.asarray(verts, dtype=float), np.asarray(faces), process=False)
    mesh.fix_normals(multibody=True)
    return mesh


def _duplicate_first_face(mesh):
    """Wiederholte Fläche als reparaturbedürftiger Defekt (N03)."""
    faces = np.vstack((mesh.faces, mesh.faces[[0]]))
    damaged = trimesh.Trimesh(mesh.vertices.copy(), faces, process=False)
    damaged.fix_normals(multibody=True)
    return damaged


def write_outer_skin_case(destination):
    """Schreibe den N03-Innenwandfall als STL und gib den Pfad zurück.

    Die Datei ist byteidentisch reproduzierbar. Sie enthält 23 Dreiecke; das
    wiederholte Dreieck wird von der vorhandenen Bereinigung des Konverters
    entfernt, sodass die Innenwand mit vier nicht-mannigfaltigen Kanten übrig
    bleibt. Der unveränderte Außenkörper ist die geprüfte Reparaturkopie.
    """
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    damaged = _duplicate_first_face(_split_side_plate())
    damaged.export(destination, file_type="stl")
    return destination


def _outer_hull():
    """Unveränderter Außenkörper des Falls (12 Dreiecke, geschlossen)."""
    return trimesh.creation.box(bounds=([0, 0, 0],
                                        [CASE_EDGE_MM, CASE_EDGE_MM, CASE_HEIGHT_MM]))


def _load_like_engine(path):
    """Lies die STL mit derselben Bereinigung wie ``stlstep.engine.load_mesh``."""
    mesh = trimesh.load_mesh(str(path), file_type="stl", process=False)
    mesh.merge_vertices(digits_vertex=10)
    mesh.update_faces(mesh.nondegenerate_faces(height=1e-10))
    mesh.update_faces(mesh.unique_faces())
    mesh.remove_unreferenced_vertices()
    return mesh


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _plate_with_square_hole(edge=10.0, thickness=2.0, hole=0.2):
    """Geschlossene Platte mit einer echten kleinen Öffnung in der Deckfläche."""
    half, rim, top = edge / 2, hole / 2, thickness
    verts = [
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
    mesh = trimesh.Trimesh(np.asarray(verts, dtype=float), np.asarray(faces), process=False)
    mesh.fix_normals(multibody=True)
    return mesh


def _cap_hole(plate):
    """Zwei koplanare Dreiecke schließen die echte Öffnung."""
    faces = np.vstack((plate.faces, np.asarray([[4, 5, 6], [4, 6, 7]])))
    mesh = trimesh.Trimesh(plate.vertices.copy(), faces, process=False)
    mesh.fix_normals(multibody=True)
    return mesh


def _subdivide_first_face(mesh):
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


def _shifted_outer_face(distance_mm=0.3):
    """Außenfläche um ``distance_mm`` in den Körper verschoben; Hülle bleibt."""
    base = trimesh.creation.box(extents=[CASE_EDGE_MM, CASE_EDGE_MM, CASE_HEIGHT_MM])
    reference, middle = _subdivide_first_face(base)
    candidate = reference.copy()
    candidate.vertices[middle] = (
        candidate.vertices[middle]
        - distance_mm * np.asarray(base.face_normals[0], dtype=float))
    return reference, candidate


def _current_revision():
    try:
        completed = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"], cwd=ROOT,
            capture_output=True, text=True, check=True)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return completed.stdout.strip() or "unknown"


def _engine_matches_origin_main():
    """True/False when ``converter`` equals origin/main, else None."""
    try:
        completed = subprocess.run(
            ["git", "diff", "--quiet", "origin/main", "--", "converter"],
            cwd=ROOT, capture_output=True)
    except OSError:
        return None
    if completed.returncode in (0, 1):
        return completed.returncode == 0
    return None


class BudgetEvidenceTests(unittest.TestCase):
    """Messwerte und Basisbeleg des Außenhautbudgets, ohne Soll-Fehler."""

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory(prefix="stl02-budget-")
        self.addCleanup(self._directory.cleanup)
        self.directory = Path(self._directory.name)

    def test_fixture_is_deterministic_and_carries_the_inner_wall(self):
        first = write_outer_skin_case(self.directory / "first.stl")
        second = write_outer_skin_case(self.directory / "second.stl")

        self.assertEqual(first, self.directory / "first.stl")
        self.assertTrue(first.is_file())
        self.assertEqual(_sha256(first), _sha256(second))

        stored = trimesh.load_mesh(str(first), file_type="stl", process=False)
        self.assertEqual(len(stored.faces), 23)  # 22 Flächen + wiederholte Fläche
        loaded = _load_like_engine(first)
        summary = topology_summary(loaded)
        self.assertEqual(summary["faces"], 22)
        self.assertEqual(summary["openings"], 0)
        self.assertEqual(summary["nonmanifold_edges"], 4)
        self.assertFalse(summary["watertight"])
        np.testing.assert_allclose(summary["bounds_mm"],
                                   [[0, 0, 0], [CASE_EDGE_MM, CASE_EDGE_MM, CASE_HEIGHT_MM]])

    def test_admitted_outer_skin_and_raw_repair_deviation_differ(self):
        source = write_outer_skin_case(self.directory / "case.stl")
        reference = _load_like_engine(source)
        candidate = _outer_hull()

        result = evaluate_outer_skin(original=reference, candidate=candidate,
                                     samples=(6000,), budget=BUDGET_MM)
        run = result["runs"][0]
        raw = run["raw"]["worst"]
        skin = run["skin"]["worst"]

        # Beide Messungen bleiben sichtbar: die Rohmessung liegt weit über dem
        # Budget, die zugelassene Außenhaut praktisch bei null.
        self.assertEqual(result["budget"], BUDGET_MM)
        self.assertEqual(result["decided_by"], "outer-skin")
        self.assertTrue(result["proven"])
        self.assertEqual(result["excluded_faces"], 2)
        self.assertAlmostEqual(result["excluded_area_mm2"], 1600.0, places=6)
        self.assertEqual(result["excluded_neighbourhood_mm"], 0.5)
        self.assertAlmostEqual(raw, 10.0, places=6)
        self.assertGreater(raw, BUDGET_MM)
        self.assertLess(skin, 1e-9)
        self.assertGreater(raw - skin, 9.0)
        self.assertLessEqual(run["skin"]["maximum"], BUDGET_MM)
        self.assertLessEqual(run["skin"]["reverse"], BUDGET_MM)

        admission = assess_repair_candidate(reference, candidate,
                                            budget_mm=BUDGET_MM, samples=6000)
        self.assertTrue(admission["accepted"], admission["reasons"])
        self.assertEqual(admission["reasons"], [])
        self.assertEqual(admission["kind"], "repaired")
        self.assertEqual(admission["measurement"]["decided_by"], "outer-skin")
        self.assertEqual(admission["measurement"]["outer_skin"]["method"], "outer-skin-v1")
        self.assertAlmostEqual(admission["measurement"]["raw"]["max_mm"], 10.0, places=6)
        self.assertGreater(admission["measurement"]["raw"]["max_mm"], BUDGET_MM)
        self.assertLessEqual(admission["measurement"]["max_mm"], BUDGET_MM)
        self.assertGreater(admission["repair_region"]["changed_faces"], 0)
        self.assertGreaterEqual(admission["outside_repair_region"]["faces"], 1)
        self.assertTrue(admission["outside_repair_region"]["preserved"])
        self.assertIsNotNone(admission["fassung"])
        self.assertEqual(admission["topology"]["before"]["faces"], 22)
        self.assertEqual(admission["topology"]["after"]["faces"], 12)
        self.assertFalse(admission["topology"]["before"]["watertight"])
        self.assertTrue(admission["topology"]["after"]["watertight"])
        self.assertEqual(admission["topology"]["before"]["nonmanifold_edges"], 4)
        self.assertEqual(admission["topology"]["after"]["nonmanifold_edges"], 0)

        # Determinismus: gleiche Stichprobe, gleiche Messwerte.
        again = evaluate_outer_skin(original=reference, candidate=candidate,
                                    samples=(6000,), budget=BUDGET_MM)
        self.assertEqual(again["runs"][0]["raw"]["worst"], raw)
        self.assertEqual(again["runs"][0]["skin"]["worst"], skin)

    def test_real_opening_is_not_silently_closed(self):
        plate = _plate_with_square_hole()
        self.assertEqual(topology_summary(plate)["openings"], 1)

        # Die Außenhaut belegt an einer echten Öffnung keine Ausschlusszone.
        built = build_outer_skin_reference(plate)
        self.assertFalse(built["report"]["proven"])
        self.assertEqual(built["report"]["excluded_faces"], 0)

        capped = _cap_hole(plate)
        self.assertEqual(topology_summary(capped)["openings"], 0)
        admission = assess_repair_candidate(plate, capped, budget_mm=BUDGET_MM,
                                            samples=600, adds_new_surface=True)
        self.assertLessEqual(admission["measurement"]["max_mm"], BUDGET_MM)
        self.assertTrue(admission["openings"]["bridged"])
        self.assertIn("opening_bridged", admission["reasons"])
        self.assertFalse(admission["accepted"])
        self.assertIsNone(admission["fassung"])

    def test_changed_outer_face_over_budget_is_refused(self):
        reference, candidate = _shifted_outer_face(distance_mm=0.3)
        admission = assess_repair_candidate(reference, candidate,
                                            budget_mm=BUDGET_MM, samples=600)
        self.assertFalse(admission["accepted"])
        self.assertIn("deviation_over_budget", admission["reasons"])
        self.assertGreater(admission["measurement"]["max_mm"], BUDGET_MM)
        self.assertEqual(admission["measurement"]["decided_by"], "raw")
        self.assertFalse(admission["measurement"]["outer_skin"]["proven"])
        self.assertEqual(admission["measurement"]["outer_skin"]["excluded_faces"], 0)
        self.assertAlmostEqual(admission["bounds_change_max_mm"], 0.0, places=9)
        self.assertIsNone(admission["fassung"])

    def test_observed_step_status_on_origin_main_is_recorded(self):
        """Beobachte den STEP-Status mit identischer Toleranz auf der Basis."""
        try:
            from stlstep import engine
            import stlstep.repair as repair_module
        except ImportError as exc:  # pragma: no cover - Umgebung ohne CAD-Engine
            self.skipTest(f"STEP-Engine nicht verfügbar: {exc}")

        source = write_outer_skin_case(self.directory / "case.stl")
        hull = _outer_hull()
        options = engine.Options(tolerance=BUDGET_MM, repair=True)
        with mock.patch.object(repair_module, "_windows_available", return_value=False), \
                mock.patch.object(repair_module, "_meshfix_candidate",
                                  side_effect=lambda part, pymeshfix, method: hull.copy()), \
                mock.patch.dict(sys.modules, {"pymeshfix": mock.Mock(__version__="stub")}):
            try:
                report = engine.convert(source, self.directory / "result.step", options)
            except engine.StepConversionError as exc:
                record = self._evidence_record(exc.report, "repair_only")
            except engine.ConversionError as exc:
                record = {
                    "outcome": "refused",
                    "report_status": "refused",
                    "step_status": "not_attempted",
                    "step_message": str(exc),
                    "tolerance_mm": BUDGET_MM,
                    "raw_repair_deviation_mm": None,
                    "admitted_deviation_mm": None,
                    "decided_by": None,
                }
            else:
                record = self._evidence_record(report, "valid")

        record["revision"] = _current_revision()
        record["engine_matches_origin_main"] = _engine_matches_origin_main()
        record["fixture_sha256"] = _sha256(source)
        record["base_snapshot"] = dict(BASE_STEP_OBSERVATION)
        record["status_changed_since_base"] = (
            record["step_status"] != BASE_STEP_OBSERVATION["step_status"])
        self._write_evidence(record)
        print("\nSTL02 STEP-Beleg: " + json.dumps(record, ensure_ascii=True, sort_keys=True))

        self.assertEqual(record["tolerance_mm"], BUDGET_MM)
        self.assertIn(record["outcome"], ("valid", "repair_only", "refused"))
        if record["outcome"] == "valid":
            self.assertTrue(record["report_valid"])
            self.assertEqual(record["step_status"], "succeeded")
        elif record["outcome"] == "repair_only":
            self.assertTrue(record["repair_accepted"])
            self.assertIn(record["step_status"], ("failed", "not_attempted"))
            if record["step_status"] == "not_attempted":
                # Die Rohmessung erklärt den Budgetverbrauch; die Außenhaut
                # bleibt innerhalb des Budgets. Das ist eine Messung, keine
                # Vorgabe, dass der STEP-Aufbau scheitern muss.
                self.assertGreaterEqual(record["raw_repair_deviation_mm"], BUDGET_MM)
                self.assertLessEqual(record["admitted_deviation_mm"], BUDGET_MM)
                self.assertEqual(record["decided_by"], "outer-skin")

    @staticmethod
    def _evidence_record(report, outcome):
        repair = report.get("repair") or report.get("repairs") or {}
        admission = repair.get("admission") or {}
        measurement = admission.get("measurement") or {}
        deviation = repair.get("deviation") or {}
        return {
            "outcome": outcome,
            "report_status": report.get("status", "valid"),
            "report_valid": bool(report.get("valid")),
            "step_status": (report.get("step") or {}).get("status", "unknown"),
            "step_message": (report.get("step") or {}).get("message"),
            "tolerance_mm": float((report.get("options") or {}).get("tolerance", BUDGET_MM)),
            "repair_accepted": bool(repair.get("accepted")),
            "repair_backend": repair.get("backend"),
            "raw_repair_deviation_mm": deviation.get("sampled_max_mm"),
            "admitted_deviation_mm": measurement.get("max_mm"),
            "decided_by": measurement.get("decided_by"),
            "excluded_faces": (measurement.get("outer_skin") or {}).get("excluded_faces"),
        }

    @staticmethod
    def _write_evidence(record):
        try:
            EVIDENCE_PATH.parent.mkdir(parents=True, exist_ok=True)
            EVIDENCE_PATH.write_text(
                json.dumps(record, indent=2, ensure_ascii=False, default=str) + "\n",
                encoding="utf-8")
        except OSError:
            # Ein nicht schreibbarer Belegpfad darf die Messung nicht verdecken.
            pass


if __name__ == "__main__":
    unittest.main()
