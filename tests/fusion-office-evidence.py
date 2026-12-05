#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Formnaro Fusion acceptance evidence checker (FU00).

Validates the UTF-8 JSON evidence of the Formnaro/Fusion acceptance waves,
checks the office binding before a card starts, runs the isolated build and
live modes, and performs the automatic final acceptance check.

Only the Python standard library is used.  All numbers in evidence documents
must be finite.  A missing file, a wrong type, an unknown card id, a mismatched
binding or any limit violation exits non-zero with a concrete message.
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlparse

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

IMPORT_BASE = Path("C:/dev/formnaro/work/.zip-importe")
BINDINGS_DIR = IMPORT_BASE / "bindungen"

TOL_MM = 0.05
TOL_DEG = 0.1
TOL_RAD = math.radians(TOL_DEG)
LEAD_MM_PER_TURN = 3.0

WAVE_0B = "0b \u00b7 Zugang zum echten Fusion best\u00e4tigen"

FU00B_FLAGS = (
    "registered",
    "canRun",
    "probeDocumentClosed",
    "originalRegistrationPreserved",
    "temporaryRegistrationOk",
    "selectiveCleanupOk",
    "localF3dReopenOk",
)

SHA_RE = re.compile(r"^[0-9a-fA-F]{64}$")
COMMIT_RE = re.compile(r"^[0-9a-fA-F]{40}$")
PLAN_REF_RE = re.compile(r"referenceModelSha256[^\n]*?([0-9a-fA-F]{64})")
FU01_LINE_RE = re.compile(r"FU01\s+SHA-?256\s*[:=]?\s*([0-9a-fA-F]{64})", re.IGNORECASE)
BUILD_LINE_RE = re.compile(r"BUILD COMMIT ([0-9a-fA-F]{40})")

MODEL_NAMES = ("kleinmodell", "schraubstock")
JOINT_KINDS = ("fixed", "revolute", "prismatic")


class EvidenceError(Exception):
    """Raised for a concrete evidence or binding violation."""


_SELFTEST_NEGATIVES = 0


def _fail(where: str, message: str) -> None:
    raise EvidenceError(f"{where}: {message}")


# ---------------------------------------------------------------------------
# Primitive validators
# ---------------------------------------------------------------------------


def _obj(value, where: str) -> dict:
    if not isinstance(value, dict):
        _fail(where, f"Objekt erwartet, erhalten {type(value).__name__}")
    return value


def _arr(value, where: str) -> list:
    if not isinstance(value, list):
        _fail(where, f"Liste erwartet, erhalten {type(value).__name__}")
    return value


def _num(value, where: str, *, minimum=None, maximum=None) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(where, f"endliche Zahl erwartet, erhalten {type(value).__name__}")
    number = float(value)
    if not math.isfinite(number):
        _fail(where, "Zahl muss endlich sein")
    if minimum is not None and number < minimum:
        _fail(where, f"Wert {number!r} ist kleiner als {minimum!r}")
    if maximum is not None and number > maximum:
        _fail(where, f"Wert {number!r} ist groesser als {maximum!r}")
    return number


def _int(value, where: str, *, minimum=None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(where, f"Ganzzahl erwartet, erhalten {type(value).__name__}")
    if minimum is not None and value < minimum:
        _fail(where, f"Wert {value!r} ist kleiner als {minimum!r}")
    return value


def _str(value, where: str) -> str:
    if not isinstance(value, str):
        _fail(where, f"Zeichenkette erwartet, erhalten {type(value).__name__}")
    return value


def _nonempty_str(value, where: str) -> str:
    text = _str(value, where)
    if not text.strip():
        _fail(where, "darf nicht leer sein")
    return text


def _bool(value, where: str, expected=None) -> bool:
    if not isinstance(value, bool):
        _fail(where, f"Boolean erwartet, erhalten {type(value).__name__}")
    if expected is not None and value is not expected:
        _fail(where, f"muss {str(expected).lower()} sein")
    return value


def _sha(value, where: str) -> str:
    text = _nonempty_str(value, where)
    if not SHA_RE.match(text):
        _fail(where, "SHA-256 mit 64 Hexstellen erwartet")
    return text.lower()


def _commit(value, where: str) -> str:
    text = _nonempty_str(value, where)
    if not COMMIT_RE.match(text):
        _fail(where, "40-stelliger Commit erwartet")
    return text.lower()


def _vec(value, where: str, length: int = 3) -> list:
    items = _arr(value, where)
    if len(items) != length:
        _fail(where, f"{length} Zahlen erwartet, erhalten {len(items)}")
    return [_num(item, f"{where}[{index}]") for index, item in enumerate(items)]


def _unique_strings(value, where: str) -> list:
    items = _arr(value, where)
    result = []
    seen = set()
    for index, item in enumerate(items):
        text = _nonempty_str(item, f"{where}[{index}]")
        if text in seen:
            _fail(where, f"doppelte Referenz {text!r}")
        seen.add(text)
        result.append(text)
    return result


def _iso_datetime(value, where: str) -> str:
    text = _nonempty_str(value, where)
    normalised = text.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalised)
    except ValueError:
        _fail(where, "ISO-8601-Zeitpunkt mit Zeitzone erwartet")
    if parsed.tzinfo is None:
        _fail(where, "Zeitzone fehlt")
    return text


def _ensure_finite(value, where: str) -> None:
    if isinstance(value, bool):
        return
    if isinstance(value, float) and not math.isfinite(value):
        _fail(where, "Zahl muss endlich sein")
    if isinstance(value, dict):
        for key, child in value.items():
            _ensure_finite(child, f"{where}.{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            _ensure_finite(child, f"{where}[{index}]")


def _abs_path(value, where: str) -> Path:
    text = _nonempty_str(value, where)
    path = Path(text)
    if not path.is_absolute():
        _fail(where, f"absoluter Pfad erwartet: {text!r}")
    return path


# ---------------------------------------------------------------------------
# Files and JSON
# ---------------------------------------------------------------------------


def _read_bytes(path: Path, where: str) -> bytes:
    path = Path(path)
    if not path.exists():
        _fail(where, f"Datei fehlt: {path}")
    if not path.is_file():
        _fail(where, f"keine regulaere Datei: {path}")
    try:
        return path.read_bytes()
    except OSError as error:
        _fail(where, f"Datei nicht lesbar: {error}")


def _load_json(path: Path, where: str):
    raw = _read_bytes(path, where)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        _fail(where, f"kein gueltiges UTF-8: {error}")
    if text.startswith("\ufeff"):
        text = text[1:]
    try:
        return json.loads(text)
    except json.JSONDecodeError as error:
        _fail(where, f"ungueltiges JSON: {error}")


def _write_json(path: Path, document) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(document, ensure_ascii=False, indent=2, sort_keys=False)
    path.write_text(text + "\n", encoding="utf-8")


def _sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _sha256_file(path: Path, where: str) -> str:
    return _sha256_bytes(_read_bytes(path, where))


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------


def _norm(vector) -> float:
    return math.sqrt(sum(component * component for component in vector))


def _dot(left, right) -> float:
    return sum(a * b for a, b in zip(left, right))


def _cross(left, right) -> list:
    return [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]


def _distance(left, right) -> float:
    return _norm([a - b for a, b in zip(left, right)])


def _close(left: float, right: float, tolerance: float) -> bool:
    return abs(left - right) <= tolerance


def _check_unit_vector(vector, where: str) -> list:
    if not _close(_norm(vector), 1.0, 1e-6):
        _fail(where, "Vektor muss Einheitslaenge haben")
    return vector


def _check_rigid_matrix(value, where: str) -> None:
    rows = _arr(value, where)
    if len(rows) != 4:
        _fail(where, "4x4-Matrix erwartet")
    matrix = []
    for row_index, row in enumerate(rows):
        entries = _arr(row, f"{where}[{row_index}]")
        if len(entries) != 4:
            _fail(where, "4x4-Matrix erwartet")
        matrix.append([_num(entry, f"{where}[{row_index}][{column}]") for column, entry in enumerate(entries)])
    for column, expected in enumerate((0.0, 0.0, 0.0, 1.0)):
        if not _close(matrix[3][column], expected, 1e-9):
            _fail(where, "letzte Zeile muss [0,0,0,1] sein")
    columns = [[matrix[0][index], matrix[1][index], matrix[2][index]] for index in range(3)]
    for index, column in enumerate(columns):
        if not _close(_norm(column), 1.0, 1e-6):
            _fail(where, f"Rotationsspalte {index} ist kein Einheitsvektor")
    for first in range(3):
        for second in range(first + 1, 3):
            if not _close(_dot(columns[first], columns[second]), 0.0, 1e-6):
                _fail(where, "Rotationsspalten sind nicht orthogonal")
    determinant = _dot(columns[0], _cross(columns[1], columns[2]))
    if not _close(determinant, 1.0, 1e-6):
        _fail(where, "Rotationsmatrix muss Determinante +1 haben (starr)")


def _check_frame(value, where: str) -> dict:
    frame = _obj(value, where)
    origin = _vec(frame.get("origin"), f"{where}.origin")
    x_axis = _check_unit_vector(_vec(frame.get("xAxis"), f"{where}.xAxis"), f"{where}.xAxis")
    y_axis = _check_unit_vector(_vec(frame.get("yAxis"), f"{where}.yAxis"), f"{where}.yAxis")
    if not _close(_dot(x_axis, y_axis), 0.0, 1e-6):
        _fail(where, "xAxis und yAxis sind nicht orthogonal")
    return {"origin": origin, "xAxis": x_axis, "yAxis": y_axis, "zAxis": _cross(x_axis, y_axis)}


def _check_limits(value, where: str):
    limits = _obj(value, where)
    extra = set(limits) - {"min", "max"}
    if extra:
        _fail(where, f"unbekannte Felder: {sorted(extra)}")
    if "min" not in limits or "max" not in limits:
        _fail(where, "min und max muessen vorhanden sein")
    low = None if limits["min"] is None else _num(limits["min"], f"{where}.min")
    high = None if limits["max"] is None else _num(limits["max"], f"{where}.max")
    if low is not None and high is not None and low > high:
        _fail(where, "min darf nicht groesser als max sein")
    return low, high


# ---------------------------------------------------------------------------
# FU00B
# ---------------------------------------------------------------------------


def validate_fu00b(document, where: str = "FU00B.fusion-zugang.json") -> dict:
    data = _obj(document, where)
    _ensure_finite(data, where)
    _nonempty_str(data.get("fusionVersion"), f"{where}.fusionVersion")
    script_path = _abs_path(data.get("scriptPath"), f"{where}.scriptPath")
    if script_path.suffix.lower() != ".py":
        _fail(f"{where}.scriptPath", "Skript muss eine .py-Datei sein")
    if not script_path.is_file():
        _fail(f"{where}.scriptPath", f"Skriptdatei fehlt: {script_path}")
    for key in FU00B_FLAGS:
        _bool(data.get(key), f"{where}.{key}", True)
    return data


# ---------------------------------------------------------------------------
# FU01 target source
# ---------------------------------------------------------------------------


def _validate_model_block(model, name: str, where: str) -> dict:
    block = _obj(model, where)
    bodies = _obj(block.get("bodiesByOccurrence"), f"{where}.bodiesByOccurrence")
    if not bodies:
        _fail(f"{where}.bodiesByOccurrence", "mindestens eine Vorkommnis erwartet")
    for key, count in bodies.items():
        _nonempty_str(key, f"{where}.bodiesByOccurrence (Schluessel)")
        _int(count, f"{where}.bodiesByOccurrence.{key}", minimum=0)

    position = _obj(block.get("positionMeasurementsMm"), f"{where}.positionMeasurementsMm")
    dimension = _obj(block.get("dimensionMeasurementsMm"), f"{where}.dimensionMeasurementsMm")
    rotation = _obj(block.get("rotationMeasurementsDeg"), f"{where}.rotationMeasurementsDeg")

    for key, value in position.items():
        _nonempty_str(key, f"{where}.positionMeasurementsMm (Schluessel)")
        _vec(value, f"{where}.positionMeasurementsMm.{key}")
    for key, value in dimension.items():
        _nonempty_str(key, f"{where}.dimensionMeasurementsMm (Schluessel)")
        _num(value, f"{where}.dimensionMeasurementsMm.{key}")
    for key, value in rotation.items():
        _nonempty_str(key, f"{where}.rotationMeasurementsDeg (Schluessel)")
        _num(value, f"{where}.rotationMeasurementsDeg.{key}")

    if len(position) < 3:
        _fail(f"{where}.positionMeasurementsMm", "mindestens drei Referenzlagen erwartet")
    if len(dimension) < 3:
        _fail(f"{where}.dimensionMeasurementsMm", "mindestens drei Massmessstellen erwartet")
    if set(position) != set(rotation):
        _fail(
            f"{where}.rotationMeasurementsDeg",
            "Referenzlagen muessen exakt denselben Schluesselsatz wie positionMeasurementsMm haben",
        )
    _nonempty_str(block.get("measurementAxis"), f"{where}.measurementAxis")

    if name == "schraubstock":
        has_thread = any(
            "gewinde" in key.lower() or "thread" in key.lower() for key in dimension
        )
        if not has_thread:
            _fail(
                f"{where}.dimensionMeasurementsMm",
                "mindestens eine benannte Gewinde-Massmessstelle erwartet",
            )
    return block


def _endpoint_related(endpoint: str, target: str, occurrence_paths, occurrence_ids, group_ids) -> bool:
    if endpoint == target:
        return True
    if target in occurrence_ids:
        return endpoint in occurrence_paths.get(target, [])
    if endpoint in occurrence_ids and target in group_ids:
        return target in occurrence_paths.get(endpoint, [])
    return False


def _find_motion_group(target: str, motion_groups, occurrence_paths, occurrence_ids, group_ids):
    if target in group_ids:
        return target if target in motion_groups else None
    matches = [
        group
        for group in motion_groups
        if group in group_ids and group in occurrence_paths.get(target, [])
    ]
    if len(matches) == 1:
        return matches[0]
    return None


def validate_fu01_document(document, where: str = "FU01.modellreferenz.json") -> dict:
    data = _obj(document, where)
    _ensure_finite(data, where)
    reference_model_sha = _sha(data.get("referenceModelSha256"), f"{where}.referenceModelSha256")
    small_model_sha = _sha(data.get("smallModelSha256"), f"{where}.smallModelSha256")

    models = _obj(data.get("models"), f"{where}.models")
    for name in MODEL_NAMES:
        _validate_model_block(models.get(name), name, f"{where}.models.{name}")

    occurrence_ids = set(
        _unique_strings(data.get("occurrenceIds"), f"{where}.occurrenceIds")
    )
    if not occurrence_ids:
        _fail(f"{where}.occurrenceIds", "mindestens eine Vorkommnis erwartet")

    paths = _obj(data.get("occurrencePaths"), f"{where}.occurrencePaths")
    if set(paths) != occurrence_ids:
        missing = sorted(occurrence_ids - set(paths))
        extra = sorted(set(paths) - occurrence_ids)
        _fail(
            f"{where}.occurrencePaths",
            f"Schluessel muessen occurrenceIds entsprechen (fehlend: {missing}, ueberzaehlig: {extra})",
        )
    occurrence_paths = {}
    for occurrence_id in occurrence_ids:
        chain = _unique_strings(paths[occurrence_id], f"{where}.occurrencePaths.{occurrence_id}")
        if occurrence_id in chain:
            _fail(f"{where}.occurrencePaths.{occurrence_id}", "Pfad darf die Vorkommnis nicht selbst enthalten")
        occurrence_paths[occurrence_id] = chain

    groups = _arr(data.get("groups"), f"{where}.groups")
    group_ids = set()
    group_records = {}
    anchor_keys = set()
    for index, group in enumerate(groups):
        group_where = f"{where}.groups[{index}]"
        record = _obj(group, group_where)
        group_id = _nonempty_str(record.get("id"), f"{group_where}.id")
        if group_id in occurrence_ids:
            _fail(group_where, f"ID {group_id!r} ist gleichzeitig Gruppe und Blatt")
        if group_id in group_ids:
            _fail(group_where, f"doppelte Gruppen-ID {group_id!r}")
        group_ids.add(group_id)
        anchor = _nonempty_str(record.get("anchorOccurrenceId"), f"{group_where}.anchorOccurrenceId")
        if anchor not in occurrence_ids:
            _fail(f"{group_where}.anchorOccurrenceId", f"unbekanntes Blatt {anchor!r}")
        levels = _int(record.get("ancestorLevels"), f"{group_where}.ancestorLevels", minimum=1)
        anchor_key = (anchor, levels)
        if anchor_key in anchor_keys:
            _fail(group_where, "Anker und ancestorLevels sind nicht eindeutig")
        anchor_keys.add(anchor_key)
        chain = occurrence_paths[anchor]
        if levels > len(chain):
            _fail(
                f"{group_where}.ancestorLevels",
                f"Ankerpfad von {anchor!r} hat nur {len(chain)} Vorfahren",
            )
        resolved = chain[levels - 1]
        if resolved != group_id:
            _fail(
                f"{group_where}",
                f"Ankerpfad loest {resolved!r} auf, nicht die Gruppen-ID {group_id!r}",
            )
        _check_rigid_matrix(record.get("worldTransform"), f"{group_where}.worldTransform")
        group_records[group_id] = record

    endpoints = occurrence_ids | group_ids

    joints = _arr(data.get("joints"), f"{where}.joints")
    if not joints:
        _fail(f"{where}.joints", "mindestens ein Gelenk erwartet")
    joints_by_id = {}
    for index, joint in enumerate(joints):
        joint_where = f"{where}.joints[{index}]"
        record = _obj(joint, joint_where)
        joint_id = _nonempty_str(record.get("id"), f"{joint_where}.id")
        if joint_id in joints_by_id:
            _fail(joint_where, f"doppelte Gelenk-ID {joint_id!r}")
        _nonempty_str(record.get("name"), f"{joint_where}.name")
        kind = _nonempty_str(record.get("kind"), f"{joint_where}.kind")
        if kind not in JOINT_KINDS:
            _fail(f"{joint_where}.kind", f"unbekannte Gelenkart {kind!r}")
        parent = _nonempty_str(
            record.get("parentOccurrenceId"), f"{joint_where}.parentOccurrenceId"
        )
        child = _nonempty_str(
            record.get("childOccurrenceId"), f"{joint_where}.childOccurrenceId"
        )
        for label, endpoint in (("parentOccurrenceId", parent), ("childOccurrenceId", child)):
            if endpoint not in endpoints:
                _fail(f"{joint_where}.{label}", f"unbekannter Endpunkt {endpoint!r}")
        if parent == child:
            _fail(joint_where, "Eltern- und Kind-Endpunkt muessen verschieden sein")
        _check_frame(record.get("parentFrame"), f"{joint_where}.parentFrame")
        _check_frame(record.get("childFrame"), f"{joint_where}.childFrame")
        if kind == "fixed":
            if record.get("limits") is not None:
                _fail(f"{joint_where}.limits", "bei fixed entfaellt limits")
            low, high = None, None
        else:
            low, high = _check_limits(record.get("limits"), f"{joint_where}.limits")
        joints_by_id[joint_id] = {
            "id": joint_id,
            "kind": kind,
            "parent": parent,
            "child": child,
            "min": low,
            "max": high,
            "document": record,
        }

    motion_groups = _unique_strings(data.get("motionGroupIds"), f"{where}.motionGroupIds")
    if not motion_groups:
        _fail(f"{where}.motionGroupIds", "mindestens eine Bewegungsgruppe erwartet")
    for group_id in motion_groups:
        if group_id not in group_ids:
            _fail(f"{where}.motionGroupIds", f"unbekannte Gruppe {group_id!r}")
    for joint in joints_by_id.values():
        if joint["kind"] != "fixed" and joint["child"] in group_ids:
            if joint["child"] not in motion_groups:
                _fail(
                    f"{where}.motionGroupIds",
                    f"bewegter Gruppen-Endpunkt {joint['child']!r} fehlt in motionGroupIds",
                )

    fixed_base = _nonempty_str(data.get("fixedBaseId"), f"{where}.fixedBaseId")
    if fixed_base not in endpoints:
        _fail(f"{where}.fixedBaseId", f"unbekannter Basisbezug {fixed_base!r}")
    moved = {
        joint["child"] for joint in joints_by_id.values() if joint["kind"] != "fixed"
    }
    if fixed_base in moved or fixed_base in motion_groups:
        _fail(f"{where}.fixedBaseId", f"Basisbezug {fixed_base!r} ist bewegt")

    motion_axes_raw = _obj(data.get("motionAxes"), f"{where}.motionAxes")
    if set(motion_axes_raw) != set(motion_groups):
        _fail(f"{where}.motionAxes", "Schluessel muessen motionGroupIds entsprechen")
    motion_axes = {}
    for group_id in motion_groups:
        axis = _check_unit_vector(
            _vec(motion_axes_raw[group_id], f"{where}.motionAxes.{group_id}"),
            f"{where}.motionAxes.{group_id}",
        )
        motion_axes[group_id] = axis

    drives = _arr(data.get("screwDrives"), f"{where}.screwDrives")
    if not drives:
        _fail(f"{where}.screwDrives", "mindestens ein Schraubantrieb erwartet")
    used_rotary = set()
    used_linear = set()
    drive_ids = set()
    for index, drive in enumerate(drives):
        drive_where = f"{where}.screwDrives[{index}]"
        record = _obj(drive, drive_where)
        drive_id = _nonempty_str(record.get("id"), f"{drive_where}.id")
        if drive_id in drive_ids:
            _fail(drive_where, f"doppelte Antriebs-ID {drive_id!r}")
        drive_ids.add(drive_id)
        rotary_id = _nonempty_str(record.get("rotaryJointId"), f"{drive_where}.rotaryJointId")
        linear_id = _nonempty_str(record.get("linearJointId"), f"{drive_where}.linearJointId")
        if rotary_id not in joints_by_id:
            _fail(f"{drive_where}.rotaryJointId", f"unbekanntes Gelenk {rotary_id!r}")
        if linear_id not in joints_by_id:
            _fail(f"{drive_where}.linearJointId", f"unbekanntes Gelenk {linear_id!r}")
        if joints_by_id[rotary_id]["kind"] != "revolute":
            _fail(f"{drive_where}.rotaryJointId", "rotaryJointId muss ein Drehgelenk sein")
        if joints_by_id[linear_id]["kind"] != "prismatic":
            _fail(f"{drive_where}.linearJointId", "linearJointId muss ein Schubgelenk sein")
        if rotary_id in used_rotary or linear_id in used_linear:
            _fail(drive_where, "Gelenk wird von mehreren Antrieben referenziert")
        if rotary_id == linear_id:
            _fail(drive_where, "Dreh- und Schubgelenk muessen verschieden sein")
        used_rotary.add(rotary_id)
        used_linear.add(linear_id)
        lead = _num(record.get("leadMmPerTurn"), f"{drive_where}.leadMmPerTurn")
        if not _close(lead, LEAD_MM_PER_TURN, 1e-9):
            _fail(f"{drive_where}.leadMmPerTurn", f"muss {LEAD_MM_PER_TURN} sein")
        direction = _num(record.get("direction"), f"{drive_where}.direction")
        if direction not in (-1.0, 1.0):
            _fail(f"{drive_where}.direction", "muss +1 oder -1 sein")
        record["_direction"] = int(direction)

    if len(drives) != 1:
        _fail(f"{where}.screwDrives", "genau ein Schraubantrieb fuer die Spindel erwartet")
    drive = drives[0]
    rotary_id = drive["rotaryJointId"]
    linear_id = drive["linearJointId"]
    direction = drive["_direction"]

    spindle = _nonempty_str(data.get("spindleOccurrenceId"), f"{where}.spindleOccurrenceId")
    slider = _nonempty_str(data.get("sliderOccurrenceId"), f"{where}.sliderOccurrenceId")
    for label, target in (("spindleOccurrenceId", spindle), ("sliderOccurrenceId", slider)):
        if target not in endpoints:
            _fail(f"{where}.{label}", f"unbekannter Endpunkt {target!r}")
    rotary_joint = joints_by_id[rotary_id]
    linear_joint = joints_by_id[linear_id]
    if not any(
        _endpoint_related(endpoint, spindle, occurrence_paths, occurrence_ids, group_ids)
        for endpoint in (rotary_joint["parent"], rotary_joint["child"])
    ):
        _fail(f"{where}.spindleOccurrenceId", "Spindel ist ueber den Ankerpfad nicht am Drehgelenk belegt")
    if not any(
        _endpoint_related(endpoint, slider, occurrence_paths, occurrence_ids, group_ids)
        for endpoint in (linear_joint["parent"], linear_joint["child"])
    ):
        _fail(f"{where}.sliderOccurrenceId", "Schlitten ist ueber den Ankerpfad nicht am Schubgelenk belegt")

    poses = _obj(data.get("bidirectionalPose"), f"{where}.bidirectionalPose")
    pose_names = ("start", "plus", "minus", "return")
    expected_angle = {"start": 0.0, "plus": 360.0, "minus": -360.0, "return": 0.0}
    pose_values = {}
    for pose_name in pose_names:
        pose_where = f"{where}.bidirectionalPose.{pose_name}"
        pose = _obj(poses.get(pose_name), pose_where)
        angle = _num(pose.get("angleDeltaDeg"), f"{pose_where}.angleDeltaDeg")
        if not _close(angle, expected_angle[pose_name], 1e-9):
            _fail(f"{pose_where}.angleDeltaDeg", f"muss {expected_angle[pose_name]:g} sein")
        rotary = _num(pose.get("rotaryRad"), f"{pose_where}.rotaryRad")
        linear = _num(pose.get("linearMm"), f"{pose_where}.linearMm")
        base_position = _vec(pose.get("basePositionMm"), f"{pose_where}.basePositionMm")
        groups = _obj(pose.get("groups"), f"{pose_where}.groups")
        if set(groups) != set(motion_groups):
            _fail(f"{pose_where}.groups", "Schluessel muessen motionGroupIds entsprechen")
        group_values = {}
        for group_id in motion_groups:
            group_where = f"{pose_where}.groups.{group_id}"
            record = _obj(groups[group_id], group_where)
            position = _vec(record.get("positionMm"), f"{group_where}.positionMm")
            rotation_deg = _num(record.get("rotationDeg"), f"{group_where}.rotationDeg")
            group_values[group_id] = {"positionMm": position, "rotationDeg": rotation_deg}
        pose_limits = _obj(pose.get("limits"), f"{pose_where}.limits")
        if set(pose_limits) != {rotary_id, linear_id}:
            _fail(f"{pose_where}.limits", "muss genau die beiden Antriebsgelenke nennen")
        for joint_id in (rotary_id, linear_id):
            low, high = _check_limits(pose_limits[joint_id], f"{pose_where}.limits.{joint_id}")
            joint = joints_by_id[joint_id]
            if joint["min"] is not None and not _close(low, joint["min"], 1e-9):
                _fail(f"{pose_where}.limits.{joint_id}", "min weicht vom Gelenk ab")
            if joint["max"] is not None and not _close(high, joint["max"], 1e-9):
                _fail(f"{pose_where}.limits.{joint_id}", "max weicht vom Gelenk ab")
        # Compatibility of this pose with the involved joint limits.
        if rotary_joint["min"] is not None and rotary < rotary_joint["min"] - 1e-9:
            _fail(pose_where, "rotaryRad unterschreitet die Drehgelenkgrenze")
        if rotary_joint["max"] is not None and rotary > rotary_joint["max"] + 1e-9:
            _fail(pose_where, "rotaryRad ueberschreitet die Drehgelenkgrenze")
        if linear_joint["min"] is not None and linear < linear_joint["min"] - 1e-9:
            _fail(pose_where, "linearMm unterschreitet die Schubgelenkgrenze")
        if linear_joint["max"] is not None and linear > linear_joint["max"] + 1e-9:
            _fail(pose_where, "linearMm ueberschreitet die Schubgelenkgrenze")
        pose_values[pose_name] = {
            "rotaryRad": rotary,
            "linearMm": linear,
            "basePositionMm": base_position,
            "groups": group_values,
        }

    start = pose_values["start"]
    if not _close(start["rotaryRad"], 0.0, 1e-9):
        _fail(f"{where}.bidirectionalPose.start", "Startpose muss rotaryRad 0 haben")
    if not _close(start["linearMm"], 0.0, 1e-9):
        _fail(f"{where}.bidirectionalPose.start", "Startpose muss linearMm 0 haben")
    if not _close(pose_values["plus"]["rotaryRad"] - start["rotaryRad"], 2 * math.pi, 1e-6):
        _fail(f"{where}.bidirectionalPose.plus", "+360 Grad muessen 2*pi rad entsprechen")
    if not _close(pose_values["minus"]["rotaryRad"] - start["rotaryRad"], -2 * math.pi, 1e-6):
        _fail(f"{where}.bidirectionalPose.minus", "-360 Grad muessen -2*pi rad entsprechen")
    if not _close(pose_values["return"]["rotaryRad"] - start["rotaryRad"], 0.0, 1e-6):
        _fail(f"{where}.bidirectionalPose.return", "Rueckkehr muss rotaryRad wieder erreichen")
    expected_plus = direction * LEAD_MM_PER_TURN
    if not _close(pose_values["plus"]["linearMm"] - start["linearMm"], expected_plus, 1e-6):
        _fail(f"{where}.bidirectionalPose.plus", "Hub passt nicht zu direction und leadMmPerTurn")
    if not _close(pose_values["minus"]["linearMm"] - start["linearMm"], -expected_plus, 1e-6):
        _fail(f"{where}.bidirectionalPose.minus", "Gegenhub passt nicht zu direction und leadMmPerTurn")
    if not _close(pose_values["return"]["linearMm"] - start["linearMm"], 0.0, 1e-6):
        _fail(f"{where}.bidirectionalPose.return", "Rueckkehr muss linearMm wieder erreichen")
    for pose_name in pose_names:
        if _distance(pose_values[pose_name]["basePositionMm"], start["basePositionMm"]) > TOL_MM:
            _fail(
                f"{where}.bidirectionalPose.{pose_name}.basePositionMm",
                "feste Basis muss stillstehen",
            )

    spindle_group = _find_motion_group(
        spindle, motion_groups, occurrence_paths, occurrence_ids, group_ids
    )
    slider_group = _find_motion_group(
        slider, motion_groups, occurrence_paths, occurrence_ids, group_ids
    )
    if spindle_group:
        plus_rotation = pose_values["plus"]["groups"][spindle_group]["rotationDeg"]
        minus_rotation = pose_values["minus"]["groups"][spindle_group]["rotationDeg"]
        start_rotation = start["groups"][spindle_group]["rotationDeg"]
        if not _close(plus_rotation - start_rotation, 360.0, TOL_DEG):
            _fail(f"{where}.bidirectionalPose.plus.groups.{spindle_group}", "Spindel muss +360 Grad drehen")
        if not _close(minus_rotation - start_rotation, -360.0, TOL_DEG):
            _fail(f"{where}.bidirectionalPose.minus.groups.{spindle_group}", "Spindel muss -360 Grad drehen")
    if slider_group:
        axis = motion_axes[slider_group]
        start_position = start["groups"][slider_group]["positionMm"]
        plus_delta = _dot(
            [a - b for a, b in zip(pose_values["plus"]["groups"][slider_group]["positionMm"], start_position)],
            axis,
        )
        minus_delta = _dot(
            [a - b for a, b in zip(pose_values["minus"]["groups"][slider_group]["positionMm"], start_position)],
            axis,
        )
        if not _close(plus_delta, direction * LEAD_MM_PER_TURN, TOL_MM):
            _fail(f"{where}.bidirectionalPose.plus.groups.{slider_group}", "Schlittenhub passt nicht zur Kopplung")
        if not _close(minus_delta, -direction * LEAD_MM_PER_TURN, TOL_MM):
            _fail(f"{where}.bidirectionalPose.minus.groups.{slider_group}", "Schlittengegenhub passt nicht zur Kopplung")

    export_pose = _obj(data.get("exportPose"), f"{where}.exportPose")
    export_direction = _num(export_pose.get("direction"), f"{where}.exportPose.direction")
    if export_direction not in (-1.0, 1.0):
        _fail(f"{where}.exportPose.direction", "muss +1 oder -1 sein")
    if int(export_direction) != direction:
        _fail(f"{where}.exportPose.direction", "weicht von der Antriebsrichtung ab")
    joint_values = _obj(
        export_pose.get("jointValuesMmRad"), f"{where}.exportPose.jointValuesMmRad"
    )
    if set(joint_values) != {rotary_id, linear_id}:
        _fail(f"{where}.exportPose.jointValuesMmRad", "muss genau die beiden Antriebsgelenke nennen")
    for joint_id, value in joint_values.items():
        _num(value, f"{where}.exportPose.jointValuesMmRad.{joint_id}")
    measure_points = _arr(export_pose.get("measurePoints"), f"{where}.exportPose.measurePoints")
    if not measure_points:
        _fail(f"{where}.exportPose.measurePoints", "mindestens ein Messpunkt erwartet")
    point_ids = set()
    for index, point in enumerate(measure_points):
        point_where = f"{where}.exportPose.measurePoints[{index}]"
        record = _obj(point, point_where)
        point_id = _nonempty_str(record.get("id"), f"{point_where}.id")
        if point_id in point_ids:
            _fail(point_where, f"doppelte Messpunkt-ID {point_id!r}")
        point_ids.add(point_id)
        _vec(record.get("referenceMm"), f"{point_where}.referenceMm")
    steps = _arr(export_pose.get("steps"), f"{where}.exportPose.steps")
    if not steps:
        _fail(f"{where}.exportPose.steps", "konkrete Arbeitsschritte erwartet")
    for index, step in enumerate(steps):
        _nonempty_str(step, f"{where}.exportPose.steps[{index}]")

    reachable = _obj(data.get("reachableLimits"), f"{where}.reachableLimits")
    if set(reachable) != {"plus", "minus"}:
        _fail(f"{where}.reachableLimits", "plus und minus erwartet")
    for direction_name, values in reachable.items():
        values = _obj(values, f"{where}.reachableLimits.{direction_name}")
        for joint_id, value in values.items():
            if joint_id not in joints_by_id:
                _fail(f"{where}.reachableLimits.{direction_name}", f"unbekanntes Gelenk {joint_id!r}")
            _num(value, f"{where}.reachableLimits.{direction_name}.{joint_id}")

    hidden = _arr(data.get("hiddenLimits"), f"{where}.hiddenLimits")
    hidden_limits = []
    for index, entry in enumerate(hidden):
        entry_where = f"{where}.hiddenLimits[{index}]"
        record = _obj(entry, entry_where)
        joint_id = _nonempty_str(record.get("jointId"), f"{entry_where}.jointId")
        if joint_id not in joints_by_id:
            _fail(f"{entry_where}.jointId", f"unbekanntes Gelenk {joint_id!r}")
        bound = _nonempty_str(record.get("bound"), f"{entry_where}.bound")
        if bound not in ("min", "max"):
            _fail(f"{entry_where}.bound", "min oder max erwartet")
        _num(record.get("value"), f"{entry_where}.value")
        hidden_limits.append({"jointId": joint_id, "bound": bound})

    return {
        "document": data,
        "referenceModelSha256": reference_model_sha,
        "smallModelSha256": small_model_sha,
        "models": models,
        "occurrenceIds": occurrence_ids,
        "occurrencePaths": occurrence_paths,
        "groupIds": group_ids,
        "jointsById": joints_by_id,
        "fixedBaseId": fixed_base,
        "rotaryJointId": rotary_id,
        "linearJointId": linear_id,
        "direction": direction,
        "screwDrives": drives,
        "spindleOccurrenceId": spindle,
        "sliderOccurrenceId": slider,
        "motionGroupIds": motion_groups,
        "motionAxes": motion_axes,
        "bidirectionalPose": pose_values,
        "exportPose": export_pose,
        "jointValues": joint_values,
        "hiddenLimits": hidden_limits,
    }


def _parse_sha_file(path: Path, where: str) -> str:
    text = _read_bytes(path, where).decode("utf-8", errors="replace").strip()
    if not text:
        _fail(where, "leere SHA-256-Datei")
    first = text.split()[0]
    if not SHA_RE.match(first):
        _fail(where, f"keine SHA-256 in {path.name}")
    return first.lower()


def _parse_fu01_line(path: Path, where: str) -> str:
    text = _read_bytes(path, where).decode("utf-8", errors="replace")
    match = FU01_LINE_RE.search(text)
    if not match:
        _fail(where, "Hashzeile 'FU01 SHA256 <digest>' fehlt in RUECKGABE.md")
    return match.group(1).lower()


def validate_fu01_local(work_dir: Path, where: str = "FU01") -> tuple:
    work_dir = Path(work_dir)
    document = _load_json(work_dir / "modellreferenz.json", f"{where}.modellreferenz.json")
    source = validate_fu01_document(document, f"{where}.modellreferenz.json")
    raw = _read_bytes(work_dir / "modellreferenz.json", f"{where}.modellreferenz.json")
    digest = _sha256_bytes(raw)
    declared = _parse_sha_file(work_dir / "modellreferenz.sha256", f"{where}.modellreferenz.sha256")
    if declared != digest:
        _fail(f"{where}.modellreferenz.sha256", f"Hash {declared} passt nicht zum Dokument {digest}")
    line_digest = _parse_fu01_line(work_dir / "RUECKGABE.md", f"{where}.RUECKGABE.md")
    if line_digest != digest:
        _fail(f"{where}.RUECKGABE.md", f"Hash {line_digest} passt nicht zum Dokument {digest}")
    small_path = work_dir / "fusion-kleinmodell.fnpack"
    small_digest = _sha256_file(small_path, f"{where}.fusion-kleinmodell.fnpack")
    if small_digest != source["smallModelSha256"]:
        _fail(
            f"{where}.fusion-kleinmodell.fnpack",
            "smallModelSha256 stimmt nicht mit der synthetischen Paketdatei ueberein",
        )
    return source, digest


# ---------------------------------------------------------------------------
# Office / plan helpers
# ---------------------------------------------------------------------------


def _plan_reference_sha(plan_ordner: Path) -> str:
    plan_path = Path(plan_ordner) / "PLAN.md"
    text = _read_bytes(plan_path, "PLAN.md").decode("utf-8", errors="replace")
    match = PLAN_REF_RE.search(text)
    if not match:
        _fail("PLAN.md", "referenceModelSha256 (Buerosollwert) fehlt")
    return match.group(1).lower()


def _load_autopilot(plan_ordner: Path) -> dict:
    return _obj(
        _load_json(Path(plan_ordner) / "autopilot-stand.json", "autopilot-stand.json"),
        "autopilot-stand.json",
    )


def _test_record(stand: dict, card_id: str) -> dict:
    abnahmen = _obj(stand.get("abschluss_abnahmen", {}), "autopilot-stand.abschluss_abnahmen")
    record = _obj(abnahmen.get(card_id), f"autopilot-stand.abschluss_abnahmen.{card_id}")
    if record.get("ok") is not True:
        _fail(f"autopilot-stand.abschluss_abnahmen.{card_id}.ok", "muss true sein")
    exit_code = record.get("test_exit")
    if isinstance(exit_code, bool) or not isinstance(exit_code, int) or exit_code != 0:
        _fail(f"autopilot-stand.abschluss_abnahmen.{card_id}.test_exit", "muss Ganzzahl 0 sein")
    _nonempty_str(record.get("test_zeile"), f"autopilot-stand.abschluss_abnahmen.{card_id}.test_zeile")
    return record


def _archive_work(plan_ordner: Path, card_id: str) -> Path:
    return Path(plan_ordner) / "rueckgaben" / f"{card_id.lower()}-laufdaten" / "rueckgabe"


def office_fu01_source(plan_ordner: Path) -> tuple:
    archive = _archive_work(plan_ordner, "FU01")
    source, digest = validate_fu01_local(archive, "archivierte FU01-Referenz")
    stand = _load_autopilot(plan_ordner)
    record = _test_record(stand, "FU01")
    line = record["test_zeile"]
    match = FU01_LINE_RE.search(line)
    if not match:
        _fail("autopilot-stand.FU01.test_zeile", "Format 'FU01 SHA256 <digest>' fehlt")
    if match.group(1).lower() != digest:
        _fail(
            "autopilot-stand.FU01.test_zeile",
            f"Buerohash {match.group(1).lower()} passt nicht zur archivierten Referenz {digest}",
        )
    plan_reference = _plan_reference_sha(plan_ordner)
    if source["referenceModelSha256"] != plan_reference:
        _fail(
            "archivierte FU01-Referenz.referenceModelSha256",
            "weicht vom Buerosollwert in PLAN.md ab",
        )
    return source, digest


def office_build_commit(plan_ordner: Path, card_id: str) -> str:
    stand = _load_autopilot(plan_ordner)
    record = _test_record(stand, card_id)
    match = BUILD_LINE_RE.search(record["test_zeile"])
    if not match:
        _fail(
            f"autopilot-stand.{card_id}.test_zeile",
            "Format 'BUILD COMMIT <40stellige-ID>' fehlt",
        )
    return match.group(1).lower()


# ---------------------------------------------------------------------------
# Geometry evidence (FU07 / FU14)
# ---------------------------------------------------------------------------


def _compare_bodies(actual, expected, where: str) -> None:
    actual = _obj(actual, where)
    expected = _obj(expected, where)
    if set(actual) != set(expected):
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        _fail(where, f"Vorkommnisse muessen exakt uebereinstimmen (fehlend: {missing}, ueberzaehlig: {extra})")
    for key in expected:
        value = _int(actual[key], f"{where}.{key}", minimum=0)
        if value != expected[key]:
            _fail(f"{where}.{key}", f"Koerperzahl {value} statt {expected[key]}")


def _compare_positions(actual, expected, where: str) -> None:
    actual = _obj(actual, where)
    expected = _obj(expected, where)
    if set(actual) != set(expected):
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        _fail(where, f"Messstellen muessen exakt uebereinstimmen (fehlend: {missing}, ueberzaehlig: {extra})")
    for key in expected:
        point = _vec(actual[key], f"{where}.{key}")
        deviation = _distance(point, expected[key])
        if deviation > TOL_MM:
            _fail(f"{where}.{key}", f"Abweichung {deviation:.4f} mm ueberschreitet {TOL_MM} mm")


def _compare_scalars(actual, expected, where: str, tolerance: float, unit: str) -> None:
    actual = _obj(actual, where)
    expected = _obj(expected, where)
    if set(actual) != set(expected):
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        _fail(where, f"Messstellen muessen exakt uebereinstimmen (fehlend: {missing}, ueberzaehlig: {extra})")
    for key in expected:
        value = _num(actual[key], f"{where}.{key}")
        deviation = abs(value - float(expected[key]))
        if deviation > tolerance:
            _fail(f"{where}.{key}", f"Abweichung {deviation:.4f} {unit} ueberschreitet {tolerance} {unit}")


def validate_geometry_evidence(
    document,
    source: dict,
    kind: str,
    *,
    expected_build: str,
    expected_run: str,
    where: str,
) -> dict:
    if kind not in MODEL_NAMES:
        _fail(where, f"unbekanntes Modell {kind!r}")
    data = _obj(document, where)
    _ensure_finite(data, where)
    _nonempty_str(data.get("fusionVersion"), f"{where}.fusionVersion")
    build = _commit(data.get("buildCommit"), f"{where}.buildCommit")
    if build != expected_build:
        _fail(f"{where}.buildCommit", f"{build} passt nicht zum Live-Lauf {expected_build}")
    run = _nonempty_str(data.get("runId"), f"{where}.runId")
    if run != expected_run:
        _fail(f"{where}.runId", f"{run} passt nicht zum Live-Lauf {expected_run}")
    source_sha = _sha(data.get("sourceModelSha256"), f"{where}.sourceModelSha256")
    if source_sha != source["referenceModelSha256"]:
        _fail(f"{where}.sourceModelSha256", "weicht von referenceModelSha256 der FU01-Referenz ab")
    if kind == "kleinmodell":
        small = _sha(data.get("smallModelSha256"), f"{where}.smallModelSha256")
        if small != source["smallModelSha256"]:
            _fail(f"{where}.smallModelSha256", "weicht von smallModelSha256 der FU01-Referenz ab")
    _bool(data.get("treeOk"), f"{where}.treeOk", True)
    if kind == "kleinmodell":
        for key in ("sharedDefinitionOk", "sameNameSeparateOk", "cancelOk", "corruptOk"):
            _bool(data.get(key), f"{where}.{key}", True)
    else:
        _bool(data.get("threadGeometryOk"), f"{where}.threadGeometryOk", True)

    expected_model = source["models"][kind]
    _compare_bodies(data.get("bodiesByOccurrence"), expected_model["bodiesByOccurrence"], f"{where}.bodiesByOccurrence")
    _compare_positions(
        data.get("positionMeasurementsMm"),
        expected_model["positionMeasurementsMm"],
        f"{where}.positionMeasurementsMm",
    )
    _compare_scalars(
        data.get("dimensionMeasurementsMm"),
        expected_model["dimensionMeasurementsMm"],
        f"{where}.dimensionMeasurementsMm",
        TOL_MM,
        "mm",
    )
    _compare_scalars(
        data.get("rotationMeasurementsDeg"),
        expected_model["rotationMeasurementsDeg"],
        f"{where}.rotationMeasurementsDeg",
        TOL_DEG,
        "deg",
    )
    return data


# ---------------------------------------------------------------------------
# Movement evidence (FU14)
# ---------------------------------------------------------------------------


def _motion_steps(run: dict, direction: str, where: str) -> float:
    steps_raw = _obj(run.get("angleStepsDeg"), f"{where}.angleStepsDeg")
    if set(steps_raw) != {"plus", "minus"}:
        _fail(f"{where}.angleStepsDeg", "plus und minus erwartet")
    values = _arr(steps_raw[direction], f"{where}.angleStepsDeg.{direction}")
    if len(values) < 5:
        _fail(f"{where}.angleStepsDeg.{direction}", "mindestens fuenf Zwischenwerte (Vierteldrehungen) erwartet")
    numbers = [_num(value, f"{where}.angleStepsDeg.{direction}[{index}]") for index, value in enumerate(values)]
    total = 0.0
    signs = set()
    for index in range(len(numbers) - 1):
        delta = numbers[index + 1] - numbers[index]
        if abs(delta) >= 180.0:
            _fail(f"{where}.angleStepsDeg.{direction}", "Schrittweite muss kleiner als 180 Grad sein")
        if abs(delta) < 1e-9:
            _fail(f"{where}.angleStepsDeg.{direction}", "Zwischenwerte muessen fortschreiten")
        signs.add(1 if delta > 0 else -1)
        total += delta
    if len(signs) != 1:
        _fail(f"{where}.angleStepsDeg.{direction}", "Richtung muss eindeutig sein")
    return total


def _check_pose_limits(pose: dict, joint: dict, value: float, where: str) -> None:
    if joint["min"] is not None and value < joint["min"] - 1e-6:
        _fail(where, f"Wert {value} liegt unter der Grenze {joint['min']}")
    if joint["max"] is not None and value > joint["max"] + 1e-6:
        _fail(where, f"Wert {value} liegt ueber der Grenze {joint['max']}")


def _validate_limit_checks(checks, source: dict, where: str) -> None:
    entries = _arr(checks, where)
    if not entries:
        _fail(where, "mindestens eine Grenzprobe erwartet")
    driven = {source["rotaryJointId"], source["linearJointId"]}
    seen = set()
    setups = set()
    for index, entry in enumerate(entries):
        entry_where = f"{where}[{index}]"
        record = _obj(entry, entry_where)
        joint_id = _nonempty_str(record.get("jointId"), f"{entry_where}.jointId")
        if joint_id not in source["jointsById"]:
            _fail(f"{entry_where}.jointId", f"unbekanntes Gelenk {joint_id!r}")
        bound = _nonempty_str(record.get("bound"), f"{entry_where}.bound")
        if bound not in ("min", "max"):
            _fail(f"{entry_where}.bound", "min oder max erwartet")
        setup = _nonempty_str(record.get("setup"), f"{entry_where}.setup")
        if setup not in ("coupled", "isolated"):
            _fail(f"{entry_where}.setup", "coupled oder isolated erwartet")
        setups.add(setup)
        requested = _num(record.get("requested"), f"{entry_where}.requested")
        observed = _num(record.get("observed"), f"{entry_where}.observed")
        before = _num(record.get("beforeAttempt"), f"{entry_where}.beforeAttempt")
        rejected = _bool(record.get("rejected"), f"{entry_where}.rejected")
        joint = source["jointsById"][joint_id]
        limit_value = joint[bound]
        if limit_value is None:
            _fail(entry_where, f"Gelenk {joint_id!r} hat keine endliche {bound}-Grenze")
        if bound == "min":
            if requested >= limit_value - 1e-9:
                _fail(f"{entry_where}.requested", "muss kontrolliert unter der min-Grenze liegen")
        else:
            if requested <= limit_value + 1e-9:
                _fail(f"{entry_where}.requested", "muss kontrolliert ueber der max-Grenze liegen")
        if joint["min"] is not None and observed < joint["min"] - 1e-6:
            _fail(f"{entry_where}.observed", "tatsaechliche Grenze wurde ueberschritten")
        if joint["max"] is not None and observed > joint["max"] + 1e-6:
            _fail(f"{entry_where}.observed", "tatsaechliche Grenze wurde ueberschritten")
        if rejected:
            if abs(observed - before) > 1e-6:
                _fail(f"{entry_where}.observed", "bei Ablehnung muss Stillstand vorliegen")
        else:
            if abs(observed - limit_value) > 1e-6:
                _fail(f"{entry_where}.observed", "bei Klemmen muss die Grenze erreicht sein")
        if joint_id in driven:
            seen.add((joint_id, bound))

    required = set()
    reachable = _obj(
        source["document"].get("reachableLimits"), "FU01.reachableLimits"
    )
    for direction_name in ("plus", "minus"):
        values = _obj(reachable.get(direction_name), f"FU01.reachableLimits.{direction_name}")
        for joint_id, value in values.items():
            if joint_id not in source["jointsById"]:
                _fail(f"FU01.reachableLimits.{direction_name}", f"unbekanntes Gelenk {joint_id!r}")
            joint = source["jointsById"][joint_id]
            number = _num(value, f"FU01.reachableLimits.{direction_name}.{joint_id}")
            if joint["min"] is not None and _close(number, joint["min"], 1e-9):
                required.add((joint_id, "min"))
            elif joint["max"] is not None and _close(number, joint["max"], 1e-9):
                required.add((joint_id, "max"))
            else:
                _fail(
                    f"FU01.reachableLimits.{direction_name}.{joint_id}",
                    "entspricht keiner endlichen Gelenkgrenze",
                )
    for joint_id, bound in sorted(required):
        if (joint_id, bound) not in seen:
            _fail(where, f"erreichbare Grenze {joint_id}.{bound} fehlt")
    if source["hiddenLimits"]:
        if "isolated" not in setups:
            _fail(where, "verdeckte Einzelgrenzen brauchen isolated-Proben")
        for hidden in source["hiddenLimits"]:
            if (hidden["jointId"], hidden["bound"]) not in seen:
                _fail(where, f"verdeckte Grenze {hidden['jointId']}.{hidden['bound']} fehlt")
    if "coupled" not in setups:
        _fail(where, "gekoppelte Grenzprobe fehlt")


def validate_motion_run(run, source: dict, expected_build: str, expected_run: str, where: str) -> dict:
    data = _obj(run, where)
    direction = source["direction"]
    angle_expected = {"start": 0.0, "plus": 360.0, "minus": -360.0, "return": 0.0}
    poses = {}
    for pose_name in ("start", "plus", "minus", "return"):
        pose_where = f"{where}.{pose_name}"
        pose = _obj(data.get(pose_name), pose_where)
        angle = _num(pose.get("angleDeltaDeg"), f"{pose_where}.angleDeltaDeg")
        if not _close(angle, angle_expected[pose_name], TOL_DEG):
            _fail(f"{pose_where}.angleDeltaDeg", f"muss {angle_expected[pose_name]:g} sein")
        rotary = _num(pose.get("rotaryRad"), f"{pose_where}.rotaryRad")
        linear = _num(pose.get("linearMm"), f"{pose_where}.linearMm")
        base_position = _vec(pose.get("basePositionMm"), f"{pose_where}.basePositionMm")
        groups = _obj(pose.get("groups"), f"{pose_where}.groups")
        if set(groups) != set(source["motionGroupIds"]):
            _fail(f"{pose_where}.groups", "Schluessel muessen motionGroupIds der FU01-Referenz entsprechen")
        for group_id in source["motionGroupIds"]:
            group_where = f"{pose_where}.groups.{group_id}"
            record = _obj(groups[group_id], group_where)
            _vec(record.get("positionMm"), f"{group_where}.positionMm")
            _num(record.get("rotationDeg"), f"{group_where}.rotationDeg")
        poses[pose_name] = {
            "rotaryRad": rotary,
            "linearMm": linear,
            "basePositionMm": base_position,
            "groups": groups,
            "angleDeltaDeg": angle,
        }

    limits = _obj(data.get("limits"), f"{where}.limits")
    expected_limit_doc = source["document"]["bidirectionalPose"]["start"]["limits"]
    if set(limits) != set(expected_limit_doc):
        _fail(f"{where}.limits", "Schluessel muessen den FU01-Gelenkgrenzen entsprechen")
    for joint_id, expected_entry in expected_limit_doc.items():
        low, high = _check_limits(limits[joint_id], f"{where}.limits.{joint_id}")
        exp_low = expected_entry["min"]
        exp_high = expected_entry["max"]
        if exp_low is not None and (low is None or not _close(low, float(exp_low), 1e-9)):
            _fail(f"{where}.limits.{joint_id}.min", "weicht von FU01 ab")
        if exp_high is not None and (high is None or not _close(high, float(exp_high), 1e-9)):
            _fail(f"{where}.limits.{joint_id}.max", "weicht von FU01 ab")

    rotary_joint = source["jointsById"][source["rotaryJointId"]]
    linear_joint = source["jointsById"][source["linearJointId"]]
    for pose_name, pose in poses.items():
        _check_pose_limits(pose, rotary_joint, pose["rotaryRad"], f"{where}.{pose_name}.rotaryRad")
        _check_pose_limits(pose, linear_joint, pose["linearMm"], f"{where}.{pose_name}.linearMm")

    start = poses["start"]
    if not _close(poses["plus"]["rotaryRad"] - start["rotaryRad"], 2 * math.pi, TOL_RAD):
        _fail(f"{where}.plus.rotaryRad", "+360 Grad wurden nicht gefahren")
    if not _close(poses["minus"]["rotaryRad"] - start["rotaryRad"], -2 * math.pi, TOL_RAD):
        _fail(f"{where}.minus.rotaryRad", "-360 Grad wurden nicht gefahren")
    if not _close(poses["return"]["rotaryRad"], start["rotaryRad"], TOL_RAD):
        _fail(f"{where}.return.rotaryRad", "Rueckkehr zur Startlage fehlt")
    expected_hub = direction * LEAD_MM_PER_TURN
    plus_hub = poses["plus"]["linearMm"] - start["linearMm"]
    minus_hub = poses["minus"]["linearMm"] - start["linearMm"]
    if not _close(plus_hub, expected_hub, TOL_MM):
        _fail(f"{where}.plus.linearMm", f"Hub {plus_hub:.4f} mm statt {expected_hub:.4f} mm")
    if not _close(minus_hub, -expected_hub, TOL_MM):
        _fail(f"{where}.minus.linearMm", f"Gegenhub {minus_hub:.4f} mm statt {-expected_hub:.4f} mm")
    if not _close(poses["return"]["linearMm"], start["linearMm"], TOL_MM):
        _fail(f"{where}.return.linearMm", "Rueckkehr zur Startlage fehlt")
    for pose_name, pose in poses.items():
        if _distance(pose["basePositionMm"], start["basePositionMm"]) > TOL_MM:
            _fail(f"{where}.{pose_name}.basePositionMm", "feste Basis muss stillstehen")

    # Derive the signed turn from ordered intermediate measurements.
    plus_turn = _motion_steps(data, "plus", where)
    minus_turn = _motion_steps(data, "minus", where)
    if not _close(plus_turn, 360.0, TOL_DEG):
        _fail(f"{where}.angleStepsDeg.plus", f"vorzeichenbehaftete Umdrehung {plus_turn:.4f} statt +360 Grad")
    if not _close(minus_turn, -360.0, TOL_DEG):
        _fail(f"{where}.angleStepsDeg.minus", f"vorzeichenbehaftete Umdrehung {minus_turn:.4f} statt -360 Grad")

    # Compare group positions and orientations with FU01.
    source_poses = source["bidirectionalPose"]
    for pose_name in ("start", "plus", "minus", "return"):
        for group_id in source["motionGroupIds"]:
            actual = _obj(poses[pose_name]["groups"].get(group_id), f"{where}.{pose_name}.groups.{group_id}")
            expected = source_poses[pose_name]["groups"][group_id]
            deviation = _distance(
                _vec(actual.get("positionMm"), f"{where}.{pose_name}.groups.{group_id}.positionMm"),
                expected["positionMm"],
            )
            if deviation > TOL_MM:
                _fail(
                    f"{where}.{pose_name}.groups.{group_id}.positionMm",
                    f"Abweichung {deviation:.4f} mm ueberschreitet {TOL_MM} mm",
                )
            rotation = _num(
                actual.get("rotationDeg"), f"{where}.{pose_name}.groups.{group_id}.rotationDeg"
            )
            if abs(rotation - expected["rotationDeg"]) > TOL_DEG:
                _fail(
                    f"{where}.{pose_name}.groups.{group_id}.rotationDeg",
                    "Orientierung weicht von FU01 ab",
                )

    # exportPoseObserved must match the FU01 export pose before any export.
    observed = _obj(data.get("exportPoseObserved"), f"{where}.exportPoseObserved")
    if set(observed) != set(source["jointValues"]):
        _fail(f"{where}.exportPoseObserved", "muss genau die Antriebsgelenke der FU01-Exportpose nennen")
    for joint_id, expected_value in source["jointValues"].items():
        value = _num(observed[joint_id], f"{where}.exportPoseObserved.{joint_id}")
        joint = source["jointsById"][joint_id]
        tolerance = TOL_MM if joint["kind"] == "prismatic" else TOL_RAD
        if abs(value - float(expected_value)) > tolerance:
            _fail(f"{where}.exportPoseObserved.{joint_id}", "Ausgangspose weicht von FU01 ab")

    _validate_limit_checks(data.get("limitChecks"), source, f"{where}.limitChecks")

    if not _close(poses["plus"]["rotaryRad"] - start["rotaryRad"], plus_turn * math.pi / 180.0, TOL_RAD):
        _fail(f"{where}.angleStepsDeg.plus", "Winkelsumme passt nicht zur gemessenen Drehung")
    if not _close(poses["minus"]["rotaryRad"] - start["rotaryRad"], minus_turn * math.pi / 180.0, TOL_RAD):
        _fail(f"{where}.angleStepsDeg.minus", "Winkelsumme passt nicht zur gemessenen Drehung")
    return data


def validate_movement_evidence(
    document,
    source: dict,
    *,
    expected_build: str,
    expected_run: str,
    where: str,
) -> dict:
    data = _obj(document, where)
    _ensure_finite(data, where)
    _nonempty_str(data.get("fusionVersion"), f"{where}.fusionVersion")
    build = _commit(data.get("buildCommit"), f"{where}.buildCommit")
    if build != expected_build:
        _fail(f"{where}.buildCommit", f"{build} passt nicht zum Live-Lauf {expected_build}")
    run = _nonempty_str(data.get("runId"), f"{where}.runId")
    if run != expected_run:
        _fail(f"{where}.runId", f"{run} passt nicht zum Live-Lauf {expected_run}")
    _bool(data.get("nativeLinkOk"), f"{where}.nativeLinkOk", True)
    _bool(data.get("reopenedOk"), f"{where}.reopenedOk", True)
    for run_name in ("beforeReopen", "afterReopen"):
        validate_motion_run(
            data.get(run_name),
            source,
            expected_build,
            expected_run,
            f"{where}.{run_name}",
        )
    return data


# ---------------------------------------------------------------------------
# Live start evidence
# ---------------------------------------------------------------------------


def _require_within(child: Path, root: Path, where: str) -> None:
    real_child = os.path.realpath(os.path.abspath(str(child)))
    real_root = os.path.realpath(os.path.abspath(str(root)))
    try:
        common = os.path.commonpath([real_child, real_root])
    except ValueError:
        _fail(where, f"Pfad liegt nicht im Pruefworktree: {child}")
    if os.path.normcase(common) != os.path.normcase(real_root):
        _fail(where, f"Pfad liegt nicht im Pruefworktree: {child}")


def _check_loaded_url(url: str, dist_index: Path, where: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme == "file":
        raw_path = unquote(parsed.path)
        if os.name == "nt" and raw_path.startswith("/"):
            raw_path = raw_path[1:]
        loaded = Path(raw_path)
        if os.path.normcase(os.path.realpath(str(loaded))) != os.path.normcase(
            os.path.realpath(str(dist_index))
        ):
            _fail(where, "geladene Datei-URL passt nicht zum dist-Pfad")
    elif parsed.scheme in ("http", "https"):
        if (parsed.hostname or "").lower() not in ("127.0.0.1", "localhost", "::1"):
            _fail(where, "nur lokale GUI-URLs sind zulaessig")
        if not parsed.path.endswith("/index.html"):
            _fail(where, "GUI-URL muss auf index.html zeigen")
    else:
        _fail(where, "weder file- noch lokale http-URL")


def validate_live_paths(paths, worktree: Path, expected_build: str, where: str, *, require_dist: bool = False) -> dict:
    data = _obj(paths, where)
    dist_index = _abs_path(data.get("distIndex"), f"{where}.distIndex")
    adapter_path = _abs_path(data.get("adapterPath"), f"{where}.adapterPath")
    _require_within(dist_index, worktree, f"{where}.distIndex")
    _require_within(adapter_path, worktree, f"{where}.adapterPath")
    if dist_index.name != "index.html" or dist_index.parent.name != "dist":
        _fail(f"{where}.distIndex", "geladener Pfad muss dist/index.html sein")
    if require_dist and not dist_index.is_file():
        _fail(f"{where}.distIndex", "geladenes dist/index.html fehlt")
    if not adapter_path.is_file():
        _fail(f"{where}.adapterPath", "registrierter Adapterpfad fehlt")
    adapter_sha = _sha(data.get("adapterSha256"), f"{where}.adapterSha256")
    if _sha256_file(adapter_path, f"{where}.adapterPath") != adapter_sha:
        _fail(f"{where}.adapterSha256", "Adapterdatei stimmt nicht mit dem belegten Hash ueberein")
    adapter_head = _commit(data.get("adapterGitHead"), f"{where}.adapterGitHead")
    if adapter_head != expected_build:
        _fail(f"{where}.adapterGitHead", "registrierte Quelle passt nicht zum geprueften Commit")
    loaded_url = _nonempty_str(data.get("loadedUrl"), f"{where}.loadedUrl")
    _check_loaded_url(loaded_url, dist_index, f"{where}.loadedUrl")
    return {
        "distIndex": str(dist_index),
        "adapterPath": str(adapter_path),
        "adapterSha256": adapter_sha,
        "adapterGitHead": adapter_head,
        "loadedUrl": loaded_url,
    }


def validate_live_start(
    document,
    expected_id: str,
    worktree: Path,
    build_card: str,
    *,
    require_ready: bool,
    where: str = "fusion-live-start.json",
) -> dict:
    data = _obj(document, where)
    _ensure_finite(data, where)
    attempt = _nonempty_str(data.get("auftragId"), f"{where}.auftragId")
    if attempt != expected_id:
        _fail(f"{where}.auftragId", f"{attempt} statt {expected_id}")
    card = _nonempty_str(data.get("buildCard"), f"{where}.buildCard")
    if card != build_card:
        _fail(f"{where}.buildCard", f"{card} statt {build_card}")
    build = _commit(data.get("buildCommit"), f"{where}.buildCommit")
    run = _nonempty_str(data.get("runId"), f"{where}.runId")
    status = _nonempty_str(data.get("status"), f"{where}.status")
    if status not in ("running", "ready", "aborted"):
        _fail(f"{where}.status", f"unbekannter Status {status!r}")
    if require_ready:
        if status != "ready":
            _fail(f"{where}.status", f"muss ready sein, ist {status!r}")
        process = _obj(data.get("process"), f"{where}.process")
        _int(process.get("pid"), f"{where}.process.pid", minimum=1)
        exit_code = process.get("exitCode")
        if isinstance(exit_code, bool) or not isinstance(exit_code, int) or exit_code != 0:
            _fail(f"{where}.process.exitCode", "normaler Prozessausstieg mit 0 erwartet")
        _iso_datetime(process.get("endedAt"), f"{where}.process.endedAt")
        if data.get("pathsConfirmed") is not True:
            _fail(f"{where}.pathsConfirmed", "Pfadbestaetigung fehlt")
        cleanup = _obj(data.get("cleanup"), f"{where}.cleanup")
        for key in ("dist", "appdata", "daten", "registrationRemoved", "modelleRemoved"):
            _bool(cleanup.get(key), f"{where}.cleanup.{key}", True)
        validate_live_paths(data.get("paths"), worktree, build, f"{where}.paths")
    return data


# ---------------------------------------------------------------------------
# Card modes
# ---------------------------------------------------------------------------


def validate_fu02(document, source: dict, where: str = "FU02.fusion-vorprobe.json") -> dict:
    data = _obj(document, where)
    _ensure_finite(data, where)
    _nonempty_str(data.get("fusionVersion"), f"{where}.fusionVersion")
    for key in (
        "placementsOk",
        "cancelOk",
        "corruptOk",
        "targetStepOk",
        "nativeMotionLinkOk",
        "localF3dReopenOk",
        "nestedNativeMotionOk",
        "nestedReopenOk",
    ):
        _bool(data.get(key), f"{where}.{key}", True)
    travel = _obj(data.get("nestedTravel"), f"{where}.nestedTravel")
    groups = _unique_strings(travel.get("groupIds"), f"{where}.nestedTravel.groupIds")
    if set(groups) != set(source["motionGroupIds"]):
        _fail(f"{where}.nestedTravel.groupIds", "muessen den motionGroupIds aus FU01 entsprechen")
    axes = _obj(travel.get("axes"), f"{where}.nestedTravel.axes")
    if set(axes) != set(groups):
        _fail(f"{where}.nestedTravel.axes", "Schluessel muessen den Gruppen-IDs entsprechen")
    for group_id in groups:
        axis = _vec(axes[group_id], f"{where}.nestedTravel.axes.{group_id}")
        expected_axis = source["motionAxes"][group_id]
        if _distance(axis, expected_axis) > 1e-6:
            _fail(f"{where}.nestedTravel.axes.{group_id}", "Achse weicht von FU01 ab")
    limits = _obj(travel.get("limits"), f"{where}.nestedTravel.limits")
    expected_limits = source["document"]["bidirectionalPose"]["start"]["limits"]
    if set(limits) != set(expected_limits):
        _fail(f"{where}.nestedTravel.limits", "Schluessel muessen den FU01-Gelenkgrenzen entsprechen")
    for joint_id, expected_entry in expected_limits.items():
        low, high = _check_limits(limits[joint_id], f"{where}.nestedTravel.limits.{joint_id}")
        exp_low = expected_entry["min"]
        exp_high = expected_entry["max"]
        if exp_low is not None and (low is None or not _close(low, float(exp_low), 1e-9)):
            _fail(f"{where}.nestedTravel.limits.{joint_id}.min", "weicht von FU01 ab")
        if exp_high is not None and (high is None or not _close(high, float(exp_high), 1e-9)):
            _fail(f"{where}.nestedTravel.limits.{joint_id}.max", "weicht von FU01 ab")

    base_position = _vec(travel.get("basePositionMm"), f"{where}.nestedTravel.basePositionMm")
    if _distance(base_position, source["bidirectionalPose"]["start"]["basePositionMm"]) > TOL_MM:
        _fail(f"{where}.nestedTravel.basePositionMm", "Basisposition weicht von FU01 ab")

    expected_hub = source["direction"] * LEAD_MM_PER_TURN
    for run_name in ("beforeReopen", "afterReopen"):
        run_where = f"{where}.nestedTravel.{run_name}"
        run = _obj(travel.get(run_name), run_where)
        start = _vec(run.get("baseStartMm"), f"{run_where}.baseStartMm")
        end = _vec(run.get("baseEndMm"), f"{run_where}.baseEndMm")
        for label, point in (("baseStartMm", start), ("baseEndMm", end)):
            if _distance(point, source["bidirectionalPose"]["start"]["basePositionMm"]) > TOL_MM:
                _fail(f"{run_where}.{label}", "feste Basis weicht von FU01 ab")
        if _distance(start, end) > TOL_MM:
            _fail(run_where, "feste Basis hat sich bewegt")
        for direction_name in ("plus", "minus"):
            direction_where = f"{run_where}.{direction_name}"
            direction_doc = _obj(run.get(direction_name), direction_where)
            steps = _arr(direction_doc.get("angleStepsDeg"), f"{direction_where}.angleStepsDeg")
            if len(steps) < 5:
                _fail(f"{direction_where}.angleStepsDeg", "mindestens fuenf Zwischenwerte erwartet")
            numbers = [
                _num(value, f"{direction_where}.angleStepsDeg[{index}]")
                for index, value in enumerate(steps)
            ]
            total = 0.0
            signs = set()
            for index in range(len(numbers) - 1):
                delta = numbers[index + 1] - numbers[index]
                if abs(delta) >= 180.0:
                    _fail(f"{direction_where}.angleStepsDeg", "Schrittweite muss kleiner als 180 Grad sein")
                if abs(delta) < 1e-9:
                    _fail(f"{direction_where}.angleStepsDeg", "Zwischenwerte muessen fortschreiten")
                signs.add(1 if delta > 0 else -1)
                total += delta
            if len(signs) != 1:
                _fail(f"{direction_where}.angleStepsDeg", "Richtung muss eindeutig sein")
            expected_turn = 360.0 if direction_name == "plus" else -360.0
            if not _close(total, expected_turn, TOL_DEG):
                _fail(
                    f"{direction_where}.angleStepsDeg",
                    f"vorzeichenbehaftete Umdrehung {total:.4f} statt {expected_turn:g} Grad",
                )
            stroke = _num(direction_doc.get("strokeMm"), f"{direction_where}.strokeMm")
            expected_stroke = expected_hub if direction_name == "plus" else -expected_hub
            if not _close(stroke, expected_stroke, TOL_MM):
                _fail(
                    f"{direction_where}.strokeMm",
                    f"Hub {stroke:.4f} mm statt {expected_stroke:.4f} mm",
                )
    return data


def validate_fu07(work_dir: Path, plan_ordner: Path, worktree: Path, expected_id: str) -> dict:
    source, digest = office_fu01_source(plan_ordner)
    work_dir = Path(work_dir)
    start = validate_live_start(
        _load_json(work_dir / "fusion-live-start.json", "FU07.fusion-live-start.json"),
        expected_id,
        worktree,
        "FU06B",
        require_ready=True,
        where="FU07.fusion-live-start.json",
    )
    build = start["buildCommit"]
    run = start["runId"]
    validate_geometry_evidence(
        _load_json(work_dir / "fusion-kleinmodell.json", "FU07.fusion-kleinmodell.json"),
        source,
        "kleinmodell",
        expected_build=build,
        expected_run=run,
        where="FU07.fusion-kleinmodell.json",
    )
    validate_geometry_evidence(
        _load_json(work_dir / "fusion-schraubstock.json", "FU07.fusion-schraubstock.json"),
        source,
        "schraubstock",
        expected_build=build,
        expected_run=run,
        where="FU07.fusion-schraubstock.json",
    )
    return {"source": source, "digest": digest, "start": start}


def validate_fu14(work_dir: Path, plan_ordner: Path, worktree: Path, expected_id: str) -> dict:
    source, digest = office_fu01_source(plan_ordner)
    work_dir = Path(work_dir)
    start = validate_live_start(
        _load_json(work_dir / "fusion-live-start.json", "FU14.fusion-live-start.json"),
        expected_id,
        worktree,
        "FU13",
        require_ready=True,
        where="FU14.fusion-live-start.json",
    )
    build = start["buildCommit"]
    run = start["runId"]
    movement = validate_movement_evidence(
        _load_json(work_dir / "fusion-bewegung.json", "FU14.fusion-bewegung.json"),
        source,
        expected_build=build,
        expected_run=run,
        where="FU14.fusion-bewegung.json",
    )
    validate_geometry_evidence(
        _load_json(
            work_dir / "fusion-schraubstock-final.json",
            "FU14.fusion-schraubstock-final.json",
        ),
        source,
        "schraubstock",
        expected_build=build,
        expected_run=run,
        where="FU14.fusion-schraubstock-final.json",
    )
    validate_geometry_evidence(
        _load_json(
            work_dir / "fusion-kleinmodell-final.json",
            "FU14.fusion-kleinmodell-final.json",
        ),
        source,
        "kleinmodell",
        expected_build=build,
        expected_run=run,
        where="FU14.fusion-kleinmodell-final.json",
    )
    return {"source": source, "digest": digest, "start": start, "movement": movement}


def validate_abschluss(binding_path: Path, expected_id: str, worktree: Path, base=None) -> dict:
    binding = gate(binding_path, expected_id, base=base)
    plan_ordner = binding["plan_ordner"]
    source, digest = office_fu01_source(plan_ordner)

    fu13_commit = office_build_commit(plan_ordner, "FU13")
    head = read_head(worktree)
    if head != fu13_commit:
        _fail(
            "Zielworktree.HEAD",
            f"HEAD {head} entspricht nicht dem Buerosollwert {fu13_commit}",
        )

    archive = _archive_work(plan_ordner, "FU14")
    start = validate_live_start(
        _load_json(archive / "fusion-live-start.json", "abschluss.fusion-live-start.json"),
        expected_id,
        worktree,
        "FU13",
        require_ready=True,
        where="abschluss.fusion-live-start.json",
    )
    if start["buildCommit"] != fu13_commit:
        _fail(
            "abschluss.fusion-live-start.json.buildCommit",
            f"{start['buildCommit']} statt FU13-Commit {fu13_commit}",
        )
    build = start["buildCommit"]
    run = start["runId"]

    validate_movement_evidence(
        _load_json(archive / "fusion-bewegung.json", "abschluss.fusion-bewegung.json"),
        source,
        expected_build=build,
        expected_run=run,
        where="abschluss.fusion-bewegung.json",
    )
    validate_geometry_evidence(
        _load_json(
            archive / "fusion-schraubstock-final.json",
            "abschluss.fusion-schraubstock-final.json",
        ),
        source,
        "schraubstock",
        expected_build=build,
        expected_run=run,
        where="abschluss.fusion-schraubstock-final.json",
    )
    validate_geometry_evidence(
        _load_json(
            archive / "fusion-kleinmodell-final.json",
            "abschluss.fusion-kleinmodell-final.json",
        ),
        source,
        "kleinmodell",
        expected_build=build,
        expected_run=run,
        where="abschluss.fusion-kleinmodell-final.json",
    )

    # The earlier FU07 wave keeps its own evidence archive.  Its paths refer
    # to the earlier FU06B worktree, so they are validated in the FU07 card,
    # not against the current target worktree here.

    return {"source": source, "digest": digest, "start": start, "buildCommit": build, "runId": run}


# ---------------------------------------------------------------------------
# Binding gate
# ---------------------------------------------------------------------------


def _is_reparse_point(path: Path) -> bool:
    try:
        stat_result = os.lstat(str(path))
    except OSError:
        return False
    if os.name == "nt":
        attributes = getattr(stat_result, "st_file_attributes", 0)
        return bool(attributes & 0x400)  # FILE_ATTRIBUTE_REPARSE_POINT
    return os.path.islink(str(path))


def _check_components_without_reparse(base: Path, target: Path, where: str) -> None:
    base_abs = os.path.abspath(str(base))
    target_abs = os.path.abspath(str(target))
    try:
        relative = os.path.relpath(target_abs, base_abs)
    except ValueError:
        _fail(where, f"Pfad liegt ausserhalb von {base}")
    if relative == os.pardir or relative.startswith(os.pardir + os.sep):
        _fail(where, f"Pfad liegt ausserhalb von {base}")
    current = base_abs
    for part in relative.split(os.sep):
        if part in ("", "."):
            continue
        current = os.path.join(current, part)
        if _is_reparse_point(Path(current)):
            _fail(where, f"Reparse Point im Pfad: {current}")


def _check_canonical_membership(child: Path, root: Path, where: str) -> None:
    real_child = os.path.realpath(os.path.abspath(str(child)))
    real_root = os.path.realpath(os.path.abspath(str(root)))
    try:
        common = os.path.commonpath([real_child, real_root])
    except ValueError:
        _fail(where, f"Pfad liegt nicht unter {root}")
    if os.path.normcase(common) != os.path.normcase(real_root):
        _fail(where, f"Pfad liegt nicht unter {root}")


def gate(binding_path, expected_id: str, base=None) -> dict:
    expected_id = _nonempty_str(expected_id, "erwartete Import-ID")
    base_path = Path(base) if base is not None else IMPORT_BASE
    binding_path = Path(binding_path)
    bindings_root = base_path / "bindungen"

    if binding_path.name != "auftrag.json":
        _fail("gate", f"Bindungsdatei muss auftrag.json sein: {binding_path}")
    if not binding_path.is_file():
        _fail("gate", f"Bindungsdatei fehlt: {binding_path}")
    expected_parent = (bindings_root / expected_id).resolve() if (bindings_root / expected_id).exists() else bindings_root / expected_id
    try:
        if os.path.normcase(os.path.abspath(str(binding_path.parent))) != os.path.normcase(
            os.path.abspath(str(expected_parent))
        ):
            _fail("gate", "Bindungsdatei liegt nicht im erwarteten ID-Ordner")
    except OSError:
        _fail("gate", "Bindungsordner nicht pruefbar")

    _check_components_without_reparse(bindings_root, binding_path, "gate.Bindung")
    _check_canonical_membership(binding_path, bindings_root, "gate.Bindung")

    document = _obj(_load_json(binding_path, "gate.auftrag.json"), "gate.auftrag.json")
    bound_id = _nonempty_str(document.get("id"), "gate.auftrag.json.id")
    if bound_id != expected_id:
        _fail("gate.auftrag.json.id", f"gebundene ID {bound_id!r} statt {expected_id!r}")
    plan_pfad = _abs_path(document.get("plan_pfad"), "gate.auftrag.json.plan_pfad")
    plan_ordner = _abs_path(document.get("plan_ordner"), "gate.auftrag.json.plan_ordner")
    if os.path.normcase(os.path.abspath(str(plan_ordner))) != os.path.normcase(
        os.path.abspath(str(plan_pfad.parent))
    ):
        _fail("gate.auftrag.json.plan_pfad", "PLAN.md liegt nicht im kanonischen Planordner")
    if plan_pfad.name != "PLAN.md":
        _fail("gate.auftrag.json.plan_pfad", "PLAN.md erwartet")
    _check_components_without_reparse(base_path, plan_ordner, "gate.Planordner")
    _check_components_without_reparse(base_path, plan_pfad, "gate.PLAN.md")
    _check_canonical_membership(plan_ordner, base_path, "gate.Planordner")
    _check_canonical_membership(plan_pfad, base_path, "gate.PLAN.md")
    if not plan_ordner.is_dir():
        _fail("gate.Planordner", f"Planordner fehlt: {plan_ordner}")
    if not plan_pfad.is_file():
        _fail("gate.PLAN.md", f"PLAN.md fehlt: {plan_pfad}")
    _iso_datetime(document.get("gebunden_am"), "gate.auftrag.json.gebunden_am")
    _nonempty_str(document.get("aussteller"), "gate.auftrag.json.aussteller")

    # Companion files must not redirect the binding.
    for companion_name in ("startpruefung.json", "importquittung.json"):
        companion = binding_path.parent / companion_name
        if not companion.exists():
            continue
        companion_doc = _obj(
            _load_json(companion, f"gate.{companion_name}"), f"gate.{companion_name}"
        )
        for key in ("id", "plan_pfad", "plan_ordner"):
            if key not in companion_doc:
                continue
            actual = companion_doc.get(key)
            expected = document.get(key)
            if key == "id":
                matches = actual == expected
            elif isinstance(actual, str) and isinstance(expected, str):
                matches = os.path.normcase(os.path.abspath(actual)) == os.path.normcase(
                    os.path.abspath(expected)
                )
            else:
                matches = actual == expected
            if not matches:
                _fail(
                    f"gate.{companion_name}.{key}",
                    "weicht von der geschuetzten Bindung ab",
                )

    return {
        "binding": document,
        "binding_path": binding_path,
        "plan_ordner": plan_ordner,
        "plan_pfad": plan_pfad,
    }


def gate_fu01(binding_path, expected_id: str, base=None) -> dict:
    binding = gate(binding_path, expected_id, base=base)
    plan_ordner = binding["plan_ordner"]
    stand = _load_autopilot(plan_ordner)
    waves = _arr(stand.get("fertige_wellen"), "autopilot-stand.fertige_wellen")
    normalised = []
    for wave in waves:
        if not isinstance(wave, str):
            _fail("autopilot-stand.fertige_wellen", "nur Zeichenketten erwartet")
        normalised.append(wave.strip())
    if WAVE_0B not in normalised:
        _fail(
            "autopilot-stand.fertige_wellen",
            f"Welle {WAVE_0B!r} fehlt; FU01 bleibt gesperrt",
        )
    record = _obj(
        _obj(stand.get("abschluss_abnahmen", {}), "autopilot-stand.abschluss_abnahmen").get("FU00B"),
        "autopilot-stand.abschluss_abnahmen.FU00B",
    )
    if record.get("ok") is not True:
        _fail("autopilot-stand.abschluss_abnahmen.FU00B.ok", "muss true sein")
    exit_code = record.get("test_exit")
    if isinstance(exit_code, bool) or not isinstance(exit_code, int) or exit_code != 0:
        _fail(
            "autopilot-stand.abschluss_abnahmen.FU00B.test_exit",
            "muss Ganzzahl 0 sein",
        )
    evidence_path = (
        plan_ordner / "rueckgaben" / "fu00b-laufdaten" / "rueckgabe" / "fusion-zugang.json"
    )
    validate_fu00b(
        _load_json(evidence_path, "gate-fu01.fusion-zugang.json"),
        "gate-fu01.fusion-zugang.json",
    )
    return binding


# ---------------------------------------------------------------------------
# Git helpers
# ---------------------------------------------------------------------------


def read_head(worktree: Path) -> str:
    worktree = Path(worktree)
    try:
        result = subprocess.run(
            ["git", "-C", str(worktree), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if result.returncode == 0:
            value = result.stdout.strip()
            if COMMIT_RE.match(value):
                return value.lower()
    except (OSError, subprocess.SubprocessError):
        pass
    # Fallback: read .git/HEAD directly (detached HEAD or ref).
    git_path = worktree / ".git"
    if git_path.is_file():
        text = git_path.read_text(encoding="utf-8", errors="replace").strip()
        if text.startswith("gitdir:"):
            git_path = (worktree / text.split(":", 1)[1].strip()).resolve()
    head_path = git_path / "HEAD"
    if not head_path.is_file():
        _fail("Zielworktree", f"HEAD nicht lesbar: {head_path}")
    text = head_path.read_text(encoding="utf-8", errors="replace").strip()
    if text.startswith("ref:"):
        ref_path = git_path / text.split(":", 1)[1].strip()
        if not ref_path.is_file():
            _fail("Zielworktree", f"HEAD-Referenz fehlt: {ref_path}")
        text = ref_path.read_text(encoding="utf-8", errors="replace").strip()
    if not COMMIT_RE.match(text):
        _fail("Zielworktree", "HEAD ist kein 40-stelliger Commit")
    return text.lower()


def _run_command(args, cwd: Path, *, timeout: int, env=None) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            args,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
            check=False,
        )
    except FileNotFoundError as error:
        raise EvidenceError(f"Befehl nicht gefunden: {args[0]} ({error})") from error
    except subprocess.TimeoutExpired as error:
        raise EvidenceError(f"Befehl nach {timeout} s abgebrochen: {' '.join(args)}") from error


def _node_env() -> dict:
    environment = os.environ.copy()
    node_path = "C:\\dev\\n22"
    current = environment.get("PATH", "")
    if node_path.lower() not in current.lower():
        environment["PATH"] = node_path + ";" + current
    return environment


def _git_status_clean(worktree: Path) -> None:
    result = _run_command(
        ["git", "-C", str(worktree), "status", "--porcelain", "--untracked-files=normal"],
        worktree,
        timeout=60,
    )
    if result.returncode != 0:
        raise EvidenceError(f"git status fehlgeschlagen: {result.stderr.strip()}")
    if result.stdout.strip():
        raise EvidenceError(
            "Arbeitsbaum ist nicht sauber; Build/Registrierung wird gesperrt:\n"
            + result.stdout.strip()
        )


# ---------------------------------------------------------------------------
# Build / desktop / live modes
# ---------------------------------------------------------------------------


def _remove_path(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def _build_artifact(worktree: Path) -> str:
    worktree = Path(worktree)
    _git_status_clean(worktree)
    head = read_head(worktree)
    dist_dir = worktree / "dist"
    if dist_dir.exists():
        raise EvidenceError(f"Vorhandene fremde Buildausgabe blockiert: {dist_dir}")
    result = _run_command(
        ["cmd.exe", "/d", "/c", "npm.cmd", "run", "build"],
        worktree,
        timeout=2700,
        env=_node_env(),
    )
    if result.returncode != 0:
        raise EvidenceError(
            "npm run build fehlgeschlagen:\n"
            + (result.stdout or "")[-4000:]
            + (result.stderr or "")[-4000:]
        )
    index = dist_dir / "index.html"
    if not index.is_file():
        raise EvidenceError(f"Geprueftes Buildartefakt fehlt: {index}")
    return head


def run_build(worktree: Path) -> str:
    worktree = Path(worktree)
    head = _build_artifact(worktree)
    # build only supplies a verified commit; remove its own temporary dist.
    _remove_path(worktree / "dist")
    print(f"BUILD COMMIT {head}")
    return head


def run_desktop(worktree: Path) -> None:
    worktree = Path(worktree)
    output_dir = worktree / "work" / "cad-v011"
    if output_dir.exists():
        raise EvidenceError(f"Vorhandene fremde Ausgabe blockiert: {output_dir}")
    created = False
    try:
        build = _run_command(
            ["cmd.exe", "/d", "/c", "npm.cmd", "run", "build:cad-app-proof"],
            worktree,
            timeout=1800,
            env=_node_env(),
        )
        if build.returncode != 0:
            raise EvidenceError(
                "CAD-App-Proof-Build fehlgeschlagen:\n"
                + (build.stdout or "")[-4000:]
                + (build.stderr or "")[-4000:]
            )
        created = output_dir.exists()
        test_file = worktree / "tests" / "cad-app-fusion-export-desktop.cjs"
        if not test_file.is_file():
            raise EvidenceError(f"CAD-Electron-Test fehlt: {test_file}")
        electron = worktree / "node_modules" / ".bin" / "electron.cmd"
        if electron.is_file():
            command = ["cmd.exe", "/d", "/c", str(electron), str(test_file)]
        else:
            command = ["cmd.exe", "/d", "/c", "npx.cmd", "electron", str(test_file)]
        result = _run_command(command, worktree, timeout=2700, env=_node_env())
        if result.returncode != 0:
            raise EvidenceError(
                "CAD-Electron-Test fehlgeschlagen:\n"
                + (result.stdout or "")[-4000:]
                + (result.stderr or "")[-4000:]
            )
    finally:
        if created and output_dir.exists():
            _remove_path(output_dir)


MONITOR_SCRIPT = r"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path

state_path = Path(sys.argv[1])
appdata = Path(sys.argv[2])
worktree = Path(sys.argv[3])
environment = os.environ.copy()
environment["APPDATA"] = str(appdata)
started = time.strftime("%Y-%m-%dT%H:%M:%S%z")
process = subprocess.Popen(
    ["cmd.exe", "/d", "/c", "npm.cmd", "start"],
    cwd=str(worktree),
    env=environment,
)
exit_code = process.wait()
ended = time.strftime("%Y-%m-%dT%H:%M:%S%z")
cleanup = {}
for key, path in (("dist", worktree / "dist"), ("appdata", appdata), ("daten", worktree / "Daten")):
    try:
        if path.exists():
            shutil.rmtree(path, ignore_errors=True)
        cleanup[key] = not path.exists()
    except OSError:
        cleanup[key] = False
state = {
    "pid": process.pid,
    "exitCode": exit_code,
    "startedAt": started,
    "endedAt": ended,
    "cleanup": cleanup,
}
state_path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
"""


def run_live(binding_path, expected_id: str, build_card: str) -> str:
    binding = gate(binding_path, expected_id)
    plan_ordner = binding["plan_ordner"]
    worktree = Path.cwd()
    release_commit = office_build_commit(plan_ordner, build_card)
    head = read_head(worktree)
    if head != release_commit:
        raise EvidenceError(
            f"HEAD {head} entspricht nicht dem freigegebenen {build_card}-Commit {release_commit}"
        )
    for relative in ("dist", "Daten", "work/fusion-qa/appdata", "work/fusion-qa/modelle"):
        existing = worktree / relative
        if existing.exists():
            raise EvidenceError(f"Vorhandene fremde Ausgabe blockiert: {existing}")
    build = _build_artifact(worktree)
    appdata = worktree / "work" / "fusion-qa" / "appdata"
    appdata.mkdir(parents=True, exist_ok=True)
    run_id = uuid.uuid4().hex
    evidence_dir = worktree / "work" / "rueckgabe"
    evidence_dir.mkdir(parents=True, exist_ok=True)
    start_path = evidence_dir / "fusion-live-start.json"
    started = datetime.now(timezone.utc).isoformat()
    _write_json(
        start_path,
        {
            "auftragId": expected_id,
            "buildCommit": build,
            "runId": run_id,
            "buildCard": build_card,
            "startedAt": started,
            "status": "running",
        },
    )
    monitor_path = worktree / "work" / "fusion-qa" / "live-monitor.py"
    monitor_path.parent.mkdir(parents=True, exist_ok=True)
    monitor_path.write_text(MONITOR_SCRIPT, encoding="utf-8")
    state_path = evidence_dir / "fusion-live-process.json"
    if state_path.exists():
        state_path.unlink()
    subprocess.Popen(
        [sys.executable, str(monitor_path), str(state_path), str(appdata), str(worktree)],
        cwd=str(worktree),
        env=_node_env(),
        close_fds=True,
    )
    print(f"LIVE RUN {run_id}")
    return run_id


def finish_live(binding_path, expected_id: str, phase: str) -> None:
    binding = gate(binding_path, expected_id)
    worktree = Path.cwd()
    evidence_dir = worktree / "work" / "rueckgabe"
    start_path = evidence_dir / "fusion-live-start.json"
    start = _obj(
        _load_json(start_path, "finish-live.fusion-live-start.json"),
        "finish-live.fusion-live-start.json",
    )
    if start.get("auftragId") != expected_id:
        _fail("finish-live.fusion-live-start.json.auftragId", "passt nicht zur Bindung")

    if phase == "paths":
        observations = _obj(
            _load_json(
                evidence_dir / "fusion-live-observations.json",
                "finish-live.fusion-live-observations.json",
            ),
            "finish-live.fusion-live-observations.json",
        )
        run = _nonempty_str(observations.get("runId"), "finish-live.observations.runId")
        if run != start.get("runId"):
            _fail("finish-live.observations.runId", "passt nicht zum reservierten Lauf")
        build = _commit(start.get("buildCommit"), "finish-live.buildCommit")
        paths = validate_live_paths(
            observations, worktree, build, "finish-live.observations", require_dist=True
        )
        start["paths"] = paths
        start["pathsConfirmed"] = True
        _write_json(start_path, start)
        print("PATHS CONFIRMED")
        return

    if phase != "final":
        raise EvidenceError(f"finish-live: unbekannte Phase {phase!r}")

    process_state = _wait_process_state(evidence_dir, timeout=110)
    cleanup = _obj(
        _load_json(
            evidence_dir / "fusion-cleanup.json",
            "finish-live.fusion-cleanup.json",
        ),
        "finish-live.fusion-cleanup.json",
    )
    status, reason = compute_final_status(start, process_state, cleanup, worktree)
    start["status"] = status
    if status == "ready":
        start.pop("reason", None)
    else:
        start["reason"] = reason
    _write_json(start_path, start)
    if status != "ready":
        raise EvidenceError(f"Live-Lauf nicht ready: {reason}")
    print("READY")


def _wait_process_state(evidence_dir: Path, timeout: int) -> dict:
    state_path = evidence_dir / "fusion-live-process.json"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if state_path.is_file():
            return _obj(
                _load_json(state_path, "finish-live.fusion-live-process.json"),
                "finish-live.fusion-live-process.json",
            )
        time.sleep(0.5)
    _fail("finish-live.fusion-live-process.json", f"Prozessende nicht binnen {timeout} s belegt")


def compute_final_status(start: dict, process_state: dict, cleanup: dict, worktree: Path) -> tuple:
    build = start.get("buildCommit")
    if not isinstance(build, str) or not COMMIT_RE.match(build):
        return "aborted", "buildCommit fehlt oder ist ungueltig"
    if start.get("pathsConfirmed") is not True:
        return "aborted", "Pfadbestaetigung fehlt"
    try:
        validate_live_paths(start.get("paths"), worktree, build.lower(), "final.paths")
    except EvidenceError as error:
        return "aborted", str(error)
    exit_code = process_state.get("exitCode")
    if isinstance(exit_code, bool) or not isinstance(exit_code, int) or exit_code != 0:
        return "aborted", "Prozess wurde nicht normal beendet"
    if not _iso_value_ok(process_state.get("endedAt")):
        return "aborted", "Prozessende ohne gueltigen Zeitpunkt"
    for key in ("dist", "appdata", "daten"):
        if cleanup.get(key) is not True:
            return "aborted", f"Bereinigung {key} fehlt"
    for relative in ("dist", "Daten", "work/fusion-qa/appdata", "work/fusion-qa/modelle"):
        if (Path(worktree) / relative).exists():
            return "aborted", f"Pruefartefakt nicht entfernt: {relative}"
    if cleanup.get("registrationRemoved") is not True:
        return "aborted", "eigene Fusion-Registrierung nicht entfernt"
    before = cleanup.get("registrationBefore")
    after = cleanup.get("registrationAfter")
    if not isinstance(before, list) or not isinstance(after, list):
        return "aborted", "Registrierungslisten fehlen"
    if [str(item) for item in before] != [str(item) for item in after]:
        return "aborted", "Fusion-Registrierungsliste wurde nicht wiederhergestellt"
    if cleanup.get("modelleRemoved") is not True:
        return "aborted", "eigene Modelldateien nicht entfernt"
    return "ready", ""


def _iso_value_ok(value) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return parsed.tzinfo is not None


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------


def _work_dir() -> Path:
    return Path.cwd() / "work" / "rueckgabe"


def run_card(mode: str, binding_path, expected_id: str) -> None:
    if mode == "FU00B":
        gate(binding_path, expected_id)
        validate_fu00b(
            _load_json(_work_dir() / "fusion-zugang.json", "FU00B.fusion-zugang.json"),
            "FU00B.fusion-zugang.json",
        )
        print("OK FU00B")
        return
    if mode == "FU01":
        binding = gate_fu01(binding_path, expected_id)
        source, digest = validate_fu01_local(_work_dir(), "FU01")
        plan_reference = _plan_reference_sha(binding["plan_ordner"])
        if source["referenceModelSha256"] != plan_reference:
            _fail(
                "FU01.modellreferenz.json.referenceModelSha256",
                "weicht vom Buerosollwert in PLAN.md ab",
            )
        print("OK FU01")
        print(f"FU01 SHA256 {digest}")
        return
    if mode == "FU02":
        binding = gate(binding_path, expected_id)
        source, _ = office_fu01_source(binding["plan_ordner"])
        validate_fu02(
            _load_json(_work_dir() / "fusion-vorprobe.json", "FU02.fusion-vorprobe.json"),
            source,
            "FU02.fusion-vorprobe.json",
        )
        print("OK FU02")
        return
    if mode == "FU07":
        binding = gate(binding_path, expected_id)
        validate_fu07(_work_dir(), binding["plan_ordner"], Path.cwd(), expected_id)
        print("OK FU07")
        return
    if mode == "FU14":
        binding = gate(binding_path, expected_id)
        validate_fu14(_work_dir(), binding["plan_ordner"], Path.cwd(), expected_id)
        print("OK FU14")
        return
    raise EvidenceError(f"unbekannte Karten-ID {mode!r}")


def main(argv) -> int:
    if len(argv) < 2:
        print(
            "Aufruf: fusion-office-evidence.py <modus> [bindung] [id] [phase/buildCard]",
            file=sys.stderr,
        )
        return 2
    mode = argv[1]
    try:
        if mode == "--self-test":
            self_test()
            return 0
        if mode in ("build",):
            run_build(Path.cwd())
            return 0
        if mode == "desktop":
            run_desktop(Path.cwd())
            print("OK desktop")
            return 0
        if mode in ("gate", "gate-fu01", "FU00B", "FU01", "FU02", "FU07", "FU14", "abschluss"):
            if len(argv) != 4:
                raise EvidenceError(f"{mode}: Bindungsdatei und erwartete ID erwartet")
            binding_path, expected_id = argv[2], argv[3]
            if mode == "gate":
                binding = gate(binding_path, expected_id)
                print(f"OK gate {binding['binding']['id']} {binding['plan_ordner']}")
            elif mode == "gate-fu01":
                binding = gate_fu01(binding_path, expected_id)
                print(f"OK gate-fu01 {binding['binding']['id']}")
            elif mode == "abschluss":
                result = validate_abschluss(binding_path, expected_id, Path.cwd())
                print(f"OK abschluss {result['runId']}")
            else:
                run_card(mode, binding_path, expected_id)
            return 0
        if mode == "live":
            if len(argv) != 5:
                raise EvidenceError("live: Bindungsdatei, erwartete ID und Build-Karte erwartet")
            run_live(argv[2], argv[3], argv[4])
            return 0
        if mode == "finish-live":
            if len(argv) != 5:
                raise EvidenceError("finish-live: Bindungsdatei, erwartete ID und Phase erwartet")
            finish_live(argv[2], argv[3], argv[4])
            return 0
        raise EvidenceError(f"unbekannter Modus {mode!r}")
    except EvidenceError as error:
        print(f"FEHLER: {error}", file=sys.stderr)
        return 1


# ---------------------------------------------------------------------------
# Self test
# ---------------------------------------------------------------------------

SMALL_MODEL_BYTES = b"FORMNARO-FU01-SYNTHETIC-KLEINMODELL\x00\x01"
SMALL_MODEL_SHA = _sha256_bytes(SMALL_MODEL_BYTES)
REFERENCE_MODEL_SHA = "d20d64d428aa19057b10a467d2d4616d939aa0f31092d250d65b307accaa38b8"


def _frame(origin=(0.0, 0.0, 0.0), x_axis=(1.0, 0.0, 0.0), y_axis=(0.0, 1.0, 0.0)) -> dict:
    return {
        "origin": list(origin),
        "xAxis": list(x_axis),
        "yAxis": list(y_axis),
    }


IDENTITY_MATRIX = [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
    [0.0, 0.0, 0.0, 1.0],
]


def make_fu01_document() -> dict:
    occurrence_ids = [
        "occ_base",
        "occ_body_a",
        "occ_body_b",
        "occ_vise_fixed",
        "occ_vise_move",
        "occ_spindle_leaf",
        "occ_slider_leaf",
    ]
    paths = {
        "occ_base": [],
        "occ_body_a": ["grp_outer"],
        "occ_body_b": ["grp_outer"],
        "occ_vise_fixed": ["grp_vise"],
        "occ_vise_move": ["grp_vise"],
        "occ_spindle_leaf": ["grp_spindle", "grp_vise"],
        "occ_slider_leaf": ["grp_slider", "grp_vise"],
    }
    groups = [
        {"id": "grp_outer", "anchorOccurrenceId": "occ_body_a", "ancestorLevels": 1, "worldTransform": copy.deepcopy(IDENTITY_MATRIX)},
        {"id": "grp_vise", "anchorOccurrenceId": "occ_vise_fixed", "ancestorLevels": 1, "worldTransform": copy.deepcopy(IDENTITY_MATRIX)},
        {"id": "grp_spindle", "anchorOccurrenceId": "occ_spindle_leaf", "ancestorLevels": 1, "worldTransform": copy.deepcopy(IDENTITY_MATRIX)},
        {"id": "grp_slider", "anchorOccurrenceId": "occ_slider_leaf", "ancestorLevels": 1, "worldTransform": copy.deepcopy(IDENTITY_MATRIX)},
    ]
    joints = [
        {
            "id": "j_base",
            "name": "Feste Basis",
            "kind": "fixed",
            "parentOccurrenceId": "occ_base",
            "childOccurrenceId": "occ_vise_fixed",
            "parentFrame": _frame(),
            "childFrame": _frame(),
        },
        {
            "id": "j_rot",
            "name": "Spindeldrehung",
            "kind": "revolute",
            "parentOccurrenceId": "occ_vise_fixed",
            "childOccurrenceId": "grp_spindle",
            "parentFrame": _frame(),
            "childFrame": _frame(),
            "limits": {"min": -7.0, "max": 7.0},
        },
        {
            "id": "j_lin",
            "name": "Schlittenhub",
            "kind": "prismatic",
            "parentOccurrenceId": "occ_vise_fixed",
            "childOccurrenceId": "grp_slider",
            "parentFrame": _frame(),
            "childFrame": _frame(),
            "limits": {"min": -5.0, "max": 5.0},
        },
    ]
    pose_limits = {"j_rot": {"min": -7.0, "max": 7.0}, "j_lin": {"min": -5.0, "max": 5.0}}

    def pose(angle, rotary, linear, spindle_rot, slider_z):
        return {
            "angleDeltaDeg": angle,
            "rotaryRad": rotary,
            "linearMm": linear,
            "basePositionMm": [0.0, 0.0, 0.0],
            "groups": {
                "grp_spindle": {"positionMm": [0.0, 0.0, 0.0], "rotationDeg": spindle_rot},
                "grp_slider": {"positionMm": [10.0, 0.0, slider_z], "rotationDeg": 0.0},
            },
            "limits": copy.deepcopy(pose_limits),
        }

    document = {
        "referenceModelSha256": REFERENCE_MODEL_SHA,
        "smallModelSha256": SMALL_MODEL_SHA,
        "measurementAxis": "Z",
        "models": {
            "kleinmodell": {
                "bodiesByOccurrence": {"occ_body_a": 1, "occ_body_b": 2},
                "positionMeasurementsMm": {
                    "ref_k1": [0.0, 0.0, 0.0],
                    "ref_k2": [10.0, 0.0, 0.0],
                    "ref_k3": [10.0, 10.0, 0.0],
                },
                "dimensionMeasurementsMm": {"mass_k1": 10.0, "mass_k2": 20.0, "mass_k3": 5.0},
                "rotationMeasurementsDeg": {"ref_k1": 0.0, "ref_k2": 90.0, "ref_k3": 180.0},
                "measurementAxis": "Z",
            },
            "schraubstock": {
                "bodiesByOccurrence": {"occ_vise_fixed": 1, "occ_vise_move": 1},
                "positionMeasurementsMm": {
                    "ref_s1": [0.0, 0.0, 0.0],
                    "ref_s2": [0.0, 0.0, 30.0],
                    "ref_s3": [20.0, 0.0, 0.0],
                },
                "dimensionMeasurementsMm": {
                    "mass_s1": 20.0,
                    "mass_s2": 20.0,
                    "mass_s3": 10.0,
                    "mass_s_gewinde": 8.0,
                },
                "rotationMeasurementsDeg": {"ref_s1": 0.0, "ref_s2": 0.0, "ref_s3": 90.0},
                "measurementAxis": "Z",
            },
        },
        "occurrenceIds": occurrence_ids,
        "occurrencePaths": paths,
        "groups": groups,
        "joints": joints,
        "motionGroupIds": ["grp_spindle", "grp_slider"],
        "motionAxes": {"grp_spindle": [0.0, 0.0, 1.0], "grp_slider": [0.0, 0.0, 1.0]},
        "fixedBaseId": "occ_base",
        "screwDrives": [
            {
                "id": "sd_main",
                "rotaryJointId": "j_rot",
                "linearJointId": "j_lin",
                "leadMmPerTurn": 3.0,
                "direction": 1,
            }
        ],
        "spindleOccurrenceId": "occ_spindle_leaf",
        "sliderOccurrenceId": "occ_slider_leaf",
        "bidirectionalPose": {
            "start": pose(0.0, 0.0, 0.0, 0.0, 0.0),
            "plus": pose(360.0, 2 * math.pi, 3.0, 360.0, 3.0),
            "minus": pose(-360.0, -2 * math.pi, -3.0, -360.0, -3.0),
            "return": pose(0.0, 0.0, 0.0, 0.0, 0.0),
        },
        "exportPose": {
            "direction": 1,
            "jointValuesMmRad": {"j_rot": 0.0, "j_lin": 0.0},
            "measurePoints": [
                {"id": "mp_spindle", "referenceMm": [0.0, 0.0, 0.0]},
                {"id": "mp_slider", "referenceMm": [10.0, 0.0, 0.0]},
            ],
            "steps": [
                "Kopie der vereinbarten FNPACK oeffnen",
                "Spindel und Schlitten auf die Exportpose stellen",
                "Istwerte der Ausgangspose messen",
            ],
        },
        "reachableLimits": {
            "plus": {"j_rot": 7.0, "j_lin": 5.0},
            "minus": {"j_rot": -7.0, "j_lin": -5.0},
        },
        "hiddenLimits": [{"jointId": "j_lin", "bound": "min", "value": -5.0}],
    }
    return document


def _write_fu01(work_dir: Path, document: dict) -> None:
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    (work_dir / "fusion-kleinmodell.fnpack").write_bytes(SMALL_MODEL_BYTES)
    _write_json(work_dir / "modellreferenz.json", document)
    raw = (work_dir / "modellreferenz.json").read_bytes()
    digest = _sha256_bytes(raw)
    (work_dir / "modellreferenz.sha256").write_text(digest + "  modellreferenz.json\n", encoding="utf-8")
    (work_dir / "RUECKGABE.md").write_text(
        "# Rueckgabe\n\nErgebnis: FU01\n\nFU01 SHA256 " + digest + "\n",
        encoding="utf-8",
    )


def _make_plan(plan_ordner: Path, source_digest: str) -> None:
    plan_ordner = Path(plan_ordner)
    (plan_ordner / "rueckgaben").mkdir(parents=True, exist_ok=True)
    (plan_ordner / "PLAN.md").write_text(
        "# Plan\n\nreferenceModelSha256 (Buerosollwert): `" + REFERENCE_MODEL_SHA + "`\n",
        encoding="utf-8",
    )
    _write_json(
        plan_ordner / "autopilot-stand.json",
        {
            "welle_idx": 1,
            "phase": "welle",
            "nacharbeit": {},
            "fertige_wellen": [WAVE_0B],
            "gestartet": [],
            "abschluss_abnahmen": {
                "FU00B": {"ok": True, "test_exit": 0, "test_zeile": "OK FU00B"},
                "FU01": {
                    "ok": True,
                    "test_exit": 0,
                    "test_zeile": "FU01 SHA256 " + source_digest,
                },
            },
        },
    )


def _archive_source(plan_ordner: Path, document: dict) -> tuple:
    archive = _archive_work(plan_ordner, "FU01")
    _write_fu01(archive, document)
    digest = _sha256_bytes((archive / "modellreferenz.json").read_bytes())
    _make_plan(plan_ordner, digest)
    return archive, digest


def _make_worktree(root: Path, commit: str) -> tuple:
    root = Path(root)
    (root / ".git").mkdir(parents=True, exist_ok=True)
    (root / ".git" / "HEAD").write_text(commit + "\n", encoding="utf-8")
    dist_index = root / "dist" / "index.html"
    dist_index.parent.mkdir(parents=True, exist_ok=True)
    dist_index.write_text("<!doctype html><title>Formnaro</title>\n", encoding="utf-8")
    adapter = root / "adapters" / "FormnaroExchangeG1" / "FormnaroExchangeG1.py"
    adapter.parent.mkdir(parents=True, exist_ok=True)
    adapter.write_text("# FormnaroExchangeG1\n", encoding="utf-8")
    return dist_index, adapter


def _make_live_start(
    expected_id: str,
    build_card: str,
    commit: str,
    run_id: str,
    dist_index: Path,
    adapter: Path,
    *,
    status: str = "ready",
) -> dict:
    return {
        "auftragId": expected_id,
        "buildCommit": commit,
        "runId": run_id,
        "buildCard": build_card,
        "startedAt": "2026-12-05T20:00:00+01:00",
        "status": status,
        "process": {
            "pid": 4242,
            "exitCode": 0,
            "endedAt": "2026-12-05T20:30:00+01:00",
        },
        "pathsConfirmed": True,
        "paths": {
            "distIndex": str(dist_index),
            "adapterPath": str(adapter),
            "adapterSha256": _sha256_file(adapter, "adapter"),
            "adapterGitHead": commit,
            "loadedUrl": dist_index.as_uri(),
        },
        "cleanup": {
            "dist": True,
            "appdata": True,
            "daten": True,
            "registrationRemoved": True,
            "modelleRemoved": True,
        },
    }


def _geometry_doc(source: dict, kind: str, build: str, run: str) -> dict:
    model = source["models"][kind]
    document = {
        "fusionVersion": "Fusion 360 2.0.20000",
        "buildCommit": build,
        "runId": run,
        "sourceModelSha256": source["referenceModelSha256"],
        "bodiesByOccurrence": copy.deepcopy(model["bodiesByOccurrence"]),
        "positionMeasurementsMm": copy.deepcopy(model["positionMeasurementsMm"]),
        "dimensionMeasurementsMm": copy.deepcopy(model["dimensionMeasurementsMm"]),
        "rotationMeasurementsDeg": copy.deepcopy(model["rotationMeasurementsDeg"]),
        "treeOk": True,
    }
    if kind == "kleinmodell":
        document["smallModelSha256"] = source["smallModelSha256"]
        document["sharedDefinitionOk"] = True
        document["sameNameSeparateOk"] = True
        document["cancelOk"] = True
        document["corruptOk"] = True
    else:
        document["threadGeometryOk"] = True
    return document


def _make_limit_checks(source: dict) -> list:
    return [
        {"jointId": "j_lin", "bound": "max", "setup": "coupled", "requested": 5.5, "observed": 5.0, "beforeAttempt": 3.0, "rejected": False},
        {"jointId": "j_lin", "bound": "min", "setup": "coupled", "requested": -5.5, "observed": -5.0, "beforeAttempt": -3.0, "rejected": False},
        {"jointId": "j_rot", "bound": "max", "setup": "coupled", "requested": 7.5, "observed": 7.0, "beforeAttempt": 6.0, "rejected": False},
        {"jointId": "j_rot", "bound": "min", "setup": "coupled", "requested": -7.5, "observed": -7.0, "beforeAttempt": -6.0, "rejected": False},
        {"jointId": "j_lin", "bound": "min", "setup": "isolated", "requested": -5.5, "observed": -5.0, "beforeAttempt": -5.0, "rejected": True},
    ]


def _make_motion_run(source: dict) -> dict:
    run = {
        "exportPoseObserved": copy.deepcopy(source["jointValues"]),
        "angleStepsDeg": {
            "plus": [0.0, 90.0, 180.0, 270.0, 360.0],
            "minus": [0.0, -90.0, -180.0, -270.0, -360.0],
        },
        "limitChecks": _make_limit_checks(source),
        "limits": copy.deepcopy(source["document"]["bidirectionalPose"]["start"]["limits"]),
    }
    for pose_name in ("start", "plus", "minus", "return"):
        expected = source["bidirectionalPose"][pose_name]
        run[pose_name] = {
            "angleDeltaDeg": {"start": 0.0, "plus": 360.0, "minus": -360.0, "return": 0.0}[pose_name],
            "rotaryRad": expected["rotaryRad"],
            "linearMm": expected["linearMm"],
            "basePositionMm": copy.deepcopy(expected["basePositionMm"]),
            "groups": copy.deepcopy(expected["groups"]),
        }
    return run


def _motion_doc(source: dict, build: str, run: str) -> dict:
    return {
        "fusionVersion": "Fusion 360 2.0.20000",
        "buildCommit": build,
        "runId": run,
        "nativeLinkOk": True,
        "reopenedOk": True,
        "beforeReopen": _make_motion_run(source),
        "afterReopen": _make_motion_run(source),
    }


def _write_archive(plan_ordner: Path, card_id: str, files: dict) -> Path:
    archive = _archive_work(plan_ordner, card_id)
    archive.mkdir(parents=True, exist_ok=True)
    for name, document in files.items():
        _write_json(archive / name, document)
    return archive


def _expect_error(callable_, needle: str, label: str) -> None:
    global _SELFTEST_NEGATIVES
    try:
        callable_()
    except EvidenceError as error:
        if needle not in str(error):
            raise AssertionError(f"{label}: Meldung ohne {needle!r}: {error}") from error
        _SELFTEST_NEGATIVES += 1
        return
    raise AssertionError(f"{label}: erwartete Ablehnung blieb aus")


def self_test() -> None:
    global _SELFTEST_NEGATIVES
    _SELFTEST_NEGATIVES = 0
    checks = []

    def check(name: str, callable_) -> None:
        callable_()
        checks.append(name)

    with tempfile.TemporaryDirectory(prefix="formnaro-fu00-") as temporary:
        root = Path(temporary)

        # --- FU00B ---------------------------------------------------------
        script = root / "fusion-adapter.py"
        script.write_text("# adapter\n", encoding="utf-8")
        fu00b = {
            "fusionVersion": "Fusion 360 2.0.20000",
            "scriptPath": str(script),
            "registered": True,
            "canRun": True,
            "probeDocumentClosed": True,
            "originalRegistrationPreserved": True,
            "temporaryRegistrationOk": True,
            "selectiveCleanupOk": True,
            "localF3dReopenOk": True,
        }
        check("FU00B gueltig", lambda: validate_fu00b(copy.deepcopy(fu00b)))
        broken = copy.deepcopy(fu00b)
        broken["canRun"] = False
        _expect_error(lambda: validate_fu00b(broken), "canRun", "FU00B falsches Flag")
        broken = copy.deepcopy(fu00b)
        broken["scriptPath"] = "relativ.py"
        _expect_error(lambda: validate_fu00b(broken), "absoluter Pfad", "FU00B relativer Pfad")
        broken = copy.deepcopy(fu00b)
        broken["fusionVersion"] = ""
        _expect_error(lambda: validate_fu00b(broken), "fusionVersion", "FU00B leere Version")

        # --- FU01 target source -------------------------------------------
        fu01_doc = make_fu01_document()
        check("FU01 gueltig", lambda: validate_fu01_document(copy.deepcopy(fu01_doc)))

        work01 = root / "local-fu01"
        _write_fu01(work01, copy.deepcopy(fu01_doc))
        check("FU01 Dateien und Hash", lambda: validate_fu01_local(work01))

        (work01 / "modellreferenz.sha256").write_text("0" * 64 + "\n", encoding="utf-8")
        _expect_error(lambda: validate_fu01_local(work01), "passt nicht zum Dokument", "FU01 falscher Hash")
        _write_fu01(work01, copy.deepcopy(fu01_doc))

        (work01 / "RUECKGABE.md").write_text("# ohne Hashzeile\n", encoding="utf-8")
        _expect_error(lambda: validate_fu01_local(work01), "Hashzeile", "FU01 fehlende Hashzeile")
        _write_fu01(work01, copy.deepcopy(fu01_doc))

        broken = copy.deepcopy(fu01_doc)
        broken["models"] = []
        _expect_error(lambda: validate_fu01_document(broken), "Objekt erwartet", "FU01 falscher Typ")

        broken = copy.deepcopy(fu01_doc)
        broken["models"]["kleinmodell"]["positionMeasurementsMm"]["ref_k1"] = [0.0, float("inf"), 0.0]
        _expect_error(lambda: validate_fu01_document(broken), "endlich", "FU01 unendliche Zahl")

        broken = copy.deepcopy(fu01_doc)
        broken["groups"][0]["worldTransform"][0][0] = 0.5
        _expect_error(lambda: validate_fu01_document(broken), "Einheitsvektor", "FU01 nicht starre Matrix")

        broken = copy.deepcopy(fu01_doc)
        broken["groups"][2]["anchorOccurrenceId"] = "occ_slider_leaf"
        _expect_error(lambda: validate_fu01_document(broken), "Ankerpfad", "FU01 falscher Gruppenanker")

        broken = copy.deepcopy(fu01_doc)
        broken["groups"][2]["id"] = "occ_body_a"
        _expect_error(lambda: validate_fu01_document(broken), "gleichzeitig Gruppe und Blatt", "FU01 Gruppen-/Blatt-ID")

        broken = copy.deepcopy(fu01_doc)
        broken["joints"][1]["limits"] = {"min": 1.0, "max": -1.0}
        _expect_error(lambda: validate_fu01_document(broken), "min darf nicht", "FU01 Grenzordnung")

        broken = copy.deepcopy(fu01_doc)
        broken["joints"][1]["kind"] = "prismatic"
        _expect_error(lambda: validate_fu01_document(broken), "rotaryJointId muss ein Drehgelenk", "FU01 Gelenktyp")

        broken = copy.deepcopy(fu01_doc)
        broken["screwDrives"][0]["leadMmPerTurn"] = 4.0
        _expect_error(lambda: validate_fu01_document(broken), "leadMmPerTurn", "FU01 falscher Vorschub")

        broken = copy.deepcopy(fu01_doc)
        broken["screwDrives"][0]["direction"] = 0
        _expect_error(lambda: validate_fu01_document(broken), "direction", "FU01 falsche Richtung")

        broken = copy.deepcopy(fu01_doc)
        broken["joints"][1]["childOccurrenceId"] = "occ_unknown"
        _expect_error(lambda: validate_fu01_document(broken), "unbekannter Endpunkt", "FU01 unbekannter Endpunkt")

        broken = copy.deepcopy(fu01_doc)
        broken["fixedBaseId"] = "grp_slider"
        _expect_error(lambda: validate_fu01_document(broken), "bewegt", "FU01 bewegte Basis")

        broken = copy.deepcopy(fu01_doc)
        broken["bidirectionalPose"]["plus"]["linearMm"] = 10.0
        _expect_error(lambda: validate_fu01_document(broken), "Schubgelenkgrenze", "FU01 Pose ausserhalb der Grenze")

        broken = copy.deepcopy(fu01_doc)
        broken["models"]["schraubstock"]["dimensionMeasurementsMm"] = {
            "mass_s1": 20.0,
            "mass_s2": 20.0,
            "mass_s3": 10.0,
        }
        _expect_error(lambda: validate_fu01_document(broken), "Gewinde", "FU01 fehlende Gewindemessstelle")

        # --- FU01 architecture fixture for later checks --------------------
        plan_ordner = root / "base" / "plan"
        archive01, digest01 = _archive_source(plan_ordner, copy.deepcopy(fu01_doc))
        source, resolved_digest = office_fu01_source(plan_ordner)
        if resolved_digest != digest01:
            raise AssertionError("FU01 Buerohash wurde nicht uebernommen")
        checks.append("FU01 Buerosollwert")

        # --- FU02 ----------------------------------------------------------
        fu02 = {
            "fusionVersion": "Fusion 360 2.0.20000",
            "placementsOk": True,
            "cancelOk": True,
            "corruptOk": True,
            "targetStepOk": True,
            "nativeMotionLinkOk": True,
            "localF3dReopenOk": True,
            "nestedNativeMotionOk": True,
            "nestedReopenOk": True,
            "nestedTravel": {
                "groupIds": list(source["motionGroupIds"]),
                "axes": {"grp_spindle": [0.0, 0.0, 1.0], "grp_slider": [0.0, 0.0, 1.0]},
                "limits": copy.deepcopy(source["document"]["bidirectionalPose"]["start"]["limits"]),
                "basePositionMm": [0.0, 0.0, 0.0],
                "beforeReopen": {
                    "baseStartMm": [0.0, 0.0, 0.0],
                    "baseEndMm": [0.0, 0.0, 0.0],
                    "plus": {"angleStepsDeg": [0.0, 90.0, 180.0, 270.0, 360.0], "strokeMm": 3.0},
                    "minus": {"angleStepsDeg": [0.0, -90.0, -180.0, -270.0, -360.0], "strokeMm": -3.0},
                },
                "afterReopen": {
                    "baseStartMm": [0.0, 0.0, 0.0],
                    "baseEndMm": [0.0, 0.0, 0.0],
                    "plus": {"angleStepsDeg": [0.0, 90.0, 180.0, 270.0, 360.0], "strokeMm": 3.0},
                    "minus": {"angleStepsDeg": [0.0, -90.0, -180.0, -270.0, -360.0], "strokeMm": -3.0},
                },
            },
        }
        check("FU02 gueltig", lambda: validate_fu02(copy.deepcopy(fu02), source))
        broken = copy.deepcopy(fu02)
        broken["nestedTravel"]["groupIds"] = ["grp_spindle", "grp_other"]
        _expect_error(lambda: validate_fu02(broken, source), "motionGroupIds", "FU02 falsche Gruppen-ID")
        broken = copy.deepcopy(fu02)
        broken["nestedTravel"]["axes"]["grp_spindle"] = [0.0, 1.0, 0.0]
        _expect_error(lambda: validate_fu02(broken, source), "Achse", "FU02 falsche Achse")
        broken = copy.deepcopy(fu02)
        broken["nestedTravel"]["beforeReopen"]["plus"]["strokeMm"] = 3.4
        _expect_error(lambda: validate_fu02(broken, source), "Hub", "FU02 falscher Hub")
        broken = copy.deepcopy(fu02)
        broken["nestedTravel"]["afterReopen"]["minus"]["angleStepsDeg"] = [0.0, -90.0, -280.0, -270.0, -360.0]
        _expect_error(lambda: validate_fu02(broken, source), "Schrittweite", "FU02 falsche Winkelschritte")
        broken = copy.deepcopy(fu02)
        broken["nestedTravel"]["beforeReopen"]["baseEndMm"] = [0.2, 0.0, 0.0]
        _expect_error(lambda: validate_fu02(broken, source), "Basis", "FU02 bewegte Basis")

        # --- FU07 ----------------------------------------------------------
        commit06 = "a" * 40
        run07 = "run-fu07"
        worktree07 = root / "worktree-fu07"
        dist07, adapter07 = _make_worktree(worktree07, commit06)
        fu07_work = root / "local-fu07"
        fu07_work.mkdir()
        _write_json(
            fu07_work / "fusion-live-start.json",
            _make_live_start("p13", "FU06B", commit06, run07, dist07, adapter07),
        )
        _write_json(
            fu07_work / "fusion-kleinmodell.json",
            _geometry_doc(source, "kleinmodell", commit06, run07),
        )
        _write_json(
            fu07_work / "fusion-schraubstock.json",
            _geometry_doc(source, "schraubstock", commit06, run07),
        )
        check(
            "FU07 gueltig",
            lambda: validate_fu07(fu07_work, plan_ordner, worktree07, "p13"),
        )
        klein07 = _geometry_doc(source, "kleinmodell", commit06, run07)
        klein07["dimensionMeasurementsMm"]["mass_k_unknown"] = 1.0
        _write_json(fu07_work / "fusion-kleinmodell.json", klein07)
        _expect_error(
            lambda: validate_fu07(fu07_work, plan_ordner, worktree07, "p13"),
            "Messstellen",
            "FU07 falsche Messstellen-ID",
        )
        klein07 = _geometry_doc(source, "kleinmodell", commit06, run07)
        klein07["sourceModelSha256"] = "0" * 64
        _write_json(fu07_work / "fusion-kleinmodell.json", klein07)
        _expect_error(
            lambda: validate_fu07(fu07_work, plan_ordner, worktree07, "p13"),
            "referenceModelSha256",
            "FU07 falscher Quellhash",
        )
        klein07 = _geometry_doc(source, "kleinmodell", commit06, run07)
        klein07["dimensionMeasurementsMm"]["mass_k1"] += 0.2
        _write_json(fu07_work / "fusion-kleinmodell.json", klein07)
        _expect_error(
            lambda: validate_fu07(fu07_work, plan_ordner, worktree07, "p13"),
            "Abweichung",
            "FU07 Mass ausserhalb der Toleranz",
        )
        _write_json(
            fu07_work / "fusion-kleinmodell.json",
            _geometry_doc(source, "kleinmodell", commit06, run07),
        )
        (fu07_work / "fusion-schraubstock.json").unlink()
        _expect_error(
            lambda: validate_fu07(fu07_work, plan_ordner, worktree07, "p13"),
            "Datei fehlt",
            "FU07 fehlender Geometriebeleg",
        )
        _write_json(
            fu07_work / "fusion-schraubstock.json",
            _geometry_doc(source, "schraubstock", commit06, run07),
        )
        _write_archive(
            plan_ordner,
            "FU07",
            {
                "fusion-live-start.json": _make_live_start(
                    "p13", "FU06B", commit06, run07, dist07, adapter07
                ),
                "fusion-kleinmodell.json": _geometry_doc(
                    source, "kleinmodell", commit06, run07
                ),
                "fusion-schraubstock.json": _geometry_doc(
                    source, "schraubstock", commit06, run07
                ),
            },
        )

        # --- FU14 ----------------------------------------------------------
        commit13 = "b" * 40
        run14 = "run-fu14"
        worktree14 = root / "worktree-fu14"
        dist14, adapter14 = _make_worktree(worktree14, commit13)
        fu14_work = root / "local-fu14"
        fu14_work.mkdir()
        _write_json(
            fu14_work / "fusion-live-start.json",
            _make_live_start("p13", "FU13", commit13, run14, dist14, adapter14),
        )
        _write_json(fu14_work / "fusion-bewegung.json", _motion_doc(source, commit13, run14))
        _write_json(
            fu14_work / "fusion-kleinmodell-final.json",
            _geometry_doc(source, "kleinmodell", commit13, run14),
        )
        _write_json(
            fu14_work / "fusion-schraubstock-final.json",
            _geometry_doc(source, "schraubstock", commit13, run14),
        )
        check(
            "FU14 gueltig",
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
        )
        motion = _motion_doc(source, commit13, run14)
        motion["reopenedOk"] = False
        _write_json(fu14_work / "fusion-bewegung.json", motion)
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "reopenedOk",
            "FU14 fehlende Wiedereroeffnung",
        )
        motion = _motion_doc(source, commit13, run14)
        motion["beforeReopen"]["plus"]["linearMm"] += 0.2
        _write_json(fu14_work / "fusion-bewegung.json", motion)
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "Hub",
            "FU14 Bewegung ausserhalb der Toleranz",
        )
        motion = _motion_doc(source, commit13, run14)
        motion["runId"] = "other-run"
        _write_json(fu14_work / "fusion-bewegung.json", motion)
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "runId",
            "FU14 uneinheitliche runId",
        )
        motion = _motion_doc(source, commit13, run14)
        motion["afterReopen"]["limitChecks"][0]["observed"] = 5.4
        _write_json(fu14_work / "fusion-bewegung.json", motion)
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "ueberschritten",
            "FU14 tatsaechlich ueberschrittene Grenze",
        )
        motion = _motion_doc(source, commit13, run14)
        motion["beforeReopen"]["beforeReopen"] = {}
        _write_json(fu14_work / "fusion-bewegung.json", motion)
        # restore valid motion before the final geometry checks
        _write_json(fu14_work / "fusion-bewegung.json", _motion_doc(source, commit13, run14))

        klein_final = _geometry_doc(source, "kleinmodell", commit13, run14)
        klein_final["smallModelSha256"] = "0" * 64
        _write_json(fu14_work / "fusion-kleinmodell-final.json", klein_final)
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "smallModelSha256",
            "FU14 verfaelschter Kleinmodell-Digest",
        )
        _write_json(
            fu14_work / "fusion-kleinmodell-final.json",
            _geometry_doc(source, "kleinmodell", commit13, run14),
        )
        (fu14_work / "fusion-schraubstock-final.json").unlink()
        _expect_error(
            lambda: validate_fu14(fu14_work, plan_ordner, worktree14, "p13"),
            "Datei fehlt",
            "FU14 fehlender finaler Geometriebeleg",
        )
        _write_json(
            fu14_work / "fusion-schraubstock-final.json",
            _geometry_doc(source, "schraubstock", commit13, run14),
        )

        # --- Abschluss -----------------------------------------------------
        autopilot = _load_autopilot(plan_ordner)
        autopilot["abschluss_abnahmen"]["FU13"] = {
            "ok": True,
            "test_exit": 0,
            "test_zeile": "BUILD COMMIT " + commit13,
        }
        autopilot["abschluss_abnahmen"]["FU06B"] = {
            "ok": True,
            "test_exit": 0,
            "test_zeile": "BUILD COMMIT " + commit06,
        }
        _write_json(plan_ordner / "autopilot-stand.json", autopilot)
        _write_archive(
            plan_ordner,
            "FU14",
            {
                "fusion-live-start.json": _make_live_start(
                    "p13", "FU13", commit13, run14, dist14, adapter14
                ),
                "fusion-bewegung.json": _motion_doc(source, commit13, run14),
                "fusion-kleinmodell-final.json": _geometry_doc(
                    source, "kleinmodell", commit13, run14
                ),
                "fusion-schraubstock-final.json": _geometry_doc(
                    source, "schraubstock", commit13, run14
                ),
            },
        )
        binding_dir = root / "base" / "bindungen" / "p13"
        binding_dir.mkdir(parents=True)
        binding_path = binding_dir / "auftrag.json"
        _write_json(
            binding_path,
            {
                "id": "p13",
                "plan_pfad": str(plan_ordner / "PLAN.md"),
                "plan_ordner": str(plan_ordner),
                "aussteller": "Agent Office",
                "gebunden_am": "2026-12-05T20:34:43+01:00",
            },
        )
        _write_json(
            binding_dir / "startpruefung.json",
            {
                "id": "p13",
                "plan_pfad": str(plan_ordner / "PLAN.md"),
                "plan_ordner": str(plan_ordner),
                "zip_sha256": "c" * 64,
                "kartenkonto_lesezugriff": True,
                "kartenkonto_schreibschutz": True,
                "geprueft_am": "2026-12-05T20:34:45+01:00",
            },
        )
        base = root / "base"
        check(
            "abschluss gueltig",
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
        )

        fu14_archive = _archive_work(plan_ordner, "FU14")
        (fu14_archive / "fusion-bewegung.json").unlink()
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "Datei fehlt",
            "abschluss fehlender Beleg",
        )
        _write_json(
            fu14_archive / "fusion-bewegung.json",
            _motion_doc(source, commit13, run14),
        )

        aborted = _make_live_start("p13", "FU13", commit13, run14, dist14, adapter14, status="aborted")
        _write_json(fu14_archive / "fusion-live-start.json", aborted)
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "ready",
            "abschluss abgebrochener Live-Lauf",
        )
        _write_json(
            fu14_archive / "fusion-live-start.json",
            _make_live_start("p13", "FU13", commit13, run14, dist14, adapter14),
        )

        wrong_id = _make_live_start("p99", "FU13", commit13, run14, dist14, adapter14)
        _write_json(fu14_archive / "fusion-live-start.json", wrong_id)
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "auftragId",
            "abschluss falsche ID-Bindung",
        )
        _write_json(
            fu14_archive / "fusion-live-start.json",
            _make_live_start("p13", "FU13", commit13, run14, dist14, adapter14),
        )

        older_commit = "d" * 40
        coherent_old = _make_live_start("p13", "FU13", older_commit, run14, dist14, adapter14)
        coherent_old["paths"]["adapterGitHead"] = older_commit
        _write_json(fu14_archive / "fusion-live-start.json", coherent_old)
        old_stand = _load_autopilot(plan_ordner)
        old_stand["abschluss_abnahmen"]["FU13"]["test_zeile"] = "BUILD COMMIT " + older_commit
        _write_json(plan_ordner / "autopilot-stand.json", old_stand)
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "HEAD",
            "abschluss aelterer Commit bei neuerem HEAD",
        )
        _write_json(plan_ordner / "autopilot-stand.json", autopilot)
        _write_json(
            fu14_archive / "fusion-live-start.json",
            _make_live_start("p13", "FU13", commit13, run14, dist14, adapter14),
        )

        klein_changed = _geometry_doc(source, "kleinmodell", commit13, run14)
        klein_changed["runId"] = "only-run-id-changed"
        _write_json(fu14_archive / "fusion-kleinmodell-final.json", klein_changed)
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "runId",
            "abschluss nur runId im Kleinmodell geaendert",
        )
        _write_json(
            fu14_archive / "fusion-kleinmodell-final.json",
            _geometry_doc(source, "kleinmodell", commit13, run14),
        )

        (fu14_archive / "fusion-schraubstock-final.json").unlink()
        _expect_error(
            lambda: validate_abschluss(binding_path, "p13", worktree14, base=base),
            "Datei fehlt",
            "abschluss fehlender finaler Geometriebeleg",
        )
        _write_json(
            fu14_archive / "fusion-schraubstock-final.json",
            _geometry_doc(source, "schraubstock", commit13, run14),
        )

        # --- gate / gate-fu01 ---------------------------------------------
        check("gate gueltig", lambda: gate(binding_path, "p13", base=base))
        _expect_error(
            lambda: run_card("FU99", binding_path, "p13"),
            "unbekannte Karten-ID",
            "unbekannte ID",
        )
        _expect_error(
            lambda: gate(binding_path, "p14", base=base),
            "liegt nicht im erwarteten ID-Ordner",
            "gate falsche ID",
        )
        _expect_error(
            lambda: gate(root / "base" / "bindungen" / "p13" / "missing.json", "p13", base=base),
            "auftrag.json",
            "gate fehlende Bindung",
        )
        redirected = {
            "id": "p13",
            "plan_pfad": str(plan_ordner / "PLAN.md"),
            "plan_ordner": str(root / "other-plan"),
            "aussteller": "Agent Office",
            "gebunden_am": "2026-12-05T20:34:43+01:00",
        }
        other_binding = root / "base" / "bindungen" / "p13" / "auftrag.json"
        _write_json(other_binding, redirected)
        _expect_error(
            lambda: gate(other_binding, "p13", base=base),
            "kanonischen Planordner",
            "gate umgeleitete Bindung",
        )
        _write_json(
            other_binding,
            {
                "id": "p13",
                "plan_pfad": str(plan_ordner / "PLAN.md"),
                "plan_ordner": str(plan_ordner),
                "aussteller": "Agent Office",
                "gebunden_am": "2026-12-05T20:34:43+01:00",
            },
        )
        companion = binding_dir / "startpruefung.json"
        companion_doc = _load_json(companion, "startpruefung")
        companion_doc["plan_ordner"] = str(root / "other-plan")
        _write_json(companion, companion_doc)
        _expect_error(
            lambda: gate(binding_path, "p13", base=base),
            "weicht von der geschuetzten Bindung ab",
            "gate abweichende Quittung",
        )
        companion_doc["plan_ordner"] = str(plan_ordner)
        _write_json(companion, companion_doc)

        fu00b_dir = plan_ordner / "rueckgaben" / "fu00b-laufdaten" / "rueckgabe"
        fu00b_dir.mkdir(parents=True, exist_ok=True)
        _write_json(fu00b_dir / "fusion-zugang.json", copy.deepcopy(fu00b))
        check("gate-fu01 Erfolgsfall", lambda: gate_fu01(binding_path, "p13", base=base))

        stand = _load_autopilot(plan_ordner)
        stand["fertige_wellen"] = []
        _write_json(plan_ordner / "autopilot-stand.json", stand)
        _expect_error(
            lambda: gate_fu01(binding_path, "p13", base=base),
            "bleibt gesperrt",
            "gate-fu01 offene Welle",
        )
        stand["fertige_wellen"] = [WAVE_0B]
        stand["abschluss_abnahmen"]["FU00B"]["ok"] = False
        _write_json(plan_ordner / "autopilot-stand.json", stand)
        _expect_error(
            lambda: gate_fu01(binding_path, "p13", base=base),
            "muss true sein",
            "gate-fu01 roter Test",
        )
        stand["abschluss_abnahmen"]["FU00B"]["ok"] = True
        stand["abschluss_abnahmen"]["FU00B"]["test_exit"] = 1
        _write_json(plan_ordner / "autopilot-stand.json", stand)
        _expect_error(
            lambda: gate_fu01(binding_path, "p13", base=base),
            "Ganzzahl 0",
            "gate-fu01 roter Exitcode",
        )
        stand["abschluss_abnahmen"]["FU00B"]["test_exit"] = 0
        _write_json(plan_ordner / "autopilot-stand.json", stand)

        (fu00b_dir / "fusion-zugang.json").unlink()
        _expect_error(
            lambda: gate_fu01(binding_path, "p13", base=base),
            "Datei fehlt",
            "gate-fu01 fehlender Beleg",
        )
        invalid_fu00b = copy.deepcopy(fu00b)
        invalid_fu00b["registered"] = False
        _write_json(fu00b_dir / "fusion-zugang.json", invalid_fu00b)
        _expect_error(
            lambda: gate_fu01(binding_path, "p13", base=base),
            "registered",
            "gate-fu01 ungueltiger Beleg",
        )

        # --- finish-live final status -------------------------------------
        process_state = {"pid": 1, "exitCode": 0, "endedAt": "2026-12-05T20:30:00+01:00"}
        cleanup = {
            "dist": True,
            "appdata": True,
            "daten": True,
            "registrationRemoved": True,
            "modelleRemoved": True,
            "registrationBefore": ["FormnaroExchangeG1"],
            "registrationAfter": ["FormnaroExchangeG1"],
        }
        # use a temporary worktree without the evidence artifacts
        clean_worktree = root / "worktree-clean"
        clean_dist, clean_adapter = _make_worktree(clean_worktree, commit13)
        clean_start = _make_live_start("p13", "FU13", commit13, run14, clean_dist, clean_adapter)
        _remove_path(clean_worktree / "dist")
        status, reason = compute_final_status(clean_start, process_state, cleanup, clean_worktree)
        if status != "ready":
            raise AssertionError(f"finish-live Erfolgsfall nicht ready: {reason}")
        checks.append("finish-live ready")

        bad_cleanup = copy.deepcopy(cleanup)
        bad_cleanup["registrationBefore"] = ["FormnaroExchangeG1"]
        bad_cleanup["registrationAfter"] = ["FormnaroExchangeG1", "Fremd"]
        status, reason = compute_final_status(clean_start, process_state, bad_cleanup, clean_worktree)
        if status != "aborted" or "Registrierungsliste" not in reason:
            raise AssertionError("finish-live Registrierungsabweichung nicht erkannt")
        checks.append("finish-live Registrierung")

        bad_process = {"pid": 1, "exitCode": 1, "endedAt": "2026-12-05T20:30:00+01:00"}
        status, reason = compute_final_status(clean_start, bad_process, cleanup, clean_worktree)
        if status != "aborted" or "Prozess" not in reason:
            raise AssertionError("finish-live Prozessausstieg nicht erkannt")
        checks.append("finish-live Prozessende")

    print(f"SELBSTTEST OK ({len(checks)} positive, {_SELFTEST_NEGATIVES} negative Pruefungen)")
    for name in checks:
        print(f"  [ok] {name}")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
