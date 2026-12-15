"""STL03: keep a locally proven seam repair as an internal partial result.

The STL01 reference main case combines an exact collinear T seam with a
spatially separated 4 x 4 mm opening.  Only the seam is corrected exactly: it
moves no point, adds no surface, keeps the single body and reduces the open
boundary from seven to four edges.  The genuine opening stays a genuine opening.

When another defect still blocks the global admission, the seam-corrected copy
is handed only internally to the next existing repair step that matches the
remaining finding.  The final mesh and the real STEP are always checked against
the original reference; a refused partial repair leaves the input untouched.

The optional geometric backend is replaced by the fixture's known exact result
in the same way the existing N03 path tests and the STL02 evidence do.  The
repair chain, the gate, the admission, the STEP build and the STEP reimport are
production code.

Run from the repository root with the converter environment::

    converter/.venv/Scripts/python.exe -B -m unittest \
        tests.test_stl_automation_chain
"""
from __future__ import annotations

import hashlib
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import trimesh

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "converter"))
sys.path.insert(0, str(ROOT / "tests"))

from test_stl_automation_geometry import (  # noqa: E402
    HOLE_X_MM,
    HOLE_Z_MM,
    load_reference_mesh,
    write_main_case,
)

import stlstep.repair as repair_module  # noqa: E402
from stlstep.repair import RepairError, repair_mesh, verify_seam_intermediate  # noqa: E402
from stlstep.repair_budget import topology_summary  # noqa: E402
from stlstep.seams import split_collinear_seams  # noqa: E402

try:  # The conversion and reimport tests need the CAD engine.
    from stlstep.engine import ConversionError, Options, convert  # noqa: E402
except ImportError:  # pragma: no cover - environment without CAD engine
    ConversionError = Options = convert = None


TOLERANCE_MM = 0.15
SAMPLES = 600
MAIN_FACE_COUNT = 19
MAIN_BOUNDARY_EDGES = 7
SEAM_BOUNDARY_EDGES = 4
MAIN_AREA_MM2 = 5184.0
SEAM_AREA_MM2 = 5184.0
MAIN_VOLUME_MM3 = 24000.0
MAIN_BOUNDS_MM = [[0.0, 0.0, 0.0], [40.0, 30.0, 20.0]]


def _main_mesh(directory):
    return load_reference_mesh(write_main_case(Path(directory) / "main.stl"))


def _hole_ring(mesh):
    """Indices of the four opening corners in the loaded STL01 main case."""
    points = [
        (HOLE_X_MM[0], 0.0, HOLE_Z_MM[0]),
        (HOLE_X_MM[1], 0.0, HOLE_Z_MM[0]),
        (HOLE_X_MM[1], 0.0, HOLE_Z_MM[1]),
        (HOLE_X_MM[0], 0.0, HOLE_Z_MM[1]),
    ]
    indices = []
    for point in points:
        matches = np.flatnonzero(np.all(mesh.vertices == np.asarray(point), axis=1))
        if len(matches) != 1:
            raise AssertionError(f"Öffnungsecke {point} nicht eindeutig gefunden.")
        indices.append(int(matches[0]))
    return indices


def _capped_main(mesh):
    """Close the known opening with the existing coplanar small-hole pair."""
    h00, h10, h11, h01 = _hole_ring(mesh)
    faces = np.vstack((mesh.faces, np.asarray([[h00, h11, h10], [h00, h01, h11]])))
    capped = trimesh.Trimesh(mesh.vertices.copy(), faces, process=False)
    capped.fix_normals(multibody=True)
    return capped


def combined_seam_case(mesh):
    """Combined earlier error: T seam plus a coplanar helper triangle.

    The opening is closed with the existing small-hole pair first, so the only
    remaining second defect is the non-manifold helper triangle.  This keeps
    the surface exactly comparable and still forces the seam correction to be
    kept as an internal partial result.
    """
    base = _capped_main(mesh)
    face = np.asarray(base.faces[0])
    first, second = base.vertices[face][:2]
    middle = (first + second) / 2.0
    vertices = np.vstack((base.vertices, middle))
    faces = np.vstack((base.faces, np.asarray([[face[0], len(base.vertices), face[2]]])))
    return trimesh.Trimesh(vertices, faces, process=False)


def clean_seam_target(mesh):
    """Known exact result of the existing small-hole treatment on the fixture."""
    seamed, _ = split_collinear_seams(mesh)
    trimesh.repair.fill_holes(seamed, use_fan=False)
    trimesh.repair.fix_normals(seamed, multibody=True)
    return seamed


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _assert_original_arrays(test, mesh, vertices, faces):
    test.assertTrue(np.array_equal(mesh.vertices, vertices))
    test.assertTrue(np.array_equal(mesh.faces, faces))


class SeamIntermediateTests(unittest.TestCase):
    """The exact seam correction as a locally proven internal working copy."""

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory(prefix="stl03-chain-")
        self.addCleanup(self._directory.cleanup)
        self.directory = Path(self._directory.name)
        self.mesh = _main_mesh(self.directory)
        self.vertices_before = self.mesh.vertices.copy()
        self.faces_before = self.mesh.faces.copy()

    def test_exact_seam_subdivision_moves_no_point_and_adds_no_surface(self):
        before = topology_summary(self.mesh)
        self.assertEqual(before["faces"], MAIN_FACE_COUNT)
        self.assertEqual(before["boundary_edges"], MAIN_BOUNDARY_EDGES)
        self.assertEqual(before["components"], 1)

        seamed, splits = split_collinear_seams(self.mesh)
        self.assertEqual(splits, 1)
        local = verify_seam_intermediate(self.mesh, seamed, seam_splits=splits)

        self.assertEqual(local["checked_against"], "original")
        self.assertTrue(local["coordinates_unchanged"])
        self.assertTrue(local["bounds_unchanged"])
        self.assertFalse(local["new_surface_added"])
        self.assertAlmostEqual(local["surface_area_before_mm2"], MAIN_AREA_MM2, places=6)
        self.assertAlmostEqual(local["surface_area_after_mm2"], SEAM_AREA_MM2, places=6)
        self.assertAlmostEqual(local["surface_area_change_mm2"], 0.0, places=9)
        self.assertTrue(local["components_unchanged"])
        self.assertEqual(local["components_before"], 1)
        self.assertEqual(local["components_after"], 1)
        self.assertEqual(local["boundary_edges_before"], MAIN_BOUNDARY_EDGES)
        self.assertEqual(local["boundary_edges_after"], SEAM_BOUNDARY_EDGES)
        self.assertEqual(local["boundary_edges_reduced"], 3)
        self.assertEqual(local["nonmanifold_edges_after"], 0)
        self.assertTrue(local["genuine_openings_preserved"])
        self.assertEqual(local["genuine_openings_before"], 1)
        self.assertEqual(local["genuine_openings_after"], 1)
        self.assertAlmostEqual(local["genuine_openings_area_before_mm2"], 16.0, places=6)
        self.assertAlmostEqual(local["genuine_openings_area_after_mm2"], 16.0, places=6)
        self.assertTrue(local["local_topology_improved"])
        self.assertEqual(local["triangles_added"], 1)

        _assert_original_arrays(self, self.mesh, self.vertices_before, self.faces_before)

    def test_shifted_seam_point_is_refused_as_partial_result(self):
        seamed, splits = split_collinear_seams(self.mesh)
        shifted = seamed.copy()
        shifted.vertices[0] = shifted.vertices[0] + np.asarray([0.2, 0.0, 0.0])
        with self.assertRaises(RepairError) as caught:
            verify_seam_intermediate(self.mesh, shifted, seam_splits=splits)
        message = str(caught.exception)
        self.assertIn("Punkte", message)
        self.assertIn("Zwischenstand", message)

    def test_added_surface_capping_the_opening_is_refused(self):
        seamed, splits = split_collinear_seams(self.mesh)
        h00, h10, h11, h01 = _hole_ring(seamed)
        faces = np.vstack((seamed.faces, np.asarray([[h00, h11, h10], [h00, h01, h11]])))
        capped = trimesh.Trimesh(seamed.vertices.copy(), faces, process=False)
        with self.assertRaises(RepairError) as caught:
            verify_seam_intermediate(self.mesh, capped, seam_splits=splits)
        message = str(caught.exception)
        self.assertIn("Oberfläche", message)
        self.assertIn("Öffnung", message)

    def test_connected_or_lost_bodies_are_refused(self):
        first = trimesh.creation.box(extents=[10.0, 10.0, 10.0])
        second = trimesh.creation.box(extents=[10.0, 10.0, 10.0])
        second.apply_translation([20.0, 0.0, 0.0])
        reference = trimesh.util.concatenate([first, second])
        self.assertEqual(topology_summary(reference)["components"], 2)
        candidate = trimesh.creation.box(extents=[10.0, 10.0, 10.0])
        with self.assertRaises(RepairError) as caught:
            verify_seam_intermediate(reference, candidate)
        self.assertIn("Körper", str(caught.exception))

    def test_main_fixture_keeps_the_seam_copy_internally_and_refuses_the_opening(self):
        filled = clean_seam_target(self.mesh)
        self.assertTrue(filled.is_watertight)
        with mock.patch.object(repair_module, "_windows_available", return_value=False), \
                mock.patch.object(repair_module, "_meshfix_candidate",
                                  side_effect=lambda part, pymeshfix, method: filled.copy()):
            with self.assertRaises(RepairError) as caught:
                repair_mesh(self.mesh, budget_mm=TOLERANCE_MM, samples=SAMPLES)

        report = caught.exception.report
        self.assertEqual(len(report["partial_repairs"]), 1)
        partial = report["partial_repairs"][0]
        self.assertEqual(partial["method"], "local.split_collinear_seams_intermediate")
        self.assertEqual(partial["global_admission"], "pending_remaining_defect")
        self.assertEqual(partial["final_outcome"], "refused")
        self.assertEqual(partial["handed_to"], "pymeshfix.fill")
        self.assertIn("pymeshfix.fill", partial["handoff_attempts"])
        self.assertTrue(partial["coordinates_unchanged"])
        self.assertFalse(partial["new_surface_added"])
        self.assertTrue(partial["components_unchanged"])
        self.assertTrue(partial["local_topology_improved"])
        self.assertTrue(partial["genuine_openings_preserved"])
        self.assertEqual(partial["boundary_edges_before"], MAIN_BOUNDARY_EDGES)
        self.assertEqual(partial["boundary_edges_after"], SEAM_BOUNDARY_EDGES)

        message = str(caught.exception)
        self.assertIn("Formabweichung 2", message)
        self.assertIn("Große Löcher", message)
        self.assertIn("Nahtkorrektur bleibt interner Zwischenstand", message)
        self.assertFalse(report["applied"])
        _assert_original_arrays(self, self.mesh, self.vertices_before, self.faces_before)


@unittest.skipIf(convert is None, "STEP-Engine nicht verfügbar")
class CombinedChainStepTests(unittest.TestCase):
    """The earlier combined error reaches a checked, reimported STEP."""

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory(prefix="stl03-step-")
        self.addCleanup(self._directory.cleanup)
        self.directory = Path(self._directory.name)
        self.main = _main_mesh(self.directory)
        self.target = clean_seam_target(self.main)

    def _backend(self):
        return (
            mock.patch.object(repair_module, "_windows_available", return_value=False),
            mock.patch.object(repair_module, "_meshfix_candidate",
                              side_effect=lambda part, pymeshfix, method: trimesh.Trimesh(
                                  self.target.vertices.copy(),
                                  self.target.faces.copy(),
                                  process=False)),
        )

    def test_combined_seam_and_helper_defect_yields_valid_step_with_reimport(self):
        combined = combined_seam_case(self.main)
        vertices_before = combined.vertices.copy()
        faces_before = combined.faces.copy()
        source = self.directory / "combined.stl"
        destination = self.directory / "combined.step"
        combined.export(source, file_type="stl")
        source_hash = _sha256(source)

        windows_patch, backend_patch = self._backend()
        with windows_patch, backend_patch:
            report = convert(source, destination,
                             Options(tolerance=TOLERANCE_MM, mode="exact",
                                     repair=True, samples=SAMPLES),
                             overwrite=True)

        self.assertTrue(report["valid"])
        self.assertEqual(report["step"]["status"], "succeeded")
        self.assertTrue(destination.is_file())
        self.assertGreater(report["output_faces"], 0)
        self.assertLessEqual(
            report["deviation"]["sampled_max_mm"] + report["tessellation_allowance_mm"],
            TOLERANCE_MM)

        repairs = report["repairs"]
        self.assertTrue(repairs["applied"])
        self.assertTrue(repairs["admission"]["accepted"], repairs["admission"]["reasons"])
        self.assertEqual(repairs["backend"], "pymeshfix.fill")
        self.assertAlmostEqual(repairs["deviation"]["sampled_max_mm"], 0.0, places=9)
        self.assertFalse(repairs["admission"]["openings"]["bridged"])

        self.assertEqual(len(repairs["partial_repairs"]), 1)
        partial = repairs["partial_repairs"][0]
        self.assertEqual(partial["global_admission"], "accepted_after_handoff")
        self.assertEqual(partial["handed_to"], "pymeshfix.fill")
        self.assertEqual(partial["final_outcome"], "admitted")
        self.assertTrue(partial["coordinates_unchanged"])
        self.assertFalse(partial["new_surface_added"])
        self.assertTrue(partial["components_unchanged"])
        self.assertTrue(partial["local_topology_improved"])
        self.assertTrue(partial["genuine_openings_preserved"])
        self.assertFalse(partial["additional_surface_closure"])

        # The production STEP reader must accept the exported body.
        import cadquery as cq  # noqa: PLC0415 - only needed by this check
        shape = cq.importers.importStep(str(destination)).val()
        self.assertTrue(shape.isValid())
        self.assertEqual(len(shape.Solids()), 1)
        self.assertAlmostEqual(float(shape.Volume()), MAIN_VOLUME_MM3, places=6)
        box = shape.BoundingBox()
        np.testing.assert_allclose(
            [box.xmin, box.ymin, box.zmin, box.xmax, box.ymax, box.zmax],
            [MAIN_BOUNDS_MM[0][0], MAIN_BOUNDS_MM[0][1], MAIN_BOUNDS_MM[0][2],
             MAIN_BOUNDS_MM[1][0], MAIN_BOUNDS_MM[1][1], MAIN_BOUNDS_MM[1][2]],
            atol=1e-6)

        # The confirmed repaired mesh is written back and stays watertight.
        repaired_stl = Path(report["repaired_mesh"])
        self.assertTrue(repaired_stl.is_file())
        repaired = trimesh.load(repaired_stl, file_type="stl")
        self.assertTrue(repaired.is_watertight)
        self.assertEqual(len(repaired.faces), repairs["after"]["triangles"])
        np.testing.assert_allclose(repaired.bounds, MAIN_BOUNDS_MM, atol=1e-6)

        # Original preservation: neither the input arrays nor the source file changed.
        _assert_original_arrays(self, combined, vertices_before, faces_before)
        self.assertEqual(_sha256(source), source_hash)

    def test_main_fixture_with_genuine_opening_writes_no_step(self):
        source = self.directory / "opening.stl"
        destination = self.directory / "opening.step"
        self.main.export(source, file_type="stl")
        source_hash = _sha256(source)
        windows_patch, backend_patch = self._backend()
        with windows_patch, backend_patch:
            with self.assertRaises(ConversionError) as caught:
                convert(source, destination,
                        Options(tolerance=TOLERANCE_MM, mode="exact",
                                repair=True, samples=SAMPLES),
                        overwrite=True)
        self.assertIn("Formabweichung 2", str(caught.exception))
        self.assertIn("Große Löcher", str(caught.exception))
        self.assertFalse(destination.exists())
        self.assertFalse((self.directory / "opening.bericht.json").exists())
        self.assertFalse((self.directory / "opening.vorschau.stl").exists())
        self.assertFalse((self.directory / "opening.repariert.stl").exists())
        self.assertEqual(_sha256(source), source_hash)


if __name__ == "__main__":
    unittest.main()
