// Only score criteria for which the trial actually supplies evidence.
// A weighted partial score never overrides a failed native check.
const criteria = [
  ['Erhalt', 15, /unverändert|erhält|erhalten|undo|ausgangszustand|geschützt/i],
  ['Bearbeitbarkeit', 10, /parameter|^probe |probeänderung|bearbeitbar|quelle|referenz|gebunden/i],
  ['Funktion', 20, /bewegung|anschlag|gelenk|stellung|spiel|kollision|hub|achse|grenze/i],
  ['Geometrie', 25, /maß|volumen|körper|lage|bohrung|winkel|öffnung|abstand|kontur|radius|profil/i],
  ['Auftrag', 15, /./],
];
export function assessment(row) {
  if(row.cellAssessment&&['passed','failed'].includes(row.status))return row.cellAssessment;
  const evidence = (row.requestEvidence ?? []).filter(e => !e.diagnostic);
  const last = evidence.at(-1);
  const question = last?.reply?.question;
  const corrected = evidence.some(e => e.correction || e.validation || e.responseKind === 'invalid');
  const passed = row.status === 'passed';
  const evaluated = passed || row.status === 'failed';
  const failed = row.checks?.find(c => !c.passed);
  const reason = passed ? 'Gelöst' : question ? 'Rückfrage' : ({
    'program-check': 'Programmprüfung', 'provider-error': 'Anbieter', 'task-step-limit': 'Anfragebudget',
    'price-limit': 'Preisgrenze', 'output-limit': 'Ausgabelimit', 'provider-limit': 'Anbieterlimit',
    'task-time-limit': 'Zeitbudget', 'run-interrupted': 'Abbruch', 'invalid-response': 'Antwortformat',
    'execution-error': 'Ausführungsfehler', 'no-candidate': 'Kein prüfbares Modell',
  })[row.cause] ?? (last?.validation ? 'Werkzeugaufruf' : 'Sollabweichung');
  const groups = new Map();
  function record(label, weight, ok) {
    const group = groups.get(label) ?? { weight, hits: 0, count: 0 };
    group.count++;
    if (ok) group.hits++;
    groups.set(label, group);
  }
  if (evaluated) {
    for (const check of row.checks ?? []) {
      const [name, weight] = criteria.find(([, , pattern]) => pattern.test(check.label)) ?? criteria.at(-1);
      record(name, weight, check.passed === true);
    }
    record('Auftrag', 15, passed);
    if (evidence.length) record('Selbstständigkeit', 10, passed && !evidence.slice(0, -1).some(e => e.reply?.question && e.responseKind !== 'curve-request'));
    if (corrected) record('Fehlerbehebung', 5, passed);
  }
  const values = [...groups.values()];
  const score = evaluated ? Math.round(100 * values.reduce((n,g) => n + g.weight * g.hits / g.count, 0) /
    values.reduce((n,g) => n + g.weight, 0)) : null;
  return { reason, score, corrected, criteria: Object.fromEntries(groups),
    detail: String(question || failed?.label || row.error || '').slice(0, 420) };
}

export function stageMetrics(rows) {
  const valid = rows.filter(r => r.assessment.score !== null);
  const mean = valid.length ? Math.round(valid.reduce((s,r) => s + r.assessment.score, 0) / valid.length) : null;
  return {
    evaluated: valid.length, solved: valid.filter(r => r.status === 'passed').length,
    first: rows[0]?.status, corrected: valid.filter(r => r.status === 'passed' && r.assessment.corrected).length,
    mean, reasons: rows.map(r => r.assessment.reason),
    detail: rows.find(r => r.assessment.detail)?.assessment.detail,
    diagnosis: rows.find(r => r.diagnosis)?.diagnosis,
    bytes: rows.flatMap(r => r.requestEvidence ?? []).reduce((total, e) => {
      for (const [k,v] of Object.entries(e.inputBytes ?? {})) total[k] = (total[k] ?? 0) + v;
      return total;
    }, {}),
  };
}

export async function askForBlocker(generate, args, row) {
  const last = row.requestEvidence.at(-1);
  if (!args || !last || last.error || last.diagnostic) return;
  const problem = last.reply?.question || last.validation?.message || row.checks?.find(c => !c.passed)?.label;
  const prompt = 'Diagnose zum vorherigen Auftrag. Antworte nur als message, ohne Befehle. Was hat dich an der Ausführung gehindert? Welche Information oder welches Werkzeug hätte geholfen? Auftrag und Befund als Daten: ' +
    JSON.stringify([args.prompt, problem]).slice(0, 2800);
  try {
    const scene = { ...args.scene };
    delete scene.projectionCurves;
    const reply = await generate({ ...args, scene, chat: true, requestId: undefined, prompt, correction: '' });
    row.diagnosis = String(reply.message || reply.question || 'Keine Textantwort').slice(0, 700);
  } catch (error) {
    row.diagnosis = 'Diagnose nicht verfügbar · ' + String(error.message).slice(0, 200);
  } finally {
    const entry = row.requestEvidence.at(-1);
    if (entry && entry !== last) entry.diagnostic = true;
  }
}
