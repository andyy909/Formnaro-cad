"""Deterministic STL reference geometry for the STL automation checks.

The fixtures are real binary STL files written to a temporary directory.  The
permanent :class:`BaseGeometryTests` checks only the fixture and its intended
geometry: it starts neither the source converter nor the published r4 build and
makes no claim about the current converter result.  The live before/after
comparison is a separate, documented run.

Run from the repository root with the converter environment::

    converter/.venv/Scripts/python.exe -B -m unittest \
        tests.test_stl_automation_geometry.BaseGeometryTests
"""
from __future__ import annotations

import math
from pathlib import Path
import struct
import sys
import tempfile
import unittest

import numpy as np
import trimesh

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "converter"))

from stlstep.seams import split_collinear_seams  # noqa: E402


# Shared reference values.  Coordinates are millimetres and are chosen so that
# binary STL float32 storage keeps the intended feature dimensions exact enough
# for the measured tolerances below.
MAIN_BOUNDS_MM = (40.0, 30.0, 20.0)
MAIN_VOLUME_MM3 = 24000.0
MAIN_SURFACE_MM2 = 5200.0
SEAM_POINT_MM = (40.0, 30.0, 10.0)
HOLE_X_MM = (10.0, 14.0)
HOLE_Z_MM = (5.0, 9.0)
THROUGH_HOLE_DIAMETER_MM = 8.0
THROUGH_HOLE_CENTRE_MM = (20.0, 15.0)
THROUGH_PLATE_BOUNDS_MM = (40.0, 30.0, 10.0)
THIN_WALL_MM = 1.2
THIN_WALL_BOUNDS_MM = (40.0, 30.0, THIN_WALL_MM)
TWO_BODY_GAP_MM = 0.10
TWO_BODY_BOUNDS_MM = (20.1, 10.0, 10.0)
STL01_TOLERANCE_MM = 0.15

MAIN_CASE = "main_t_seam_and_opening.stl"
THROUGH_HOLE_CASE = "through_hole.stl"
THIN_WALL_CASE = "thin_wall.stl"
TWO_BODIES_CASE = "two_nearby_bodies.stl"


def _box_geometry(size, origin=(0.0, 0.0, 0.0)):
    """Return one outward-oriented, closed box."""
    sx, sy, sz = size
    x, y, z = origin
    vertices = np.array([
        [x, y, z], [x + sx, y, z], [x + sx, y + sy, z], [x, y + sy, z],
        [x, y, z + sz], [x + sx, y, z + sz],
        [x + sx, y + sy, z + sz], [x, y + sy, z + sz],
    ], dtype=float)
    faces = np.array([
        (0, 3, 2), (0, 2, 1),          # bottom, -z
        (4, 5, 6), (4, 6, 7),          # top, +z
        (3, 7, 6), (3, 6, 2),          # front, +y
        (2, 6, 5), (2, 5, 1),          # right, +x
        (0, 4, 7), (0, 7, 3),          # left, -x
        (0, 1, 5), (0, 5, 4),          # back, -y
    ], dtype=int)
    return vertices, faces


def _main_case_geometry():
    """Closed box with one exact T seam and one separate square opening.

    The seam is on the vertical edge x=40, y=30.  The front face carries the
    midpoint at z=10, while the right face still uses the long edge from z=0 to
    z=20.  That leaves a zero-area three-edge boundary cycle which the exact
    neighbour subdivision can close by splitting one existing triangle.

    The opening is a 4 x 4 mm square in the back face y=0, well away from the
    seam.  It is a genuine four-edge boundary cycle, not a collinear seam.
    """
    a = (0.0, 0.0, 0.0)
    b = (40.0, 0.0, 0.0)
    c = (40.0, 30.0, 0.0)
    d = (0.0, 30.0, 0.0)
    a2 = (0.0, 0.0, 20.0)
    b2 = (40.0, 0.0, 20.0)
    c2 = (40.0, 30.0, 20.0)
    d2 = (0.0, 30.0, 20.0)
    seam_mid = SEAM_POINT_MM

    vertices = [a, b, c, d, a2, b2, c2, d2, seam_mid]
    faces = [
        (0, 3, 2), (0, 2, 1),          # bottom, -z
        (4, 5, 6), (4, 6, 7),          # top, +z
        (3, 8, 2), (3, 7, 8), (7, 6, 8),  # front, +y, split at the seam
        (2, 6, 5), (2, 5, 1),          # right, +x, long edge c-c2
        (0, 4, 7), (0, 7, 3),          # left, -x
    ]

    # Back face y=0: a rectangle with a square opening.  Only the eight ring
    # corners are used, so the outer boundary has no unintended T vertices.
    o00, o10, o11, o01 = (0.0, 0.0), (40.0, 0.0), (40.0, 20.0), (0.0, 20.0)
    h00 = (HOLE_X_MM[0], HOLE_Z_MM[0])
    h10 = (HOLE_X_MM[1], HOLE_Z_MM[0])
    h11 = (HOLE_X_MM[1], HOLE_Z_MM[1])
    h01 = (HOLE_X_MM[0], HOLE_Z_MM[1])
    ring = (o00, o10, o11, o01, h00, h10, h11, h01)
    offset = len(vertices)
    vertices.extend((x, 0.0, z) for x, z in ring)
    o00_i, o10_i, o11_i, o01_i, h00_i, h10_i, h11_i, h01_i = (
        offset + index for index in range(8)
    )
    for first, second, third, fourth in (
        (o00_i, o10_i, h10_i, h00_i),
        (o10_i, o11_i, h11_i, h10_i),
        (o11_i, o01_i, h01_i, h11_i),
        (o01_i, o00_i, h00_i, h01_i),
    ):
        faces.append((first, second, third))
        faces.append((first, third, fourth))
    return np.asarray(vertices, dtype=float), np.asarray(faces, dtype=int)


def _through_hole_plate_geometry():
    """40 x 30 x 10 mm plate with one circular 8 mm through bore."""
    sx, sy, sz = THROUGH_PLATE_BOUNDS_MM
    radius = THROUGH_HOLE_DIAMETER_MM / 2.0
    cx, cy = THROUGH_HOLE_CENTRE_MM
    count = 64
    angles = np.linspace(0.0, 2.0 * math.pi, count, endpoint=False)
    inner = np.column_stack((
        cx + radius * np.cos(angles),
        cy + radius * np.sin(angles),
    ))
    # Project each ray to the rectangle boundary.  The outer polygon is an
    # inscribed sampling of the exact 40 x 30 rectangle; the material probe
    # checks the nominal dimensions independently.
    scale = np.minimum(
        (sx / 2.0) / np.maximum(np.abs(np.cos(angles)), 1e-15),
        (sy / 2.0) / np.maximum(np.abs(np.sin(angles)), 1e-15),
    )
    outer = np.column_stack((
        cx + scale * np.cos(angles),
        cy + scale * np.sin(angles),
    ))
    vertices = np.vstack((
        np.column_stack((inner, np.zeros(count))),
        np.column_stack((inner, np.full(count, sz))),
        np.column_stack((outer, np.zeros(count))),
        np.column_stack((outer, np.full(count, sz))),
    ))
    faces = []
    for index in range(count):
        following = (index + 1) % count
        ib, jb = index, following
        it, jt = count + index, count + following
        ob, ob_next = 2 * count + index, 2 * count + following
        ot, ot_next = 3 * count + index, 3 * count + following
        quads = (
            (it, jt, ot_next, ot),          # top annulus
            (ib, ob, ob_next, jb),          # bottom annulus
            (ib, jb, jt, it),               # inner bore wall
            (ob, ot, ot_next, ob_next),     # outer wall
        )
        for first, second, third, fourth in quads:
            faces.append((first, second, third))
            faces.append((first, third, fourth))
    mesh = trimesh.Trimesh(vertices, np.asarray(faces, dtype=int), process=False)
    trimesh.repair.fix_normals(mesh, multibody=True)
    return mesh.vertices.copy(), mesh.faces.copy()


def _thin_wall_geometry():
    return _box_geometry(THIN_WALL_BOUNDS_MM)


def _two_nearby_bodies_geometry():
    first_vertices, first_faces = _box_geometry((10.0, 10.0, 10.0))
    second_vertices, second_faces = _box_geometry(
        (10.0, 10.0, 10.0), (10.0 + TWO_BODY_GAP_MM, 0.0, 0.0)
    )
    vertices = np.vstack((first_vertices, second_vertices))
    faces = np.vstack((first_faces, second_faces + len(first_vertices)))
    return vertices, faces


def write_binary_stl(destination, vertices, faces):
    """Write a deterministic binary STL and return its path."""
    destination = Path(destination)
    vertices = np.asarray(vertices, dtype=np.float64)
    faces = np.asarray(faces, dtype=np.int64)
    triangles = vertices[faces]
    data = bytearray(b"Formnaro STL01 deterministic reference case".ljust(80, b" "))
    data += struct.pack("<I", len(faces))
    for triangle in triangles:
        normal = np.cross(triangle[1] - triangle[0], triangle[2] - triangle[0])
        length = float(np.linalg.norm(normal))
        if length:
            normal = normal / length
        data += struct.pack(
            "<12fH",
            *normal,
            *triangle[0], *triangle[1], *triangle[2], 0,
        )
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(bytes(data))
    return destination


def write_main_case(destination):
    """Write the T-seam plus separated-opening main case."""
    return write_binary_stl(destination, *_main_case_geometry())


def write_through_hole_case(destination):
    return write_binary_stl(destination, *_through_hole_plate_geometry())


def write_thin_wall_case(destination):
    return write_binary_stl(destination, *_thin_wall_geometry())


def write_two_bodies_case(destination):
    return write_binary_stl(destination, *_two_nearby_bodies_geometry())


def write_reference_cases(directory):
    """Write all four STL fixtures below *directory* and return their paths."""
    directory = Path(directory)
    return {
        "main": write_main_case(directory / MAIN_CASE),
        "through_hole": write_through_hole_case(directory / THROUGH_HOLE_CASE),
        "thin_wall": write_thin_wall_case(directory / THIN_WALL_CASE),
        "two_bodies": write_two_bodies_case(directory / TWO_BODIES_CASE),
    }


def load_reference_mesh(path):
    """Load a fixture like the converter load path: merge exact coordinates."""
    mesh = trimesh.load_mesh(path, file_type="stl", process=False)
    mesh.merge_vertices(digits_vertex=10)
    mesh.update_faces(mesh.nondegenerate_faces(height=1e-10))
    mesh.update_faces(mesh.unique_faces())
    mesh.remove_unreferenced_vertices()
    return mesh


def boundary_edges(mesh):
    counts = np.bincount(
        mesh.edges_unique_inverse, minlength=len(mesh.edges_unique)
    )
    return mesh.edges_unique[counts == 1]


def material_runs(mesh, axis, fixed, low, high, step):
    """Measure solid intervals along one axis by inside/outside sampling."""
    values = np.arange(low + step / 2.0, high, step)
    points = np.empty((len(values), 3), dtype=float)
    points[:, axis] = values
    for other in range(3):
        if other != axis:
            points[:, other] = fixed[other]
    inside = mesh.contains(points)
    runs = []
    start = None
    previous = None
    for value, solid in zip(values, inside):
        if solid and start is None:
            start = value
        if not solid and start is not None:
            runs.append((start - step / 2.0, previous + step / 2.0))
            start = None
        previous = value
    if start is not None:
        runs.append((start - step / 2.0, values[-1] + step / 2.0))
    return runs


class BaseGeometryTests(unittest.TestCase):
    """Permanent fixture and target-geometry checks (no converter run)."""

    @classmethod
    def setUpClass(cls):
        cls._temporary = tempfile.TemporaryDirectory(prefix="formnaro-stl01-")
        cls.directory = Path(cls._temporary.name)
        cls.paths = write_reference_cases(cls.directory)

    @classmethod
    def tearDownClass(cls):
        cls._temporary.cleanup()

    def test_reference_files_are_real_binary_stl_and_deterministic(self):
        repeat_directory = self.directory / "repeat"
        repeated = write_reference_cases(repeat_directory)
        for name, path in self.paths.items():
            data = path.read_bytes()
            self.assertNotEqual(data[:5], b"solid", name)
            triangle_count = struct.unpack("<I", data[80:84])[0]
            self.assertEqual(len(data), 84 + 50 * triangle_count, name)
            self.assertEqual(data, repeated[name].read_bytes(), name)

    def test_main_case_has_exact_t_seam_and_separated_opening(self):
        mesh = load_reference_mesh(self.paths["main"])
        np.testing.assert_allclose(mesh.bounds, [[0, 0, 0], list(MAIN_BOUNDS_MM)])
        self.assertFalse(mesh.is_watertight)
        self.assertEqual(len(mesh.split(only_watertight=False)), 1)

        edges = boundary_edges(mesh)
        self.assertEqual(len(edges), 7)
        endpoints = mesh.vertices[edges]
        seam = edges[
            np.all(endpoints[:, :, 0] == SEAM_POINT_MM[0], axis=1)
            & np.all(endpoints[:, :, 1] == SEAM_POINT_MM[1], axis=1)
        ]
        self.assertEqual(len(seam), 3)
        seam_z = np.sort(mesh.vertices[seam][:, :, 2], axis=1)
        seam_z = seam_z[np.lexsort((seam_z[:, 1], seam_z[:, 0]))]
        np.testing.assert_allclose(
            seam_z,
            [[0.0, 10.0], [0.0, 20.0], [10.0, 20.0]],
        )

        opening = edges[
            np.all(endpoints[:, :, 1] == 0.0, axis=1)
            & np.all(endpoints[:, :, 0] >= HOLE_X_MM[0], axis=1)
            & np.all(endpoints[:, :, 0] <= HOLE_X_MM[1], axis=1)
            & np.all(endpoints[:, :, 2] >= HOLE_Z_MM[0], axis=1)
            & np.all(endpoints[:, :, 2] <= HOLE_Z_MM[1], axis=1)
        ]
        self.assertEqual(len(opening), 4)
        hole_centre = (
            (HOLE_X_MM[0] + HOLE_X_MM[1]) / 2.0,
            0.0,
            (HOLE_Z_MM[0] + HOLE_Z_MM[1]) / 2.0,
        )
        separation = float(np.linalg.norm(np.subtract(SEAM_POINT_MM, hole_centre)))
        self.assertGreater(separation, 20.0)

    def test_exact_seam_repair_closes_only_the_t_seam(self):
        mesh = load_reference_mesh(self.paths["main"])
        repaired, splits = split_collinear_seams(mesh)
        self.assertEqual(splits, 1)
        self.assertEqual(len(repaired.faces), len(mesh.faces) + 1)
        self.assertFalse(repaired.is_watertight)

        edges = boundary_edges(repaired)
        self.assertEqual(len(edges), 4)
        endpoints = repaired.vertices[edges]
        self.assertFalse(np.all(endpoints[:, :, 0] == SEAM_POINT_MM[0], axis=1).any())
        self.assertTrue(np.all(endpoints[:, :, 1] == 0.0, axis=1).all())
        self.assertTrue(np.all(endpoints[:, :, 0] >= HOLE_X_MM[0], axis=1).all())
        self.assertTrue(np.all(endpoints[:, :, 0] <= HOLE_X_MM[1], axis=1).all())
        self.assertTrue(np.all(endpoints[:, :, 2] >= HOLE_Z_MM[0], axis=1).all())
        self.assertTrue(np.all(endpoints[:, :, 2] <= HOLE_Z_MM[1], axis=1).all())

    def test_separated_opening_is_treatable_with_existing_small_hole_fill(self):
        mesh = load_reference_mesh(self.paths["main"])
        repaired, splits = split_collinear_seams(mesh)
        self.assertEqual(splits, 1)

        # Existing optional procedure from scripts/repair-stl-trimesh.py:
        # trimesh small-hole fill followed by normal orientation.  This is the
        # fixture's target treatment, not a statement about a converter build.
        trimesh.repair.fill_holes(repaired, use_fan=False)
        trimesh.repair.fix_normals(repaired, multibody=True)

        self.assertTrue(repaired.is_watertight)
        self.assertTrue(repaired.is_winding_consistent)
        self.assertEqual(len(repaired.split(only_watertight=False)), 1)
        self.assertAlmostEqual(float(repaired.volume), MAIN_VOLUME_MM3, places=3)
        self.assertAlmostEqual(float(repaired.area), MAIN_SURFACE_MM2, places=6)
        np.testing.assert_allclose(
            repaired.bounds, [[0, 0, 0], list(MAIN_BOUNDS_MM)]
        )

    def test_through_hole_counterexample_is_one_closed_body_with_bore(self):
        mesh = load_reference_mesh(self.paths["through_hole"])
        self.assertTrue(mesh.is_watertight)
        self.assertTrue(mesh.is_winding_consistent)
        self.assertEqual(len(mesh.split(only_watertight=False)), 1)
        np.testing.assert_allclose(
            mesh.bounds, [[0, 0, 0], list(THROUGH_PLATE_BOUNDS_MM)], atol=1e-4
        )
        self.assertGreater(float(mesh.volume), 11000.0)
        self.assertLess(float(mesh.volume), 11700.0)

        for z in (2.0, 8.0):
            runs = material_runs(mesh, 0, (0.0, THROUGH_HOLE_CENTRE_MM[1], z),
                                 -0.1, 40.1, 0.01)
            self.assertEqual(len(runs), 2)
            gap = runs[1][0] - runs[0][1]
            self.assertAlmostEqual(gap, THROUGH_HOLE_DIAMETER_MM, delta=0.03)
            self.assertAlmostEqual(
                (runs[0][1] + runs[1][0]) / 2.0,
                THROUGH_HOLE_CENTRE_MM[0],
                delta=0.03,
            )

        runs = material_runs(mesh, 1, (THROUGH_HOLE_CENTRE_MM[0], 0.0, 5.0),
                             -0.1, 30.1, 0.01)
        self.assertEqual(len(runs), 2)
        self.assertAlmostEqual(
            runs[1][0] - runs[0][1], THROUGH_HOLE_DIAMETER_MM, delta=0.03
        )
        self.assertAlmostEqual(
            (runs[0][1] + runs[1][0]) / 2.0,
            THROUGH_HOLE_CENTRE_MM[1],
            delta=0.03,
        )

    def test_thin_wall_counterexample_keeps_its_thickness(self):
        mesh = load_reference_mesh(self.paths["thin_wall"])
        self.assertTrue(mesh.is_watertight)
        self.assertTrue(mesh.is_winding_consistent)
        self.assertEqual(len(mesh.split(only_watertight=False)), 1)
        np.testing.assert_allclose(
            mesh.bounds, [[0, 0, 0], list(THIN_WALL_BOUNDS_MM)], atol=1e-4
        )
        self.assertAlmostEqual(float(mesh.volume), 1440.0, delta=0.01)

        runs = material_runs(mesh, 2, (20.0, 15.0, 0.0), -0.1, 1.3, 0.01)
        self.assertEqual(len(runs), 1)
        self.assertAlmostEqual(runs[0][1] - runs[0][0], THIN_WALL_MM, delta=0.02)

        runs = material_runs(mesh, 0, (0.0, 15.0, 0.6), -0.1, 40.1, 0.01)
        self.assertEqual(len(runs), 1)
        self.assertAlmostEqual(runs[0][1] - runs[0][0], 40.0, delta=0.02)

    def test_two_nearby_bodies_counterexample_stays_separate(self):
        mesh = load_reference_mesh(self.paths["two_bodies"])
        self.assertTrue(mesh.is_watertight)
        self.assertTrue(mesh.is_winding_consistent)
        parts = mesh.split(only_watertight=False)
        self.assertEqual(len(parts), 2)
        for part in parts:
            self.assertTrue(part.is_watertight)
            self.assertAlmostEqual(float(part.volume), 1000.0, delta=0.01)
        np.testing.assert_allclose(
            mesh.bounds, [[0, 0, 0], list(TWO_BODY_BOUNDS_MM)], atol=1e-4
        )

        runs = material_runs(mesh, 0, (0.0, 5.0, 5.0), -0.1, 20.2, 0.005)
        self.assertEqual(len(runs), 2)
        gap = runs[1][0] - runs[0][1]
        self.assertAlmostEqual(gap, TWO_BODY_GAP_MM, delta=0.005)
        self.assertLess(gap, STL01_TOLERANCE_MM)


if __name__ == "__main__":
    unittest.main()
