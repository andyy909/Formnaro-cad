"""Mockprüfungen für die native Gelenkrekonstruktion (FU09).

Der Mock bildet die in ``fusion_joints`` verwendete Fusion-Oberfläche nach:
As-Built-Gelenke mit zwei Vorkommen, Konstruktionspunkt/-achse im
Wurzelbaustein, benutzerdefinierte Dreh-/Schubachse, native Grenzen mit
Rücklesung und die Fixierung über ``occurrence.isGrounded``. Damit werden
Mapping, Reihenfolge der Fixierung, Frameübersetzung, Achsausrichtung,
Grenzwerte und Fehler ohne laufendes Fusion geprüft. Der echte Nachweis
bleibt FU14.
"""

import math
import unittest
from types import SimpleNamespace

import fusion_joints
from fusion_joints import JointError, build_joints

IDENTITY = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
FRAME = {"origin": [16, 7, 31], "xAxis": [0, 1, 0], "yAxis": [0, 0, 1]}


# ---------------------------------------------------------------------------
# Kleine, unabhängige Vektorrechnung für Erwartungswerte
# ---------------------------------------------------------------------------

def unit(vector):
    length = math.sqrt(sum(value * value for value in vector))
    return tuple(value / length for value in vector)


def cross(first, second):
    return (
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    )


def dot(first, second):
    return sum(first[index] * second[index] for index in range(3))


def multiply3(left, right):
    return tuple(
        tuple(sum(left[row][inner] * right[inner][column] for inner in range(3))
              for column in range(3))
        for row in range(3)
    )


def rotation_x(degrees):
    angle = math.radians(degrees)
    cosine, sine = math.cos(angle), math.sin(angle)
    return ((1.0, 0.0, 0.0), (0.0, cosine, -sine), (0.0, sine, cosine))


def rotation_z(degrees):
    angle = math.radians(degrees)
    cosine, sine = math.cos(angle), math.sin(angle)
    return ((cosine, -sine, 0.0), (sine, cosine, 0.0), (0.0, 0.0, 1.0))


def apply3(matrix, vector):
    return tuple(sum(matrix[row][column] * vector[column] for column in range(3))
                 for row in range(3))


def transform_cells(rotation=None, translation_mm=(0.0, 0.0, 0.0)):
    rotation = rotation or ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))
    return [
        [rotation[row][0], rotation[row][1], rotation[row][2], translation_mm[row] / 10.0]
        for row in range(3)
    ] + [[0.0, 0.0, 0.0, 1.0]]


# ---------------------------------------------------------------------------
# Mock der Fusion-Oberfläche
# ---------------------------------------------------------------------------

class FakeMatrix:
    def __init__(self, cells=None):
        self.cells = [list(row) for row in (cells or IDENTITY)]

    def getCell(self, row, column):
        return self.cells[row][column]

    def setCell(self, row, column, value):
        self.cells[row][column] = value
        return True


class FakePoint:
    def __init__(self, x, y, z):
        self.x, self.y, self.z = float(x), float(y), float(z)

    def coordinates(self):
        return self.x, self.y, self.z


class FakeUnitVector(FakePoint):
    pass


class FakeLine:
    def __init__(self, origin, direction):
        self.origin = origin
        self.direction = direction


class FakeGeometry:
    def __init__(self, point):
        self.point = point


class FakeConstructionPointInput:
    def __init__(self):
        self.point = None

    def setByPoint(self, point):
        self.point = point


class FakeConstructionAxisInput:
    def __init__(self):
        self.line = None

    def setByLine(self, line):
        self.line = line


class FakeConstructionPoint:
    def __init__(self, point):
        self.point = point
        self.isLightBulbOn = True

    def coordinates(self):
        return self.point.coordinates()


class FakeConstructionAxis:
    def __init__(self, line):
        self.line = line
        self.origin = line.origin.coordinates()
        self.direction = line.direction.coordinates()
        self.isLightBulbOn = True


class FakeConstructionPoints:
    def __init__(self, calls, options):
        self.calls = calls
        self.options = options
        self.points = []

    def createInput(self):
        return FakeConstructionPointInput()

    def add(self, item):
        if self.options.get("fail_point"):
            return None
        point = FakeConstructionPoint(item.point)
        self.points.append(point)
        self.calls.append(("point",) + point.point.coordinates())
        return point


class FakeConstructionAxes:
    def __init__(self, calls, options):
        self.calls = calls
        self.options = options
        self.axes = []

    def createInput(self):
        return FakeConstructionAxisInput()

    def add(self, item):
        if self.options.get("fail_axis"):
            return None
        axis = FakeConstructionAxis(item.line)
        self.axes.append(axis)
        self.calls.append(("axis",) + axis.origin + axis.direction)
        return axis


class FakeLimits:
    def __init__(self, options):
        self.options = options
        self.minimum_enabled = False
        self.maximum_enabled = False
        self.minimum = 0.0
        self.maximum = 0.0

    @property
    def isMinimumValueEnabled(self):
        return self.minimum_enabled

    @isMinimumValueEnabled.setter
    def isMinimumValueEnabled(self, value):
        if value and self.options.get("reject_min_enable"):
            return
        self.minimum_enabled = bool(value)

    @property
    def isMaximumValueEnabled(self):
        return self.maximum_enabled

    @isMaximumValueEnabled.setter
    def isMaximumValueEnabled(self, value):
        if value and self.options.get("reject_max_enable"):
            return
        self.maximum_enabled = bool(value)

    @property
    def minimumValue(self):
        clamp = self.options.get("clamp_min")
        if self.minimum_enabled and clamp is not None and self.minimum < clamp:
            return clamp
        return self.minimum

    @minimumValue.setter
    def minimumValue(self, value):
        self.minimum = float(value)

    @property
    def maximumValue(self):
        clamp = self.options.get("clamp_max")
        if self.maximum_enabled and clamp is not None and self.maximum > clamp:
            return clamp
        return self.maximum

    @maximumValue.setter
    def maximumValue(self, value):
        self.maximum = float(value)


class FakeRigidMotion:
    kind = "rigid"

    def __init__(self):
        self.rotationLimits = None
        self.slideLimits = None


class FakeRevoluteMotion:
    kind = "revolute"

    def __init__(self, limits, direction, entity, options):
        self.rotationLimits = limits
        self.direction = direction
        self.entity = entity
        self.rotationAxisVector = FakeUnitVector(*_motion_axis(entity, options))


class FakeSliderMotion:
    kind = "slider"

    def __init__(self, limits, direction, entity, options):
        self.slideLimits = limits
        self.direction = direction
        self.entity = entity
        self.slideDirectionVector = FakeUnitVector(*_motion_axis(entity, options))


def _motion_axis(entity, options):
    direction = entity.direction if entity is not None else (0.0, 0.0, 1.0)
    if options.get("flip_axis"):
        direction = tuple(-value for value in direction)
    return direction


class FakeJointInput:
    def __init__(self, options, occurrence_one, occurrence_two, geometry):
        self.options = options
        self.occurrenceOne = occurrence_one
        self.occurrenceTwo = occurrence_two
        self.geometry = geometry
        self.motion = None

    def setAsRigidJointMotion(self):
        self.motion = FakeRigidMotion()
        return True

    def setAsRevoluteJointMotion(self, direction, entity=None):
        if self.options.get("reject_revolute"):
            return False
        self.motion = FakeRevoluteMotion(
            FakeLimits(self.options), direction, entity, self.options,
        )
        return True

    def setAsSliderJointMotion(self, direction, entity=None):
        if self.options.get("reject_slider"):
            return False
        self.motion = FakeSliderMotion(
            FakeLimits(self.options), direction, entity, self.options,
        )
        return True


class FakeJoint:
    def __init__(self, item, options):
        self.motion = item.motion
        self.name = ""
        self.isValid = not options.get("invalid_joint")
        self.occurrenceOne = item.occurrenceOne
        self.occurrenceTwo = item.occurrenceTwo
        self.geometry = item.geometry
        self.transform = self._transform(options)

    def _transform(self, options):
        if self.geometry is None:
            return None
        if self.motion.kind == "revolute":
            vector = self.motion.rotationAxisVector
            direction = (vector.x, vector.y, vector.z)
        elif self.motion.kind == "slider":
            vector = self.motion.slideDirectionVector
            direction = (vector.x, vector.y, vector.z)
        else:
            direction = (0.0, 0.0, 1.0)
        z = unit(direction)
        helper = (0.0, 0.0, 1.0) if abs(dot((0.0, 0.0, 1.0), z)) < 0.9 else (1.0, 0.0, 0.0)
        x = unit(cross(helper, z))
        y = cross(z, x)
        origin = self.geometry.point.coordinates()
        cells = [
            [x[row], y[row], z[row], origin[row]] for row in range(3)
        ] + [[0.0, 0.0, 0.0, 1.0]]
        return FakeMatrix(cells)

    @property
    def jointMotion(self):
        return self.motion


class FakeAsBuiltJoints:
    def __init__(self, calls, options):
        self.calls = calls
        self.options = options
        self.joints = []

    def createInput(self, occurrence_one, occurrence_two, geometry=None):
        if self.options.get("fail_input"):
            return None
        self.calls.append(("input", occurrence_one.name, occurrence_two.name))
        return FakeJointInput(self.options, occurrence_one, occurrence_two, geometry)

    def add(self, item):
        if self.options.get("fail_joint"):
            return None
        joint = FakeJoint(item, self.options)
        self.joints.append(joint)
        self.calls.append(("joint", joint.motion.kind))
        return joint


class FakeComponent:
    def __init__(self, name):
        self.name = name


class FakeOccurrence:
    def __init__(self, calls, name, cells=None):
        self.calls = calls
        self.name = name
        self.transform = FakeMatrix(cells)
        self.component = FakeComponent(name)
        self._grounded = False

    @property
    def isGrounded(self):
        return self._grounded

    @isGrounded.setter
    def isGrounded(self, value):
        self.calls.append(("ground", self.name))
        self._grounded = bool(value)


class FakeRoot:
    def __init__(self, calls, options):
        self.calls = calls
        self.options = options
        self.constructionPoints = FakeConstructionPoints(calls, options)
        self.constructionAxes = FakeConstructionAxes(calls, options)
        self.asBuiltJoints = FakeAsBuiltJoints(calls, options)


class FakeApi:
    def __init__(self):
        self.core = SimpleNamespace(
            Point3D=SimpleNamespace(create=lambda x, y, z: FakePoint(x, y, z)),
            UnitVector3D=SimpleNamespace(create=lambda x, y, z: FakeUnitVector(x, y, z)),
            InfiniteLine3D=SimpleNamespace(
                create=lambda origin, direction: FakeLine(origin, direction),
            ),
        )
        self.fusion = SimpleNamespace(
            JointGeometry=SimpleNamespace(createByPoint=FakeGeometry),
            JointDirections=SimpleNamespace(
                XAxisJointDirection="x",
                YAxisJointDirection="y",
                ZAxisJointDirection="z",
                CustomJointDirection="custom",
            ),
        )


# ---------------------------------------------------------------------------
# Testfälle
# ---------------------------------------------------------------------------

class JointTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.options = {}
        self.root = FakeRoot(self.calls, self.options)
        self.occurrences = {
            "base": FakeOccurrence(self.calls, "base"),
            "group-1": FakeOccurrence(self.calls, "group-1"),
            "leaf-a": FakeOccurrence(self.calls, "leaf-a"),
        }
        fusion_joints._api = FakeApi()

    def tearDown(self):
        fusion_joints._api = None

    def joint(self, joint_id, kind, parent, child, limits=None, name=None,
              parent_frame=None, child_frame=None):
        entry = {
            "id": joint_id,
            "name": name if name is not None else joint_id,
            "kind": kind,
            "parentOccurrenceId": parent,
            "childOccurrenceId": child,
            "parentFrame": parent_frame or dict(FRAME),
            "childFrame": child_frame or dict(FRAME),
        }
        if limits is not None:
            entry["limits"] = dict(limits)
        return entry

    def ground_calls(self):
        return [call for call in self.calls if call[0] == "ground"]

    def joint_calls(self):
        return [call for call in self.calls if call[0] == "joint"]

    def native_joint(self, index=0):
        return self.root.asBuiltJoints.joints[index]

    def test_builds_all_kinds_on_group_and_leaf_endpoints(self):
        joints = [
            self.joint("fix-1", "fixed", "base", "group-1"),
            self.joint("rot-1", "revolute", "group-1", "leaf-a",
                       limits={"min": None, "max": 2 * math.pi}),
            self.joint("sld-1", "prismatic", "leaf-a", "base",
                       limits={"min": -3, "max": 21}),
        ]
        result = build_joints(self.root, self.occurrences, joints)

        self.assertEqual(list(result), ["fix-1", "rot-1", "sld-1"])
        self.assertEqual([call[1] for call in self.joint_calls()],
                         ["rigid", "revolute", "slider"])
        self.assertEqual(len(self.root.asBuiltJoints.joints), 3)
        self.assertEqual(result["rot-1"].name, "rot-1")
        self.assertEqual(result.fixed_base_id, None)
        self.assertEqual(self.ground_calls(), [])

        inputs = [joint for joint in self.root.asBuiltJoints.joints]
        self.assertIs(inputs[0].occurrenceOne, self.occurrences["base"])
        self.assertIs(inputs[0].occurrenceTwo, self.occurrences["group-1"])
        self.assertIs(inputs[1].occurrenceOne, self.occurrences["group-1"])
        self.assertIs(inputs[1].occurrenceTwo, self.occurrences["leaf-a"])
        self.assertIs(inputs[2].occurrenceOne, self.occurrences["leaf-a"])
        self.assertIs(inputs[2].occurrenceTwo, self.occurrences["base"])

        self.assertIsNone(inputs[0].geometry)
        self.assertIsNotNone(inputs[1].geometry)
        self.assertIsNotNone(inputs[2].geometry)
        self.assertEqual(inputs[1].motion.direction, "custom")
        self.assertIs(inputs[1].motion.entity, self.root.constructionAxes.axes[0])
        self.assertEqual(inputs[2].motion.direction, "custom")
        self.assertIs(inputs[2].motion.entity, self.root.constructionAxes.axes[1])
        self.assertEqual(len(self.root.constructionPoints.points), 2)
        self.assertEqual(len(self.root.constructionAxes.axes), 2)

    def test_fixed_base_is_grounded_once_before_first_joint(self):
        joints = [
            self.joint("fix-1", "fixed", "base", "group-1"),
            self.joint("rot-1", "revolute", "base", "leaf-a",
                       limits={"min": None, "max": None}),
        ]
        result = build_joints(self.root, self.occurrences, joints, "base")

        self.assertEqual(self.ground_calls(), [("ground", "base")])
        first_joint = next(index for index, call in enumerate(self.calls)
                           if call[0] == "joint")
        self.assertEqual(self.calls.index(("ground", "base")), 0)
        self.assertLess(0, first_joint)
        self.assertTrue(self.occurrences["base"].isGrounded)
        self.assertEqual(result.fixed_base_id, "base")

    def test_missing_fixed_base_id_never_grounds(self):
        joints = [self.joint("fix-1", "fixed", "base", "group-1")]
        result = build_joints(self.root, self.occurrences, joints)
        self.assertEqual(self.ground_calls(), [])
        self.assertIsNone(result.fixed_base_id)
        self.assertFalse(self.occurrences["base"].isGrounded)

    def test_unknown_fixed_base_fails_before_any_native_action(self):
        with self.assertRaisesRegex(JointError, "fehlt"):
            build_joints(self.root, self.occurrences, [], "unbekannt")
        self.assertEqual(self.calls, [])

    def test_invalid_joint_fails_before_fixing(self):
        joints = [self.joint("rot-1", "revolute", "base", "fehlt",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "rot-1"):
            build_joints(self.root, self.occurrences, joints, "base")
        self.assertEqual(self.ground_calls(), [])

    def test_rotated_axis_is_aligned_to_world_frame(self):
        rotation = multiply3(rotation_z(35), rotation_x(50))
        translation = (10.0, 20.0, 30.0)
        for name in ("base", "leaf-a"):
            self.occurrences[name].transform = FakeMatrix(
                transform_cells(rotation, translation)
            )
        joints = [self.joint("rot-1", "revolute", "base", "leaf-a",
                             limits={"min": None, "max": None})]
        build_joints(self.root, self.occurrences, joints)

        expected_origin_mm = apply3(rotation, (16.0, 7.0, 31.0))
        expected_origin_mm = tuple(
            expected_origin_mm[index] + translation[index] for index in range(3)
        )
        expected_origin_cm = tuple(value / 10.0 for value in expected_origin_mm)
        expected_axis = apply3(rotation, (1.0, 0.0, 0.0))

        axis = self.root.constructionAxes.axes[0]
        for actual, expected in zip(axis.origin, expected_origin_cm):
            self.assertAlmostEqual(actual, expected, places=9)
        for actual, expected in zip(axis.direction, expected_axis):
            self.assertAlmostEqual(actual, expected, places=9)
        self.assertAlmostEqual(dot(axis.direction, expected_axis), 1.0, places=9)

    def test_negative_native_axis_is_rejected_with_id(self):
        self.options["flip_axis"] = True
        joints = [self.joint("rot-1", "revolute", "base", "leaf-a",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "rot-1.*Achse"):
            build_joints(self.root, self.occurrences, joints)

    def test_limits_with_one_open_side_use_native_units(self):
        joints = [
            self.joint("rot-1", "revolute", "base", "leaf-a",
                       limits={"min": None, "max": 2 * math.pi}),
            self.joint("sld-1", "prismatic", "base", "group-1",
                       limits={"min": -3, "max": None}),
        ]
        result = build_joints(self.root, self.occurrences, joints)

        rot = self.native_joint(0).jointMotion.rotationLimits
        self.assertFalse(rot.isMinimumValueEnabled)
        self.assertTrue(rot.isMaximumValueEnabled)
        self.assertAlmostEqual(rot.maximumValue, 2 * math.pi, places=9)

        sld = self.native_joint(1).jointMotion.slideLimits
        self.assertTrue(sld.isMinimumValueEnabled)
        self.assertFalse(sld.isMaximumValueEnabled)
        self.assertAlmostEqual(sld.minimumValue, -0.3, places=9)

        self.assertEqual(result.limits["rot-1"]["enforced"],
                         {"min": False, "max": True})
        self.assertEqual(result.limits["sld-1"]["enforced"],
                         {"min": True, "max": False})
        self.assertEqual(result.unenforced_limits, [])

    def test_both_open_sides_disable_both_limits(self):
        joints = [self.joint("rot-1", "revolute", "base", "leaf-a",
                             limits={"min": None, "max": None})]
        result = build_joints(self.root, self.occurrences, joints)
        limits = self.native_joint(0).jointMotion.rotationLimits
        self.assertFalse(limits.isMinimumValueEnabled)
        self.assertFalse(limits.isMaximumValueEnabled)
        self.assertEqual(result.limits["rot-1"]["enforced"],
                         {"min": False, "max": False})
        self.assertEqual(result.unenforced_limits, [])

    def test_both_finite_limits_are_enforced(self):
        joints = [self.joint("sld-1", "prismatic", "base", "group-1",
                             limits={"min": -3, "max": 21})]
        result = build_joints(self.root, self.occurrences, joints)
        limits = self.native_joint(0).jointMotion.slideLimits
        self.assertTrue(limits.isMinimumValueEnabled)
        self.assertTrue(limits.isMaximumValueEnabled)
        self.assertAlmostEqual(limits.minimumValue, -0.3, places=9)
        self.assertAlmostEqual(limits.maximumValue, 2.1, places=9)
        self.assertEqual(result.limits["sld-1"]["enforced"],
                         {"min": True, "max": True})
        self.assertEqual(result.unenforced_limits, [])

    def test_fu02_clamped_lower_limit_is_disabled_and_reported(self):
        self.options["clamp_min"] = 0.0
        joints = [self.joint("rot-1", "revolute", "base", "leaf-a",
                             limits={"min": -43.982297150257104,
                                     "max": 6.283185307179586})]
        result = build_joints(self.root, self.occurrences, joints)

        limits = self.native_joint(0).jointMotion.rotationLimits
        self.assertFalse(limits.isMinimumValueEnabled)
        self.assertTrue(limits.isMaximumValueEnabled)
        self.assertEqual(result.limits["rot-1"]["enforced"],
                         {"min": False, "max": True})
        self.assertEqual(len(result.unenforced_limits), 1)
        entry = result.unenforced_limits[0]
        self.assertEqual(entry["jointId"], "rot-1")
        self.assertEqual(entry["bound"], "min")
        self.assertEqual(entry["kind"], "revolute")
        self.assertAlmostEqual(entry["requested"], -43.982297150257104, places=9)
        self.assertAlmostEqual(entry["observed"], 0.0, places=9)
        self.assertFalse(entry["enforced"])
        self.assertEqual(entry["reason"], "native_clamped")

    def test_rejected_limit_enable_is_disabled_and_reported(self):
        self.options["reject_min_enable"] = True
        joints = [self.joint("sld-1", "prismatic", "base", "group-1",
                             limits={"min": -3, "max": None})]
        result = build_joints(self.root, self.occurrences, joints)

        limits = self.native_joint(0).jointMotion.slideLimits
        self.assertFalse(limits.isMinimumValueEnabled)
        self.assertEqual(result.limits["sld-1"]["enforced"],
                         {"min": False, "max": False})
        self.assertEqual(result.unenforced_limits[0]["reason"], "native_disabled")

    def test_fixed_joint_rejects_limits(self):
        joints = [self.joint("fix-1", "fixed", "base", "group-1",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "fix-1.*Grenzen"):
            build_joints(self.root, self.occurrences, joints)
        self.assertEqual(self.calls, [])

    def test_invalid_limit_values_are_rejected(self):
        cases = (
            {"min": 5, "max": 1},
            {"min": float("nan"), "max": 1},
            {"min": "1", "max": 2},
            {"min": 1},
            {"min": 1, "max": 2, "rest": 0},
        )
        for limits in cases:
            with self.subTest(limits=limits):
                self.calls.clear()
                joints = [self.joint("sld-1", "prismatic", "base", "group-1",
                                     limits=limits)]
                with self.assertRaisesRegex(JointError, "sld-1"):
                    build_joints(self.root, self.occurrences, joints)
                self.assertEqual(self.calls, [])

    def test_unknown_kind_is_rejected(self):
        joints = [self.joint("j-1", "cylindrical", "base", "group-1",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "j-1.*Gelenkart"):
            build_joints(self.root, self.occurrences, joints)

    def test_missing_endpoint_is_rejected_with_reference(self):
        joints = [self.joint("rot-1", "revolute", "base", "fehlt",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "rot-1.*fehlt"):
            build_joints(self.root, self.occurrences, joints)

    def test_duplicate_joint_id_is_rejected(self):
        joints = [
            self.joint("j-1", "fixed", "base", "group-1"),
            self.joint("j-1", "fixed", "base", "leaf-a"),
        ]
        with self.assertRaisesRegex(JointError, "j-1.*mehrfach"):
            build_joints(self.root, self.occurrences, joints)

    def test_identical_endpoints_are_rejected(self):
        joints = [self.joint("j-1", "fixed", "base", "base")]
        with self.assertRaisesRegex(JointError, "j-1.*identisch"):
            build_joints(self.root, self.occurrences, joints)

    def test_invalid_frame_is_rejected(self):
        frame = {"origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [1, 0, 0]}
        joints = [self.joint("rot-1", "revolute", "base", "group-1",
                             limits={"min": None, "max": None},
                             parent_frame=frame)]
        with self.assertRaisesRegex(JointError, "rot-1.*senkrecht"):
            build_joints(self.root, self.occurrences, joints)

    def test_start_pose_mismatch_is_rejected(self):
        frame = dict(FRAME)
        frame["origin"] = [18, 7, 31]
        joints = [self.joint("rot-1", "revolute", "base", "group-1",
                             limits={"min": None, "max": None},
                             child_frame=frame)]
        with self.assertRaisesRegex(JointError, "rot-1.*Startlage"):
            build_joints(self.root, self.occurrences, joints)
        self.assertEqual(self.calls, [])

    def test_native_creation_failures_name_the_joint(self):
        for option in ("fail_point", "fail_axis", "fail_input", "fail_joint"):
            with self.subTest(option=option):
                self.options.clear()
                self.options[option] = True
                self.calls.clear()
                self.root = FakeRoot(self.calls, self.options)
                joints = [self.joint("rot-1", "revolute", "base", "group-1",
                                     limits={"min": None, "max": None})]
                with self.assertRaisesRegex(JointError, "rot-1"):
                    build_joints(self.root, self.occurrences, joints)

    def test_rejected_joint_kind_is_reported_with_id(self):
        self.options["reject_revolute"] = True
        joints = [self.joint("rot-1", "revolute", "base", "group-1",
                             limits={"min": None, "max": None})]
        with self.assertRaisesRegex(JointError, "rot-1.*revolute"):
            build_joints(self.root, self.occurrences, joints)

    def test_invalid_native_joint_is_reported_with_id(self):
        self.options["invalid_joint"] = True
        joints = [self.joint("fix-1", "fixed", "base", "group-1")]
        with self.assertRaisesRegex(JointError, "fix-1.*ungültig"):
            build_joints(self.root, self.occurrences, joints)

    def test_missing_is_grounded_is_rejected(self):
        self.occurrences["base"] = SimpleNamespace(transform=FakeMatrix())
        joints = [self.joint("fix-1", "fixed", "base", "group-1")]
        with self.assertRaisesRegex(JointError, "base.*Fixierungszustand"):
            build_joints(self.root, self.occurrences, joints, "base")

    def test_names_fall_back_to_id(self):
        entry = self.joint("j-1", "fixed", "base", "group-1")
        entry["name"] = ""
        result = build_joints(self.root, self.occurrences, [entry])
        self.assertEqual(result["j-1"].name, "j-1")

    def test_empty_joint_list_returns_empty_result(self):
        result = build_joints(self.root, self.occurrences, [])
        self.assertEqual(len(result), 0)
        self.assertEqual(self.calls, [])

    def test_empty_joint_list_with_fixed_base_is_still_fixed_once(self):
        result = build_joints(self.root, self.occurrences, [], "base")
        self.assertEqual(self.ground_calls(), [("ground", "base")])
        self.assertEqual(result.fixed_base_id, "base")


if __name__ == "__main__":
    unittest.main()
