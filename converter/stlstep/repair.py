"""Opt-in mesh repair with component retention and an original-surface check.

MeshFix can close large holes and change otherwise useful geometry. A repair is
accepted only after topology, bounds and bidirectional surface sample checks.
These samples are not a mathematical maximum-distance guarantee.
"""
from __future__ import annotations

import asyncio
from importlib import util as import_util
import math
import os

import numpy as np
import trimesh


class RepairError(ValueError):
    """A user-readable mesh repair failure."""


def _face_fans(mesh):
    """Yield vertex, incident-face groups and opposite-link degrees.

    Fan connectivity uses vertex IDs, never coordinate proximity. Two touching
    but intentionally separate copies of the same point therefore stay apart.
    """
    faces = np.asarray(mesh.faces)
    incident = [[] for _ in range(len(mesh.vertices))]
    for face_index, face in enumerate(faces):
        for vertex in face:
            incident[int(vertex)].append(face_index)
    for vertex, face_indices in enumerate(incident):
        if not face_indices:
            continue
        neighbours = {}
        malformed = False
        for face_index in face_indices:
            others = faces[face_index][faces[face_index] != vertex]
            if len(others) != 2 or others[0] == others[1]:
                malformed = True
            for other in others:
                neighbours.setdefault(int(other), []).append(face_index)
        # Joining face owners at every radial edge finds separate triangle fans
        # even when the mesh is globally one edge-connected component.
        adjacency = {face_index: set() for face_index in face_indices}
        for owners in neighbours.values():
            if len(owners) > 1:
                first = owners[0]
                for other in owners[1:]:
                    adjacency[first].add(other)
                    adjacency[other].add(first)
        unseen = set(face_indices)
        groups = []
        while unseen:
            start = min(unseen)
            unseen.remove(start)
            found = [start]
            todo = [start]
            while todo:
                for other in adjacency[todo.pop()]:
                    if other in unseen:
                        unseen.remove(other)
                        found.append(other)
                        todo.append(other)
            groups.append(np.array(sorted(found), dtype=np.int64))
        degrees = [len(owners) for owners in neighbours.values()]
        yield vertex, groups, degrees, malformed


def manifold_vertex_links(mesh):
    """Report whether each used vertex's link is exactly one closed cycle.

    Edge counts alone cannot detect a pinched vertex with two disjoint closed
    fans. Coincident coordinates with different vertex IDs are intentionally
    allowed here: this is a topology diagnostic, not a self-intersection test.
    """
    if not isinstance(mesh, trimesh.Trimesh):
        raise RepairError("Für die Knotenprüfung ist ein Dreiecksnetz erforderlich.")
    bad = []
    disconnected = []
    bad_degrees = []
    extra_fans = 0
    for vertex, groups, degrees, malformed in _face_fans(mesh):
        if len(groups) > 1:
            disconnected.append(vertex)
            extra_fans += len(groups) - 1
        if malformed or any(degree != 2 for degree in degrees):
            bad_degrees.append(vertex)
        if len(groups) != 1 or malformed or any(degree != 2 for degree in degrees):
            bad.append(vertex)
    return {
        "closed_single_cycle": not bad,
        "nonmanifold_vertex_count": len(bad),
        "nonmanifold_vertices": bad,
        "disconnected_fan_vertex_count": len(disconnected),
        "disconnected_fan_vertices": disconnected,
        "extra_fans": extra_fans,
        "noncycle_link_vertex_count": len(bad_degrees),
    }


def split_vertex_fans(mesh):
    """Return ``(copy, report)`` with separate IDs for disconnected fans.

    Duplicate only the relevant vertices; every triangle retains its exact
    original corner coordinates, winding and order. This closes no hole and
    does not resolve self-intersections or an edge shared by over two faces.
    Callers must not merge coincident vertex IDs after this explicit repair.
    """
    if (not isinstance(mesh, trimesh.Trimesh) or not len(mesh.faces)
            or not np.isfinite(mesh.vertices).all()):
        raise RepairError("Für die Knotentrennung ist ein verwendbares Dreiecksnetz erforderlich.")
    before = manifold_vertex_links(mesh)
    vertices = np.asarray(mesh.vertices).copy().tolist()
    faces = np.asarray(mesh.faces).copy()
    splits = []
    for vertex, groups, _, _ in _face_fans(mesh):
        if len(groups) <= 1:
            continue
        duplicated = []
        for group in groups[1:]:
            new_index = len(vertices)
            vertices.append(mesh.vertices[vertex].tolist())
            rows, columns = np.nonzero(faces[group] == vertex)
            faces[group[rows], columns] = new_index
            duplicated.append(new_index)
        splits.append({"original_vertex": vertex, "fan_count": len(groups),
                       "duplicate_vertices": duplicated})
    # process=False is essential: coordinate merging would undo this operation.
    repaired = trimesh.Trimesh(np.asarray(vertices, dtype=mesh.vertices.dtype), faces, process=False,
                               metadata=dict(mesh.metadata))
    if not np.array_equal(mesh.triangles, repaired.triangles):
        raise RepairError("Die Knotentrennung würde Dreieckspositionen ändern; Ergebnis verworfen.")
    after = manifold_vertex_links(repaired)
    report = {
        "method": "split_vertex_fans_without_coordinate_changes",
        "split_vertices": len(splits),
        "added_vertices": len(repaired.vertices) - len(mesh.vertices),
        "triangles_changed": 0,
        "geometry_changed": False,
        "before": before,
        "after": after,
        "splits": splits,
    }
    if report["added_vertices"]:
        repaired.metadata["preserve_vertex_identity"] = True
    return repaired, report


def _fan_summary(report):
    """Keep repair reports compact; detailed index lists belong to diagnostics."""
    summary = {key: report[key] for key in ("method", "split_vertices", "added_vertices",
                                           "triangles_changed", "geometry_changed")}
    for phase in ("before", "after"):
        summary[phase] = {key: value for key, value in report[phase].items()
                          if not isinstance(value, list)}
    return summary


def _windows_available():
    if os.name != "nt":
        return False
    try:
        return import_util.find_spec("winrt.windows.graphics.printing3d") is not None
    except (ImportError, ValueError):
        return False


def _windows_candidate(part):
    from .windows_repair import repair_with_windows
    # The converter runs this synchronous helper in its cancellable CAD worker.
    return asyncio.run(repair_with_windows(part))


def _components(mesh):
    """Connect faces at *all* shared edges, including non-manifold seams.

    Trimesh's normal face adjacency excludes edges shared by over two faces.
    That would mistake damaged patches for separate original components.
    """
    edge_ids = mesh.edges_unique_inverse
    owners = np.repeat(np.arange(len(mesh.faces)), 3)
    order = np.argsort(edge_ids, kind="stable")
    same = edge_ids[order[1:]] == edge_ids[order[:-1]]
    connections = np.column_stack((owners[order[:-1]][same], owners[order[1:]][same]))
    groups = trimesh.graph.connected_components(connections, nodes=np.arange(len(mesh.faces)))
    return [mesh.submesh([indices], append=True, repair=False) for indices in groups]


def _component_count(mesh):
    """Count edge-connected face groups without copying submeshes."""
    edge_ids = mesh.edges_unique_inverse
    owners = np.repeat(np.arange(len(mesh.faces)), 3)
    order = np.argsort(edge_ids, kind="stable")
    same = edge_ids[order[1:]] == edge_ids[order[:-1]]
    connections = np.column_stack((owners[order[:-1]][same], owners[order[1:]][same]))
    groups = trimesh.graph.connected_components(connections, nodes=np.arange(len(mesh.faces)))
    return len(groups)


def _boundary_loop_info(mesh):
    """Boundary loops with edge count and enclosed area where that is defined.

    The seam repair may only remove zero-area collinear cycles. Genuine
    openings keep their enclosed area even when their boundary is subdivided.
    A branch or otherwise non-simple boundary component gets ``area_mm2=None``
    and is treated conservatively by :func:`verify_seam_intermediate`.
    """
    counts = np.bincount(mesh.edges_unique_inverse, minlength=len(mesh.edges_unique))
    boundary = mesh.edges_unique[counts == 1]
    adjacency = {}
    for first, second in boundary:
        adjacency.setdefault(int(first), set()).add(int(second))
        adjacency.setdefault(int(second), set()).add(int(first))
    seen = set()
    loops = []
    for start in sorted(adjacency):
        if start in seen:
            continue
        component = []
        todo = [start]
        seen.add(start)
        while todo:
            vertex = todo.pop()
            component.append(vertex)
            for other in adjacency[vertex]:
                if other not in seen:
                    seen.add(other)
                    todo.append(other)
        edge_count = sum(len(adjacency[vertex]) for vertex in component) // 2
        ordered = _ordered_boundary_cycle(component, adjacency)
        area = None
        if ordered is not None and len(ordered) >= 3:
            points = np.asarray(mesh.vertices)[ordered]
            vector = np.cross(points, np.roll(points, -1, axis=0)).sum(axis=0)
            area = float(np.linalg.norm(vector) / 2.0)
        loops.append({"vertices": len(component), "boundary_edges": int(edge_count),
                      "area_mm2": area, "simple": ordered is not None})
    return loops


def _ordered_boundary_cycle(component, adjacency):
    """Order a simple degree-two boundary component, else return ``None``."""
    if len(component) < 3 or any(len(adjacency[vertex]) != 2 for vertex in component):
        return None
    start = min(component)
    ordered = [start]
    previous, current = start, min(adjacency[start])
    while current != start:
        if current in ordered or len(ordered) > len(component):
            return None
        ordered.append(current)
        following = next(other for other in adjacency[current] if other != previous)
        previous, current = current, following
    return ordered if len(ordered) == len(component) else None


def verify_seam_intermediate(reference, candidate, *, seam_splits=None):
    """Prove that *candidate* is only an exact seam subdivision of *reference*.

    The check is local: it never requires the mesh to be closed. A partial
    result is usable as an internal working copy only when it moves no point,
    adds no surface, keeps every edge-connected body and measurably reduces
    open boundary without removing a genuine opening. The original reference
    remains the geometric contract; the candidate is never admitted here.
    """
    if (not isinstance(reference, trimesh.Trimesh) or not len(reference.faces)
            or not isinstance(candidate, trimesh.Trimesh) or not len(candidate.faces)
            or not np.isfinite(reference.vertices).all()
            or not np.isfinite(candidate.vertices).all()):
        raise RepairError("Für die Nahtprüfung sind zwei verwendbare Dreiecksnetze erforderlich.")
    before_coordinates = np.unique(np.asarray(reference.vertices, dtype=np.float64), axis=0)
    after_coordinates = np.unique(np.asarray(candidate.vertices, dtype=np.float64), axis=0)
    coordinates_unchanged = bool(
        before_coordinates.shape == after_coordinates.shape
        and np.array_equal(before_coordinates, after_coordinates))
    bounds_unchanged = bool(np.array_equal(np.asarray(reference.bounds),
                                           np.asarray(candidate.bounds)))
    area_before = float(reference.area)
    area_after = float(candidate.area)
    area_change = area_after - area_before
    area_tolerance = 1e-9 * max(1.0, abs(area_before), abs(area_after))
    new_surface_added = bool(abs(area_change) > area_tolerance)
    components_before = _component_count(reference)
    components_after = _component_count(candidate)
    components_unchanged = bool(components_after == components_before)
    counts_before = np.bincount(reference.edges_unique_inverse,
                                minlength=len(reference.edges_unique))
    counts_after = np.bincount(candidate.edges_unique_inverse,
                               minlength=len(candidate.edges_unique))
    boundary_before = int(np.count_nonzero(counts_before == 1))
    boundary_after = int(np.count_nonzero(counts_after == 1))
    nonmanifold_before = int(np.count_nonzero(counts_before > 2))
    nonmanifold_after = int(np.count_nonzero(counts_after > 2))
    loops_before = _boundary_loop_info(reference)
    loops_after = _boundary_loop_info(candidate)

    def genuine(loops):
        return [loop for loop in loops if loop["area_mm2"] is None or loop["area_mm2"] > 1e-9]

    genuine_before = genuine(loops_before)
    genuine_after = genuine(loops_after)
    genuine_openings_preserved = bool(
        len(genuine_after) == len(genuine_before)
        and all(not loop["simple"] for loop in genuine_after) ==
        all(not loop["simple"] for loop in genuine_before))
    area_before_openings = sum(loop["area_mm2"] or 0.0 for loop in genuine_before)
    area_after_openings = sum(loop["area_mm2"] or 0.0 for loop in genuine_after)
    opening_area_tolerance = 1e-9 * max(1.0, area_before_openings, area_after_openings)
    openings_area_preserved = bool(
        abs(area_after_openings - area_before_openings) <= opening_area_tolerance)
    boundary_length_before = float(np.linalg.norm(
        reference.vertices[reference.edges_unique[counts_before == 1][:, 0]]
        - reference.vertices[reference.edges_unique[counts_before == 1][:, 1]], axis=1).sum())
    boundary_length_after = float(np.linalg.norm(
        candidate.vertices[candidate.edges_unique[counts_after == 1][:, 0]]
        - candidate.vertices[candidate.edges_unique[counts_after == 1][:, 1]], axis=1).sum())
    boundary_reduced = bool(boundary_after < boundary_before
                            and boundary_length_after < boundary_length_before)
    local_topology_improved = bool(boundary_reduced and nonmanifold_after <= nonmanifold_before)
    triangles_added = int(len(candidate.faces) - len(reference.faces))
    split_count_matches = (True if seam_splits is None
                           else bool(triangles_added == int(seam_splits)))

    failures = []
    if not coordinates_unchanged or not bounds_unchanged:
        failures.append("Punkte oder Begrenzung wurden verschoben")
    if new_surface_added:
        failures.append("neue Oberfläche wurde eingezogen")
    if not components_unchanged:
        failures.append("getrennte Körper wurden verbunden oder verloren")
    if not (boundary_reduced and nonmanifold_after <= nonmanifold_before):
        failures.append("die lokale Topologie wurde nicht messbar verbessert")
    if not (genuine_openings_preserved and openings_area_preserved):
        failures.append("eine echte Öffnung wurde verändert oder geschlossen")
    if triangles_added <= 0 or not split_count_matches:
        failures.append("die Zahl der geteilten Dreiecke passt nicht zur Nahtkorrektur")
    if failures:
        raise RepairError("Die Nahtkorrektur ist nicht als Zwischenstand verwendbar: "
                          + "; ".join(failures) + ".")

    return {
        "method": "local.split_collinear_seams_intermediate",
        "checked_against": "original",
        "seam_splits": (int(seam_splits) if seam_splits is not None else triangles_added),
        "triangles_added": triangles_added,
        "coordinates_unchanged": coordinates_unchanged,
        "bounds_unchanged": bounds_unchanged,
        "surface_area_before_mm2": area_before,
        "surface_area_after_mm2": area_after,
        "surface_area_change_mm2": area_change,
        "new_surface_added": new_surface_added,
        "components_before": components_before,
        "components_after": components_after,
        "components_unchanged": components_unchanged,
        "boundary_edges_before": boundary_before,
        "boundary_edges_after": boundary_after,
        "boundary_edges_reduced": boundary_before - boundary_after,
        "boundary_length_before_mm": boundary_length_before,
        "boundary_length_after_mm": boundary_length_after,
        "nonmanifold_edges_before": nonmanifold_before,
        "nonmanifold_edges_after": nonmanifold_after,
        "genuine_openings_before": len(genuine_before),
        "genuine_openings_after": len(genuine_after),
        "genuine_openings_area_before_mm2": area_before_openings,
        "genuine_openings_area_after_mm2": area_after_openings,
        "genuine_openings_preserved": genuine_openings_preserved,
        "local_topology_improved": local_topology_improved,
    }


def _repair_error(message, report):
    """Attach the internal report so a refusal can still document the chain."""
    error = RepairError(message)
    error.report = report
    return error


def _closed_opening_count(mesh):
    """Simple closed boundary loops with positive enclosed area.

    Open boundary paths and branched artefacts are not openings. The rule is
    used only to decide whether a backend closed a genuine opening beyond the
    already proven exact seam correction.
    """
    return sum(1 for loop in _boundary_loop_info(mesh)
               if loop["simple"] and loop["area_mm2"] is not None
               and loop["area_mm2"] > 1e-9)


def _handoff_target(handoff_attempts, backend_attempts, backend_methods):
    """Name the existing step that actually receives the partial seam copy.

    Orientation-only repair is tried first but it does not close a remaining
    opening. Prefer an accepted backend, then the first matching backend that
    was attempted, and only then the orientation step.
    """
    accepted = sorted(method for method in backend_methods
                      if method.startswith("pymeshfix") or method.startswith("Windows"))
    if accepted:
        return accepted[0]
    if backend_attempts:
        return backend_attempts[0]
    return handoff_attempts[0] if handoff_attempts else None


def _topology(mesh):
    counts = np.bincount(mesh.edges_unique_inverse, minlength=len(mesh.edges_unique))
    vertex_links = manifold_vertex_links(mesh)
    return {
        "vertices": int(len(mesh.vertices)),
        "triangles": int(len(mesh.faces)),
        "components": len(_components(mesh)),
        "boundary_edges": int(np.count_nonzero(counts == 1)),
        "nonmanifold_edges": int(np.count_nonzero(counts > 2)),
        "all_edges_have_two_faces": bool(len(counts) and np.all(counts == 2)),
        "watertight": bool(mesh.is_watertight),
        "winding_consistent": bool(mesh.is_winding_consistent),
        "vertex_links_manifold": vertex_links["closed_single_cycle"],
        "nonmanifold_vertices": vertex_links["nonmanifold_vertex_count"],
        "bounds_mm": np.asarray(mesh.bounds).tolist(),
        "surface_area_mm2": float(mesh.area),
    }


def _closed(topology):
    return (topology["all_edges_have_two_faces"] and topology["watertight"]
            and topology["winding_consistent"] and topology["vertex_links_manifold"])


def _remove_proven_inside_faces(part, budget_mm):
    """Use the original triangles of the proven outer-skin reference."""
    from .outer_skin import build_outer_skin_reference

    built = build_outer_skin_reference(part, {"budget": budget_mm})
    excluded = built["report"]["excluded_faces"]
    if not excluded:
        return None, 0
    candidate = built["reference"]
    candidate.remove_unreferenced_vertices()
    candidate.fix_normals(multibody=True)
    return candidate, excluded


def _zero_deviation():
    stats = {"reference": "reference_mesh_surface", "max_mm": 0.0, "max_point_mm": None,
             "p95_mm": 0.0, "mean_mm": 0.0, "points": 0, "unit": "mm"}
    return {
        "stl_to_cad": dict(stats), "cad_to_stl": dict(stats),
        "sampled_max_mm": 0.0,
        "samples_per_direction": 0,
        "kind": "unchanged_vertex_and_face_arrays",
    }


def _format_point(point):
    if not point:
        return "unbekannt"
    return "[" + ", ".join(f"{value:.6g}" for value in point) + "]"


def _deviation_message(deviation, budget_mm):
    first, second = deviation["stl_to_cad"], deviation["cad_to_stl"]
    direction = "Original→Reparatur" if first["max_mm"] >= second["max_mm"] else "Reparatur→Original"
    worst = first if first["max_mm"] >= second["max_mm"] else second
    return (
        f"Formabweichung {worst['max_mm']:.6g} mm in Richtung {direction} "
        f"(Schwelle {budget_mm:.6g} mm, Stichprobe {first['points']} Punkte je Richtung, "
        f"größter Punkt {_format_point(worst.get('max_point_mm'))}); andere Richtung "
        f"{(second if worst is first else first)['max_mm']:.6g} mm")


def _admit(reference, candidate, budget_mm, samples, *, adds_new_surface, deviation=None,
           changed=True, outer_skin_result=None):
    """Apply topology, opening and outside-region rules to a repaired candidate."""
    from .repair_budget import assess_repair_candidate, admission_message
    admission = assess_repair_candidate(reference, candidate, budget_mm=budget_mm,
                                        samples=samples, adds_new_surface=adds_new_surface,
                                        deviation=deviation, changed=changed,
                                        outer_skin_result=outer_skin_result)
    if not admission["accepted"]:
        raise RepairError(
            "Netzreparatur abgelehnt: " + admission_message(admission)
            + " Gründe: " + ", ".join(admission["reasons"]) + ".")
    return admission


def _validate_result(reference, candidate, budget_mm, samples):
    if not len(candidate.faces) or not np.isfinite(candidate.vertices).all():
        raise RepairError("Die Netzreparatur hat keinen verwendbaren Körper erzeugt.")
    topology = _topology(candidate)
    if not _closed(topology):
        raise RepairError("Die Netzreparatur hat offene Kanten oder nicht mannigfaltige Bereiche hinterlassen.")
    if any(abs(part.volume) <= 1e-12 for part in _components(candidate)):
        raise RepairError("Die Netzreparatur hat eine Hülle ohne verwendbares Volumen erzeugt.")
    bounds_change = float(np.max(np.abs(candidate.bounds - reference.bounds)))
    if bounds_change > budget_mm + 1e-9:
        raise RepairError(
            f"Netzreparatur abgelehnt: Die Begrenzung würde sich um {bounds_change:.6g} mm "
            f"ändern (Reparaturbudget {budget_mm:.6g} mm).")
    # Import lazily: engine may use this helper while loading an STL.
    from .engine import compare_meshes
    try:
        deviation = compare_meshes(reference, candidate, samples)
    except Exception as exc:
        raise RepairError(f"Die Formabweichung der Netzreparatur konnte nicht geprüft werden: {exc}") from exc
    measured = deviation["sampled_max_mm"]
    outer_skin_result = None
    if not math.isfinite(measured) or measured > budget_mm + 1e-9:
        outer_skin_result = _measure_outer_skin(reference, candidate, budget_mm, samples)
        if not _outer_skin_decides(outer_skin_result):
            raise RepairError(
                "Netzreparatur abgelehnt: " + _deviation_message(deviation, budget_mm)
                + ". Große Löcher werden nicht ungeprüft geschlossen.")
    return topology, deviation, bounds_change, outer_skin_result


def _measure_outer_skin(reference, candidate, budget_mm, samples):
    """Run the admitted outer-skin rule for a candidate over the raw budget.

    The gate deliberately falls back to the unchanged raw rejection when the
    method cannot be evaluated: an error must never widen the admission.
    """
    try:
        from .outer_skin import evaluate_outer_skin
        return evaluate_outer_skin(original=reference, candidate=candidate,
                                   samples=(int(samples),), budget=budget_mm)
    except Exception:
        return None


def _outer_skin_decides(result):
    """True only for a proven outer-skin exclusion measured within budget."""
    if not isinstance(result, dict):
        return False
    from .outer_skin import OUTER_SKIN_METHOD

    return bool(
        result.get("proven")
        and result.get("decided_by") == "outer-skin"
        and result.get("passed")
        and (result.get("report") or {}).get("method") == OUTER_SKIN_METHOD
    )


def validate_repair_candidate(reference, candidate, *, budget_mm, samples=6000):
    """Validate a candidate from any backend without changing either mesh.

    Returns ``before``, ``after``, ``deviation`` and ``bounds_change_max_mm``.
    Genuine separate components must still be repaired independently by the
    caller: the count check is an additional guard, not a shell correspondence
    proof. Reference and candidate coordinates are in millimetres.
    """
    if not math.isfinite(budget_mm) or budget_mm <= 0:
        raise RepairError("Das Reparaturbudget muss eine positive Zahl in mm sein.")
    if not isinstance(samples, (int, np.integer)) or not 500 <= samples <= 30_000:
        raise RepairError("Die Zahl der Reparatur-Prüfpunkte muss zwischen 500 und 30000 liegen.")
    if (not isinstance(reference, trimesh.Trimesh) or len(reference.faces) < 4
            or not np.isfinite(reference.vertices).all()
            or not isinstance(candidate, trimesh.Trimesh)):
        raise RepairError("Für die Reparaturprüfung sind zwei verwendbare Dreiecksnetze erforderlich.")
    before = _topology(reference)
    after, deviation, bounds_change, outer_skin_result = _validate_result(
        reference, candidate, budget_mm, samples)
    if after["components"] < before["components"]:
        raise RepairError("Die Netzreparatur würde getrennte Hüllen verlieren; Ergebnis verworfen.")
    return {"before": before, "after": after, "deviation": deviation,
            "bounds_change_max_mm": bounds_change, "outer_skin": outer_skin_result}


def _meshfix_candidate(part, pymeshfix, method):
    vertices = np.array(part.vertices, dtype=np.float64, copy=True)
    faces = np.array(part.faces, dtype=np.int32, copy=True)
    if method == "repair":
        fixer = pymeshfix.MeshFix(vertices, faces, verbose=False)
        # The default removes all but the largest component; explicitly refuse it.
        fixer.repair(joincomp=False, remove_smallest_components=False)
        vertices, faces = fixer.points, fixer.faces
    else:
        fixer = pymeshfix.PyTMesh()
        fixer.set_quiet(True)
        fixer.load_array(vertices, faces)
        if method == "connectivity_and_fill":
            fixer.fix_connectivity()
        # No smoothing/refinement of the filled patches.
        fixer.fill_small_boundaries(0, False)
        vertices, faces = fixer.return_arrays()
    candidate = trimesh.Trimesh(vertices, faces, process=False)
    # MeshFix may emit distinct indices for the same geometric seam. Merge them
    # before checking manifoldness, otherwise a doubled seam can appear valid.
    candidate.merge_vertices(digits_vertex=10)
    candidate.remove_unreferenced_vertices()
    candidate.fix_normals(multibody=True)
    return candidate


def repair_mesh(mesh, *, budget_mm, samples=6000):
    """Return a checked repaired copy and report, retaining original mesh data.

    Input coordinates and ``budget_mm`` are in millimetres. The caller should
    first merge coincident vertices and remove duplicate/degenerate triangles.
    Intact disconnected solids are copied without MeshFix. Each damaged surface
    component is repaired separately, so a smaller genuine solid cannot be
    removed by the backend's largest-component policy.

    An exact, locally proven seam subdivision is kept as ``working`` when a
    different defect blocks the global admission. It is never returned as the
    accepted repair; only the following existing step receives it internally.
    The original mesh stays the geometric reference for the final mesh and the
    STEP checks. A refusal carries the internal report as ``RepairError.report``.
    """
    if not math.isfinite(budget_mm) or budget_mm <= 0:
        raise RepairError("Das Reparaturbudget muss eine positive Zahl in mm sein.")
    if not isinstance(samples, (int, np.integer)) or not 500 <= samples <= 30_000:
        raise RepairError("Die Zahl der Reparatur-Prüfpunkte muss zwischen 500 und 30000 liegen.")
    if (not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) < 4
            or not np.isfinite(mesh.vertices).all()):
        raise RepairError("Das Netz enthält keinen verwendbaren Körper für die Reparatur.")
    original = mesh.copy()
    before = _topology(original)
    report = {
        "requested": True,
        "applied": False,
        "backend": None,
        "backend_version": None,
        "budget_mm": float(budget_mm),
        "before": before,
        "after": dict(before),
        "preserved_closed_components": before["components"] if _closed(before) else 0,
        "component_operations": [],
        "partial_repairs": [],
        "geometry_changed": False,
        "deviation": _zero_deviation(),
        "bounds_change_max_mm": 0.0,
        "admission": None,
        "repair_fassung": None,
        "notes": ["Die unveränderte Eingabe bleibt die geometrische Referenz. "
                  "Beidseitige Oberflächenstichproben sind keine mathematische Fehlergarantie."],
    }
    if _closed(before):
        from .repair_budget import unchanged_admission
        report["admission"] = unchanged_admission(original, budget_mm=budget_mm, samples=samples)
        return original, report

    # Formnaro's exact neighbor subdivision also works after degenerate STL
    # helper triangles have been removed. Try it before geometric backends.
    # When another defect still blocks the global admission, the locally
    # proven seam subdivision is retained only as an internal working copy and
    # handed to the next existing repair step that matches the rest finding.
    from .seams import split_collinear_seams
    working = original
    seam_intermediate = None
    seamed, seam_count = (split_collinear_seams(original)
                         if before["boundary_edges"] else (None, 0))
    if seam_count:
        seamed.fix_normals(multibody=True)
        seamed, seam_fans = split_vertex_fans(seamed)
        try:
            local_seam = verify_seam_intermediate(original, seamed, seam_splits=seam_count)
        except RepairError as exc:
            report["local_seam_rejection"] = str(exc)
        else:
            try:
                checked = validate_repair_candidate(original, seamed,
                                                    budget_mm=budget_mm, samples=samples)
            except RepairError as exc:
                # The seam part is exact and locally proven; another defect
                # prevents the global admission. Keep it as an internal copy.
                seam_intermediate = dict(local_seam)
                seam_intermediate.update({
                    "global_admission": "pending_remaining_defect",
                    "global_rejection": str(exc),
                    "handed_to": None,
                    "handoff_attempts": [],
                    "final_outcome": None,
                })
                if seam_fans["added_vertices"]:
                    seam_intermediate["vertex_fan_split"] = _fan_summary(seam_fans)
                report["partial_repairs"].append(seam_intermediate)
                report["local_seam_rejection"] = str(exc)
                report["notes"].append(
                    "Die exakte, lokal geprüfte Nahtkorrektur bleibt als interner "
                    "Zwischenstand erhalten; der verbleibende Defekt entscheidet "
                    "über die nächste vorhandene Reparaturstufe.")
                working = seamed
            else:
                operations = [{"method": "local.split_collinear_seams",
                               "split_neighbor_faces": seam_count,
                               "seam_subdivisions": seam_count, "added_triangles": seam_count,
                               "coordinates_moved": False, "new_surface_added": False}]
                if seam_fans["added_vertices"]:
                    operations.append(_fan_summary(seam_fans))
                admission = _admit(original, seamed, budget_mm, samples,
                                   adds_new_surface=False, deviation=checked["deviation"],
                                   outer_skin_result=checked["outer_skin"])
                report.update({
                    "applied": True, "backend": "local.split_collinear_seams",
                    "backend_version": "2", "after": checked["after"],
                    "deviation": checked["deviation"],
                    "bounds_change_max_mm": checked["bounds_change_max_mm"],
                    "component_operations": operations,
                    "admission": admission, "repair_fassung": admission["fassung"],
                })
                report["partial_repairs"] = [dict(local_seam, global_admission="accepted",
                                                  handed_to=None, final_outcome="admitted")]
                report["notes"].append("Exakt kollineare T-Verbindungen wurden durch Teilung "
                                       "vorhandener Dreiecke geschlossen; keine Punkte verschoben "
                                       "und keine neue Oberfläche ergänzt.")
                return seamed, report

    if working is original:
        # A pinched closed vertex needs only distinct IDs for its separate fans.
        # This stage changes topology with exactly zero triangle displacement.
        split_mesh, split_report = split_vertex_fans(original)
        if split_report["added_vertices"] and _closed(_topology(split_mesh)):
            try:
                topology, deviation, bounds_change, outer_skin_result = _validate_result(
                    original, split_mesh, budget_mm, samples)
                admission = _admit(original, split_mesh, budget_mm, samples,
                                   adds_new_surface=False, deviation=deviation,
                                   outer_skin_result=outer_skin_result)
            except RepairError as exc:
                raise _repair_error(str(exc), report) from exc
            report.update({
                "applied": True, "backend": "local.split_vertex_fans", "backend_version": "1",
                "after": topology, "deviation": deviation,
                "bounds_change_max_mm": bounds_change,
                "preserved_closed_components": len(_components(original)),
                "component_operations": [_fan_summary(split_report)],
                "admission": admission, "repair_fassung": admission["fassung"],
            })
            return split_mesh, report

    components = _components(working)
    repaired_parts = []
    backend_methods = set()
    handoff_attempts = []
    backend_attempts = []
    pymeshfix = None
    windows_version = None
    for number, part in enumerate(components, start=1):
        part_before = _topology(part)
        if _closed(part_before):
            repaired_parts.append(part.copy())
            report["preserved_closed_components"] += 1
            report["component_operations"].append({"component": number, "method": "unchanged",
                                                   "before": part_before, "after": dict(part_before)})
            continue

        # A winding error alone needs no geometric repair or hole fill.
        handoff_attempts.append("trimesh.fix_normals")
        oriented = part.copy()
        oriented.fix_normals(multibody=True)
        if _closed(_topology(oriented)):
            try:
                topology, deviation, _, outer_skin_result = _validate_result(
                    part, oriented, budget_mm, samples)
                admission = _admit(part, oriented, budget_mm, samples,
                                   adds_new_surface=False, deviation=deviation,
                                   outer_skin_result=outer_skin_result)
            except RepairError as exc:
                raise _repair_error(str(exc), report) from exc
            repaired_parts.append(oriented)
            backend_methods.add("trimesh.fix_normals")
            report["component_operations"].append({"component": number, "method": "trimesh.fix_normals",
                                                   "before": part_before, "after": topology,
                                                   "deviation": deviation, "admission": admission})
            continue

        attempts = []
        if part_before["nonmanifold_edges"] and not part_before["boundary_edges"]:
            method = "local.remove_proven_inside_faces"
            handoff_attempts.append(method)
            backend_attempts.append(method)
            try:
                candidate, excluded = _remove_proven_inside_faces(part, budget_mm)
                if candidate is not None:
                    checked = validate_repair_candidate(part, candidate, budget_mm=budget_mm, samples=samples)
                    if checked["after"]["components"] != part_before["components"]:
                        raise RepairError("Die Innenflächenentfernung würde die Hülle trennen.")
                    admission = _admit(part, candidate, budget_mm, samples,
                                       adds_new_surface=False, deviation=checked["deviation"],
                                       outer_skin_result=checked["outer_skin"])
                    repaired_parts.append(candidate)
                    backend_methods.add(method)
                    report["component_operations"].append({
                        "component": number, "method": method, "removed_inside_faces": excluded,
                        "before": part_before, "after": checked["after"],
                        "deviation": checked["deviation"], "admission": admission,
                    })
                    continue
            except ValueError as exc:
                attempts.append({"method": method, "rejection": str(exc)})
        if _windows_available():
            handoff_attempts.append("Windows.Printing3D.RepairAsync")
            backend_attempts.append("Windows.Printing3D.RepairAsync")
            try:
                raw, provider = _windows_candidate(part)
                candidate, fan_report = split_vertex_fans(raw)
                checked = validate_repair_candidate(part, candidate, budget_mm=budget_mm, samples=samples)
                adds_surface = True
                if seam_intermediate is not None:
                    adds_surface = bool(_closed_opening_count(candidate)
                                        < _closed_opening_count(part))
                admission = _admit(part, candidate, budget_mm, samples,
                                   adds_new_surface=adds_surface,
                                   deviation=checked["deviation"],
                                   outer_skin_result=checked["outer_skin"])
                # Windows's explicit indices can represent coincident geometric
                # contacts. Preserve them through indexed CAD construction.
                has_coincident_ids = len(np.unique(candidate.vertices, axis=0)) < len(candidate.vertices)
                if fan_report["added_vertices"] or has_coincident_ids:
                    candidate.metadata["preserve_vertex_identity"] = True
                repaired_parts.append(candidate)
                backend_methods.add("Windows.Printing3D.RepairAsync")
                windows_version = provider.get("windows_version")
                report["component_operations"].append({
                    "component": number, "method": "Windows.Printing3D.RepairAsync",
                    "before": part_before, "after": checked["after"],
                    "deviation": checked["deviation"], "provider": provider,
                    "vertex_fan_split": _fan_summary(fan_report),
                    "preserve_vertex_identity": bool(candidate.metadata.get("preserve_vertex_identity")),
                    "admission": admission,
                })
                continue
            except Exception as exc:
                attempts.append({"method": "Windows.Printing3D.RepairAsync", "rejection": str(exc)})

        if pymeshfix is None:
            try:
                import pymeshfix as meshfix_module
            except ImportError as exc:
                reasons = " ".join(attempt["rejection"] for attempt in attempts)
                raise _repair_error(
                    "Das optionale Netzreparatur-Modul PyMeshFix ist nicht installiert. "
                    + reasons, report) from exc
            pymeshfix = meshfix_module

        for method in ("fill", "connectivity_and_fill", "repair"):
            handoff_attempts.append(f"pymeshfix.{method}")
            backend_attempts.append(f"pymeshfix.{method}")
            try:
                candidate = _meshfix_candidate(part, pymeshfix, method)
                topology, deviation, _, outer_skin_result = _validate_result(
                    part, candidate, budget_mm, samples)
                adds_surface = True
                if seam_intermediate is not None:
                    adds_surface = bool(_closed_opening_count(candidate)
                                        < _closed_opening_count(part))
                admission = _admit(part, candidate, budget_mm, samples,
                                   adds_new_surface=adds_surface, deviation=deviation,
                                   outer_skin_result=outer_skin_result)
            except Exception as exc:
                # Native process failures are handled by the caller's worker.
                attempts.append({"method": method, "rejection": str(exc)})
                continue
            repaired_parts.append(candidate)
            backend_methods.add(f"pymeshfix.{method}")
            report["component_operations"].append({"component": number, "method": f"pymeshfix.{method}",
                                                   "before": part_before, "after": topology,
                                                   "deviation": deviation, "admission": admission,
                                                   "rejected_attempts": attempts})
            break
        else:
            reasons = " ".join(f"{attempt['method']}: {attempt['rejection']}" for attempt in attempts)
            if seam_intermediate is not None:
                seam_intermediate["handed_to"] = _handoff_target(
                    handoff_attempts, backend_attempts, backend_methods)
                seam_intermediate["handoff_attempts"] = list(handoff_attempts)
                seam_intermediate["final_outcome"] = "refused"
            hint = (" Die exakte Nahtkorrektur bleibt interner Zwischenstand; eine "
                    "verbleibende Öffnung wird nicht still geschlossen."
                    if seam_intermediate is not None else "")
            raise _repair_error(
                f"Hülle {number} konnte innerhalb des Reparaturbudgets nicht sicher repariert "
                f"werden. {reasons}{hint}", report)

    # Each original edge-connected component contributed a checked result;
    # no component was silently discarded or joined with its neighbour.
    repaired = trimesh.util.concatenate(repaired_parts)
    if any(part.metadata.get("preserve_vertex_identity") for part in repaired_parts):
        repaired.metadata["preserve_vertex_identity"] = True
    if seam_intermediate is not None:
        seam_intermediate["handed_to"] = _handoff_target(
            handoff_attempts, backend_attempts, backend_methods)
        seam_intermediate["handoff_attempts"] = list(handoff_attempts)
    try:
        after, deviation, bounds_change, outer_skin_result = _validate_result(
            original, repaired, budget_mm, samples)
        if after["components"] < before["components"]:
            raise RepairError("Die Netzreparatur würde getrennte Hüllen verlieren; "
                              "Ergebnis verworfen.")
        adds_surface = any(method.startswith("pymeshfix")
                           or method == "Windows.Printing3D.RepairAsync"
                           for method in backend_methods)
        if seam_intermediate is not None:
            # The exact seam closure was already proven locally to add no
            # surface. Only closing a further *simple closed* opening can count
            # as a bridged opening. Removing a coplanar helper patch or a
            # duplicated face does not. The original stays the reference for
            # deviation, bounds, region and component checks.
            adds_surface = bool(adds_surface and _closed_opening_count(repaired)
                                < _closed_opening_count(working))
        admission = _admit(original, repaired, budget_mm, samples,
                           adds_new_surface=adds_surface, deviation=deviation,
                           outer_skin_result=outer_skin_result)
    except RepairError as exc:
        if seam_intermediate is not None:
            seam_intermediate["final_outcome"] = "refused"
        raise _repair_error(str(exc), report) from exc
    if seam_intermediate is not None:
        seam_intermediate["global_admission"] = "accepted_after_handoff"
        seam_intermediate["additional_surface_closure"] = bool(adds_surface)
        seam_intermediate["final_outcome"] = "admitted"
        report["notes"].append(
            "Die lokal geprüfte Nahtkorrektur wurde intern weiterverwendet. "
            "Die Öffnungsbilanz enthält die exakt geschlossene Nahtschleife; "
            "als überbrückt gilt nur eine zusätzliche echte geschlossene Öffnung.")
    report.update({
        "applied": True,
        "backend": ", ".join(sorted(backend_methods)),
        "backend_version": (getattr(pymeshfix, "__version__", None) if pymeshfix
                            else windows_version or trimesh.__version__),
        "after": after,
        "deviation": deviation,
        "geometry_changed": bool(deviation["sampled_max_mm"] > 1e-9),
        "bounds_change_max_mm": bounds_change,
        "admission": admission,
        "repair_fassung": admission["fassung"],
    })
    if any(method.startswith("pymeshfix") for method in backend_methods):
        report["notes"].append("PyMeshFix kann Dreiecke entfernen, Löcher füllen und die Form verändern. "
                               "Es wurde kein Glätten zusätzlich angefordert; jede Änderung wurde gegen das Original geprüft.")
    if "Windows.Printing3D.RepairAsync" in backend_methods:
        report["notes"].append("Die lokale Windows-3D-Reparatur wurde verwendet. Separate Knotenfächer "
                               "wurden bei Bedarf ohne Änderung der Dreieckspositionen getrennt.")
    return repaired, report
