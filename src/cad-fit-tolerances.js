import { inspectFit } from './cad-mechanical-fit.js';

const scope =
  'Konservative Grenzrechnung in einer Stellung, Maße in mm und Winkel in Grad. Die Passungsart bezieht sich nur auf Durchmesser. ' +
  'Die Reserve bewertet radiales Spiel im geraden Eingriff. Zusätzlicher Winkel um den Eingriffsbeginn. ' +
  'Keine Prüfung von Restwand, Verformung, Last oder Bewegung. ' +
  'Eine optionale Volumenprüfung gilt nur für die Nenngeometrie.';
const threadScope =
  ' Beide Gewindeprofile werden radial um das halbe jeweilige Durchmesser-Abmaß verschoben. ' +
  'Phasenfehler am Eingriffsbeginn und relative Steigungsabweichung je Teilung wirken als axialer Versatz der unveränderten Profile. ' +
  'Radialer Profilabstand, kein Flankennormalspiel.';
const labels = {
  clearance: 'Spielpassung',
  interference: 'Übermaßpassung',
  transition: 'Übergangspassung',
  'line-to-line': 'Nullspiel',
};
const fmt = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 6 });
const zero = (v) => (Math.abs(v) < 1e-10 ? 0 : v);
const deviations = ['shaftLower', 'shaftUpper', 'boreLower', 'boreUpper'];
const extras = ['offsetDeviation', 'angleDeviation', 'phaseDeviation', 'pitchDeviation'];
const bounds = ['minimumDistance', 'maxClearance'];

function fail(message) {
  throw Object.assign(Error(message), { code: 'MECHANICAL_QUERY_INVALID' });
}
function criteria(options) {
  if (!options || Object.getPrototypeOf(options) !== Object.prototype) fail('Toleranzen als Objekt angeben.');
  const allowed = ['leftId', 'rightId', 'values', 'allowContact', 'exact', ...deviations, ...extras, ...bounds];
  for (const [k, v] of Object.entries(options)) {
    if (!allowed.includes(k)) fail('Unbekannte Toleranzoption ' + k);
    if (['allowContact', 'exact'].includes(k) && typeof v !== 'boolean') fail(k + ' als Wahrheitswert angeben.');
    if ([...extras, ...bounds].includes(k) && (!Number.isFinite(v) || v < 0 || v > 100000))
      fail('Ungültiger Betrag für ' + k);
  }
  for (const k of deviations)
    if (!Number.isFinite(options[k]) || Math.abs(options[k]) > 100000)
      fail(k + ' als Durchmesser-Abmaß in mm angeben.');
  if (options.shaftLower > options.shaftUpper || options.boreLower > options.boreUpper)
    fail('Unteres Abmaß darf das obere Abmaß nicht überschreiten.');
  if (options.angleDeviation >= 90) fail('Winkelabweichung muss kleiner als 90° sein.');
  if (options.minimumDistance > options.maxClearance) fail('Mindestspiel größer als Höchstspiel.');
  const { leftId, rightId, values = [], ...policy } = options;
  return {
    pair: { leftId, rightId, values },
    policy: {
      offsetDeviation: 0,
      angleDeviation: 0,
      phaseDeviation: 0,
      pitchDeviation: 0,
      minimumDistance: 0,
      maxClearance: null,
      allowContact: true,
      exact: false,
      ...policy,
    },
  };
}
function limits(source, lower, upper) {
  const { id, rootId, diameter } = source;
  if (diameter + lower <= 0) fail('Kleinstmaß von ' + source.name + ' muss positiv sein.');
  return {
    id,
    rootId,
    nominalDiameter: diameter,
    lower,
    upper,
    minDiameter: diameter + lower,
    maxDiameter: diameter + upper,
    width: upper - lower,
  };
}
function dimensionClass(min, max) {
  if (min === 0 && max === 0) return 'line-to-line';
  if (min >= 0) return 'clearance';
  if (max <= 0) return 'interference';
  return 'transition';
}

// Pivot at the first plane of engagement. In each following bore plane the
// shaft section is an ellipse, with major radius R / cos(angle).
function misalignment(nominal, policy, shaft) {
  const angle = ((nominal.angleDeg + policy.angleDeviation) * Math.PI) / 180;
  if (angle >= Math.PI / 2) fail('Gesamtneigung muss kleiner als 90° sein.');
  const length = nominal.effectiveOverlap;
  const runout = length * Math.tan(angle);
  const radialOffset = nominal.axisOffset + policy.offsetDeviation + runout;
  const stretch = 1 / Math.cos(angle) - 1;
  const radius = shaft.maxDiameter / 2;
  const projection = radius * stretch;
  const axialShift = length * stretch + radius * Math.tan(angle);
  return { runout, radialOffset, projection, axialShift };
}

function threadBounds(report) {
  const { nominal, criteria: p, alignment, issues } = report;
  const { shaft: s, bore: b, phaseError, engagedPitches, profileGap, maximumProfileGap } = nominal.thread;
  const core = s.minorRadius + p.shaftLower / 2;
  if (core <= 0 || b.minorRadius + p.boreLower / 2 <= 0) fail('Kleinster Gewindekerndurchmesser muss positiv sein.');
  if (p.pitchDeviation >= Math.min(s.pitch, b.pitch)) fail('Steigungsabweichung muss kleiner als die Teilung sein.');
  if (!Number.isFinite(profileGap) || !Number.isFinite(maximumProfileGap)) return null;

  // A displaced helical profile also changes its local azimuth. Include that
  // phase shift as well as the direct loss of radial clearance.
  const reach = alignment.radialOffset + alignment.projection;
  if (reach >= core) {
    issues.push({ code: 'thread-axis', severity: 'unknown', message: 'Achsabweichung erreicht den Gewindekern.' });
    return null;
  }
  const azimuthShift = (s.lead * Math.asin(reach / core)) / (2 * Math.PI);
  const pitchDrift = (p.pitchDeviation + Math.abs(s.pitch - b.pitch)) * engagedPitches;
  const phaseShift = p.phaseDeviation + pitchDrift + alignment.axialShift + azimuthShift;
  // A shifted piecewise-linear profile can change at most by its steepest
  // flank times axial shift, and never beyond the actual root or crest.
  const slope = (s.majorRadius - s.minorRadius) / s.flank;
  const minProfileGap = Math.max(b.minorRadius - s.majorRadius, profileGap - slope * phaseShift);
  const maxProfileGap = Math.min(b.majorRadius - s.minorRadius, maximumProfileGap + slope * phaseShift);
  const minEngagement = s.majorRadius + p.shaftLower / 2 - (b.minorRadius + p.boreUpper / 2) - reach;
  if (minEngagement <= 0)
    issues.push({ code: 'engagement', severity: 'error', message: 'Radialer Flankeneingriff nicht gesichert.' });
  report.thread = {
    phaseError,
    pitchDrift,
    azimuthShift,
    phaseShift,
    slope,
    minProfileGap,
    maxProfileGap,
    minEngagement,
  };
  return {
    min: minProfileGap + (p.boreLower - p.shaftUpper) / 2,
    max: maxProfileGap + (p.boreUpper - p.shaftLower) / 2,
  };
}

function evaluate(report) {
  const { nominal: n, criteria: p, issues } = report;
  if (n.kind === 'unknown') return;
  if (n.kind !== 'thread' && (p.phaseDeviation || p.pitchDeviation))
    fail('Phasen- und Steigungsabweichungen sind nur für Gewinde möglich.');
  const shaft = limits(n.shaft, p.shaftLower, p.shaftUpper);
  const bore = limits(n.bore, p.boreLower, p.boreUpper);
  const minD = zero(bore.minDiameter - shaft.maxDiameter);
  const maxD = zero(bore.maxDiameter - shaft.minDiameter);
  Object.assign(report, {
    shaft,
    bore,
    minDiametralClearance: minD,
    maxDiametralClearance: maxD,
    classification: dimensionClass(minD, maxD),
  });
  if (n.effectiveOverlap <= 0 || n.angleDeg > 1e-5) return;
  const alignment = misalignment(n, p, shaft);
  report.alignment = alignment;
  const gap = n.kind === 'thread' ? threadBounds(report) : { min: minD / 2, max: maxD / 2 };
  if (!gap) return;
  const min = zero(gap.min - alignment.radialOffset - alignment.projection);
  const max = zero(gap.max + alignment.radialOffset);
  const lowerReserve = zero(min - p.minimumDistance);
  const upperReserve = p.maxClearance === null ? null : zero(p.maxClearance - max);
  Object.assign(report, {
    minRadialClearance: min,
    maxRadialClearance: max,
    lowerReserve,
    upperReserve,
    toleranceReserve: Math.min(lowerReserve, upperReserve ?? Infinity),
  });
  if (lowerReserve < 0 || (!p.allowContact && min <= 0))
    issues.push({ code: 'minimum', severity: 'error', message: 'Mindestspiel im Grenzfall nicht gesichert.' });
  if (upperReserve !== null && upperReserve < 0)
    issues.push({ code: 'maximum', severity: 'error', message: 'Höchstspiel im Grenzfall überschritten.' });
}

export async function inspectTolerances(project, options, check, signal) {
  const { pair, policy } = criteria(options);
  const nominal = await inspectFit(
    project,
    { ...pair, exact: policy.exact, allowContact: policy.allowContact },
    check,
    signal,
  );
  const report = {
    leftId: pair.leftId,
    rightId: pair.rightId,
    values: nominal.values,
    kind: nominal.kind,
    method: 'worst-case',
    criteria: policy,
    nominal,
    // Both deviations may lie on the same side of zero. The actual limits
    // then supersede signed nominal gaps. Eccentricity is already part of
    // the radial budget. Preserve source, alignment and BRep failures.
    issues: nominal.issues.filter((i) => !['minimum', 'interference', 'engagement', 'offset'].includes(i.code)),
    classification: 'unknown',
    minDiametralClearance: null,
    maxDiametralClearance: null,
    minRadialClearance: null,
    maxRadialClearance: null,
    toleranceReserve: null,
    scope: scope + (nominal.kind === 'thread' ? threadScope : ''),
  };
  evaluate(report);
  const error = report.issues.find((i) => i.severity === 'error');
  const passed = error ? false : report.issues.length || report.toleranceReserve === null ? null : true;
  const status = passed === null ? 'unresolved' : passed ? 'compatible' : 'incompatible';
  const verdict = passed === null ? 'Ungeklärt' : passed ? 'Grenzmaße erfüllt' : 'Grenzprüfung verfehlt';
  const { classification, minRadialClearance: min, maxRadialClearance: max, toleranceReserve } = report;
  const label = labels[classification] ? ' ' + labels[classification] + ' nach Durchmesser.' : '';
  const dimensions =
    min === null
      ? ''
      : ' Radialspiel ' + fmt(min) + ' bis ' + fmt(max) + ' mm, Reserve ' + fmt(toleranceReserve) + ' mm.';
  const problem = error ?? report.issues[0];
  return {
    ...report,
    passed,
    status,
    summary: verdict + '.' + label + dimensions + (problem ? ' ' + problem.message : ''),
  };
}
