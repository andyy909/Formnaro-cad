"""Native Gelenkrekonstruktion für den Fusion-Import eines geprüften Formnaro-Pakets.

Eingang sind die Root-Context-Occurrences aus der FU05-Map und die validierten
Gelenkdatensätze aus dem Node-Plan (v2, siehe VERTRAG.md). Ausgegeben wird je
Formnaro-Gelenk-ID genau ein natives ``AsBuiltJoint``-Objekt.

Frames und Startlage
--------------------
Beide Frames eines Gelenks sind lokal zu ihrem Blatt bzw. ihrer registrierten
Gruppe, in Millimetern, spaltenweise wie im Manifest: ``origin`` plus
orthogonale Einheitsvektoren ``xAxis``/``yAxis``, ``zAxis = xAxis x yAxis``.
Die exportierte Pose ist die Nullstellung. Zu jedem Gelenk wird der Kindframe
in der Exportpose nach VERTRAG.md neu berechnet::

    childFrameInExportPose = inverse(childWorld) x parentWorld x parentFrame

und mit dem gelieferten ``childFrame`` verglichen. Weicht er ab, ist die
Startlage nicht eindeutig; das Gelenk wird mit seiner ID abgelehnt, statt eine
Lage zu verschieben. Das native Gelenk entsteht anschließend als As-Built-
Gelenk in genau dieser Pose: Fusion übernimmt die aktuelle relative Lage als
Nullstellung, die Grenzen aus dem Paket gelten damit unverändert relativ zur
Exportpose.

Native Umsetzung
----------------
* ``fixed`` wird ein starres As-Built-Gelenk ohne Geometrie zwischen den beiden
  Vorkommen.
* ``revolute``/``prismatic`` erhalten einen parametrischen Anker: eine
  fixierte Konstruktionslinie in einer eigenen, ausgeblendeten Skizze des
  Wurzelbausteins. Sie beginnt in der Weltlage des Elternframe-Ursprungs und
  zeigt eine Einheit in positive Welt-Z-Richtung des Elternframes. Die
  Gelenkgeometrie ist ``JointGeometry.createByCurve`` mit ``StartKeyPoint``,
  die Bewegungsrichtung ``ZAxisJointDirection``. Diese Kombination hat Fusion
  2707 im parametrischen Design für alle beweglichen Schraubstockgelenke
  angenommen; freie 3D-Konstruktionspunkte lehnt der parametrische Modus ab.
  Nach dem Anlegen werden die Ankerlage (``AsBuiltJoint.transform``)
  und die native Bewegungsachse (``rotationAxisVector`` bzw.
  ``slideDirectionVector``) gelesen; das Skalarprodukt mit dem erwarteten
  Frame-Z muss positiv eins sein. Eine umgekehrte native Achse oder eine
  fehlende Achse ist ein Fehler mit Gelenk-ID, keine stille Korrektur.
* Die X/Y-Orientierung des nativen Gelenks ist für Dreh- und Schubgelenk ohne
  Bedeutung; verbindlich ist Ursprung plus Z-Achse.

Grenzen und FU02-Befund
-----------------------
Je Seite gilt: endlicher Wert aktiviert genau diese native Grenze, ``None``
lässt sie offen. Beide Seiten ``None`` bedeuten unbegrenzt. Winkel bleiben in
rad, Wege werden von mm nach cm umgerechnet. Nach dem Setzen werden die
wirksamen Werte zurückgelesen. Kann Fusion eine angeforderte Grenze nicht
darstellen (der dokumentierte FU02-Befund: eine negative Drehuntergrenze wird
als 0 rad zurückgelesen), wird die betroffene Seite ausdrücklich deaktiviert
und in ``JointResult.unenforced_limits`` mit angeforderter und beobachteter
Grenze gemeldet. Der Adapter behauptet dann keine wirksame Grenze. FU10 kann
den verbleibenden gekoppelten Schubweg begrenzen; die endgültige wirksame
Grenze weist erst FU14 am Modell nach.

Feste Basis
-----------
Nur ein vorhandenes ``fixedBaseId`` fixiert genau einmal die zugehörige
Instanz über ``occurrence.isGrounded = True``, und zwar vor dem ersten Gelenk.
Ohne ID erfolgt keine automatische Fixierung.

Fusion heftet das erste Vorkommen einer neu angelegten Komponente automatisch
an seinen Elternteil (``isGroundToParent``). Ist ein solches Vorkommen
Gelenkendpunkt, überbestimmt die Heftung den Mechanismus: Im Schraubstock
blockierte die angeheftete Knebelstange jede Spindeldrehung. Vor dem ersten
Gelenk wird die Heftung deshalb an allen Gelenkendpunkten gelöst; die
Gelenke legen ihre Lage fest. Die gelösten IDs stehen in
``JointResult.released_ground_to_parent``.

Einheiten
---------
Eingang mm und rad, Fusion intern cm und rad.

Rückgabe
--------
``JointResult`` ist ein Dict von Gelenk-ID auf das native Objekt. Zusätzlich
enthält es ``fixed_base_id``, ``limits`` (je Gelenk Art, angeforderte min/max
und je Seite ``enforced``) sowie ``unenforced_limits`` (Liste der nicht
darstellbaren Seiten).

Fehler
------
Fehlende oder doppelte IDs, unbekannte Gelenkarten, fehlende Endpunkte,
widersprüchliche Frames/Startlagen und native Fusion-Fehler lösen eine
``JointError`` (``RuntimeError``) aus, deren Text die betroffene ID nennt.
"""

import math
from collections.abc import Mapping
from types import SimpleNamespace

from fusion_geometry import checked_world, inverse, multiply

KINDS = ("fixed", "revolute", "prismatic")

_CM_PER_MM = 0.1
_AXIS_TOLERANCE = 1e-6
_POSE_TOLERANCE_MM = 1e-4
_LIMIT_TOLERANCE = 1e-9
_NATIVE_POSE_TOLERANCE_CM = 1e-6
_NATIVE_AXIS_TOLERANCE = 1e-6

_ENABLED = {"min": "isMinimumValueEnabled", "max": "isMaximumValueEnabled"}
_VALUE = {"min": "minimumValue", "max": "maximumValue"}
_MISSING = object()

_api = None


class JointError(RuntimeError):
    """Ungültige Gelenkdaten oder ein nativer Fusion-Fehler mit Gelenk-ID."""


class Frame:
    """Geprüfter Gelenkframe in Millimetern, lokal zum Endpunkt."""

    __slots__ = ("origin", "x", "y", "z")

    def __init__(self, origin, x, y, z):
        self.origin = origin
        self.x = x
        self.y = y
        self.z = z


class JointResult(dict):
    """Erzeugte Gelenke nach ID samt ehrlichem Grenzbericht."""

    def __init__(self, fixed_base_id=None):
        super().__init__()
        self.fixed_base_id = fixed_base_id
        self.limits = {}
        self.unenforced_limits = []
        self.released_ground_to_parent = []


class _Plan:
    __slots__ = (
        "id", "name", "kind", "parent", "child", "parent_frame", "child_frame",
        "limits", "parent_world", "child_world", "parent_id", "child_id",
    )

    def __init__(self, joint_id, name, kind, parent, child, parent_frame,
                 child_frame, limits, parent_world, child_world,
                 parent_id=None, child_id=None):
        self.id = joint_id
        self.parent_id = parent_id
        self.child_id = child_id
        self.name = name
        self.kind = kind
        self.parent = parent
        self.child = child
        self.parent_frame = parent_frame
        self.child_frame = child_frame
        self.limits = limits
        self.parent_world = parent_world
        self.child_world = child_world


def native_api():
    """Liefert die im laufenden Fusion verfügbaren API-Namespaces."""
    global _api
    if _api is None:
        try:
            import adsk.core
            import adsk.fusion
        except ImportError as error:
            raise JointError("Die Fusion-API ist nicht verfügbar.") from error
        _api = SimpleNamespace(core=adsk.core, fusion=adsk.fusion)
    return _api


# ---------------------------------------------------------------------------
# Vektoren, Frames und Matrizen
# ---------------------------------------------------------------------------

def _number(value, where):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise JointError(f"{where} enthält keinen Zahlenwert.")
    result = float(value)
    if not math.isfinite(result):
        raise JointError(f"{where} enthält keinen endlichen Wert.")
    return result


def _vector(values, where):
    if not isinstance(values, (list, tuple)) or len(values) != 3:
        raise JointError(f"{where} ist kein 3D-Vektor.")
    return tuple(_number(value, where) for value in values)


def _dot(first, second):
    return sum(first[index] * second[index] for index in range(3))


def _cross(first, second):
    return (
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    )


def _length(vector):
    return math.sqrt(_dot(vector, vector))


def _unit(vector, where):
    length = _length(vector)
    if length < _AXIS_TOLERANCE:
        raise JointError(f"{where} hat keine Richtung.")
    return tuple(value / length for value in vector)


def checked_frame(frame, where):
    """Prüft einen Manifestframe und liefert ihn mit berechnetem Z."""
    if not isinstance(frame, Mapping):
        raise JointError(f"{where}: Der Frame fehlt.")
    origin = _vector(frame.get("origin"), f"{where}, Ursprung")
    x_axis = _vector(frame.get("xAxis"), f"{where}, X-Achse")
    y_axis = _vector(frame.get("yAxis"), f"{where}, Y-Achse")
    for label, axis in (("X-Achse", x_axis), ("Y-Achse", y_axis)):
        if abs(_length(axis) - 1.0) > _AXIS_TOLERANCE:
            raise JointError(f"{where}: Die {label} ist kein Einheitsvektor.")
    if abs(_dot(x_axis, y_axis)) > _AXIS_TOLERANCE:
        raise JointError(f"{where}: X- und Y-Achse stehen nicht senkrecht.")
    return Frame(origin, x_axis, y_axis, _cross(x_axis, y_axis))


def frame_matrix(frame):
    """Spaltenweise 4x4-Matrix eines geprüften Frames in mm."""
    return (
        frame.x[0], frame.x[1], frame.x[2], 0.0,
        frame.y[0], frame.y[1], frame.y[2], 0.0,
        frame.z[0], frame.z[1], frame.z[2], 0.0,
        frame.origin[0], frame.origin[1], frame.origin[2], 1.0,
    )


def occurrence_world(occurrence, where):
    """Liest die Fusion-Weltlage eines Vorkommens und rechnet cm nach mm."""
    matrix = getattr(occurrence, "transform", None)
    if matrix is None:
        raise JointError(f"{where}: Die Weltlage des Vorkommens fehlt.")
    try:
        cells = [
            [float(matrix.getCell(row, column)) for column in range(4)]
            for row in range(4)
        ]
    except Exception as error:
        raise JointError(f"{where}: Die Weltlage des Vorkommens ist nicht lesbar.") from error
    values = tuple(
        cells[row][column] * (10.0 if column == 3 and row < 3 else 1.0)
        for column in range(4)
        for row in range(4)
    )
    try:
        return checked_world(values, where)
    except RuntimeError as error:
        raise JointError(str(error)) from error


def derived_child_frame(parent_world, parent_frame, child_world):
    """Kindframe in der Exportpose nach der VERTRAG-Formel."""
    return multiply(
        inverse(child_world),
        multiply(parent_world, frame_matrix(parent_frame)),
    )


def _check_start_pose(derived, child_frame, where):
    origin = derived[12], derived[13], derived[14]
    if max(abs(origin[index] - child_frame.origin[index]) for index in range(3)) > \
            _POSE_TOLERANCE_MM:
        raise JointError(
            f"{where}: Der Kindframe passt nicht zur Startlage aus der Exportpose."
        )
    for column, axis in ((0, child_frame.x), (1, child_frame.y), (2, child_frame.z)):
        if any(
            abs(derived[column * 4 + row] - axis[row]) > _AXIS_TOLERANCE
            for row in range(3)
        ):
            raise JointError(
                f"{where}: Der Kindframe passt nicht zur Startlage aus der Exportpose."
            )


# ---------------------------------------------------------------------------
# Validierung
# ---------------------------------------------------------------------------

def _limits(entry, kind, where):
    raw = entry.get("limits", _MISSING)
    if kind == "fixed":
        if raw not in (_MISSING, None):
            raise JointError(f"{where}: Ein Festgelenk darf keine Grenzen tragen.")
        return None
    if not isinstance(raw, Mapping):
        raise JointError(f"{where}: Die Grenzen fehlen.")
    unknown = set(raw) - {"min", "max"}
    if unknown:
        raise JointError(f"{where}: Unbekannte Grenzangabe {sorted(unknown)[0]}.")
    if "min" not in raw or "max" not in raw:
        raise JointError(f"{where}: min und max müssen beide angegeben sein.")
    limits = {}
    for side in ("min", "max"):
        value = raw[side]
        if value is None:
            limits[side] = None
        else:
            limits[side] = _number(value, f"{where}, Grenze {side}")
    if limits["min"] is not None and limits["max"] is not None and \
            limits["min"] > limits["max"]:
        raise JointError(f"{where}: Die Untergrenze liegt über der Obergrenze.")
    return limits


def _endpoint(occurrences_by_id, reference, where, role):
    if not isinstance(reference, str) or not reference:
        raise JointError(f"{where}: Der {role} fehlt.")
    occurrence = occurrences_by_id.get(reference)
    if occurrence is None:
        raise JointError(f"{where}: Der {role} {reference} fehlt in der Instanzen-Map.")
    return occurrence


def _plan_joints(occurrences_by_id, joints, fixed_base_id):
    if not isinstance(occurrences_by_id, Mapping):
        raise JointError("Die Instanzen-Map für die Gelenkrekonstruktion fehlt.")
    if not isinstance(joints, (list, tuple)):
        raise JointError("Die Gelenkliste der Bewegungsdaten fehlt.")

    base_occurrence = None
    base_id = None
    if fixed_base_id is not None:
        if not isinstance(fixed_base_id, str) or not fixed_base_id:
            raise JointError("Die feste Basis hat keine gültige ID.")
        base_occurrence = occurrences_by_id.get(fixed_base_id)
        if base_occurrence is None:
            raise JointError(
                f"Die feste Basis {fixed_base_id} fehlt in der Instanzen-Map."
            )
        base_id = fixed_base_id

    plans = []
    seen = set()
    for index, entry in enumerate(joints):
        if not isinstance(entry, Mapping):
            raise JointError(f"Der Gelenkdatensatz {index} ist unvollständig.")
        joint_id = entry.get("id")
        if not isinstance(joint_id, str) or not joint_id:
            raise JointError(f"Der Gelenkdatensatz {index} hat keine gültige ID.")
        if joint_id in seen:
            raise JointError(f"Das Gelenk {joint_id} ist mehrfach zugeordnet.")
        seen.add(joint_id)
        where = f"Gelenk {joint_id}"

        kind = entry.get("kind")
        if kind not in KINDS:
            raise JointError(
                f"{where}: Die Gelenkart {kind!r} wird nicht unterstützt."
            )

        parent_reference = entry.get("parentOccurrenceId")
        child_reference = entry.get("childOccurrenceId")
        if parent_reference == child_reference and isinstance(parent_reference, str):
            raise JointError(f"{where}: Eltern- und Kindende sind identisch.")
        parent = _endpoint(occurrences_by_id, parent_reference, where, "Elternendpunkt")
        child = _endpoint(occurrences_by_id, child_reference, where, "Kindendpunkt")

        parent_frame = checked_frame(entry.get("parentFrame"), f"{where}, Elternframe")
        child_frame = checked_frame(entry.get("childFrame"), f"{where}, Kindframe")
        limits = _limits(entry, kind, where)

        parent_world = occurrence_world(parent, f"{where}, Elternende")
        child_world = occurrence_world(child, f"{where}, Kindende")
        derived = derived_child_frame(parent_world, parent_frame, child_world)
        _check_start_pose(derived, child_frame, f"{where}, Startlage")

        name = entry.get("name")
        if not isinstance(name, str) or not name:
            name = joint_id
        plans.append(_Plan(
            joint_id, name, kind, parent, child, parent_frame, child_frame,
            limits, parent_world, child_world, parent_reference, child_reference,
        ))

    return base_id, base_occurrence, plans


# ---------------------------------------------------------------------------
# Native Umsetzung
# ---------------------------------------------------------------------------

def _attempt(joint_id, description, function, *args, **kwargs):
    try:
        result = function(*args, **kwargs)
    except JointError:
        raise
    except Exception as error:
        raise JointError(
            f"Gelenk {joint_id}: {description} ist fehlgeschlagen ({error})."
        ) from error
    if result is None:
        raise JointError(f"Gelenk {joint_id}: {description} ist fehlgeschlagen.")
    return result


def _fix_base(occurrence, base_id):
    if not hasattr(occurrence, "isGrounded"):
        raise JointError(
            f"Die feste Basis {base_id} kann nicht fixiert werden: "
            "Das Vorkommen meldet keinen Fixierungszustand."
        )
    try:
        occurrence.isGrounded = True
    except Exception as error:
        raise JointError(
            f"Die feste Basis {base_id} konnte nicht fixiert werden ({error})."
        ) from error
    if getattr(occurrence, "isGrounded", None) is not True:
        raise JointError(
            f"Die feste Basis {base_id} ist nach dem Fixieren nicht fixiert."
        )


def _release_ground_to_parent(plans, result):
    """Löst die automatische Heftung an den Elternteil an allen Gelenkendpunkten."""
    seen = set()
    for plan in plans:
        for reference, occurrence in ((plan.parent_id, plan.parent), (plan.child_id, plan.child)):
            if reference in seen:
                continue
            seen.add(reference)
            if getattr(occurrence, "isGroundToParent", False) is not True:
                continue
            try:
                occurrence.isGroundToParent = False
            except Exception as error:
                raise JointError(
                    f"Die Heftung von {reference} an den Elternteil konnte nicht gelöst "
                    f"werden ({error})."
                ) from error
            if getattr(occurrence, "isGroundToParent", False) is not False:
                raise JointError(
                    f"{reference} bleibt an den Elternteil geheftet und würde das "
                    "Gelenk blockieren."
                )
            result.released_ground_to_parent.append(reference)


def _collection(owner, name, joint_id):
    collection = getattr(owner, name, None)
    if collection is None:
        raise JointError(f"Gelenk {joint_id}: Fusion stellt {name} nicht bereit.")
    return collection


def _anchor(api, root, joint_id, origin_cm, direction):
    """Legt die parametrische Achsenlinie an und liefert die Kurven-Gelenkgeometrie."""
    sketches = _collection(root, "sketches", joint_id)
    plane = getattr(root, "xYConstructionPlane", None)
    if plane is None:
        raise JointError(f"Gelenk {joint_id}: Fusion stellt die XY-Ebene nicht bereit.")
    sketch = _attempt(joint_id, "Achsenskizze anlegen", sketches.add, plane)
    try:
        sketch.name = f"Gelenkachse {joint_id}"
    except Exception as error:
        raise JointError(
            f"Gelenk {joint_id}: Die Achsenskizze konnte nicht benannt werden ({error})."
        ) from error
    start_model = _attempt(
        joint_id, "Ankerursprung erzeugen",
        api.core.Point3D.create, origin_cm[0], origin_cm[1], origin_cm[2],
    )
    end_model = _attempt(
        joint_id, "Achsenende erzeugen",
        api.core.Point3D.create,
        origin_cm[0] + direction[0], origin_cm[1] + direction[1], origin_cm[2] + direction[2],
    )
    start = _attempt(joint_id, "Ankerursprung übertragen", sketch.modelToSketchSpace, start_model)
    end = _attempt(joint_id, "Achsenende übertragen", sketch.modelToSketchSpace, end_model)
    line = _attempt(
        joint_id, "Achsenlinie anlegen",
        sketch.sketchCurves.sketchLines.addByTwoPoints, start, end,
    )
    try:
        line.isConstruction = True
        line.isFixed = True
        offset = float(line.startSketchPoint.worldGeometry.distanceTo(start_model))
    except Exception as error:
        raise JointError(
            f"Gelenk {joint_id}: Die Achsenlinie konnte nicht fixiert werden ({error})."
        ) from error
    if offset > _NATIVE_POSE_TOLERANCE_CM:
        raise JointError(
            f"Gelenk {joint_id}: Die Achsenlinie beginnt nicht am Elternframe."
        )
    geometry = _attempt(
        joint_id, "Gelenkgeometrie erzeugen",
        api.fusion.JointGeometry.createByCurve,
        line, api.fusion.JointKeyPointTypes.StartKeyPoint,
    )
    try:
        sketch.isLightBulbOn = False
    except Exception as error:
        raise JointError(
            f"Gelenk {joint_id}: Die Achsenskizze konnte nicht ausgeblendet werden ({error})."
        ) from error
    return geometry


def _create_joint(api, root, plan):
    world = multiply(plan.parent_world, frame_matrix(plan.parent_frame))
    origin_cm = (world[12] * _CM_PER_MM, world[13] * _CM_PER_MM, world[14] * _CM_PER_MM)
    direction = _unit(
        (world[8], world[9], world[10]), f"Gelenk {plan.id}, Elternframe-Z"
    )

    geometry = None
    if plan.kind != "fixed":
        geometry = _anchor(api, root, plan.id, origin_cm, direction)

    collection = _collection(root, "asBuiltJoints", plan.id)
    joint_input = _attempt(
        plan.id, "As-Built-Gelenk vorbereiten",
        collection.createInput, plan.parent, plan.child, geometry,
    )
    try:
        if plan.kind == "fixed":
            prepared = joint_input.setAsRigidJointMotion()
        elif plan.kind == "revolute":
            prepared = joint_input.setAsRevoluteJointMotion(
                api.fusion.JointDirections.ZAxisJointDirection,
            )
        else:
            prepared = joint_input.setAsSliderJointMotion(
                api.fusion.JointDirections.ZAxisJointDirection,
            )
    except Exception as error:
        raise JointError(
            f"Gelenk {plan.id}: Die Gelenkart {plan.kind} konnte nicht gesetzt werden "
            f"({error})."
        ) from error
    if prepared is False:
        raise JointError(
            f"Gelenk {plan.id}: Die Gelenkart {plan.kind} wurde nicht angenommen."
        )

    joint = _attempt(
        plan.id, "As-Built-Gelenk anlegen", collection.add, joint_input,
    )
    try:
        joint.name = plan.name
    except Exception as error:
        raise JointError(
            f"Gelenk {plan.id}: Der native Name konnte nicht gesetzt werden ({error})."
        ) from error
    if getattr(joint, "isValid", True) is False:
        raise JointError(f"Gelenk {plan.id}: Fusion meldet das Gelenk als ungültig.")
    _check_native_pose(joint, plan, origin_cm, direction)
    return joint


def _check_native_pose(joint, plan, origin_cm, direction):
    if plan.kind == "fixed":
        return
    matrix = getattr(joint, "transform", None)
    if matrix is None:
        raise JointError(
            f"Gelenk {plan.id}: Fusion liefert keine native Gelenklage zur Prüfung."
        )
    try:
        origin = tuple(float(matrix.getCell(row, 3)) for row in range(3))
    except Exception as error:
        raise JointError(
            f"Gelenk {plan.id}: Die native Gelenklage ist nicht lesbar ({error})."
        ) from error
    if max(abs(origin[index] - origin_cm[index]) for index in range(3)) > \
            _NATIVE_POSE_TOLERANCE_CM:
        raise JointError(
            f"Gelenk {plan.id}: Der native Gelenkanker liegt nicht auf dem Elternframe."
        )

    motion = getattr(joint, "jointMotion", None)
    attribute = "rotationAxisVector" if plan.kind == "revolute" else "slideDirectionVector"
    axis_vector = getattr(motion, attribute, None) if motion is not None else None
    if axis_vector is None:
        raise JointError(
            f"Gelenk {plan.id}: Fusion liefert keine native Achse zur "
            "Vorzeichenprüfung."
        )
    try:
        native_axis = _unit(
            (float(axis_vector.x), float(axis_vector.y), float(axis_vector.z)),
            f"Gelenk {plan.id}, native Achse",
        )
    except JointError:
        raise
    except Exception as error:
        raise JointError(
            f"Gelenk {plan.id}: Die native Achse ist nicht lesbar ({error})."
        ) from error
    dot = sum(native_axis[index] * direction[index] for index in range(3))
    if dot < 1.0 - _NATIVE_AXIS_TOLERANCE:
        raise JointError(
            f"Gelenk {plan.id}: Die native Achse ist nicht positiv zum Frame "
            f"ausgerichtet (Skalarprodukt {dot:.6f})."
        )


def _limit_container(joint, plan):
    motion = getattr(joint, "jointMotion", None)
    if motion is None:
        raise JointError(f"Gelenk {plan.id}: Die native Gelenkbewegung fehlt.")
    attribute = "rotationLimits" if plan.kind == "revolute" else "slideLimits"
    container = getattr(motion, attribute, None)
    if container is None:
        raise JointError(f"Gelenk {plan.id}: Fusion stellt {attribute} nicht bereit.")
    return container


def _disable_limit(container, side, joint_id):
    try:
        setattr(container, _ENABLED[side], False)
    except Exception as error:
        raise JointError(
            f"Gelenk {joint_id}: Die nicht darstellbare Grenze {side} konnte nicht "
            f"deaktiviert werden ({error})."
        ) from error
    if getattr(container, _ENABLED[side], False):
        raise JointError(
            f"Gelenk {joint_id}: Die nicht darstellbare Grenze {side} bleibt aktiv."
        )


def _apply_limits(joint, plan, result):
    if plan.kind == "fixed":
        result.limits[plan.id] = {
            "kind": plan.kind, "min": None, "max": None, "enforced": {},
        }
        return

    container = _limit_container(joint, plan)
    factor = 1.0 if plan.kind == "revolute" else _CM_PER_MM
    requested = {}
    for side in ("min", "max"):
        value = plan.limits[side]
        requested[side] = value
        if value is None:
            _disable_limit(container, side, plan.id)
            continue
        try:
            setattr(container, _VALUE[side], value * factor)
            setattr(container, _ENABLED[side], True)
        except Exception as error:
            raise JointError(
                f"Gelenk {plan.id}: Die Grenze {side} konnte nicht gesetzt werden "
                f"({error})."
            ) from error

    enforced = {}
    for side in ("min", "max"):
        if requested[side] is None:
            enforced[side] = False
            continue
        try:
            enabled = bool(getattr(container, _ENABLED[side]))
            observed_native = float(getattr(container, _VALUE[side]))
        except Exception:
            enabled = False
            observed_native = None
        expected_native = requested[side] * factor
        matches = (
            enabled
            and observed_native is not None
            and abs(observed_native - expected_native) <= _LIMIT_TOLERANCE
        )
        if matches:
            enforced[side] = True
            continue

        _disable_limit(container, side, plan.id)
        observed = None if observed_native is None else observed_native / factor
        result.unenforced_limits.append({
            "jointId": plan.id,
            "kind": plan.kind,
            "bound": side,
            "requested": requested[side],
            "observed": observed,
            "enforced": False,
            "reason": "native_clamped" if enabled else "native_disabled",
        })
        enforced[side] = False

    result.limits[plan.id] = {
        "kind": plan.kind,
        "min": requested["min"],
        "max": requested["max"],
        "enforced": enforced,
    }


# ---------------------------------------------------------------------------
# Öffentlicher Einstieg
# ---------------------------------------------------------------------------

def build_joints(root, occurrences_by_id, joints, fixed_base_id=None):
    """Rekonstruiert native Gelenke auf der FU05-Instanzen-Map.

    ``root`` ist der Wurzelbaustein im aktuellen Design, ``occurrences_by_id``
    die Map von Formnaro-ID auf Root-Context-Occurrence, ``joints`` die
    validierte Gelenkliste aus dem Node-Plan. Ein vorhandenes ``fixed_base_id``
    wird genau einmal vor dem ersten Gelenk fixiert. Rückgabe ist ein
    ``JointResult`` von Gelenk-ID auf natives As-Built-Gelenk.
    """
    if root is None:
        raise JointError("Der Wurzelbaustein für die Gelenkrekonstruktion fehlt.")

    base_id, base_occurrence, plans = _plan_joints(
        occurrences_by_id, joints, fixed_base_id,
    )
    result = JointResult(base_id)
    if base_occurrence is not None:
        _fix_base(base_occurrence, base_id)
    _release_ground_to_parent(plans, result)

    api = None
    for plan in plans:
        if api is None:
            api = native_api()
        joint = _create_joint(api, root, plan)
        result[plan.id] = joint
        _apply_limits(joint, plan, result)
    return result
