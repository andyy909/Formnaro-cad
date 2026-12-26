import { compileCadJointMotion } from './cad-joints-data.js';
import { flags } from './organization.js';
import { identifyFit } from './cad-mechanical-fit-sources.js';

const scope =
  'Nenngeometrie der ausgewählten Quellen in einer Gelenkstellung. Maße in mm und Winkel in Grad. Keine Fertigungs-, Last- oder Bewegungsfreigabe.';
const fmt = (n) => n.toLocaleString('de-DE', { maximumFractionDigits: 5 });
const near = (x, y, t) => Math.abs(x - y) <= t;
const wrap = (z, period) => z - Math.round(z / period) * period;
function fail(message) {
  throw Object.assign(Error(message), { code: 'MECHANICAL_QUERY_INVALID' });
}
function aborted(signal) {
  if (signal?.aborted) throw Object.assign(Error('Passungsprüfung abgebrochen.'), { code: 'ABORTED' });
}
function criteria(o) {
  const policy = {
    tolerance: 1e-6,
    maxOffset: 0.01,
    angleTolerance: 0.01,
    minOverlap: null,
    minimumDistance: 0,
    maxClearance: null,
    allowContact: true,
    exact: false,
  };
  for (const k of Object.keys(o)) {
    if (['leftId', 'rightId', 'values'].includes(k)) continue;
    if (!Object.hasOwn(policy, k)) fail('Unbekannte Passungsoption ' + k);
    const x = o[k];
    if (typeof policy[k] === 'boolean') {
      if (typeof x !== 'boolean') fail(k + ' als Wahrheitswert angeben.');
    } else if (
      !Number.isFinite(x) ||
      x < 0 ||
      x > 100000 ||
      (k === 'tolerance' && (x < 1e-7 || x > 0.01)) ||
      (k === 'angleTolerance' && x >= 90)
    )
      fail('Ungültige Grenze für ' + k);
    policy[k] = x;
  }
  if (policy.maxClearance !== null && policy.minimumDistance > policy.maxClearance)
    fail('Mindestspiel größer als Höchstspiel.');
  return policy;
}

function alignment(s, b) {
  const vector = b.center.clone().sub(s.center);
  const dot = s.z.dot(b.z),
    sin = s.z.clone().cross(b.z).length();
  const angleDeg = (Math.atan2(sin, Math.abs(dot)) * 180) / Math.PI;
  const offset = vector.dot(s.z);
  const project = (span) => span.map((v) => offset + dot * v).sort((a, b) => a - b);
  const [lo, hi] = project([b.lo, b.hi]);
  const [u, v] = project([b.start, b.end]);
  const axialOverlap = Math.max(0, Math.min(s.hi, hi) - Math.max(s.lo, lo));
  const start = Math.max(s.start, u),
    end = Math.min(s.end, v);
  const effectiveOverlap = Math.max(0, end - start);
  const axisDistance = (t) => vector.clone().addScaledVector(b.z, t).cross(s.z).length();
  const axisOffset =
    effectiveOverlap > 0 && Math.abs(dot) > 1e-12
      ? Math.max(axisDistance((start - offset) / dot), axisDistance((end - offset) / dot))
      : axisDistance(0);
  let blind = false;
  if (b.hostSpan) {
    const [a, z] = project(b.hostSpan);
    blind = Math.min(z, s.hi) - Math.max(a, s.lo) > axialOverlap + 1e-6;
  }
  const headOverlap = s.headLength ? Math.max(0, Math.min(s.lo, hi) - Math.max(s.lo - s.headLength, lo)) : 0;
  return { axisOffset, angleDeg, axialOverlap, effectiveOverlap, dot, offset, blind, headOverlap };
}
function profileRadius(p, z) {
  const along = Math.abs(wrap(z, p.pitch));
  const fraction = Math.min(1, Math.max(0, (along - p.crest / 2) / p.flank));
  return p.majorRadius - (p.majorRadius - p.minorRadius) * fraction;
}
// An aligned pair of helical profiles is periodic in axial distance. The
// difference of the two radii is piecewise linear between their breakpoints.
// Check all these corners instead of sampling one arbitrary radial section.
function threads(s, b, fit, tol, issue, unknown) {
  const a = s.profile,
    c = b.profile;
  if (a.hand !== c.hand) issue('hand', 'Unterschiedliche Gewinderichtungen.');
  if (a.starts !== c.starts) issue('starts', 'Unterschiedliche Gangzahl.');
  if (!near(a.pitch, c.pitch, tol)) issue('pitch', 'Steigungen stimmen nicht überein.');
  if (!near(a.diameter, c.diameter, tol)) issue('diameter', 'Nenndurchmesser stimmen nicht überein.');
  if (
    a.profile !== c.profile ||
    !near(a.crest, c.crest, tol) ||
    !near(a.flank / (a.majorRadius - a.minorRadius), c.flank / (c.majorRadius - c.minorRadius), tol)
  )
    issue('profile', 'Gewindeprofile oder Flankenwinkel weichen ab.');
  if (c.minorRadius >= a.majorRadius - tol) issue('engagement', 'Gewindeflanken greifen radial nicht ineinander.');
  const report = { shaft: a, bore: c, engagedPitches: fit.effectiveOverlap / a.pitch };
  if (a.hand !== c.hand || a.starts !== c.starts || !near(a.pitch, c.pitch, tol)) return report;
  if (Math.abs(a.pitch - c.pitch) * report.engagedPitches > tol) {
    unknown('pitch-drift', 'Steigungsfehler summiert sich über den Eingriff.');
    return report;
  }
  if (fit.axisOffset > tol || fit.angleDeg > 1e-5) {
    unknown('thread-axis', 'Flankenabstand bei versetzten oder geneigten Gewinden ist nicht nachgewiesen.');
    return report;
  }
  // Relative azimuth of the nut's local X meridian, measured about the shaft.
  // Reversing the nut axis reverses its local Z offset too.
  const theta = Math.atan2(s.z.clone().cross(s.x).dot(b.x), s.x.dot(b.x));
  const signedLead = c.hand === 'right' ? c.lead : -c.lead;
  const phaseError = wrap(
    fit.offset + Math.sign(fit.dot) * c.phaseOrigin - (signedLead * theta) / (2 * Math.PI) - a.phaseOrigin,
    a.pitch,
  );
  const corners = (p, shift) => [p.crest / 2, p.crest / 2 + p.flank].flatMap((t) => [shift - t, shift + t]);
  const points = [...corners(a, 0), ...corners(c, phaseError)];
  const gaps = points.map((t) => profileRadius(c, t - phaseError) - profileRadius(a, t));
  return { ...report, phaseError, profileGap: Math.min(...gaps), maximumProfileGap: Math.max(...gaps) };
}

export async function inspectFit(project, options = {}, check, signal) {
  aborted(signal);
  if (!options || Object.getPrototypeOf(options) !== Object.prototype) fail('Passungsoptionen als Objekt angeben.');
  const { leftId, rightId, values = [] } = options;
  const policy = criteria(options),
    { tolerance: tol } = policy;
  const roots = [leftId, rightId].map((id) => project.nodes.find((n) => n.id === id));
  if (
    typeof leftId !== 'string' ||
    typeof rightId !== 'string' ||
    leftId === rightId ||
    roots.some(
      (n) =>
        !n ||
        n.suppressed ||
        flags(n, project).hidden ||
        (n.kind === 'cad' ? !n.solid : n.kind !== 'mesh' || n.meshRole === 'hole'),
    )
  )
    fail('Zwei verschiedene sichtbare Materialteile wählen.');
  if (!Array.isArray(values)) fail('Gelenkwerte als Liste angeben.');
  const placements = new Map(
    compileCadJointMotion(project)
      .preview(values)
      .placements.map((x) => [x.rootId, x.transform]),
  );
  const { shaft: s, bore: b, reason } = identifyFit(...roots, placements);
  const issues = [];
  const issue = (code, message) => issues.push({ code, message, severity: 'error' });
  const unknown = (code, message) => issues.push({ code, message, severity: 'unknown' });
  const report = {
    leftId,
    rightId,
    values: structuredClone(values),
    criteria: policy,
    issues,
    scope,
    kind: 'unknown',
    method: 'native-source',
  };
  if (reason) unknown('source', reason);
  else {
    const fit = alignment(s, b);
    const { axisOffset, angleDeg, axialOverlap, effectiveOverlap } = fit;
    const radialClearance = b.radius - s.radius;
    const source = (f) => ({
      rootId: f.root.id,
      id: f.node.id,
      name: f.node.name,
      type: f.node.recipe.type,
      diameter: 2 * f.radius,
      axis: f.z.toArray(),
      center: f.center.toArray(),
    });
    Object.assign(report, {
      kind: s.isThread ? 'thread' : 'shaft-bore',
      shaft: source(s),
      bore: source(b),
      axisOffset,
      angleDeg,
      axialOverlap,
      effectiveOverlap,
      radialClearance,
      diametralClearance: radialClearance * 2,
    });
    if (angleDeg > policy.angleTolerance + 1e-9) issue('angle', 'Winkelfehler über der Grenze.');
    if (axisOffset > policy.maxOffset + tol) issue('offset', 'Achsversatz über der Grenze.');
    policy.minOverlap ??= s.profile?.pitch ?? 0;
    if (effectiveOverlap <= tol || effectiveOverlap + tol < policy.minOverlap)
      issue('overlap', 'Zu wenig axialer Eingriff außerhalb der Fasen.');
    if (fit.blind) issue('blind', 'Welle reicht über den Bohrungsgrund hinaus.');
    if (fit.headOverlap > tol) unknown('head', 'Eingriff reicht bis in den Schraubenkopf.');
    if (s.isThread) report.thread = threads(s, b, fit, tol, issue, unknown);
    const gap = report.thread?.profileGap ?? radialClearance;
    // Inclined shafts have elliptical cross sections. The radial model only
    // certifies parallel axes, even when a wider alignment tolerance is set.
    if (angleDeg > 1e-5 && angleDeg <= policy.angleTolerance)
      unknown('tilt', 'Geneigte Passung benötigt eine gesonderte Prüfung der Kontaktflächen.');
    const available = gap - axisOffset;
    report.minimumRadialClearance = available;
    if (available < -tol) issue('interference', 'Negative radiale Luft oder überlappende Gewindeflanken.');
    else if (available + tol < policy.minimumDistance || (!policy.allowContact && available <= tol))
      issue('minimum', 'Mindestspiel unterschritten.');
    report.maximumRadialClearance = (report.thread?.maximumProfileGap ?? radialClearance) + axisOffset;
    if (policy.maxClearance !== null && report.maximumRadialClearance > policy.maxClearance + tol)
      issue('maximum', 'Höchstspiel überschritten.');
  }
  if (policy.exact) {
    if (typeof check !== 'function') unknown('unavailable', 'Native Volumenprüfung nicht verfügbar.');
    else {
      const r = await check({
        leftId,
        rightId,
        values,
        tolerance: tol,
        minimumDistance: 0,
        allowContact: policy.allowContact,
      });
      aborted(signal);
      const { classification, passed, distance, method, volume, intersects } = r;
      report.verification = { classification, passed, distance, method, volume, intersects };
      if (method !== 'native-brep' || typeof passed !== 'boolean')
        unknown('verification', 'Keine eindeutige native Volumenprüfung.');
      else if (!passed || intersects) issue('collision', 'Volumenschnitt oder nicht zugelassener Kontakt.');
    }
  }
  const passed = issues.some((i) => i.severity === 'error') ? false : issues.length ? null : true;
  const label = passed === null ? 'Ungeklärt' : passed ? 'Nennpassung erfüllt' : 'Passung verfehlt';
  const dimensions = reason
    ? ''
    : ' Spiel radial ' +
      fmt(report.radialClearance) +
      ' mm, Achsversatz ' +
      fmt(report.axisOffset) +
      ' mm, Winkelfehler ' +
      fmt(report.angleDeg) +
      '°, Eingriff ' +
      fmt(report.effectiveOverlap) +
      ' mm.';
  const problem = issues.find((i) => i.severity === 'error') ?? issues[0];
  return {
    ...report,
    passed,
    status: passed === null ? 'unresolved' : passed ? 'compatible' : 'incompatible',
    summary: label + '.' + dimensions + (problem ? ' ' + problem.message : ''),
  };
}
