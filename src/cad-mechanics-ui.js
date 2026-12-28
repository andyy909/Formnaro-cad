import { routeThroughMotion } from './cad-route-motion.js';
import { createFollowCable } from './cad-follow-cable.js';
import { connectionPorts, alignmentCommand } from './cad-connection-ports.js';
import { inspectFit } from './cad-mechanical-fit.js';
import { planCableRoute, cableRouteCommands } from './cad-cable-route.js';
import { machinePartsCatalog, expandMachineParts } from './cad-machine-parts.js';
import { inspectionPlan } from './cad-ai-inspection-options.js';
import { cadInterfaceLocalBounds } from './cad-interface-state.js';
import { cadPoint } from './cad-affine.js';

const labels = {
  diameter: 'Durchmesser',
  pitch: 'Teilung',
  starts: 'Gänge',
  length: 'Länge',
  nutLength: 'Mutterlänge',
  clearance: 'Spiel',
  hand: 'Gewinderichtung',
  bore: 'Bohrung',
  width: 'Breite',
  rollers: 'Rollen',
  journal: 'Zapfendurchmesser',
  seat: 'Sitzlänge',
  keyWidth: 'Nutbreite',
  keyDepth: 'Nuttiefe',
  carriage: 'Wagenlänge',
  teethA: 'Zähne A',
  teethB: 'Zähne B',
  boreA: 'Bohrung A',
  boreB: 'Bohrung B',
  backlash: 'Flankenspiel',
  shaft: 'Welle',
  extension: 'Ausladung',
  links: 'Glieder',
  bend: 'Biegung (°)',
  shank: 'Schaft',
  flutes: 'Schneiden',
  module: 'Modul',
  gap: 'Spalt',
  thickness: 'Dicke',
  depth: 'Tiefe',
  head: 'Kopf',
  grip: 'Klemmlänge',
  bolt: 'Bolzen',
};
export function mechanicsPanel({ controller, view, getMotion, state, selected, ready, run, close, reset }) {
  const panel = document.createElement('details');
  panel.id = 'joint-mechanics';
  panel.innerHTML = `<summary>Maschinenbau und Prüfung</summary>
 <label>Werkzeug<select data-task><option value="build">Baugruppe einfügen</option><option value="route">Leitung verlegen</option><option value="follow">Mitlaufende Leitung</option><option value="load">Statische Belastung</option><option value="tolerances">Fertigungstoleranzen</option><option value="fit">Passung und Antrieb</option><option value="travel">Fahrweg prüfen</option><option value="inspect">Inspektionskamera</option></select></label>
 <div data-ports hidden><label>Erstes Teil<select data-left></select></label><label>Zweites Teil<select data-right></select></label></div>
 <fieldset data-page="build"><legend>Baugruppe einfügen</legend>
 <select aria-label="Baureihe" data-kind></select><p class="small-note" data-info></p>
 <div class="mechanic-grid" data-fields></div><label>Ausrichtung<select data-axis><option>Z</option><option>X</option><option>Y</option></select></label>
 <div class="mechanic-grid" data-point></div>
 <button data-build>Vorschau berechnen</button>
 </fieldset>
 <fieldset data-page="inspect" hidden><legend>Inspektionskamera</legend>
 <p class="small-note">Die Auswahl beim Öffnen bestimmt das Bild. Ohne Auswahl werden die beiden Teile aus der Kollisionsprüfung verwendet.</p>
 <label>Ansicht<select data-mode><option value="all">Isoliert</option><option value="cut">Längsschnitt</option><option value="explode">Explosionsansicht</option><option value="clear">Erstes Teil transparent</option></select></label>
 <button data-inspect>Teile anzeigen</button>
 </fieldset>
 <fieldset data-page="fit" hidden><legend>Passung und Antrieb</legend>
 <p class="small-note">Welle und Bohrung oder Gewindepaar in der aktuellen Stellung prüfen. Maße in mm.</p>
 <div class="mechanic-grid" data-fit-fields></div>
 <label class="mechanic-check"><input type="checkbox" data-exact> Zusätzlich Körper messen (kann länger dauern)</label>
 <button data-align>Welle und Bohrung zentrieren</button> <button data-fit>Passung prüfen</button> <button data-pair>Abstand messen</button> <button data-drive>Antrieb verfolgen</button>
 </fieldset>
 <fieldset data-page="route" hidden><legend>Leitung verlegen</legend>
 <p class="small-note">Anschlüsse auf den Hüllflächen der beiden Teile suchen. Die eingefügte Leitung bleibt in der berechneten Stellung.</p>
 <div class="mechanic-grid" data-wire></div>
 <button data-route>Verlauf berechnen</button> <button data-cable>CAD-Vorschau</button>
 </fieldset>
 <fieldset data-page="follow" hidden><legend>Mitlaufende Leitung</legend>
 <p class="small-note">Die Anschlüsse bewegen sich mit den Teilen. Rot zeigt Grenzverletzungen oder Kontakt am Dreiecksnetz, Gelb einen knappen oder ungeklärten Abstand.</p>
 <div data-existing hidden><label>Gespeicherte Leitungen<select data-leads></select></label>
 <div data-live class="small-note" aria-live="polite"></div>
 <button data-lead-travel>Bis zur Reglerstellung prüfen</button>
 <button data-optimize>Bogen für Bewegung suchen</button> <button data-remove-lead>Entfernen vorbereiten</button></div>
 <label>Neue Leitung<input data-lead-name maxlength="120" placeholder="Automatisch benennen"></label>
 <div class="mechanic-grid" data-flex></div>
 <label>Bogenrichtung<select data-dir><option value="">Automatisch</option><option value="0">+X</option><option value="1">−X</option><option value="2">+Y</option><option value="3">−Y</option><option value="4">+Z</option><option value="5">−Z</option></select></label>
 <label>Startanschluss<select data-pin-left></select></label>
 <label>Zielanschluss<select data-pin-right></select></label>
 <label class="mechanic-check"><input type="checkbox" data-ports-manual>Anschlüsse in Weltkoordinaten (mm)</label>
 <div class="mechanic-grid" data-coords hidden></div>
 <p class="small-note">Ohne Koordinaten dienen die Hüllflächen als Anschlüsse. Die Leitung ist eine Ansichtshilfe und kein Volumenkörper.</p>
 <button data-add-lead>Leitung anzeigen</button> <button data-plan-lead>Automatisch verlegen und prüfen</button><p class="small-note" data-motion-info></p>
 </fieldset>
 <fieldset data-page="load" hidden><legend>Statische Belastung</legend>
 <p class="small-note">Beispielwerte für Last, Lagerung und Werkstoff bitte anpassen. Die Geometrie stammt aus dem gewählten Teil.</p>
 <label>Lastfall<select data-load-case><option value="screw">Gewindespindel</option><option value="shaft">Runde Welle</option></select></label>
 <label>Lagerung<select data-support><option value="pinned-pinned">Beidseitig gelenkig</option><option value="fixed-free">Eingespannt und frei</option><option value="fixed-pinned">Eingespannt und gelenkig</option><option value="fixed-fixed">Beidseitig eingespannt</option></select></label>
 <div class="mechanic-grid" data-material></div>
 <div data-screw><p class="small-note">Positive Axialkraft für Druck, negative für Zug. Wirkungsgrad zwischen 0 und 1.</p><div class="mechanic-grid" data-axial></div></div>
 <div data-shaft hidden><p class="small-note">Einzellast in der Mitte oder am freien Ende der Kragwelle.</p><div class="mechanic-grid" data-transverse></div></div>
 <button data-calculate>Belastung berechnen</button>
 </fieldset>
 <fieldset data-page="tolerances" hidden><legend>Fertigungstoleranzen</legend>
 <p class="small-note">Beispielabmaße in mm, bezogen auf die Nenndurchmesser. Vorzeichen beachten. Die übrigen Abweichungen sind Beträge.</p>
 <div class="mechanic-grid" data-limits></div>
 <details><summary>Gewindeabweichungen</summary><div class="mechanic-grid" data-thread-limits></div></details>
 <button data-limits-check>Grenzmaße prüfen</button>
 </fieldset>
 <fieldset data-page="travel" hidden><legend>Fahrweg prüfen</legend>
 <p class="small-note">Unten die Achsregler verstellen. Die Prüfung beginnt bei der gespeicherten Stellung und endet an den Reglerwerten.</p>
 <label>Prüfmethode<select data-method><option value="continuous">Gesamte Strecke</option><option value="discrete">Einzelne Stellungen</option></select></label>
 <div class="mechanic-grid">
 <label>Intervalle<input type="number" min="1" max="60" step="1" value="4" data-steps required></label>
 <label>Abstand (mm)<input type="number" min="0" max="100000" step="any" value="0" data-margin required></label>
 </div>
 <button data-travel>Fahrweg prüfen</button>
 </fieldset>
 <button data-abort hidden>Stopp</button>
 <output aria-live="polite"></output>
 <figure hidden><img alt="Inspektionsbild"><figcaption></figcaption></figure>
 <button data-apply class="primary" disabled>Einfügen</button>`;
  const el = (k) => panel.querySelector(k),
    field = (wrap, name, def, spec = {}) => {
      const label = document.createElement('label'),
        input = document.createElement(spec.enum ? 'select' : 'input');
      label.textContent = name;
      if (spec.enum)
        for (const option of spec.enum) input.add(new Option(option === 'right' ? 'rechts' : 'links', option));
      else {
        input.type = 'number';
        input.step = spec.type === 'integer' ? '1' : 'any';
        input.min = spec.minimum ?? -100000;
        input.max = spec.maximum ?? 100000;
        input.required = true;
      }
      input.value = def;
      label.append(input);
      el(wrap).append(label);
      return () => {
        if (!input.reportValidity()) throw Error('Eingaben prüfen.');
        return spec.enum ? input.value : input.valueAsNumber;
      };
    };
  const kind = el('[data-kind]'),
    info = el('[data-info]'),
    out = el('output'),
    apply = el('[data-apply]'),
    abort = el('[data-abort]'),
    fig = el('figure');
  const position = ['X', 'Y', 'Z'].map((k) => field('[data-point]', k + ' (mm)', 0));
  const pair = () => ({
    leftId: document.getElementById('joint-collision-left').value,
    rightId: document.getElementById('joint-collision-right').value,
  });
  const unique = (a) => [...new Set(a.filter(Boolean))];
  const name = (id) => state.project.nodes.find((n) => n.id === id)?.name ?? id;
  let params,
    proposal,
    job,
    busy = false;
  function invalidate() {
    if (proposal?.changes?.some((c) => c.op === 'followCable')) {
      view.previewFollowCables(null);
      state.updateCables?.();
    }
    if (proposal) controller.discard(proposal.previewId);
    apply.textContent = 'Einfügen';
    proposal = null;
    apply.disabled = true;
    if (el('[data-task]').value === 'fit') apply.hidden = true;
    fig.hidden = true;
  }
  state.releaseMechanics = () => {
    job?.abort();
    invalidate();
  };
  for (const [type, entry] of Object.entries(machinePartsCatalog)) kind.add(new Option(entry.name, type));
  kind.onchange = () => {
    invalidate();
    const entry = machinePartsCatalog[kind.value];
    info.textContent = entry.description + ' Maße in mm.';
    el('[data-fields]').replaceChildren();
    params = Object.entries(entry.params).map(([k, v]) => [
      k,
      field('[data-fields]', labels[k] ?? k, v, entry.limits[k]),
    ]);
  };
  kind.onchange();
  function action(button, fn) {
    el('[data-' + button + ']').onclick = () =>
      run(async () => {
        if (busy) return;
        ready();
        busy = true;
        job = new AbortController();
        abort.hidden = false;
        const token = job;
        out.textContent = 'Berechnung läuft …';
        const current = () => {
          if (token.signal.aborted || state.disposed || state.revision !== controller.revision())
            throw new DOMException('Abgebrochen', 'AbortError');
        };
        try {
          await fn(current, token.signal);
        } catch (e) {
          out.textContent = e.name === 'AbortError' ? 'Abgebrochen.' : e.message;
          throw e;
        } finally {
          busy = false;
          job = null;
          abort.hidden = true;
          if (!state.disposed && !token.signal.aborted && fig.hidden && out.isConnected)
            out.scrollIntoView({ block: 'center' });
        }
      });
  }
  abort.onclick = () => job?.abort();
  async function picture(project, ids, current, mode = 'all') {
    const inspection = { ids, labels: true, quality: 'fast' };
    if (project !== state.project && task.value === 'route') inspection.direction = [1, 0.45, 0.5];
    if (mode === 'explode') inspection.explode = 0.6;
    if (mode === 'clear') inspection.transparentIds = [ids[0]];
    if (mode === 'cut') {
      const n = project.nodes.find((x) => x.id === ids[0]),
        b = cadInterfaceLocalBounds(n);
      inspection.section = {
        normal: [0, 1, 0],
        point: cadPoint(
          n.transform,
          b.min.map((x, i) => (x + b.max[i]) / 2),
        ),
      };
      inspection.direction = [0.25, -1, 0.16];
    }
    if (project === state.project && state.values?.length) inspection.values = state.values;
    const plan = inspectionPlan(project, inspection);
    const { renderAIPreviewImages } = await import('./cad-ai-preview-images.js');
    const display = await controller.display(project, plan.quality, { ids: plan.ids });
    current();
    const r = renderAIPreviewImages(project, display, { inspection });
    el('img').src = r.images[0].dataUrl;
    el('figcaption').textContent = r.legend.map((l) => l.number + ' · ' + l.name).join('   ');
    fig.hidden = false;
    fig.scrollIntoView({ block: 'nearest' });
  }
  action('inspect', async (current) => {
    invalidate();
    await picture(
      state.project,
      unique(selected.length ? selected : Object.values(pair())),
      current,
      el('[data-mode]').value,
    );
    out.textContent = 'Momentaufnahme in der aktuellen Stellung.';
  });
  action('build', async (current) => {
    if (state.moved) throw Error('Zuerst die Bewegung zurücksetzen.');
    reset();
    invalidate();
    const command = {
      op: 'machine',
      type: kind.value,
      axis: el('[data-axis]').value,
      pos: position.map((f) => f()),
      as: 'part' + crypto.randomUUID().slice(0, 8),
      params: Object.fromEntries(params.map(([k, get]) => [k, get()])),
    };
    await preview(current, expandMachineParts(command), machinePartsCatalog[command.type].name);
  });
  async function preview(current, commands, label, summary) {
    const form = el('[data-page]:not([hidden])');
    form.disabled = true;
    let next;
    try {
      next = await controller.preview(
        { kind: 'batch', commands },
        { revision: state.revision, label, intermediateDisplay: 'final' },
      );
      current();
      const old = new Set(state.project.nodes.map((n) => n.id)),
        ids = next.project.nodes.filter((n) => !old.has(n.id)).map((n) => n.id);
      const show = task.value === 'route' ? unique([...Object.values(pair()), ...ids]) : ids;
      await picture(next.project, show, current);
      current();
      proposal = next;
      apply.disabled = false;
      out.textContent = summary ?? ids.length + ' Hauptteile bereit. Einfügen übernimmt die Vorschau.';
      apply.scrollIntoView({ block: 'nearest' });
    } finally {
      form.disabled = false;
      if (next && next !== proposal) controller.discard(next.previewId);
    }
  }
  action('apply', async (current) => {
    current();
    if (!proposal || state.moved) throw Error('Neue Vorschau berechnen.');
    controller.apply({ previewId: proposal.previewId, revision: state.revision });
    view.previewFollowCables?.(null);
    proposal = null;
    close();
  });
  async function query(kind, options, signal) {
    const report = await controller.analyze([{ engine: 'app', kind, id: 'mechanics', options }], {
      signal,
      reportBudget: 30000,
    });
    return report.results[0].value;
  }
  const task = el('[data-task]');
  const numeric = (selector, label, initial, min, max) =>
    field(selector, label, initial, { minimum: min, maximum: max });
  const diameter = numeric('[data-wire]', 'Ø (mm)', 6, 0.1, 250);
  const radius = numeric('[data-wire]', 'Radius (mm)', 12, 0.1, 3000);
  const clearance = numeric('[data-wire]', 'Abstand (mm)', 2, 0, 1000);
  const offset = numeric('[data-fit-fields]', 'Achsversatz bis', 0.01, 0, 100000);
  const angle = numeric('[data-fit-fields]', 'Winkel bis (°)', 0.01, 0, 89.99);
  const gap = numeric('[data-fit-fields]', 'Radialspiel ab', 0, 0, 100000);
  const sequence = getMotion?.();
  el('[data-motion-info]').textContent = sequence
    ? 'Prüfung mit ' + sequence.name + ' · ' + sequence.frames.length + ' Stellungen plus Grundstellung.'
    : 'Nur Grundstellung. Für weitere Stellungen eine Bewegungsfolge im Player laden.';
  const pins = {};
  function refreshPins() {
    for (const side of ['left', 'right']) {
      const id = pair()[side + 'Id'];
      const select = el('[data-pin-' + side + ']');
      const list = connectionPorts(state.project, id, view.motionSurfaces?.(id)).filter((p) => p.kind !== 'axis');
      pins[side] = () => list[select.value]?.point;
      select.replaceChildren(new Option('Automatisch', ''));
      list.forEach((p, i) => select.add(new Option(p.name + ' · ' + p.point.map((x) => +x.toFixed(2)).join(' / '), i)));
    }
  }
  const refresh = () => {
    job?.abort();
    invalidate();
    out.textContent = '';
    for (const page of panel.querySelectorAll('[data-page]')) page.hidden = page.dataset.page !== task.value;
    el('[data-ports]').hidden = task.value === 'build' || (task.value === 'inspect' && selected.length > 0);
    el('[data-right]').parentElement.hidden = task.value === 'load';
    apply.hidden = !['build', 'route', 'follow'].includes(task.value);
    if (task.value === 'follow') {
      refreshPins();
      state.updateCables?.();
    }
  };
  state.invalidateMechanics = refresh;
  task.onchange = refresh;
  for (const side of ['left', 'right']) {
    const source = document.getElementById('joint-collision-' + side),
      input = el('[data-' + side + ']');
    for (const option of source.options) input.add(new Option(option.text, option.value));
    input.value = source.value;
    input.onchange = () => {
      source.value = input.value;
      reset();
      refresh();
    };
    source.addEventListener('change', () => {
      input.value = source.value;
      refresh();
    });
  }
  refresh();
  for (const page of panel.querySelectorAll('[data-page]'))
    page.oninput = () => {
      job?.abort();
      invalidate();
      out.textContent = '';
    };
  const cableInputs = [
    numeric('[data-flex]', 'Ø (mm)', 6, 0.1, 250),
    numeric('[data-flex]', 'Mindestradius (mm)', 12, 0.1, 3000),
    numeric('[data-flex]', 'Abstand (mm)', 2, 0, 1000),
    numeric('[data-flex]', 'Reserve (mm)', 50, 0, 100000),
  ];
  const coords = ['Start', 'Ende'].flatMap((port) =>
    ['X', 'Y', 'Z'].map((axis) => numeric('[data-coords]', port + ' ' + axis, 0, -100000, 100000)),
  );
  const manual = el('[data-ports-manual]');
  manual.onchange = () => {
    el('[data-coords]').hidden = !manual.checked;
    for (const side of ['left', 'right']) el('[data-pin-' + side + ']').disabled = manual.checked;
  };
  const leads = el('[data-leads]');
  for (const d of state.project.followCables ?? []) leads.add(new Option(d.name, d.id));
  el('[data-existing]').hidden = !leads.length;
  state.updateCables = () => {
    if (!leads.length) return;
    const reports = view.followCableState();
    const item = reports.find((r) => r.id === leads.value);
    const warnings = reports.filter((r) => !r.ok).length;
    const cable = state.project.followCables.find((d) => d.id === leads.value);
    const ends = cable ? name(cable.leftId) + ' → ' + name(cable.rightId) : '';
    el('[data-live]').textContent = [
      ends,
      item?.summary ?? 'Entfernen vorgemerkt.',
      warnings ? 'Warnungen bei ' + warnings + ' Leitungen.' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };
  leads.onchange = () => {
    job?.abort();
    invalidate();
    state.updateCables();
  };
  state.updateCables();
  async function leadPreview(current, request) {
    if (state.moved) throw Error('Bewegung zuerst übernehmen oder zurücksetzen.');
    invalidate();
    const next = await controller.preview(
      { kind: 'followCable', request },
      { revision: state.revision, label: 'Mitlaufende Leitung' },
    );
    try {
      current();
      view.previewFollowCables(next.project.followCables ?? []);
      state.updateCables();
      proposal = next;
      apply.disabled = false;
      apply.textContent = request.action === 'add' ? 'Leitung übernehmen' : 'Leitung entfernen';
      out.textContent = next.report.summary;
      apply.scrollIntoView({ block: 'nearest' });
    } finally {
      if (proposal !== next) controller.discard(next.previewId);
    }
  }
  action('remove-lead', (current) => leadPreview(current, { action: 'remove', id: leads.value }));
  function flexOptions() {
    const [diameter, bendRadius, clearance, reserve] = cableInputs.map((f) => f());
    const dir = el('[data-dir]').value;
    const xyz = manual.checked ? coords.map((f) => f()) : null;
    const ports = pair();
    const title =
      el('[data-lead-name]').value.trim() ||
      ('Leitung ' + name(ports.leftId) + ' – ' + name(ports.rightId)).slice(0, 200);
    return {
      ...ports,
      diameter,
      bendRadius,
      clearance,
      reserve,
      name: title,
      ...(xyz
        ? { start: xyz.slice(0, 3), end: xyz.slice(3) }
        : {
            ...(pins.left?.() ? { start: pins.left() } : {}),
            ...(pins.right?.() ? { end: pins.right() } : {}),
          }),
      ...(dir !== ''
        ? { direction: [0, 1, 2].map((i) => (i === Math.floor(+dir / 2) ? (+dir % 2 ? -1 : 1) : 0)) }
        : {}),
    };
  }
  action('add-lead', (current) => leadPreview(current, { action: 'add', ...flexOptions() }));
  async function route(current, signal, existing) {
    if (state.moved) throw Error('Bewegung zuerst zurücksetzen.');
    invalidate();
    const definition = existing
      ? state.project.followCables.find((d) => d.id === leads.value)
      : createFollowCable(state.project, flexOptions());
    const plan = await routeThroughMotion(state.project, definition, sequence, view.motionSurfaces, {
      signal,
      current,
      progress: (i, n) => (out.textContent = 'Bogen prüfen · ' + i + ' / ' + n),
    });
    current();
    const { id, direction, startLocal, endLocal, ...rest } = plan.definition;
    const world = (key, p) => cadPoint(state.project.nodes.find((n) => n.id === key).transform, p);
    const summary =
      plan.count +
      ' Stellungen · kleinste Reserve ' +
      plan.minReserve.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
      ' mm · ' +
      plan.alternatives +
      (plan.alternatives === 1 ? ' geeignete Richtung.' : ' geeignete Richtungen.') +
      ' Geprüfte Stichproben am Dreiecksnetz.';
    if (existing && direction.every((v, k) => v === definition.direction[k])) {
      out.textContent = 'Vorhandener Bogen passt. ' + summary;
      return;
    }
    await leadPreview(
      current,
      existing
        ? { action: 'reroute', id, direction }
        : {
            action: 'add',
            id,
            direction,
            ...rest,
            start: world(rest.leftId, startLocal),
            end: world(rest.rightId, endLocal),
          },
    );
    apply.textContent = 'Bogen übernehmen';
    out.textContent = summary;
  }
  action('plan-lead', (current, signal) => route(current, signal, false));
  action('optimize', (current, signal) => route(current, signal, true));
  const loadCase = el('[data-load-case]'),
    support = el('[data-support]');
  loadCase.onchange = () => {
    const shaft = loadCase.value === 'shaft';
    el('[data-screw]').hidden = shaft;
    el('[data-shaft]').hidden = !shaft;
    for (const option of [...support.options].slice(2)) option.disabled = shaft;
    if (shaft && support.selectedIndex >= 2) support.selectedIndex = 0;
  };
  const span = numeric('[data-material]', 'Freie Länge (mm)', 300, 0.001, 100000),
    young = numeric('[data-material]', 'E-Modul (MPa)', 210000, 0.001, 10000000),
    strength = numeric('[data-material]', 'Streckgrenze (MPa)', 235, 0.001, 100000),
    force = numeric('[data-axial]', 'Axialkraft (N)', 1000, -1e9, 1e9),
    efficiency = numeric('[data-axial]', 'Wirkungsgrad', 0.35, 0.0001, 1),
    lateral = numeric('[data-transverse]', 'Querkraft (N)', 500, -1e9, 1e9),
    torque = numeric('[data-transverse]', 'Moment (Nm)', 10, -1e9, 1e9);
  const fmt = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 4 });
  action('calculate', async (current, signal) => {
    const report = await query(
      'check_load',
      {
        targetId: pair().leftId,
        loadCase: loadCase.value,
        support: support.value,
        spanMm: span(),
        youngModulusMPa: young(),
        yieldStrengthMPa: strength(),
        ...(loadCase.value === 'screw'
          ? { axialForceN: force(), efficiency: efficiency() }
          : { transverseForceN: lateral(), torqueNm: torque() }),
      },
      signal,
    );
    current();
    const { yieldFactor, bucklingFactor } = report.results;
    out.textContent = [
      report.summary,
      Number.isFinite(yieldFactor) ? 'Faktor bis Fließbeginn ' + fmt(yieldFactor) : '',
      Number.isFinite(bucklingFactor) ? 'Idealer Knickfaktor ' + fmt(bucklingFactor) : '',
      report.scope,
    ]
      .filter(Boolean)
      .join('\n');
  });
  const limits = {
    shaftLower: numeric('[data-limits]', 'Welle unten', -0.02),
    shaftUpper: numeric('[data-limits]', 'Welle oben', 0.03),
    boreLower: numeric('[data-limits]', 'Bohrung unten', -0.01),
    boreUpper: numeric('[data-limits]', 'Bohrung oben', 0.02),
    offsetDeviation: numeric('[data-limits]', 'Versatz', 0.01, 0),
    angleDeviation: numeric('[data-limits]', 'Winkel (°)', 0, 0, 89),
    minimumDistance: numeric('[data-limits]', 'Min. Radialspiel', 0.02, 0),
    phaseDeviation: numeric('[data-thread-limits]', 'Axiale Phase', 0, 0),
    pitchDeviation: numeric('[data-thread-limits]', 'Je Teilung', 0, 0),
  };
  action('limits-check', async (current, signal) => {
    const options = Object.fromEntries(Object.entries(limits).map(([k, f]) => [k, f()]));
    const report = await query('check_tolerances', { ...pair(), values: state.values, ...options }, signal);
    current();
    out.textContent = report.summary + '\n' + report.scope;
  });
  const wireOptions = () => ({ ...pair(), diameter: diameter(), bendRadius: radius(), clearance: clearance() });
  action('route', async (current) => {
    const plan = planCableRoute(state.project, { ...wireOptions(), values: state.values });
    current();
    out.textContent = plan.summary;
  });
  action('cable', async (current) => {
    if (state.moved) throw Error('Bewegung zuerst übernehmen oder zurücksetzen.');
    reset();
    invalidate();
    const plan = planCableRoute(state.project, wireOptions());
    const commands = cableRouteCommands(plan, 'Leitung' + crypto.randomUUID().slice(0, 8));
    await preview(current, commands, 'Leitung verlegen', plan.summary);
  });
  action('fit', async (current, signal) => {
    const report = await query(
      'check_fit',
      {
        ...pair(),
        values: state.values,
        maxOffset: offset(),
        angleTolerance: angle(),
        minimumDistance: gap(),
        exact: el('[data-exact]').checked,
      },
      signal,
    );
    current();
    out.textContent = [
      report.summary,
      ...report.issues.map((i) => i.message).filter((m) => !report.summary.includes(m)),
      report.scope,
    ].join('\n');
  });
  action('drive', async (current, signal) => {
    const d = await query('trace_drive', { targetId: pair().leftId }, signal);
    current();
    out.textContent = [
      name(pair().leftId),
      ...d.axes.map(
        (a) => a.name + ' · ' + a.effective.min + ' bis ' + a.effective.max + (a.kind === 'prismatic' ? ' mm' : '°'),
      ),
      ...d.links.map((l) => (l.lead ? l.lead + ' mm/U' : 'Verhältnis ' + Number(l.ratio.toFixed(5)))),
      ...d.problems.map((p) => p.message),
      ...(!d.axes.length ? ['Kein bewegliches Gelenk auf diesem Pfad.'] : []),
    ].join('\n');
  });
  action('align', async (current) => {
    invalidate();
    if (state.moved) throw Error('Bewegung zuerst zurücksetzen.');
    const { leftId, rightId } = pair();
    const command = alignmentCommand(state.project, leftId, rightId);
    const next = await controller.preview(
      { kind: 'batch', commands: [command] },
      { revision: state.revision, label: 'Welle und Bohrung zentrieren' },
    );
    try {
      current();
      const result = await inspectFit(next.project, { leftId, rightId });
      current();
      if (!result.passed) throw Error(result.summary);
      await picture(next.project, [leftId, rightId], current);
      current();
      proposal = next;
      apply.disabled = false;
      apply.hidden = false;
      apply.textContent = 'Ausrichtung übernehmen';
      out.textContent =
        result.summary + ' Nur Nennmaße, zweites Teil mittig. Keine Befestigung oder Kollisionsfreigabe.';
    } finally {
      if (proposal !== next) controller.discard(next.previewId);
    }
  });
  action('pair', async (current, signal) => {
    const r = await query('measure_clearance', { ...pair(), values: state.values }, signal);
    current();
    out.textContent = r.intersects
      ? 'Überschneidung ' + Number(r.volume.toPrecision(5)) + ' mm³'
      : r.distance != null
        ? 'Abstand ' + Number(r.distance.toFixed(6)) + ' mm'
        : r.message;
  });
  function travelAxes() {
    const linked = new Set(),
      axes = [];
    for (const a of state.values) {
      const from = state.initial.get(a.jointId);
      if (from === a.value || linked.has(a.jointId)) continue;
      axes.push({ jointId: a.jointId, from, to: a.value });
      for (const d of [...(state.project.joints?.gears ?? []), ...(state.project.joints?.drives ?? [])]) {
        const ids = d.linear ? [d.linear, d.rotary] : [d.jointA, d.jointB];
        if (ids.includes(a.jointId)) ids.forEach((k) => linked.add(k));
      }
    }
    if (!axes.length) throw Error('Mindestens einen Bewegungsregler verstellen.');
    return axes;
  }
  action('lead-travel', async (current, signal) => {
    invalidate();
    const values = travelAxes().map(({ jointId, to }) => ({ jointId, value: to }));
    const report = await query('follow_cable', { id: leads.value, steps: 20, values }, signal);
    current();
    out.textContent = report.summary;
    out.scrollIntoView({ block: 'nearest' });
  });
  action('travel', async (current, signal) => {
    const axes = travelAxes();
    if (!el('[data-steps]').reportValidity() || !el('[data-margin]').reportValidity())
      throw Error('Intervalle und Mindestabstand prüfen.');
    const continuous = el('[data-method]').value === 'continuous';
    const r = await query(
      'simulate_motion',
      {
        pairs: [pair()],
        axes,
        steps: el('[data-steps]').valueAsNumber,
        timeLimitMs: 120000,
        continuous,
        minimumDistance: el('[data-margin]').valueAsNumber,
        maxTests: 128,
      },
      signal,
    );
    current();
    if (r.continuous) {
      const percent = (t) => (100 * t).toLocaleString('de-DE', { maximumFractionDigits: 5 }) + ' %';
      const span = r.firstInterval;
      out.textContent = [
        r.status === 'clear'
          ? 'Freier Fahrweg für dieses Paar.'
          : r.firstViolation
            ? (r.firstViolation.violation.classification === 'interference' ? 'Überschneidung' : 'Abstand verletzt') +
              ' bei ' +
              percent(r.firstViolation.t) +
              ' der Fahrt.'
            : 'Strecke nicht abschließend geprüft.',
        ...(span
          ? [
              'Erster ungeklärter oder verletzter Abschnitt von ' +
                percent(span.from) +
                ' bis ' +
                percent(span.to) +
                '.',
            ]
          : []),
        ...(r.firstViolation
          ? [r.firstViolation.values.map((a) => a.jointId + ' = ' + Number(a.value.toFixed(5))).join(', ')]
          : []),
        ...(r.status === 'inconclusive'
          ? [
              {
                'time-limit': 'Zeitgrenze erreicht.',
                'test-limit': 'Maximale Zahl der Prüfungen erreicht.',
                'nonlinear-drive': 'Antrieb mit nichtlinearer Kopplung. Einzelne Stellungen wählen.',
                'depth-limit': 'Kontaktbereich lässt sich nicht sicher ausschließen.',
                'distance-unavailable': 'Kein nativer Abstand für dieses Paar verfügbar.',
              }[r.reason] ?? 'Kein verlässlicher Nachweis.',
            ]
          : []),
        r.tests + ' Paarprüfungen, ' + r.subdivisions + ' Unterteilungen.',
      ].join('\n');
      return;
    }
    out.textContent = r.firstViolation
      ? 'Erste Verletzung in Stichprobe ' +
        (r.firstViolation.index + 1) +
        ' von ' +
        r.requested +
        '\n' +
        r.firstViolation.values.map((a) => a.jointId + ' = ' + Number(a.value.toFixed(4))).join(', ')
      : r.complete
        ? r.processed + ' Stellungen ohne Überschneidung. Zwischenräume ungeprüft.'
        : 'Prüfung unvollständig, ' + r.processed + ' von ' + r.requested + ' Stellungen.';
  });
  return panel;
}
