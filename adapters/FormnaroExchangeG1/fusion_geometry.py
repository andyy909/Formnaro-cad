"""Geometrieplanung für den Fusion-Import eines geprüften Formnaro-Pakets.

Die Weltmatrizen sind wie im Manifest spaltenweise abgelegt: X/Y/Z in den
Spalten 0/1/2, Translation in Spalte 3, letzte Zeile [0, 0, 0, 1]. Dieses
Modul prüft den Paketbaum, ordnet jedem Vorkommen seine Definition zu und
rechnet die Weltlage genau einmal in die lokale Platzierung um. Fusion erhält
danach nur noch fertige lokale Matrizen in seinem eigenen Einheitensystem.
"""

import math

IDENTITY = (
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
)

_EPSILON = 1e-9
_ORTHO_TOLERANCE = 1e-6


class GroupPlan:
    """Registrierte oder vererbte Baugruppe im geprüften Paketbaum."""

    kind = "group"
    __slots__ = ("name", "id", "local", "world", "children")

    def __init__(self, name, group_id, local, world, children):
        self.name = name
        self.id = group_id
        self.local = local
        self.world = world
        self.children = children


class LeafPlan:
    """Blattvorkommen mit seiner eindeutigen Definition."""

    kind = "leaf"
    __slots__ = (
        "name", "occurrence_id", "definition_id", "definition_name",
        "step_file", "local", "world",
    )

    def __init__(self, name, occurrence_id, definition_id, definition_name,
                 step_file, local, world):
        self.name = name
        self.occurrence_id = occurrence_id
        self.definition_id = definition_id
        self.definition_name = definition_name
        self.step_file = step_file
        self.local = local
        self.world = world


def checked_world(values, where):
    """Prüft eine starre Weltmatrix und gibt sie als Tupel zurück."""
    if not isinstance(values, (list, tuple)) or len(values) != 16:
        raise RuntimeError(f"Die Weltmatrix von {where} ist unvollständig.")
    try:
        matrix = tuple(float(value) for value in values)
    except (TypeError, ValueError) as error:
        raise RuntimeError(f"Die Weltmatrix von {where} enthält keinen Zahlenwert.") from error
    if not all(math.isfinite(value) for value in matrix):
        raise RuntimeError(f"Die Weltmatrix von {where} enthält keinen endlichen Wert.")
    if any(abs(matrix[index]) > _EPSILON for index in (3, 7, 11)) or \
            abs(matrix[15] - 1.0) > _EPSILON:
        raise RuntimeError(f"Die Weltmatrix von {where} hat keine gültige letzte Zeile.")

    axes = [tuple(matrix[column * 4 + row] for row in range(3)) for column in range(3)]
    for first in range(3):
        for second in range(first, 3):
            dot = sum(axes[first][axis] * axes[second][axis] for axis in range(3))
            expected = 1.0 if first == second else 0.0
            if abs(dot - expected) > _ORTHO_TOLERANCE:
                raise RuntimeError(f"Die Weltmatrix von {where} ist keine starre Lage.")
    determinant = (
        axes[0][0] * (axes[1][1] * axes[2][2] - axes[1][2] * axes[2][1])
        - axes[1][0] * (axes[0][1] * axes[2][2] - axes[0][2] * axes[2][1])
        + axes[2][0] * (axes[0][1] * axes[1][2] - axes[0][2] * axes[1][1])
    )
    if abs(abs(determinant) - 1.0) > _ORTHO_TOLERANCE:
        raise RuntimeError(f"Die Weltmatrix von {where} ist keine starre Lage.")
    return matrix


def multiply(left, right):
    """Multipliziert zwei spaltenweise abgelegte 4x4-Matrizen."""
    return tuple(
        sum(left[inner * 4 + row] * right[column * 4 + inner] for inner in range(4))
        for column in range(4)
        for row in range(4)
    )


def inverse(world):
    """Kehrt eine geprüfte starre Weltmatrix um."""
    rotation = [[world[column * 4 + row] for column in range(3)] for row in range(3)]
    translation = (world[12], world[13], world[14])
    inverse_rotation = [[rotation[column][row] for column in range(3)] for row in range(3)]
    inverse_translation = tuple(
        -sum(inverse_rotation[row][axis] * translation[axis] for axis in range(3))
        for row in range(3)
    )
    return tuple(
        inverse_translation[row] if column == 3 and row < 3 else
        1.0 if column == 3 and row == 3 else
        0.0 if row == 3 else
        inverse_rotation[row][column]
        for column in range(4)
        for row in range(4)
    )


def local_transform(parent_world, world):
    """Rechnet eine Weltlage in die lokale Lage unter parent_world um."""
    if tuple(parent_world) == IDENTITY:
        return tuple(world)
    return multiply(inverse(parent_world), world)


def _definition_index(definitions):
    if not isinstance(definitions, (list, tuple)):
        raise RuntimeError("Die Definitionsliste des Pakets fehlt.")
    result = {}
    for entry in definitions:
        if not isinstance(entry, dict):
            raise RuntimeError("Eine Definition des Pakets ist unvollständig.")
        definition_id = entry.get("id")
        step_file = entry.get("stepFile")
        if not isinstance(definition_id, str) or not definition_id:
            raise RuntimeError("Eine Definition des Pakets hat keine gültige ID.")
        if definition_id in result:
            raise RuntimeError(f"Die Definition {definition_id} ist mehrfach zugeordnet.")
        if not isinstance(step_file, str) or not step_file:
            raise RuntimeError(f"Für die Definition {definition_id} fehlt die STEP-Datei.")
        if step_file != step_file.strip() or step_file in (".", "..") or \
                "/" in step_file or "\\" in step_file or ":" in step_file:
            raise RuntimeError(f"Für die Definition {definition_id} ist kein reiner Dateiname hinterlegt.")
        result[definition_id] = step_file
    return result


def _claim(seen, value, where):
    if value in seen:
        raise RuntimeError(f"Die Formnaro-ID {value} ist mehrfach platziert ({where}).")
    seen.add(value)
    return value


def build_plan(nodes, definitions):
    """Validiert den Baum und liefert lokale Platzierungen je Knoten."""
    if not isinstance(nodes, (list, tuple)):
        raise RuntimeError("Der Komponentenbaum des Pakets fehlt.")
    definition_index = _definition_index(definitions)
    seen = set()

    def visit(node, parent_world, where):
        if not isinstance(node, dict):
            raise RuntimeError(f"Ein Knoten unter {where} ist unvollständig.")
        name = node.get("name")
        if not isinstance(name, str) or not name:
            name = "Baugruppe" if "children" in node else node.get("occurrenceId", "Vorkommen")

        if "children" in node:
            children = node["children"]
            if not isinstance(children, (list, tuple)):
                raise RuntimeError(f"Die Baugruppe {name} enthält keine gültige Kinderliste.")
            group_id = node.get("groupId")
            if group_id is not None:
                if not isinstance(group_id, str) or not group_id:
                    raise RuntimeError(f"Die Baugruppe {name} hat keine gültige Gruppen-ID.")
                _claim(seen, group_id, where)
                if "worldTransform" not in node:
                    raise RuntimeError(f"Für die Baugruppe {group_id} fehlt die Weltmatrix.")
                world = checked_world(node["worldTransform"], f"Baugruppe {group_id}")
                local = local_transform(parent_world, world)
            else:
                if "worldTransform" in node:
                    raise RuntimeError(
                        f"Die nicht registrierte Baugruppe {name} darf keine eigene Weltmatrix tragen."
                    )
                world = parent_world
                local = IDENTITY
            children = tuple(visit(child, world, name) for child in children)
            return GroupPlan(name, group_id, local, world, children)

        occurrence_id = node.get("occurrenceId")
        if not isinstance(occurrence_id, str) or not occurrence_id:
            raise RuntimeError(f"Das Blatt {name} hat keine gültige Vorkommens-ID.")
        _claim(seen, occurrence_id, where)
        definition_id = node.get("definitionId")
        if not isinstance(definition_id, str) or definition_id not in definition_index:
            raise RuntimeError(
                f"Für das Vorkommen {occurrence_id} fehlt die Definition {definition_id}."
            )
        if "worldTransform" not in node:
            raise RuntimeError(f"Für das Vorkommen {occurrence_id} fehlt die Weltmatrix.")
        world = checked_world(node["worldTransform"], f"Vorkommen {occurrence_id}")
        local = local_transform(parent_world, world)
        definition_name = node.get("definitionName")
        if not isinstance(definition_name, str) or not definition_name:
            definition_name = definition_id
        return LeafPlan(
            name, occurrence_id, definition_id, definition_name,
            definition_index[definition_id], local, world,
        )

    return tuple(visit(node, IDENTITY, "Wurzel") for node in nodes)


def referenced_steps(plan):
    """Liefert je verwendeter Definition genau ein Paar (ID, STEP-Datei)."""
    result = {}
    for item in plan:
        if item.kind == "leaf":
            result.setdefault(item.definition_id, item.step_file)
        else:
            for definition_id, step_file in referenced_steps(item.children):
                result.setdefault(definition_id, step_file)
    return list(result.items())
