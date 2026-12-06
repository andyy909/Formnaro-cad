"""Native Schraubkopplung für den Fusion-Import eines geprüften Formnaro-Pakets.

Dieses Modul ergänzt die native Gelenkrekonstruktion aus ``fusion_joints`` um
die Schraubkopplung. Es erzeugt ausschließlich MotionLinks. Die Gelenke selbst
und ihre Grenzen gehören weiterhin zu ``fusion_joints``; FU10 liest sie nur.

Einheiten
---------
Der validierte Plan liefert ``leadMmPerTurn`` in Millimetern pro Umdrehung.
Die Kopplungswerte werden mit ausdrücklichen Einheiten übergeben
(``ValueInput.createByString("360 deg")`` und ``"3 mm"``): Fusion 2707 hat
einheitenlose ``createByReal``-Werte nicht als 2π rad übernommen. Intern liest
Fusion sie als 2π rad zu 0,3 cm zurück. Die Rückgabe bleibt ein natives MotionLink-Objekt; sein
``valueOne`` ist ein Winkelparameter in rad, ``valueTwo`` ein Längenparameter
in cm.

Vorzeichen
----------
Laut Vertrag gilt ``deltaMm = direction × leadMmPerTurn × deltaRad / 2π``;
positiver Hub liegt auf +Z des Schubgelenkframes. Fusion bildet dieselbe
Richtung mit ``isReversed = (direction < 0)`` ab. Der FU02-Befund bestätigte
diese Abbildung an einer nativen Kopplung: +360° ergaben bei ``direction=-1``
genau −3 mm und der Rückweg +3 mm, die feste Basis blieb stehen.

Grenzen
-------
FU10 setzt keine Gelenkgrenzen. Ein MotionLink besitzt keine eigenen Grenzen,
und die Grenzen der beiden Gelenke werden von ``fusion_joints`` geschrieben.
Fusion normalisiert Drehgrenzen auf eine Umdrehung: Der FU02-Befund las eine
Sollgrenze von −2520° als 0°, −450° als −90° und −720° als −360°. Eine über
mehrere Umdrehungen laufende Sollgrenze ist deshalb nur dann wirksam, wenn die
betroffene Drehgelenkseite offen bleibt und der gekoppelte Schubweg über seine
Grenze den Anschlag bildet. Für den FU01-Schraubstock (Steigung 3 mm,
``direction=-1``) bilden die Schubgrenzen −3 mm bis +21 mm genau +360° bis
−2520° ab. ``coupled_limit_report`` liest die nativen Grenzen und weist aus,
welche Seite tatsächlich begrenzt und ob das Drehgelenk eine Mehrfachdrehung
absichtlich oder durch Normalisierung abschneidet. Der native Nachweis dieser
wirksamen Grenzen bleibt FU14; dieses Modul behauptet ihn nicht.
"""

import math

MM_PER_CM = 10.0
TURN_RAD = math.tau
_TOLERANCE = 1e-9

# Fusion-API für Tests und nachgebildete Hosts. Im echten Fusion-Skript bleibt
# der Wert None und die API wird beim ersten Aufruf importiert.
_API = None


class ScrewDriveError(RuntimeError):
    """Fehler der nativen Schraubkopplung mit betroffener Antriebs-ID."""


def set_fusion_api(core, fusion):
    """Hinterlegt die Fusion-API für nachgebildete Hosts und Tests."""
    global _API
    _API = (core, fusion)


def reset_fusion_api():
    """Entfernt eine hinterlegte Fusion-API wieder."""
    global _API
    _API = None


def _api():
    global _API
    if _API is None:
        import adsk.core as core
        import adsk.fusion as fusion
        _API = (core, fusion)
    return _API


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) \
        and math.isfinite(value)


def _is_id(value):
    return isinstance(value, str) and bool(value.strip())


def _close(first, second, tolerance=_TOLERANCE):
    return math.isclose(first, second, rel_tol=tolerance, abs_tol=tolerance)


def _drive_factors(drive):
    """Prüft Steigung und Richtung eines Antriebs und liefert beide Zahlen."""
    lead = drive.get("leadMmPerTurn") if isinstance(drive, dict) else None
    if not _is_number(lead) or lead <= 0:
        raise ScrewDriveError(
            "Der Schraubantrieb hat keine endliche, positive Steigung in mm pro Umdrehung."
        )
    direction = drive.get("direction")
    if not _is_number(direction) or direction not in (-1.0, 1.0):
        raise ScrewDriveError("Die Richtung des Schraubantriebs muss +1 oder -1 sein.")
    return float(lead), int(direction)


def travel_for_rotation(drive, angle_rad):
    """Rechnet einen Drehwinkel in rad in den gekoppelten Hub in mm um."""
    if not _is_number(angle_rad):
        raise ScrewDriveError("Der Drehwinkel der Schraubkopplung ist keine endliche Zahl.")
    lead, direction = _drive_factors(drive)
    return direction * lead * angle_rad / TURN_RAD


def rotation_for_travel(drive, travel_mm):
    """Rechnet einen gekoppelten Hub in mm in den Drehwinkel in rad um."""
    if not _is_number(travel_mm):
        raise ScrewDriveError("Der Hub der Schraubkopplung ist keine endliche Zahl.")
    lead, direction = _drive_factors(drive)
    return TURN_RAD * travel_mm / (direction * lead)


def _checked_drive(drive, index, drive_ids, used_rotary, used_linear):
    where = f"Schraubantrieb {index + 1}"
    if not isinstance(drive, dict):
        raise ScrewDriveError(f"{where} ist unvollständig.")
    drive_id = drive.get("id")
    if not _is_id(drive_id):
        raise ScrewDriveError(f"{where} hat keine gültige Antriebs-ID.")
    if drive_id in drive_ids:
        raise ScrewDriveError(f"Der Schraubantrieb {drive_id} ist mehrfach vorhanden.")
    drive_ids.add(drive_id)

    rotary_id = drive.get("rotaryJointId")
    linear_id = drive.get("linearJointId")
    if not _is_id(rotary_id):
        raise ScrewDriveError(f"Der Schraubantrieb {drive_id} nennt kein Drehgelenk.")
    if not _is_id(linear_id):
        raise ScrewDriveError(f"Der Schraubantrieb {drive_id} nennt kein Schubgelenk.")
    if rotary_id == linear_id:
        raise ScrewDriveError(
            f"Der Schraubantrieb {drive_id} verweist für Drehung und Hub auf dasselbe Gelenk."
        )
    if rotary_id in used_rotary:
        raise ScrewDriveError(f"Das Drehgelenk {rotary_id} ist mehreren Antrieben zugeordnet.")
    if linear_id in used_linear:
        raise ScrewDriveError(f"Das Schubgelenk {linear_id} ist mehreren Antrieben zugeordnet.")
    used_rotary.add(rotary_id)
    used_linear.add(linear_id)

    try:
        lead, direction = _drive_factors(drive)
    except ScrewDriveError as error:
        raise ScrewDriveError(f"Der Schraubantrieb {drive_id}: {error}") from error
    return {
        "id": drive_id,
        "rotaryJointId": rotary_id,
        "linearJointId": linear_id,
        "leadMmPerTurn": lead,
        "direction": direction,
    }


def _checked_drives(screw_drives):
    if not isinstance(screw_drives, (list, tuple)):
        raise ScrewDriveError("Die Schraubantriebsliste des Pakets fehlt.")
    drive_ids = set()
    used_rotary = set()
    used_linear = set()
    return [
        _checked_drive(drive, index, drive_ids, used_rotary, used_linear)
        for index, drive in enumerate(screw_drives)
    ]


def _native_joint(joints_by_id, joint_id, drive_id, role):
    if not isinstance(joints_by_id, dict) or joint_id not in joints_by_id:
        raise ScrewDriveError(
            f"Der Schraubantrieb {drive_id} verweist auf das fehlende {role} {joint_id}."
        )
    joint = joints_by_id[joint_id]
    if joint is None or not hasattr(joint, "jointMotion"):
        raise ScrewDriveError(
            f"Das {role} {joint_id} des Schraubantriebs {drive_id} ist kein natives Gelenk."
        )
    return joint


def _native_motion(joint, fusion, drive_id, joint_id, role, motion_name):
    motion = getattr(joint, "jointMotion", None)
    motion_class = getattr(fusion, motion_name, None)
    cast = getattr(motion_class, "cast", None) if motion_class is not None else None
    if motion is None or cast is None or cast(motion) is None:
        raise ScrewDriveError(
            f"Das {role} {joint_id} des Schraubantriebs {drive_id} hat keine native "
            f"{'Drehbewegung' if role == 'Drehgelenk' else 'Schubbewegung'}."
        )
    return motion


def _resolved_pairs(joints_by_id, drives):
    """Löst alle Gelenke vor dem ersten Schreibzugriff auf die Fusion-API auf."""
    core, fusion = _api()
    pairs = []
    for drive in drives:
        rotary = _native_joint(
            joints_by_id, drive["rotaryJointId"], drive["id"], "Drehgelenk",
        )
        linear = _native_joint(
            joints_by_id, drive["linearJointId"], drive["id"], "Schubgelenk",
        )
        rotary_motion = _native_motion(
            rotary, fusion, drive["id"], drive["rotaryJointId"],
            "Drehgelenk", "RevoluteJointMotion",
        )
        linear_motion = _native_motion(
            linear, fusion, drive["id"], drive["linearJointId"],
            "Schubgelenk", "SliderJointMotion",
        )
        pairs.append((drive, rotary, rotary_motion, linear, linear_motion))
    return core, fusion, pairs


def _parameter_value(parameter):
    value = getattr(parameter, "value", parameter)
    if not _is_number(value):
        raise ScrewDriveError("Fusion hat für die Schraubkopplung keinen Zahlenwert geliefert.")
    return float(value)


def _verify_link(link, drive, fusion):
    """Prüft die native Rücklesung und entfernt eine falsche Kopplung wieder."""
    problems = []
    motion_types = getattr(fusion, "JointMotionTypes", None)
    if getattr(link, "motionOne", None) != getattr(
            motion_types, "RevoluteJointRotateMotionType", None):
        problems.append("Drehbewegung wurde nicht übernommen")
    if getattr(link, "motionTwo", None) != getattr(
            motion_types, "SliderJointSlideMotionType", None):
        problems.append("Schubbewegung wurde nicht übernommen")
    try:
        if not _close(_parameter_value(link.valueOne), TURN_RAD):
            problems.append("Bezugswinkel ist nicht 2π rad")
        if not _close(
                _parameter_value(link.valueTwo),
                drive["leadMmPerTurn"] / MM_PER_CM):
            problems.append("Bezugsweg entspricht nicht der Steigung in cm")
    except ScrewDriveError as error:
        problems.append(str(error))
    if bool(getattr(link, "isReversed", None)) != (drive["direction"] < 0):
        problems.append("Vorzeichen wurde nicht übernommen")
    if getattr(link, "isValid", True) is False:
        problems.append("Kopplung ist ungültig")
    health = getattr(link, "healthState", 0)
    try:
        if int(health) != 0:
            problems.append(f"Gesundheitszustand {int(health)}")
    except (TypeError, ValueError):
        problems.append("Gesundheitszustand ist unbekannt")
    message = getattr(link, "errorOrWarningMessage", "") or ""
    if message:
        problems.append(str(message))

    if not problems:
        return
    try:
        link.deleteMe()
    except Exception:
        pass
    raise ScrewDriveError(
        f"Fusion hat die Schraubkopplung {drive['id']} nicht wie gefordert "
        f"übernommen: {', '.join(problems)}."
    )


def _create_link(root, drive, rotary, linear, core, fusion):
    collection = getattr(root, "motionLinks", None)
    if collection is None:
        raise ScrewDriveError(
            f"Das Wurzelbauteil bietet für den Schraubantrieb {drive['id']} "
            "keine nativen MotionLinks."
        )
    try:
        link_input = collection.createInput(rotary, linear)
    except Exception as error:
        raise ScrewDriveError(
            f"Fusion konnte die Schraubkopplung {drive['id']} nicht vorbereiten: {error}"
        ) from error
    if link_input is None:
        raise ScrewDriveError(
            f"Fusion konnte die Schraubkopplung {drive['id']} nicht vorbereiten."
        )

    motion_types = getattr(fusion, "JointMotionTypes", None)
    try:
        link_input.motionOne = motion_types.RevoluteJointRotateMotionType
        link_input.motionTwo = motion_types.SliderJointSlideMotionType
        link_input.valueOne = core.ValueInput.createByString("360 deg")
        link_input.valueTwo = core.ValueInput.createByString(
            f"{drive['leadMmPerTurn']:.12g} mm"
        )
        link_input.isReversed = drive["direction"] < 0
    except (AttributeError, TypeError) as error:
        raise ScrewDriveError(
            f"Fusion konnte die Schraubkopplung {drive['id']} nicht einstellen: {error}"
        ) from error

    try:
        link = collection.add(link_input)
    except Exception as error:
        raise ScrewDriveError(
            f"Fusion hat die native Schraubkopplung {drive['id']} abgelehnt: {error}"
        ) from error
    if link is None:
        raise ScrewDriveError(
            f"Fusion hat die native Schraubkopplung {drive['id']} abgelehnt."
        )
    _verify_link(link, drive, fusion)
    return link


def build_screw_links(root, joints_by_id, screw_drives):
    """Erzeugt je validiertem Antrieb eine native Schraubkopplung.

    ``root`` ist das Wurzel-Component-Objekt, ``joints_by_id`` die Map der
    nativen Gelenke aus ``build_joints`` und ``screw_drives`` die validierte
    Antriebsliste des v2-Plans. Rückgabe ist eine Map von Antriebs-ID auf das
    native MotionLink-Objekt; eine leere Liste ergibt eine leere Map.

    Alle Antriebe und Gelenke werden vor dem ersten Schreibzugriff geprüft.
    Fehlende Gelenke, falsche Gelenkarten oder eine von Fusion abgelehnte
    Kopplung lösen eine Ausnahme mit der betroffenen ID aus.
    """
    drives = _checked_drives(screw_drives)
    if not drives:
        return {}
    core, fusion, pairs = _resolved_pairs(joints_by_id, drives)
    links = {}
    for drive, rotary, _rotary_motion, linear, _linear_motion in pairs:
        links[drive["id"]] = _create_link(root, drive, rotary, linear, core, fusion)
    return links


def _read_limits(motion, kind):
    """Liest native Gelenkgrenzen; offene Seiten werden zu None."""
    limits = getattr(motion, "rotationLimits" if kind == "rotary" else "slideLimits", None)
    if limits is None:
        raise ScrewDriveError("Ein Antriebsgelenk hat keine nativen Grenzen.")
    scale = 1.0 if kind == "rotary" else MM_PER_CM
    minimum = None
    maximum = None
    if getattr(limits, "isMinimumValueEnabled", False):
        value = getattr(limits, "minimumValue", None)
        if not _is_number(value):
            raise ScrewDriveError("Die native Untergrenze eines Antriebsgelenks fehlt.")
        minimum = float(value) * scale
    if getattr(limits, "isMaximumValueEnabled", False):
        value = getattr(limits, "maximumValue", None)
        if not _is_number(value):
            raise ScrewDriveError("Die native Obergrenze eines Antriebsgelenks fehlt.")
        maximum = float(value) * scale
    return {"min": minimum, "max": maximum}


def _binding(first, second, lower):
    """Nennt die wirksame Seite; bei Gleichstand beide."""
    if first is None:
        return "slide" if second is not None else None
    if second is None:
        return "rotary"
    if _close(first, second):
        return "both"
    if lower:
        return "rotary" if first > second else "slide"
    return "rotary" if first < second else "slide"


def _span_turns(low, high):
    if low is None or high is None:
        return None
    return (high - low) / TURN_RAD


def coupled_limit_report(joints_by_id, screw_drives):
    """Liest je Antrieb die tatsächlich wirksame Drehspanne der Kopplung.

    Die native Drehgrenze und die über den Schubweg abgebildete Grenze werden
    geschnitten. ``binding`` nennt die Seite, die den Anschlag bildet.
    ``blocksMultiTurn`` ist wahr, wenn der gekoppelte Schubweg eine
    Mehrfachdrehung zuließe, das native Drehgelenk sie aber abschneidet. Das
    ist der FU02-Fall: Fusion normalisiert die Sollgrenze, ohne dass FU10 sie
    nativ setzen kann. Der Bericht ist rein lesend und ersetzt keinen
    nativen Nachweis.
    """
    drives = _checked_drives(screw_drives)
    if not drives:
        return {}
    _core, _fusion, pairs = _resolved_pairs(joints_by_id, drives)
    report = {}
    for drive, _rotary, rotary_motion, _linear, linear_motion in pairs:
        rotary_limits = _read_limits(rotary_motion, "rotary")
        linear_limits = _read_limits(linear_motion, "linear")

        implied_low = None if linear_limits["min"] is None else \
            rotation_for_travel(drive, linear_limits["min"])
        implied_high = None if linear_limits["max"] is None else \
            rotation_for_travel(drive, linear_limits["max"])
        if implied_low is not None and implied_high is not None \
                and implied_low > implied_high:
            implied_low, implied_high = implied_high, implied_low

        lows = [value for value in (rotary_limits["min"], implied_low) if value is not None]
        highs = [value for value in (rotary_limits["max"], implied_high) if value is not None]
        effective_low = max(lows) if lows else None
        effective_high = min(highs) if highs else None

        effective_turns = _span_turns(effective_low, effective_high)
        potential_turns = _span_turns(implied_low, implied_high)
        blocks_multi_turn = (
            (potential_turns is None or potential_turns > 1.0 + _TOLERANCE)
            and (effective_turns is None or effective_turns <= 1.0 + _TOLERANCE)
        )
        report[drive["id"]] = {
            "rotaryLimitsRad": rotary_limits,
            "linearLimitsMm": linear_limits,
            "slideImpliedRotaryRad": {"min": implied_low, "max": implied_high},
            "effectiveRotaryRad": {"min": effective_low, "max": effective_high},
            "effectiveTurns": effective_turns,
            "binding": {
                "min": _binding(rotary_limits["min"], implied_low, True),
                "max": _binding(rotary_limits["max"], implied_high, False),
            },
            "blocksMultiTurn": blocks_multi_turn,
        }
    return report
