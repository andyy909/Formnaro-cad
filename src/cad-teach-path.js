import { planMotionProgram } from './cad-motion-path.js';

const reasons = {
  noPathFound: 'Keine Bahn gefunden. Zwischenziele oder Abstand ändern.',
  jointLimit: 'Gelenkgrenze überschritten.',
  stepLimit: 'Die Bahn benötigt mehr Schritte.',
  collision: 'Kollision',
  clearanceViolation: 'Mindestabstand unterschritten',
  unresolved: 'Abstand nicht sicher nachweisbar.',
  missingTarget: 'Ziel oder Zwischenhalt fehlt.',
};
const number = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 4 });

export function mountPathTab({ body, project, fields, accept, check, el, row, input, label, btn }) {
  const panel = el('div', 'ct-path'),
    result = el('div', 'ct-path-result');
  result.setAttribute('role', 'status');
  const stops = el('div');
  let calculating;
  const clear = () => {
    calculating?.abort();
    result.replaceChildren();
  };
  panel.addEventListener('input', clear);
  const numeric = (key, value, onEdit) => {
    const node = input(value, 'number', () => {});
    node.dataset.pathField = key;
    node.oninput = () => onEdit(node.value);
    return node;
  };
  const vector = (point, key) =>
    row(
      ...['X · mm', 'Y · mm', 'A · °'].map((name, i) =>
        label(
          name,
          numeric(key + i, point[i], (v) => (point[i] = v)),
        ),
      ),
    );
  function showStops() {
    stops.replaceChildren();
    fields.stops.forEach((point, i) => {
      const line = vector(point, 'stop' + i + '-');
      line.append(
        btn(
          '×',
          () => {
            fields.stops.splice(i, 1);
            clear();
            showStops();
          },
          '',
          'Zwischenziel entfernen',
        ),
      );
      stops.append(line);
    });
    add.disabled = fields.stops.length >= 6;
  }
  const add = btn('+ Zwischenziel', () => {
    fields.stops.push(['', 0, 0]);
    clear();
    showStops();
    stops.lastChild.querySelector('input').focus();
  });
  const gap = numeric('gap', fields.gap, (v) => (fields.gap = v));
  gap.min = '0.000001';
  const actions = row(
    btn('Bahn berechnen', () => calculate(true), 'ct-primary'),
    btn('Nur prüfen', () => calculate(false), '', 'Direkt von Punkt zu Punkt prüfen'),
  );
  async function calculate(auto) {
    check();
    clear();
    const invalid = [...panel.querySelectorAll('input')].find(
      (i) => !Number.isFinite(i.valueAsNumber) || !i.validity.valid,
    );
    if (invalid) {
      invalid.focus();
      result.append(el('div', 'ct-error', 'Alle Koordinaten und einen positiven Abstand eingeben.'));
      return;
    }
    const goal = fields.goal.map(Number),
      points = fields.stops.map((p) => p.map(Number));
    if ([...points, goal].some((p, i) => p.every((v, k) => v === (i ? points[i - 1][k] : 0)))) {
      result.append(el('div', 'ct-error', 'Zwei aufeinanderfolgende Ziele sind gleich. Die Bahn beginnt bei 0, 0, 0.'));
      return;
    }
    const abort = (calculating = new AbortController());
    const options = {
      goal,
      clearance: Number(fields.gap),
      maxSteps: 64,
      ...(auto ? { stops: points } : { points: [...points, goal] }),
    };
    result.textContent = 'Bahn wird geprüft …';
    try {
      const { report, draft, programSeconds } = await planMotionProgram(project, options, abort.signal);
      if (abort.signal.aborted || !panel.isConnected) return;
      check();
      result.replaceChildren();
      if (!draft) {
        const names = [report.load, report.wall]
          .map((id) => project.nodes.find((n) => n.id === id)?.name)
          .filter(Boolean);
        const info = [
          reasons[report.status] ?? report.status,
          report.step && 'Schritt ' + report.step,
          report.at != null && number(report.at * 100) + ' %',
          ...names,
        ].filter(Boolean);
        result.append(el('div', 'ct-error', info.join(' · ')));
        if (report.limits)
          result.append(
            el(
              'small',
              '',
              report.limits.map(([l, h], i) => 'XYA'[i] + ' ' + number(l) + ' … ' + number(h)).join('  ·  '),
            ),
          );
        return;
      }
      const make = btn(
        'Als neuen Entwurf öffnen',
        () => {
          check();
          accept(draft);
        },
        'ct-primary',
      );
      make.dataset.pathAccept = '';
      const table = el('table');
      for (const point of [
        ['Nr.', 'X (mm)', 'Y (mm)', 'A (°)'],
        ...report.points.map((p, i) => [i + 1, ...p.map(number)]),
      ]) {
        const tr = table.insertRow();
        for (const v of point) tr.insertCell().textContent = v;
      }
      result.append(
        el('strong', 'ct-coords', 'Bahn frei · ' + report.points.length + ' Schritte'),
        el('div', '', 'Abstand durchgehend ≥ ' + options.clearance.toLocaleString('de-DE', { maximumSignificantDigits: 17 }) + ' mm'),
        el('div', '', 'Programm ' + number(programSeconds) + ' s · ideal ' + number(report.seconds) + ' s'),
        row(make),
        table,
      );
    } catch (e) {
      if (!abort.signal.aborted) result.replaceChildren(el('div', 'ct-error', e.message));
    }
  }
  showStops();
  panel.append(
    el('strong', '', 'Bahnplanung · XY-Schlitten'),
    el(
      'div',
      'ct-muted',
      'Start in Nullstellung. A und B sind über Zahnräder gekoppelt. Nur Quader und feste Hindernisse.',
    ),
    el('h4', '', 'Ziel'),
    vector(fields.goal, 'goal'),
    stops,
    row(add, label('Abstand · mm', gap)),
    actions,
    result,
    el(
      'div',
      'ct-muted',
      '„Nur prüfen“ verbindet alle Ziele direkt. Die Berechnung darf Umwege einfügen. Beide prüfen den gesamten Weg.',
    ),
    el(
      'div',
      'ct-muted',
      'Ideal mit X 60 mm/s, Y 32 mm/s und A 180 °/s. Der Entwurf berücksichtigt Anfahren und Abbremsen.',
    ),
  );
  body.append(panel);
  return clear;
}
