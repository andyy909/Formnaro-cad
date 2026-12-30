import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { cadInterfaceLocalBounds } from './cad-interface-state.js';
import { cadPoint, multiplyCadMatrices } from './cad-affine.js';
import { compileCadJointMotion, cadJointProblems, cadJointCounts, CAD_JOINT_LIMITS } from './cad-joints-data.js';
import { flags } from './organization.js';
import { inspectContinuousMotion } from './cad-continuous-motion.js';

import { inspectFit } from './cad-mechanical-fit.js';
import { planCableRoute } from './cad-cable-route.js';

import { inspectLoad } from './cad-mechanical-load.js';
import { inspectTolerances } from './cad-fit-tolerances.js';
import { inspectFollowCable, inspectFollowTravel } from './cad-follow-cable-commands.js';
export const mechanicalQueries = {
  check_load:
    'Static estimate. targetId, loadCase screw (axialForceN positive compression, efficiency 0..1) or shaft (transverseForceN, torqueNm), spanMm, youngModulusMPa, optional yieldStrengthMPa. support pinned-pinned or fixed-free, screw also fixed-fixed or fixed-pinned.',
  check_tolerances:
    'leftId,rightId, signed diameter deviations shaftLower,shaftUpper,boreLower,boreUpper in mm. Optional offsetDeviation,angleDeviation (deg),phaseDeviation,pitchDeviation,minimumDistance,maxClearance,values,exact. Conservative radial clearance limits.',
  follow_cable:
    'List saved leads with {}. Evaluate id or design using leftId,rightId with optional start,end (world mm), direction, diameter,bendRadius,clearance,reserve or length. Optional joint values. Supply id, values and integer steps (1..60) to sample from the saved position. Save via separate followCable add preview.',
  check_fit:
    'leftId and rightId. Shaft/bore or threaded pair from CAD sources. Optional values, maxOffset, angleTolerance in degrees, minOverlap, minimumDistance and maxClearance (radial mm), exact:true for an extra native check. passed:null means unresolved.',
  route_cable:
    'Plan at one pose only. start and end as world triples or leftId and rightId for automatic ports. Optional diameter, bendRadius, clearance, values. Obstacles use world boxes. To insert use routeCable without values on the same revision.',
  performance_estimate:
    'Optional ids. Counts root bodies, joints, repeated geometry and stored geometry bytes. No runtime guarantee.',
  trace_drive:
    'Optional jointId or targetId. Coupling ratio, effective travel, path to the driven part and possible gaps.',
  find_unconnected:
    'Optional ids. Independent roots in the joint graph. physical:true checks for nearby material with native measurements.',
  measure_clearance: 'leftId, rightId and optional values, minimumDistance. Native measurement in mm.',
  find_contacts: 'ids or pairs, optional values and threshold in mm. Native tests after conservative box filtering.',
  find_interferences:
    'ids or pairs, optional values. Only positive volume intersections. Check complete and unresolved.',
  simulate_motion:
    'axes:[{jointId,from,to}], steps:1..240 intervals, pairs:[{leftId,rightId}], optional minimumDistance. Discrete by default (stopAtFirst, engagement:{shaftId,nutId,jointId,minOverlap}). continuous:true requires explicit pairs, checks intervals adaptively (maxDepth:1..24, maxTests, timeLimitMs). Check status: clear, violation or inconclusive.',
  inspect_assembly:
    'Optional ids for candidate search. Reports structural issues, native interference and disconnected parts. maxTests bounds exact pair tests.',
};
function fail(message) {
  throw Object.assign(Error(message), { code: 'MECHANICAL_QUERY_INVALID' });
}
function number(v, lo, hi, integer = false) {
  if (!Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v)))
    fail('Zahl außerhalb des zulässigen Bereichs.');
  return v;
}
function bounds(node, matrix = node.transform) {
  const b = cadInterfaceLocalBounds(node);
  const corners = Array.from({ length: 8 }, (_, i) =>
    cadPoint(
      matrix,
      [0, 1, 2].map((k) => (i & (1 << k) ? b.max[k] : b.min[k])),
    ),
  );
  return {
    min: [0, 1, 2].map((k) => Math.min(...corners.map((p) => p[k]))),
    max: [0, 1, 2].map((k) => Math.max(...corners.map((p) => p[k]))),
    corners,
  };
}
function separation(a, b) {
  return Math.hypot(...a.min.map((x, k) => Math.max(0, x - b.max[k], b.min[k] - a.max[k])));
}
function estimate(project, ids) {
  let sources = 0,
    bytes = 0,
    unmeasured = 0;
  const keys = new Set();
  const roots = project.nodes.filter((n) => !ids || ids.has(n.id));
  for (const n of roots) {
    const key = n.brep?.sha256 ?? n.geometryIdentity?.shapeDigest ?? n.mesh?.sha256 ?? n.brep?.data;
    if (key) keys.add(key);
    else unmeasured++;
    const visit = (t) => {
      sources++;
      bytes +=
        t.brep?.bytes ??
        t.brep?.data?.length ??
        t.mesh?.bytes ??
        ((t.mesh?.verts?.length ?? 0) + (t.mesh?.triangles?.length ?? 0)) * 4;
      for (const child of t.children ?? []) visit(child);
    };
    visit(n);
  }
  const joints = project.joints?.joints.length ?? 0;
  const { fixedTotal, movingTotal } = cadJointCounts(project.joints?.joints);
  const treeSlots = CAD_JOINT_LIMITS.tree - joints;
  const fixedSlots = CAD_JOINT_LIMITS.fixed - fixedTotal;
  const movingSlots = CAD_JOINT_LIMITS.moving - movingTotal;
  return {
    roots: roots.length,
    sources,
    geometryPayloadBytes: bytes,
    duplicateRootsByDigest: roots.length - unmeasured - keys.size,
    withoutDigest: unmeasured,
    joints,
    fixedTotal, movingTotal, fixedSlots, movingSlots,
    treeSlots, jointSlots: Math.min(treeSlots, movingSlots),
    baseSlots: CAD_JOINT_LIMITS.bases - (project.joints?.bases.length ?? 0),
    scope:
      'Geometriedaten ohne Cache, Triangulierung und Arbeitsspeicher des Kernels. Gleiche Geometrien sind Kandidaten für Instanzen.',
  };
}
function graph(project, o) {
  const { joints = [], gears = [], drives = [] } = project.joints ?? {};
  const byId = new Map(joints.map((j) => [j.id, j])),
    incoming = new Map(joints.map((j) => [j.childId, j]));
  const edges = [
    ...drives
      .filter((d) => d.kind === 'screw')
      .map((d) => ({
        input: d.rotary,
        output: d.linear,
        ratio: (d.direction * d.lead) / 360,
        phase: d.phase,
        lead: d.lead,
        id: d.id,
      })),
    ...gears.map((g) => ({
      input: g.jointA,
      output: g.jointB,
      ratio: ((g.kind === 'external' ? -1 : 1) * g.axisSign * g.teethA) / g.teethB,
      phase: g.phase,
      id: g.id,
    })),
  ];
  const path = [];
  let cursor = o.targetId;
  while (incoming.has(cursor) && path.length < joints.length) {
    const j = incoming.get(cursor);
    path.unshift(j.id);
    cursor = j.parentId;
  }
  const focus = new Set(path);
  if (o.jointId) {
    if (!byId.has(o.jointId)) fail('Antriebsgelenk unbekannt.');
    focus.add(o.jointId);
  }
  for (let i = 0; i < edges.length; i++)
    for (const e of edges)
      if (focus.has(e.input) || focus.has(e.output)) {
        focus.add(e.input);
        focus.add(e.output);
      }
  const links = edges.filter((e) => (!o.jointId && !o.targetId) || focus.has(e.input));
  const axes = joints
    .filter((j) => j.kind !== 'fixed' && ((!o.jointId && !o.targetId) || focus.has(j.id)))
    .map((j) => {
      let { min, max } = j.limits;
      for (const e of links) {
        if (!e.ratio || ![e.input, e.output].includes(j.id)) continue;
        const inverse = e.input === j.id,
          other = byId.get(inverse ? e.output : e.input);
        if (!other) continue;
        const ends = [other.limits.min, other.limits.max].map((x) =>
          inverse ? (x - e.phase) / e.ratio : e.phase + e.ratio * x,
        );
        min = Math.max(min, Math.min(...ends));
        max = Math.min(max, Math.max(...ends));
      }
      return {
        jointId: j.id,
        name: j.name,
        kind: j.kind,
        value: j.value,
        limits: j.limits,
        effective: { min, max },
        parentId: j.parentId,
        childId: j.childId,
        coupled: links.some((e) => [e.input, e.output].includes(j.id)),
      };
    });
  return {
    path,
    axes,
    links,
    actuators: drives.filter(
      (d) =>
        d.kind !== 'screw' &&
        ((!o.jointId && !o.targetId) || [d.table, d.swivel, d.extension].some((x) => focus.has(x))),
    ),
    problems: cadJointProblems(project, project.joints ?? { version: 1, bases: [], joints: [] }),
    scope: 'Gespeicherte Kinematik. Wirksame Grenzen aus direkter Kopplung, ohne Bauraumprüfung.',
  };
}
function overlap(spec, project, lookup, placement) {
  const j = project.joints?.joints.find((j) => j.id === spec.jointId);
  if (j?.kind !== 'prismatic' || spec.shaftId === spec.nutId)
    fail('Für den Gewindeeingriff Schiebegelenk, Spindel und Mutter wählen.');
  const frame = multiplyCadMatrices(placement.get(j.parentId) ?? lookup(j.parentId).transform, j.parentFrame);
  const axis = frame.slice(8, 11);
  const projectPart = (id) => {
    const c = bounds(lookup(id), placement.get(id)).corners.map((p) => p.reduce((sum, v, k) => sum + axis[k] * v, 0));
    return [Math.min(...c), Math.max(...c)];
  };
  const [a, b] = projectPart(spec.shaftId),
    [c, d] = projectPart(spec.nutId);
  return {
    axialOverlap: Math.max(0, Math.min(b, d) - Math.max(a, c)),
    minOverlap: number(spec.minOverlap ?? d - c, 0, 1e5),
    nutSpan: d - c,
    scope: 'Projektion der lokalen Hüllkörper entlang der Schubachse, kein Nachweis des Flankeneingriffs.',
  };
}
export async function inspectMechanics(project, kind, o = {}, check, signal) {
  if (!Object.hasOwn(mechanicalQueries, kind)) fail('Unbekannte Prüfung.');
  if (kind === 'check_load') return inspectLoad(project, o, check, signal);
  if (kind === 'check_tolerances') return inspectTolerances(project, o, check, signal);
  if (kind === 'follow_cable')
    return o.steps === undefined ? inspectFollowCable(project, o) : inspectFollowTravel(project, o, signal);
  if (kind === 'check_fit') return inspectFit(project, o, check, signal);
  if (kind === 'route_cable') {
    const { points, ...report } = planCableRoute(project, o);
    delete report.values;
    return { ...report, pointCount: points.length, poseRequested: !!o.values?.length };
  }
  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  function lookup(id) {
    if (!nodes.has(id)) fail('Unbekanntes Hauptteil ' + id);
    return nodes.get(id);
  }
  if (o.ids !== undefined && (!Array.isArray(o.ids) || !o.ids.length || o.ids.length > CAPACITY.roots))
    fail('1 bis ' + CAPACITY.roots + ' Hauptteile angeben.');
  const ids = o.ids ? new Set(o.ids) : null;
  if (ids) for (const id of ids) lookup(id);
  if (o.targetId !== undefined) lookup(o.targetId);
  if (kind === 'performance_estimate') return estimate(project, ids);
  if (kind === 'trace_drive') return graph(project, o);
  const visible = project.nodes.filter(
    (n) =>
      !n.suppressed &&
      !flags(n, project).hidden &&
      (n.kind === 'cad' ? n.solid : n.kind === 'mesh' && n.meshRole !== 'hole'),
  );
  const active = new Set(visible.map((n) => n.id));
  for (const k of ['physical', 'allowContact', 'stopAtFirst', 'continuous'])
    if (o[k] !== undefined && typeof o[k] !== 'boolean') fail(k + ' muss true oder false sein.');
  if (o.values !== undefined && !Array.isArray(o.values)) fail('Gelenkwerte als Liste angeben.');
  const roots = visible.filter((n) => !ids || ids.has(n.id));
  if (ids && roots.length !== ids.size) fail('Sichtbare fertige Materialkörper wählen.');
  const bound = new Set((project.joints?.joints ?? []).flatMap((j) => [j.parentId, j.childId]));
  const independent = roots.filter((n) => !bound.has(n.id)).map((n) => n.id);
  const scope = 'Ungebunden bezeichnet fehlende Gelenke. Eine Berührung allein belegt keine Befestigung.';
  const limit = number(o.limit ?? 16, 1, 100, true);
  const structural = { independentCount: independent.length, independent: independent.slice(0, limit), scope };
  if (kind === 'find_unconnected' && !o.physical) return structural;
  const motion = compileCadJointMotion(project);
  const pairs = o.pairs ?? (o.leftId || o.rightId ? [{ leftId: o.leftId, rightId: o.rightId }] : undefined);
  if (pairs && (!Array.isArray(pairs) || !pairs.length || pairs.length > 128)) fail('1 bis 128 Prüfpaare angeben.');
  const exact = kind === 'measure_clearance';
  if (exact && pairs?.length !== 1) fail('Genau ein Paar messen.');
  const sim = kind === 'simulate_motion';
  const stepCount = sim ? number(o.steps ?? 12, 1, 240, true) : 0;
  const threshold = number(o.threshold ?? 0.01, 0, 100000);
  const minimumDistance = number(o.minimumDistance ?? 0, 0, 100000);
  const tolerance = number(o.tolerance ?? 1e-6, 1e-7, 0.01);
  const maxTests = number(o.maxTests ?? (sim ? 64 : 12), 1, 512, true);
  const timeout = number(o.timeLimitMs ?? 60000, 1, 300000);
  const started = performance.now();
  const axes = sim ? o.axes : [];
  if (sim && (!Array.isArray(axes) || !axes.length || axes.length > 32)) fail('Zu bewegende Achsen angeben.');
  for (const a of axes) {
    const j = project.joints?.joints.find((j) => j.id === a?.jointId && j.kind !== 'fixed');
    if (!j) fail('Unbekanntes Bewegungsgelenk.');
    number(a.from, j.limits.min, j.limits.max);
    number(a.to, j.limits.min, j.limits.max);
  }
  if (sim && o.values !== undefined) fail('Für Fahrten nur axes verwenden.');
  const fixedPairs = pairs?.map((pair) => {
    const { leftId: a, rightId: b } = pair ?? {};
    if (a === b || !active.has(a) || !active.has(b)) fail('Zwei unterschiedliche sichtbare Materialteile wählen.');
    return [a, b];
  });
  if (o.continuous) {
    if (!sim || !fixedPairs) fail('Kontinuierliche Fahrt benötigt simulate_motion und konkrete Prüfpaare.');
    if (o.engagement !== undefined) fail('Gewindeeingriff separat an diskreten Stellungen prüfen.');
    if (o.stopAtFirst === false) fail('Kontinuierliche Fahrt prüft bis zur ersten Verletzung.');
    return inspectContinuousMotion({
      joints: project.joints,
      motion,
      lookup,
      bounds,
      pairs: fixedPairs,
      axes,
      stepCount,
      check,
      signal,
      minimumDistance,
      tolerance,
      allowContact: o.allowContact ?? true,
      maxTests,
      deadline: started + timeout,
      maxDepth: number(o.maxDepth ?? 16, 1, 24, true),
    });
  }
  const found = [],
    touching = new Set(),
    unknown = new Set(),
    samples = [];
  let reason,
    tests = 0,
    rejected = 0,
    candidateCount = 0,
    unresolved = 0,
    processed = 0,
    matchCount = 0,
    firstViolation,
    lastClear,
    closest,
    minEngagement;
  for (let i = 0; i <= stepCount; i++) {
    if (signal?.aborted) throw Object.assign(Error('Prüfung abgebrochen.'), { code: 'ABORTED' });
    const values = sim
      ? axes.map((a) => ({
          jointId: a.jointId,
          value: i === stepCount ? a.to : a.from + ((a.to - a.from) * i) / stepCount,
        }))
      : (o.values ?? []);
    const pose = motion.preview(values);
    const placement = new Map(pose.placements.map((p) => [p.rootId, p.transform]));
    const boxes = new Map();
    function box(id) {
      if (!boxes.has(id)) boxes.set(id, bounds(lookup(id), placement.get(id)));
      return boxes.get(id);
    }
    const candidates = [];
    function consider(a, b) {
      const gap = separation(box(a), box(b));
      if (!exact && gap > Math.max(minimumDistance, sim || kind === 'find_interferences' ? 0 : threshold) + tolerance) {
        rejected++;
        return;
      }
      candidates.push({ leftId: a, rightId: b, gap });
    }
    if (fixedPairs) {
      for (const [a, b] of fixedPairs) consider(a, b);
    } else {
      const sweep = visible.map((n) => n.id).sort((a, b) => box(a).min[0] - box(b).min[0]);
      const moving = new Set(pose.affectedIds);
      if (sim) {
        const targets = new Set(axes.map((a) => a.jointId));
        const links = [...(project.joints?.drives ?? []), ...(project.joints?.gears ?? [])];
        for (let round = 0; round < links.length; round++) {
          const before = targets.size;
          for (const d of links) {
            const e = d.linear
              ? [d.linear, d.rotary]
              : d.table
                ? [d.table, d.extension, d.swivel]
                : [d.jointA, d.jointB];
            if (e.some((k) => targets.has(k))) e.forEach((k) => targets.add(k));
          }
          if (targets.size === before) break;
        }
        const joints = project.joints.joints;
        for (let n = 0; n < joints.length; n++) {
          const old = moving.size;
          for (const j of joints) if (targets.has(j.id) || moving.has(j.parentId)) moving.add(j.childId);
          if (moving.size === old) break;
        }
      }
      for (let p = 0; p < sweep.length; p++)
        for (let q = p + 1; q < sweep.length; q++) {
          const a = sweep[p],
            b = sweep[q];
          if (box(b).min[0] > box(a).max[0] + Math.max(threshold, minimumDistance) + tolerance) break;
          if (ids && !ids.has(a) && !ids.has(b)) continue;
          if (sim && !moving.has(a) && !moving.has(b)) continue;
          consider(a, b);
        }
    }
    candidateCount += candidates.length;
    const sample = { index: i, values, passed: true };
    if (sim && o.engagement) {
      const e = overlap(o.engagement, project, lookup, placement);
      if (!minEngagement || e.axialOverlap < minEngagement.axialOverlap) minEngagement = { ...e, index: i };
      if (e.axialOverlap + tolerance < e.minOverlap || e.axialOverlap <= tolerance) {
        sample.passed = false;
        sample.engagement = e;
      }
    }
    for (const { leftId, rightId } of candidates) {
      if (signal?.aborted) throw Object.assign(Error('Prüfung abgebrochen.'), { code: 'ABORTED' });
      if (tests >= maxTests || performance.now() - started > timeout) {
        reason = tests >= maxTests ? 'test-limit' : 'time-limit';
        break;
      }
      const r = await check({
        leftId,
        rightId,
        values,
        minimumDistance,
        tolerance,
        allowContact: o.allowContact ?? true,
      });
      tests++;
      if (exact) return r;
      const hit = {
        leftId,
        rightId,
        classification: r.classification,
        method: r.method,
        volume: r.volume,
        distance: r.distance,
        passed: r.passed,
      };
      if (Number.isFinite(r.distance) && (!closest || r.distance < closest.distance)) closest = { ...hit, index: i };
      if (r.passed == null) {
        unresolved++;
        unknown.add(leftId);
        unknown.add(rightId);
      }
      const near = Number.isFinite(r.distance) && r.distance <= threshold + tolerance;
      if (r.intersects || near) {
        touching.add(leftId);
        touching.add(rightId);
      }
      if (sim) {
        if (r.passed === false) {
          sample.passed = false;
          sample.violation ??= hit;
        } else if (r.passed == null && sample.passed === true) sample.passed = null;
      } else if (
        kind === 'find_contacts' ? near && !r.intersects : r.intersects || r.classification === 'clearance-violation'
      ) {
        matchCount++;
        if (found.length < limit) found.push(hit);
      }
    }
    if (reason) break;
    processed++;
    if (sim) {
      if (sample.passed === false) {
        firstViolation ??= sample;
        if (o.stopAtFirst !== false) {
          reason = 'violation';
          break;
        }
      }
      if (sample.passed === true && !firstViolation && !unresolved) lastClear = sample;
      if (samples.length < limit) samples.push({ index: i, passed: sample.passed });
      if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
    }
  }
  const complete = !reason && !unresolved;
  const common = {
    complete,
    reason: reason ?? (unresolved ? 'unresolved' : 'finished'),
    tests,
    candidateCount,
    rejected,
    unresolved,
  };
  if (sim)
    return {
      ...common,
      processed,
      requested: stepCount + 1,
      firstViolation,
      lastClear,
      closest,
      minEngagement,
      samples,
      continuous: false,
      scope:
        'Diskrete Stellungen. Erste festgestellte Verletzung und letzte zuvor bestandene Stichprobe. Abstand nur für gemessene Paare.',
    };
  const free = complete ? roots.filter((n) => !touching.has(n.id) && !unknown.has(n.id)).map((n) => n.id) : undefined;
  return {
    ...common,
    matchCount,
    matches: found,
    ...(kind === 'find_unconnected' || kind === 'inspect_assembly'
      ? { ...structural, ...(!pairs && free ? { isolatedCount: free.length, isolated: free.slice(0, limit) } : {}) }
      : {}),
    ...(kind === 'inspect_assembly' ? { drives: graph(project, o) } : {}),
  };
}
