import { parameters, threadDimensions, validParameters } from './parameters.js';
import { flags } from './organization.js';

const supportNames = {
  'pinned-pinned': 'beidseitig gelenkig gelagert',
  'fixed-free': 'einseitig eingespannt, anderes Ende frei',
  'fixed-pinned': 'einseitig eingespannt, anderes Ende gelenkig',
  'fixed-fixed': 'beidseitig eingespannt',
};
// Ideal Euler end restraints. For fixed-pinned, K = pi / first positive
// nonzero root of tan(x) = x (L. Yaw, Pinned-Fixed Column, Eq. 31).
const effectiveLength = {
  'pinned-pinned': 1,
  'fixed-free': 2,
  'fixed-pinned': Math.PI / 4.493409457909064,
  'fixed-fixed': 0.5,
};
const fmt = (n) => n.toLocaleString('de-DE', { maximumSignificantDigits: 5 });
function fail(message) {
  throw Object.assign(Error(message), { code: 'MECHANICAL_QUERY_INVALID' });
}
function numeric(x, label, positive = false) {
  if (!Number.isFinite(x) || (positive && x <= 0))
    fail(label + (positive ? ' muss eine positive Zahl sein.' : ' muss eine endliche Zahl sein.'));
  return x;
}

function inputs(o) {
  if (!o || Object.getPrototypeOf(o) !== Object.prototype || !['screw', 'shaft'].includes(o.loadCase))
    fail('Lastfall screw für eine Gewindespindel oder shaft für eine runde Welle wählen.');
  const screw = o.loadCase === 'screw';
  const fields = [
    'targetId',
    'loadCase',
    'support',
    'spanMm',
    'youngModulusMPa',
    'yieldStrengthMPa',
    ...(screw ? ['axialForceN', 'efficiency'] : ['transverseForceN', 'torqueNm', 'outerDiameterMm', 'innerDiameterMm']),
  ];
  if (Object.keys(o).some((k) => !fields.includes(k))) fail('Unbekannte oder nicht zum Lastfall passende Eingabe.');
  if (typeof o.targetId !== 'string' || !o.targetId.trim()) fail('Bauteil für den Lastfall wählen.');
  if (typeof o.support !== 'string' || !Object.hasOwn(supportNames, o.support)) fail('Lagerung angeben.');
  numeric(o.spanMm, 'Freie Länge in mm', true);
  numeric(o.youngModulusMPa, 'Elastizitätsmodul in MPa', true);
  if (o.yieldStrengthMPa !== undefined) numeric(o.yieldStrengthMPa, 'Streckgrenze in MPa', true);
  if (screw) {
    if (!numeric(o.axialForceN, 'Axialkraft in N'))
      fail('Axialkraft ungleich null angeben. Positiv für Druck, negativ für Zug.');
    if (numeric(o.efficiency, 'Wirkungsgrad', true) > 1) fail('Wirkungsgrad als Bruch bis 1 angeben.');
  } else {
    if (!['pinned-pinned', 'fixed-free'].includes(o.support))
      fail('Runde Welle beidseitig gelenkig lagern oder einseitig einspannen.');
    const force = o.transverseForceN === undefined ? 0 : numeric(o.transverseForceN, 'Querkraft in N');
    const torque = o.torqueNm === undefined ? 0 : numeric(o.torqueNm, 'Drehmoment in Nm');
    if (!force && !torque) fail('Einzellast oder Drehmoment ungleich null angeben.');
    if (o.innerDiameterMm !== undefined && o.outerDiameterMm === undefined)
      fail('Für einen Ersatzquerschnitt den Außendurchmesser angeben.');
    return { ...o, transverseForceN: force, torqueNm: torque };
  }
  return { ...o };
}

function sourceGeometry(n, o, warnings) {
  if (o.outerDiameterMm !== undefined) {
    warnings.push('Manueller Ersatzquerschnitt. Form, Nuten und Absätze des Bauteils wurden nicht ausgewertet.');
    return {
      source: 'manual',
      outerDiameterMm: o.outerDiameterMm,
      innerDiameterMm: o.innerDiameterMm === undefined ? 0 : o.innerDiameterMm,
    };
  }
  const screw = o.loadCase === 'screw';
  const r = n.recipe;
  if (
    n.kind !== 'cad' ||
    n.source !== 'native' ||
    !r ||
    (screw ? r.type !== 'thread' : !['cylinder', 'tube'].includes(r.type))
  )
    fail(
      screw
        ? 'Eine native Spindel mit Außengewinde wählen.'
        : 'Zylinder oder Rohr wählen oder einen Ersatzquerschnitt angeben.',
    );
  const vectors = [0, 4, 8].map((i) => n.transform.slice(i, i + 3));
  const scales = vectors.map((v) => numeric(Math.hypot(...v), 'Achsmaßstab', true));
  const basis = vectors.map((v, i) => v.map((x) => x / scales[i]));
  if (basis.some((u, i) => basis.slice(i + 1).some((v) => Math.abs(u.reduce((s, x, k) => s + x * v[k], 0)) > 1e-8)))
    fail('Ein geschertes Bauteil hat keinen verlässlich erkennbaren runden Querschnitt.');
  const [sx, sy, sz] = scales;
  // The thread's parameters, not the generic creation box, define the
  // profile. Take the smaller radial scale within native fitting precision.
  const round = (x, y) => {
    if (Math.abs(x - y) > 1e-6) fail('Der Querschnitt ist nicht kreisförmig.');
    return Math.min(x, y);
  };
  if (screw) {
    if (!validParameters(r)) fail('Gewindeparameter fehlen oder sind ungültig.');
    const p = parameters(r);
    if (p.kind !== 'external') fail('Nur ein Außengewinde kann als Spindel berechnet werden.');
    const d = threadDimensions(p);
    // Same root as cadThreadDefinition. The machining overlap used to
    // connect the swept flank to the solid core is internal to the BRep.
    const minor = p.diameter / 2 - p.clearance - d.depth;
    if (
      minor <= 0.05 ||
      (p.bore > 0 && p.bore >= 2 * minor - 0.1) ||
      (p.pitch * (1 - d.crest)) / 2 <= d.depth * Math.tan((d.angle * Math.PI) / 360)
    )
      fail('Gewindeprofil mit ungültigem Kern oder überlappenden Flanken.');
    const radial = round(p.diameter * sx, p.diameter * sy) / p.diameter;
    const coreDiameterMm = 2 * minor * radial;
    return {
      source: 'thread',
      profile: p.profile,
      nominalDiameterMm: p.diameter * radial,
      coreDiameterMm,
      outerDiameterMm: coreDiameterMm,
      innerDiameterMm: p.bore * radial,
      pitchMm: p.pitch * sz,
      starts: p.starts,
      leadMm: d.lead * sz,
      lengthMm: p.length * sz,
    };
  }
  if (
    !Array.isArray(r.size) ||
    r.size.length !== 3 ||
    !r.size.every((v) => Number.isFinite(v) && v > 0) ||
    !validParameters(r)
  )
    fail('Maße des Wellenquerschnitts fehlen oder sind ungültig.');
  const [x, y, z] = r.size,
    p = parameters(r);
  const outerDiameterMm = round(x * sx, y * sy);
  if (r.type === 'tube' && 2 * p.wall >= Math.min(x, y)) fail('Rohrwand muss kleiner als der Außenradius sein.');
  const innerDiameterMm = r.type === 'tube' ? outerDiameterMm * (1 - (2 * p.wall) / Math.min(x, y)) : 0;
  if (p.edgeStyle !== 'none')
    warnings.push('Die Rechnung verwendet den vollen Querschnitt zwischen den Randbearbeitungen.');
  return { source: r.type, outerDiameterMm, innerDiameterMm, lengthMm: z * sz };
}

function section(geometry) {
  const d = numeric(geometry.outerDiameterMm, 'Außendurchmesser in mm', true);
  const bore = numeric(geometry.innerDiameterMm, 'Innendurchmesser in mm');
  if (bore < 0 || bore >= d) fail('Innendurchmesser muss mindestens null und kleiner als der Außendurchmesser sein.');
  const areaMm2 = (Math.PI * (d - bore) * (d + bore)) / 4;
  const secondMomentMm4 = (areaMm2 * (d * d + bore * bore)) / 16;
  return { ...geometry, areaMm2, secondMomentMm4, polarMomentMm4: 2 * secondMomentMm4 };
}

function screwResults(o, g, warnings) {
  // THK, Relationship between Thrust and Torque, eq. 1. This is the
  // positive driving efficiency, not the efficiency of backdriving.
  const force = o.axialForceN;
  const torqueNm = (Math.abs(force) * g.leadMm) / (2 * Math.PI * o.efficiency * 1000);
  const axialStressMPa = -force / g.areaMm2;
  const axialStrain = axialStressMPa / o.youngModulusMPa;
  const lengthChangeMm = axialStrain * o.spanMm;
  const result = {
    torqueNm,
    axialStressMPa,
    axialStrain,
    lengthChangeMm,
    deflectionMm: Math.abs(lengthChangeMm),
    bucklingLoadN: null,
    bucklingFactor: null,
  };
  if (force > 0) {
    const k = effectiveLength[o.support],
      effectiveLengthMm = k * o.spanMm;
    const bucklingLoadN = (Math.PI ** 2 * o.youngModulusMPa * g.secondMomentMm4) / effectiveLengthMm ** 2;
    const bucklingStressMPa = bucklingLoadN / g.areaMm2;
    const slenderness = effectiveLengthMm / Math.sqrt(g.secondMomentMm4 / g.areaMm2);
    Object.assign(result, {
      effectiveLengthFactor: k,
      effectiveLengthMm,
      slenderness,
      bucklingLoadN,
      bucklingStressMPa,
      bucklingFactor: bucklingLoadN / force,
    });
    if (o.yieldStrengthMPa !== undefined && bucklingStressMPa >= o.yieldStrengthMPa)
      warnings.push(
        'Die ideale Euler-Spannung erreicht oder überschreitet die Streckgrenze. Die elastische Knicklast ist hier kein brauchbarer Grenzwert.',
      );
    if (bucklingLoadN <= force)
      warnings.push(
        'Die Druckkraft erreicht oder überschreitet die ideale Euler-Knicklast. Die lineare Stauchung beschreibt keinen stabilen Zustand.',
      );
  }
  return result;
}

function shaftResults(o, g, warnings) {
  const cantilever = o.support === 'fixed-free';
  const force = Math.abs(o.transverseForceN);
  const shearForceN = force / (cantilever ? 1 : 2);
  const moment = (force * o.spanMm) / (cantilever ? 1 : 4);
  const R = g.outerDiameterMm / 2,
    r = g.innerDiameterMm / 2;
  const bendingStressMPa = (moment * R) / g.secondMomentMm4;
  const deflectionMm = (force * o.spanMm ** 3) / ((cantilever ? 3 : 48) * o.youngModulusMPa * g.secondMomentMm4);
  // VQ/(Ib) at the neutral axis. For a half-annulus Q=2(R³-r³)/3,
  // b=2(R-r). This shear is separate from outer-fiber bending stress.
  const transverseShearMPa = (shearForceN * (R * R + R * r + r * r)) / (3 * g.secondMomentMm4);
  if (force && o.spanMm / g.outerDiameterMm < 10)
    warnings.push(
      'Kurzer Balken. Schubverformung und örtliche Lasteinleitung können die Durchbiegung wesentlich beeinflussen.',
    );
  return {
    torqueNm: o.torqueNm,
    shearForceN,
    bendingMomentNm: moment / 1000,
    bendingStressMPa,
    transverseShearMPa,
    deflectionMm,
  };
}

export function inspectLoad(project, options, check, signal) {
  if (signal?.aborted) throw Object.assign(Error('Lastrechnung abgebrochen.'), { code: 'ABORTED' });
  const o = inputs(options);
  const n = project.nodes.find((n) => n.id === o.targetId);
  if (
    !n ||
    n.suppressed ||
    flags(n, project).hidden ||
    !(n.kind === 'cad' ? n.solid : n.kind === 'mesh' && n.meshRole !== 'hole')
  )
    fail('Ein sichtbares Materialteil für die Lastrechnung wählen.');
  const warnings = [];
  const g = section(sourceGeometry(n, o, warnings));
  if (g.lengthMm !== undefined && o.spanMm > g.lengthMm + 1e-5)
    warnings.push('Die angegebene freie Länge übersteigt die Quelllänge. Die Rechnung extrapoliert den Querschnitt.');
  const screw = o.loadCase === 'screw';
  const results = screw ? screwResults(o, g, warnings) : shaftResults(o, g, warnings);
  const torsionalShearMPa = (Math.abs(results.torqueNm) * 1000 * g.outerDiameterMm) / (2 * g.polarMomentMm4);
  const vonMisesMPa = Math.hypot(
    screw ? results.axialStressMPa : results.bendingStressMPa,
    Math.sqrt(3) * torsionalShearMPa,
  );
  const yieldFactor = o.yieldStrengthMPa === undefined ? null : o.yieldStrengthMPa / vonMisesMPa;
  Object.assign(results, { torsionalShearMPa, vonMisesMPa, yieldFactor });
  if ([...Object.values(g), ...Object.values(results)].some((v) => typeof v === 'number' && !Number.isFinite(v)))
    fail('Berechnung außerhalb des darstellbaren Zahlenbereichs.');
  if (yieldFactor === null) warnings.push('Ohne Streckgrenze ist kein Vergleich mit dem Fließbeginn möglich.');
  else if (yieldFactor <= 1)
    warnings.push(
      'Die Vergleichsspannung erreicht oder überschreitet die Streckgrenze. Elastische Verformung nur als Rechenwert lesen.',
    );
  if (results.deflectionMm > 0.01 * o.spanMm)
    warnings.push('Verformung über 1 % der freien Länge. Die Annahme kleiner Verformungen prüfen.');
  const label = screw
    ? o.axialForceN > 0
      ? 'Spindel unter Druck'
      : 'Spindel unter Zug'
    : !o.transverseForceN
      ? 'Welle unter reiner Torsion'
      : o.support === 'fixed-free'
        ? 'Kragwelle mit Endlast'
        : 'Welle mit mittiger Einzellast';
  const scope =
    'Statisches, linear-elastisches Ersatzmodell mit konstantem Kreisquerschnitt. ' +
    (screw
      ? 'Antrieb gegen Widerstand. Dieselbe freie Länge gilt für Verformung und Knicken. Die Lagerung bestimmt die Knicklänge. Euler gilt nur für ideal gerade, schlanke, elastische Druckstäbe. Gewindeflanken, Lagerreibung und Rücktrieb bleiben offen.'
      : 'Euler-Bernoulli-Biegung und konstantes Torsionsmoment. Von Mises an der Biegerandfaser, Querkraftschub separat an der neutralen Achse. Schubverformung vernachlässigt.') +
    ' Kerben, Ermüdung und Dynamik bleiben unberücksichtigt.';
  const deformation = screw ? (o.axialForceN > 0 ? 'Stauchung' : 'Verlängerung') : 'Durchbiegung';
  const summary = [
    `${label}, ${supportNames[o.support]}.`,
    screw
      ? `Kern Ø ${fmt(g.coreDiameterMm)} mm, Vorschub ${fmt(g.leadMm)} mm/U.`
      : `Welle Ø ${fmt(g.outerDiameterMm)} mm.`,
    g.innerDiameterMm ? `Bohrung Ø ${fmt(g.innerDiameterMm)} mm.` : '',
    screw
      ? `Axialspannung ${fmt(results.axialStressMPa)} MPa.`
      : `Biegespannung ${fmt(results.bendingStressMPa)} MPa, Querkraftschub ${fmt(results.transverseShearMPa)} MPa.`,
    `Drehmoment ${fmt(results.torqueNm)} Nm, Torsionsschub ${fmt(torsionalShearMPa)} MPa.`,
    `Vergleichsspannung nach von Mises ${fmt(vonMisesMPa)} MPa, ${deformation} ${fmt(results.deflectionMm)} mm.`,
    results.bucklingLoadN ? `Ideale Euler-Knicklast ${fmt(results.bucklingLoadN)} N.` : '',
    ...warnings,
    'Keine Festigkeitsfreigabe.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    targetId: n.id,
    name: n.name,
    loadCase: o.loadCase,
    method: 'analytical',
    inputs: o,
    geometry: g,
    results,
    warnings,
    summary,
    scope,
  };
}
