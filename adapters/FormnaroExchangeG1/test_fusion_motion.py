"""Tests der nativen Schraubkopplung ohne Autodesk Fusion."""

import math
import unittest
from types import SimpleNamespace

import fusion_motion
from fusion_motion import (
    MM_PER_CM,
    TURN_RAD,
    build_screw_links,
    coupled_limit_report,
    rotation_for_travel,
    travel_for_rotation,
)


class ValueInput:
    """Wie Fusion: Zeichenketten tragen Einheiten, interne Werte sind rad und cm."""

    UNITS = {"deg": math.pi / 180.0, "mm": 0.1}

    @staticmethod
    def createByReal(value):
        # Fusion 2707 übernahm eine einheitenlose Kopplung nicht als 2π rad (FU14).
        return SimpleNamespace(value=value * 1.5, expression=str(value))

    @staticmethod
    def createByString(text):
        number, unit = text.split()
        return SimpleNamespace(value=float(number) * ValueInput.UNITS[unit], expression=text)


class JointMotionTypes:
    RevoluteJointRotateMotionType = "revolute-rotate"
    SliderJointSlideMotionType = "slider-slide"


class FeatureHealthStates:
    ErrorFeatureHealthState = 2


class RevoluteMotion:
    def __init__(self, minimum=None, maximum=None):
        self.rotationLimits = Limits(minimum, maximum)


class SliderMotion:
    def __init__(self, minimum=None, maximum=None):
        self.slideLimits = Limits(minimum, maximum)


class RevoluteJointMotion:
    @staticmethod
    def cast(motion):
        return motion if isinstance(motion, RevoluteMotion) else None


class SliderJointMotion:
    @staticmethod
    def cast(motion):
        return motion if isinstance(motion, SliderMotion) else None


class Limits:
    def __init__(self, minimum, maximum):
        self.isMinimumValueEnabled = minimum is not None
        self.minimumValue = minimum
        self.isMaximumValueEnabled = maximum is not None
        self.maximumValue = maximum


def rotary_joint(minimum_rad=None, maximum_rad=None, name="Drehgelenk"):
    return SimpleNamespace(jointMotion=RevoluteMotion(minimum_rad, maximum_rad), name=name)


def slider_joint(minimum_mm=None, maximum_mm=None, name="Schubgelenk"):
    return SimpleNamespace(
        jointMotion=SliderMotion(
            None if minimum_mm is None else minimum_mm / MM_PER_CM,
            None if maximum_mm is None else maximum_mm / MM_PER_CM,
        ),
        name=name,
    )


class LinkInput:
    def __init__(self, joint_one, joint_two):
        self.jointOne = joint_one
        self.jointTwo = joint_two
        self.motionOne = None
        self.motionTwo = None
        self.valueOne = None
        self.valueTwo = None
        self.isReversed = False


class Link:
    def __init__(self, data):
        self.motionOne = data.motionOne
        self.motionTwo = data.motionTwo
        self.valueOne = data.valueOne
        self.valueTwo = data.valueTwo
        self.isReversed = data.isReversed
        self.healthState = 0
        self.errorOrWarningMessage = ""
        self.isValid = True
        self.deleted = False

    def deleteMe(self):
        self.deleted = True


class MotionLinks:
    def __init__(self, accept=True, tamper=None, fail_add=None, fail_input=None):
        self.accept = accept
        self.tamper = tamper
        self.fail_add = fail_add
        self.fail_input = fail_input
        self.inputs = []
        self.links = []

    def createInput(self, joint_one, joint_two):
        if self.fail_input is not None:
            raise self.fail_input
        link_input = LinkInput(joint_one, joint_two)
        self.inputs.append(link_input)
        return link_input

    def add(self, link_input):
        if self.fail_add is not None:
            raise self.fail_add
        if not self.accept:
            return None
        link = Link(link_input)
        if self.tamper is not None:
            self.tamper(link)
        self.links.append(link)
        return link


class Root:
    def __init__(self, links=None):
        self.motionLinks = links if links is not None else MotionLinks()


class FakeFusion:
    def __init__(self):
        self.JointMotionTypes = JointMotionTypes
        self.FeatureHealthStates = FeatureHealthStates
        self.RevoluteJointMotion = RevoluteJointMotion
        self.SliderJointMotion = SliderJointMotion


def drive(drive_id="vise-drive", rotary="vise-rotation", linear="vise-slide",
          lead=3.0, direction=-1):
    return {
        "id": drive_id,
        "rotaryJointId": rotary,
        "linearJointId": linear,
        "leadMmPerTurn": lead,
        "direction": direction,
    }


class MotionTestCase(unittest.TestCase):
    def setUp(self):
        self.core = SimpleNamespace(ValueInput=ValueInput)
        self.fusion = FakeFusion()
        fusion_motion.set_fusion_api(self.core, self.fusion)

    def tearDown(self):
        fusion_motion.reset_fusion_api()

    def joints(self):
        return {
            "vise-rotation": rotary_joint(0.0, TURN_RAD),
            "vise-slide": slider_joint(-3.0, 21.0),
        }


class BuildScrewLinksTests(MotionTestCase):
    def test_empty_list_returns_empty_map_without_touching_fusion(self):
        links = MotionLinks()
        self.assertEqual(build_screw_links(Root(links), {}, []), {})
        self.assertEqual(links.inputs, [])

    def test_three_millimetres_per_turn_use_two_pi_and_three_centimetres(self):
        links = MotionLinks()
        root = Root(links)
        joints = self.joints()

        result = build_screw_links(root, joints, [drive(lead=3.0, direction=1)])

        link = result["vise-drive"]
        self.assertIs(link, links.links[0])
        self.assertIs(links.inputs[0].jointOne, joints["vise-rotation"])
        self.assertIs(links.inputs[0].jointTwo, joints["vise-slide"])
        self.assertEqual(link.motionOne, JointMotionTypes.RevoluteJointRotateMotionType)
        self.assertEqual(link.motionTwo, JointMotionTypes.SliderJointSlideMotionType)
        self.assertAlmostEqual(link.valueOne.value, TURN_RAD, places=12)
        self.assertAlmostEqual(link.valueTwo.value, 0.3, places=12)
        self.assertEqual(links.inputs[0].valueOne.expression, "360 deg")
        self.assertEqual(links.inputs[0].valueTwo.expression, "3 mm")
        self.assertFalse(link.isReversed)
        self.assertFalse(link.deleted)

    def test_negative_direction_sets_reversed_link(self):
        result = build_screw_links(Root(), self.joints(), [drive(direction=-1)])
        self.assertTrue(result["vise-drive"].isReversed)

    def test_second_lead_value_is_converted_from_millimetres(self):
        for lead in (5.0, 1.25):
            with self.subTest(lead=lead):
                result = build_screw_links(Root(), self.joints(), [drive(lead=lead)])
                self.assertAlmostEqual(
                    result["vise-drive"].valueTwo.value, lead / MM_PER_CM, places=12,
                )

    def test_links_keep_plan_order_and_ids(self):
        links = MotionLinks()
        first = drive("a", "r1", "l1", 3.0, 1)
        second = drive("b", "r2", "l2", 5.0, -1)
        joints = {
            "r1": rotary_joint(0.0, TURN_RAD),
            "l1": slider_joint(-3.0, 21.0),
            "r2": rotary_joint(0.0, TURN_RAD),
            "l2": slider_joint(-5.0, 25.0),
        }
        result = build_screw_links(Root(links), joints, [first, second])
        self.assertEqual(list(result), ["a", "b"])
        self.assertEqual([link.isReversed for link in result.values()], [False, True])

    def test_missing_rotary_joint_names_drive_and_joint(self):
        joints = self.joints()
        del joints["vise-rotation"]
        with self.assertRaisesRegex(RuntimeError, "vise-drive.*vise-rotation"):
            build_screw_links(Root(), joints, [drive()])

    def test_missing_linear_joint_names_drive_and_joint(self):
        joints = self.joints()
        del joints["vise-slide"]
        with self.assertRaisesRegex(RuntimeError, "vise-drive.*vise-slide"):
            build_screw_links(Root(), joints, [drive()])

    def test_validation_happens_before_any_native_write(self):
        links = MotionLinks()
        joints = self.joints()
        del joints["vise-slide"]
        with self.assertRaises(RuntimeError):
            build_screw_links(Root(links), joints, [drive()])
        self.assertEqual(links.inputs, [])

    def test_wrong_joint_kinds_are_rejected(self):
        joints = {
            "vise-rotation": slider_joint(0.0, 10.0),
            "vise-slide": rotary_joint(0.0, TURN_RAD),
        }
        links = MotionLinks()
        with self.assertRaisesRegex(RuntimeError, "vise-rotation.*keine native Drehbewegung"):
            build_screw_links(Root(links), joints, [drive()])
        self.assertEqual(links.inputs, [])

    def test_native_rejection_raises_with_drive_id(self):
        with self.assertRaisesRegex(RuntimeError, "vise-drive"):
            build_screw_links(Root(MotionLinks(accept=False)), self.joints(), [drive()])

    def test_native_exception_is_wrapped_with_drive_id(self):
        for links in (
            MotionLinks(fail_input=RuntimeError("Eingabe abgelehnt")),
            MotionLinks(fail_add=RuntimeError("Kopplung abgelehnt")),
        ):
            with self.subTest(failure=type(links).__name__):
                with self.assertRaisesRegex(RuntimeError, "vise-drive"):
                    build_screw_links(Root(links), self.joints(), [drive()])

    def test_mismatched_native_readback_is_deleted_and_rejected(self):
        cases = {
            "reversed": lambda link: setattr(link, "isReversed", not link.isReversed),
            "value": lambda link: setattr(link, "valueTwo", SimpleNamespace(value=0.5)),
            "motion": lambda link: setattr(link, "motionTwo", "wrong"),
            "health": lambda link: setattr(link, "healthState", 2),
            "message": lambda link: setattr(link, "errorOrWarningMessage", "überbestimmt"),
            "invalid": lambda link: setattr(link, "isValid", False),
        }
        for label, tamper in cases.items():
            with self.subTest(case=label):
                links = MotionLinks(tamper=tamper)
                with self.assertRaisesRegex(RuntimeError, "vise-drive"):
                    build_screw_links(Root(links), self.joints(), [drive()])
                self.assertTrue(links.links[0].deleted)

    def test_invalid_drives_are_rejected(self):
        cases = {
            "keine Liste": None,
            "kein Objekt": ["vise-drive"],
            "leere ID": [drive(drive_id=" ")],
            "fehlendes Drehgelenk": [drive(rotary="")],
            "fehlendes Schubgelenk": [drive(linear="")],
            "gleiches Gelenk": [drive(linear="vise-rotation")],
            "Steigung null": [drive(lead=0)],
            "Steigung negativ": [drive(lead=-3)],
            "Steigung unendlich": [drive(lead=math.inf)],
            "Steigung NaN": [drive(lead=math.nan)],
            "Richtung null": [drive(direction=0)],
            "Richtung zwei": [drive(direction=2)],
            "Richtung Text": [drive(direction="1")],
            "doppelte ID": [drive(), drive(rotary="r2", linear="l2")],
            "doppeltes Drehgelenk": [
                drive(), drive("b", "vise-rotation", "l2"),
            ],
            "doppeltes Schubgelenk": [
                drive(), drive("b", "r2", "vise-slide"),
            ],
        }
        joints = self.joints()
        joints.update({"r2": rotary_joint(0.0, TURN_RAD), "l2": slider_joint(0.0, 10.0)})
        for label, drives in cases.items():
            with self.subTest(case=label):
                with self.assertRaises(RuntimeError):
                    build_screw_links(Root(), joints, drives)

    def test_rejected_link_creates_no_native_object(self):
        links = MotionLinks(accept=False)
        with self.assertRaises(RuntimeError):
            build_screw_links(Root(links), self.joints(), [drive()])
        self.assertEqual(len(links.inputs), 1)
        self.assertEqual(links.inputs[0].valueOne.value, TURN_RAD)
        self.assertTrue(links.inputs[0].isReversed)


class MappingTests(unittest.TestCase):
    def test_travel_and_rotation_use_direction_and_lead(self):
        for direction in (1, -1):
            for lead in (3.0, 5.0):
                with self.subTest(direction=direction, lead=lead):
                    item = drive(lead=lead, direction=direction)
                    self.assertAlmostEqual(
                        travel_for_rotation(item, TURN_RAD), direction * lead, places=12,
                    )
                    self.assertAlmostEqual(
                        rotation_for_travel(item, direction * lead), TURN_RAD, places=12,
                    )

    def test_both_end_positions_of_one_turn(self):
        item = drive(lead=3.0, direction=1)
        self.assertAlmostEqual(travel_for_rotation(item, math.pi), 1.5, places=12)
        self.assertAlmostEqual(travel_for_rotation(item, -math.pi), -1.5, places=12)
        self.assertAlmostEqual(rotation_for_travel(item, 3.0), TURN_RAD, places=12)
        self.assertAlmostEqual(rotation_for_travel(item, -3.0), -TURN_RAD, places=12)

    def test_mapping_rejects_invalid_drive_values(self):
        for broken in ({}, drive(lead=0), drive(direction=0), drive(lead=math.nan)):
            with self.subTest(drive=broken):
                with self.assertRaises(RuntimeError):
                    travel_for_rotation(broken, 0.0)


class CoupledLimitTests(MotionTestCase):
    def test_multi_turn_target_is_effective_through_the_coupled_slide(self):
        joints = {
            "vise-rotation": rotary_joint(None, TURN_RAD),
            "vise-slide": slider_joint(-3.0, 21.0),
        }
        report = coupled_limit_report(joints, [drive(lead=3.0, direction=-1)])
        record = report["vise-drive"]

        self.assertAlmostEqual(record["effectiveRotaryRad"]["min"], -14 * math.pi, places=9)
        self.assertAlmostEqual(record["effectiveRotaryRad"]["max"], TURN_RAD, places=9)
        self.assertAlmostEqual(record["effectiveTurns"], 8.0, places=9)
        self.assertEqual(record["binding"]["min"], "slide")
        self.assertEqual(record["binding"]["max"], "both")
        self.assertFalse(record["blocksMultiTurn"])

    def test_normalised_rotary_limit_blocks_the_multi_turn_target(self):
        # FU02: Sollgrenze -2520° wurde als 0° zurückgelesen.
        joints = {
            "vise-rotation": rotary_joint(0.0, TURN_RAD),
            "vise-slide": slider_joint(-3.0, 21.0),
        }
        record = coupled_limit_report(joints, [drive(lead=3.0, direction=-1)])["vise-drive"]

        self.assertAlmostEqual(record["effectiveRotaryRad"]["min"], 0.0, places=9)
        self.assertAlmostEqual(record["effectiveRotaryRad"]["max"], TURN_RAD, places=9)
        self.assertAlmostEqual(record["effectiveTurns"], 1.0, places=9)
        self.assertEqual(record["binding"]["min"], "rotary")
        self.assertTrue(record["blocksMultiTurn"])

    def test_report_reads_centimetres_and_open_sides(self):
        joints = {
            "vise-rotation": rotary_joint(None, 2 * math.pi),
            "vise-slide": slider_joint(-3.0, None),
        }
        record = coupled_limit_report(joints, [drive(lead=4.0, direction=1)])["vise-drive"]

        self.assertEqual(record["rotaryLimitsRad"]["min"], None)
        self.assertAlmostEqual(record["rotaryLimitsRad"]["max"], 2 * math.pi, places=9)
        self.assertAlmostEqual(record["linearLimitsMm"]["min"], -3.0, places=9)
        self.assertEqual(record["linearLimitsMm"]["max"], None)
        self.assertAlmostEqual(
            record["slideImpliedRotaryRad"]["min"], -1.5 * math.pi, places=9,
        )
        self.assertEqual(record["slideImpliedRotaryRad"]["max"], None)

    def test_report_uses_the_same_drive_validation(self):
        with self.assertRaises(RuntimeError):
            coupled_limit_report(self.joints(), [drive(lead=0)])
        with self.assertRaises(RuntimeError):
            coupled_limit_report({}, [drive()])


class MockMechanism:
    """Nachbildung der nativen Grenzwirkung: Drehgrenze, dann Schubgrenze.

    Der Hub je Radiant stammt aus der nativen Rücklesung des MotionLinks
    (valueOne in rad, valueTwo in cm) und nicht aus dem Sollwert des Plans.
    """

    def __init__(self, coupling, rotary_min, rotary_max, slide_min, slide_max):
        if hasattr(coupling, "isReversed"):
            per_radian = (
                coupling.valueTwo.value * MM_PER_CM / coupling.valueOne.value
            )
            self.slope = -per_radian if coupling.isReversed else per_radian
        else:
            self.slope = travel_for_rotation(coupling, 1.0)
        self.rotary_min = rotary_min
        self.rotary_max = rotary_max
        self.slide_min = slide_min
        self.slide_max = slide_max
        self.angle = 0.0
        self.travel = 0.0

    def set_rotation(self, angle):
        if self.rotary_min is not None:
            angle = max(angle, self.rotary_min)
        if self.rotary_max is not None:
            angle = min(angle, self.rotary_max)
        travel = self.slope * angle
        if self.slide_min is not None and travel < self.slide_min:
            travel = self.slide_min
            angle = travel / self.slope
        if self.slide_max is not None and travel > self.slide_max:
            travel = self.slide_max
            angle = travel / self.slope
        self.angle = angle
        self.travel = travel
        return angle, travel


class CoupledMotionTests(MotionTestCase):
    def test_coupled_mock_stops_at_both_multi_turn_ends(self):
        item = drive(lead=3.0, direction=-1)
        link = build_screw_links(Root(), self.joints(), [item])["vise-drive"]
        mechanism = MockMechanism(
            link, rotary_min=None, rotary_max=TURN_RAD,
            slide_min=-3.0, slide_max=21.0,
        )

        samples = []
        for degree in range(0, -2521, -90):
            angle, travel = mechanism.set_rotation(math.radians(degree))
            samples.append((angle, travel))
        self.assertAlmostEqual(samples[-1][0], -14 * math.pi, places=9)
        self.assertAlmostEqual(samples[-1][1], 21.0, places=9)
        self.assertAlmostEqual(sum(
            samples[index + 1][0] - samples[index][0] for index in range(len(samples) - 1)
        ), -14 * math.pi, places=9)
        self.assertTrue(all(
            abs(samples[index + 1][1] - samples[index][1]) < 3.0
            for index in range(len(samples) - 1)
        ))

        angle, travel = mechanism.set_rotation(math.radians(500))
        self.assertAlmostEqual(angle, TURN_RAD, places=9)
        self.assertAlmostEqual(travel, -3.0, places=9)

    def test_normalised_rotary_limit_stops_the_multi_turn_motion(self):
        # FU02-Rücklesung: 0° statt -2520°. Der gekoppelte Schubweg bleibt
        # unerreichbar; das ist die offene native Grenze für FU14.
        item = drive(lead=3.0, direction=-1)
        link = build_screw_links(Root(), self.joints(), [item])["vise-drive"]
        mechanism = MockMechanism(
            link, rotary_min=0.0, rotary_max=TURN_RAD,
            slide_min=-3.0, slide_max=21.0,
        )
        angle, travel = mechanism.set_rotation(math.radians(-2520))
        self.assertAlmostEqual(angle, 0.0, places=9)
        self.assertAlmostEqual(travel, 0.0, places=9)

    def test_positive_direction_reaches_the_same_strokes_reversed(self):
        item = drive(lead=3.0, direction=1)
        link = build_screw_links(Root(), self.joints(), [item])["vise-drive"]
        mechanism = MockMechanism(
            link, rotary_min=-14 * math.pi, rotary_max=TURN_RAD,
            slide_min=-21.0, slide_max=3.0,
        )
        angle, travel = mechanism.set_rotation(math.radians(-2520))
        self.assertAlmostEqual(angle, -14 * math.pi, places=9)
        self.assertAlmostEqual(travel, -21.0, places=9)
        angle, travel = mechanism.set_rotation(math.radians(360))
        self.assertAlmostEqual(angle, TURN_RAD, places=9)
        self.assertAlmostEqual(travel, 3.0, places=9)


if __name__ == "__main__":
    unittest.main()
