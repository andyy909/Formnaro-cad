import { compileProgram, jogProgramAxis, newProgram, programAxes, toolSolver } from './cad-motion-program.js';
import { compileCadJointMotion } from './cad-joints-data.js';
import { compileMotionTracks } from './cad-motion-tracks.js';
import { inspectTable, tableProbe, tableText, tableHit } from './cad-motion-table.js';
import { mountSpatialTab } from './cad-teach-spatial.js';
import { mountPathTab } from './cad-teach-path.js';
import './cad-teach.css';
const kinds = {
  PTP: 'Achsen · PTP',
  LIN: 'Hub · LIN',
  GRIP: 'Greifer',
  WAIT: 'Warten',
  PICK: 'Aufnehmen',
  DROP: 'Ablegen',
};
const round = (v) => Math.round(v * 1000) / 1000;
const el = (tag, cls = '', content = '') => {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = content;
  return e;
};
function wire(e, event, fn) {
  e.addEventListener(event, async (ev) => {
    try {
      await fn(ev);
    } catch (err) {
      e.closest('.cad-teach')?.dispatchEvent(new CustomEvent('teacherror', { detail: err.message }));
    }
  });
  return e;
}
function btn(label, fn, cls = '', title = label) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.title = title;
  return wire(b, 'click', fn);
}
function input(value, type, fn) {
  const i = el('input');
  i.type = type;
  if (type === 'number') i.step = 'any';
  i.value = value;
  return wire(i, 'change', () => {
    if (type === 'number' && !Number.isFinite(i.valueAsNumber)) throw Error('Zahl eingeben.');
    fn(type === 'number' ? i.valueAsNumber : i.value.trim());
  });
}
function select(items, value, fn) {
  const s = el('select');
  for (const [v, label] of items) s.add(new Option(label, v));
  s.value = value ?? '';
  return wire(s, 'change', () => fn(s.value));
}
function row(...children) {
  const r = el('div', 'ct-row');
  r.append(...children);
  return r;
}
function label(name, child) {
  const r = el('label', 'ct-field', name);
  r.append(child);
  return r;
}
export function mountTeach({ host, panel, controller, view, ready, toast, t, active, openInspection }) {
  const wrap = el('section', 'cad-teach'),
    header = el('div', 'ct-head'),
    head = el('div', 'ct-heading'),
    body = el('div', 'ct-body'),
    tabs = el('div', 'ct-tabs'),
    foot = el('div', 'ct-foot'),
    notice = el('div', 'ct-note');
  wrap.hidden = true;
  wrap.append(header, head, tabs, body, foot);
  host.append(wrap);
  const open = btn('Robotersteuerung', () => {}, 'ct-open');
  open.dataset.teach = '';
  panel.prepend(open);
  let clearPath, pathFields;
  let project,
    draft,
    axes = [],
    q = [],
    tab = 0,
    dirty = false,
    seq,
    solver,
    tracks,
    frame = 0,
    playing = false,
    preview = false,
    raf = 0,
    epoch = 0,
    rate = 1,
    release,
    selected = 0,
    lastId,
    revision,
    error,
    opened = false;
  const message = (s) => {
    notice.textContent = s;
    notice.title = s;
  };
  const tableEnabled = el('input'),
    tableStatus = el('div', 'ct-table-status');
  tableEnabled.type = 'checkbox';
  tableEnabled.checked = true;
  const levelInput = input(0, 'number', changeTable),
    marginInput = input(0, 'number', changeTable);
  marginInput.min = '0';
  levelInput.dataset.tableZ = '';
  marginInput.dataset.tableGap = '';
  tableEnabled.title = 'Unbegrenzte XY-Ebene · bewegte Körper und Werkstücke je Programmbild';
  wire(tableEnabled, 'change', changeTable);
  tableEnabled.setAttribute('aria-label', 'Tischprüfung');
  const controls = row(tableEnabled, label('Tisch Z (mm)', levelInput), label('Abstand (mm)', marginInput));
  controls.classList.add('ct-table');
  let ticket = 0,
    probe,
    checking = false,
    lastCheck;
  function changeTable() {
    stop(false);
    lastCheck = null;
    message('');
    syncTable();
  }
  function options() {
    const level = levelInput.valueAsNumber,
      margin = marginInput.valueAsNumber;
    if (!Number.isFinite(level) || !Number.isFinite(margin) || margin < 0)
      throw Error('Tischhöhe und Mindestabstand prüfen.');
    return { level, margin };
  }
  function syncTable() {
    const on = tableEnabled.checked;
    levelInput.disabled = marginInput.disabled = !on;
    tableStatus.textContent = on ? '' : 'Tischprüfung aus';
    if (!on) {
      view.setMotionTable(null);
      return;
    }
    try {
      view.setMotionTable(options().level, false, project.bed);
    } catch (e) {
      view.setMotionTable(null);
      tableStatus.textContent = e.message;
      return;
    }
    if (!error && axes.length) {
      try {
        const pose = solver.preview(q.map((value, i) => ({ jointId: axes[i].id, value })));
        showTable(seq ? tracks.place(pose.placements, frame) : pose.placements);
      } catch (e) {
        tableStatus.textContent = e.message;
      }
    }
  }
  function showTable(placements) {
    if (!tableEnabled.checked) return;
    try {
      const { level, margin } = options();
      probe ??= tableProbe(project, view.motionSurfaces, seq ? tracks.ids : []);
      const point = probe(placements),
        hit = !!tableHit(point, level, margin);
      tableStatus.classList.toggle('ct-hit', hit);
      tableStatus.textContent = tableText(point, level, margin);
      tableStatus.title = tableStatus.textContent;
      view.setMotionTable(level, hit, project.bed);
    } catch (e) {
      tableStatus.textContent = e.message;
    }
  }
  async function checkTable() {
    if (!tableEnabled.checked) {
      message(seq.frames.length + ' Stellungen · ohne Tischprüfung');
      return true;
    }
    const { level, margin } = options(),
      current = seq;
    const run = ++ticket;
    checking = true;
    head.inert = body.inert = controls.inert = true;
    loop.disabled = true;
    play.textContent = 'Abbrechen';
    message('Tischprüfung …');
    try {
      if (lastCheck?.sequence !== seq || lastCheck.level !== level || lastCheck.margin !== margin) {
        const result = await inspectTable(project, seq, view.motionSurfaces, {
          level,
          margin,
          check(i) {
            if (ticket !== run || !opened || seq !== current || revision !== controller.revision())
              throw Error('Tischprüfung abgebrochen.');
            message('Tischprüfung · ' + i + ' / ' + seq.frames.length);
          },
        });
        if (ticket !== run) return false;
        lastCheck = { sequence: seq, level, margin, result };
      }
      const { first, minimum } = lastCheck.result;
      if (first) seek(first.frame);
      message(
        (first ? 'Start gesperrt · ' : seq.frames.length + ' Stellungen · Minimum · ') +
          tableText(first ?? minimum, level, margin, seq.fps),
      );
      return !first;
    } catch (e) {
      if (ticket === run) message(e.message);
      return false;
    } finally {
      if (ticket === run) {
        checking = false;
        head.inert = body.inert = controls.inert = false;
        loop.disabled = false;
        play.textContent = '▶ Start';
      }
    }
  }
  const mark = () => {
    if (playing) stop(false);
    frame = 0;
    dirty = true;
    save.textContent = 'Übernehmen •';
    probe = lastCheck = null;
    seq = null;
  };
  const stop = (restore = true) => {
    ++ticket;
    if (checking) message('Tischprüfung abgebrochen.');
    checking = false;
    controls.inert = false;
    playing = false;
    cancelAnimationFrame(raf);
    play.textContent = '▶ Start';
    head.inert = false;
    body.inert = false;
    loop.disabled = false;
    release?.();
    release = null;
    if (restore && preview) {
      view.clearJointPreview({ restore: true });
      preview = false;
    }
    if (restore) {
      frame = 0;
      solver?.reset();
      q = axes.map((j) => j.value);
      slider.value = 0;
      clock.textContent = '0,0 s';
    }
  };
  const check = () => {
    if (error) throw Error(error);
    if (revision !== controller.revision()) throw Error('Projekt geändert. Programm neu öffnen.');
    if (!release) ready();
  };
  const load = (a) => {
    stop();
    draft = structuredClone(a);
    lastId = draft.id;
    selected = 0;
    error = null;
    probe = lastCheck = null;
    seq = null;
    dirty = false;
    save.textContent = 'Übernehmen';
    message('');
    try {
      axes = programAxes(project, draft);
      solver = compileCadJointMotion(project);
    } catch (e) {
      axes = [];
      error = e.message;
      tab = 2;
    }
    q = axes.map((j) => j.value);
    syncTable();
    render();
  };
  function reset() {
    if (project === controller.readSnapshot()) return;
    stop();
    pathFields = { goal: ['', 0, 0], stops: [], gap: 1 };
    project = controller.readSnapshot();
    revision = controller.revision();
    if (dirty && opened) {
      message('Projekt geändert. Entwurf vor Übernahme prüfen.');
      const old = draft;
      load(old);
      mark();
      message('Projekt geändert. Entwurf prüfen.');
    } else if (opened)
      load(project.motionPrograms?.find((p) => p.id === lastId) ?? project.motionPrograms?.[0] ?? newProgram(project));
  }
  const permit = () => !dirty || window.confirm('Nicht übernommene Programmschritte verwerfen?');
  function close() {
    if (!permit()) return;
    stop();
    dirty = false;
    opened = false;
    clearPath?.();
    probe = lastCheck = null;
    view.setMotionTable(null);
    wrap.hidden = true;
  }
  function dock() {
    if (opened) wrap.style.setProperty('--teach-top', Math.round(host.getBoundingClientRect().top + 5) + 'px');
  }
  new ResizeObserver(dock).observe(host);
  open.onclick = () => {
    if (opened) {
      close();
      return;
    }
    try {
      ready();
      project = null;
      opened = true;
      wrap.hidden = false;
      dock();
      tab = controller.readSnapshot().motionPrograms?.length ? 2 : 0;
      reset();
    } catch (e) {
      toast(e.message);
    }
  };
  const save = btn(
    'Übernehmen',
    async () => {
      check();
      stop();
      if (!draft.name.trim()) throw Error('Programmnamen eingeben.');
      compileProgram(project, draft);
      await commit({ action: 'save', program: draft });
      message('Im Modell übernommen. Projekt speichern, um die Datei zu aktualisieren.');
    },
    'ct-primary',
  );
  async function commit(request) {
    const prop = await controller.preview({ kind: 'motionProgram', request }, { revision, label: 'Bewegungsprogramm' });
    const prev = dirty;
    dirty = false;
    try {
      controller.apply({ revision, previewId: prop.previewId });
      project = null;
      reset();
    } catch (e) {
      dirty = prev;
      throw e;
    }
  }
  const remove = btn('Löschen', async () => {
    if (window.confirm('Dieses Bewegungsprogramm löschen?')) {
      stop();
      await commit({ action: 'remove', id: draft.id });
    }
  });
  header.append(el('strong', '', 'Robotersteuerung'), btn('×', close, '', 'Schließen'));
  function draw() {
    const values = q.map((value, i) => ({ value, jointId: axes[i].id }));
    showPose(solver.preview(values));
  }
  function showPose(pose) {
    view.setJointPreview(pose.placements);
    showTable(pose.placements);
    preview = true;
  }
  function jog(i, value) {
    check();
    stop(false);
    message('');
    const pose = jogProgramAxis(solver, axes, i, value);
    q = pose.q;
    showPose(pose);
  }
  function axisTab() {
    if (error) return;
    axes.forEach((j, i) => {
      const g = j.id === draft.gripper?.id ? draft.gripper : null;
      const display = (v) => (g ? g.zero + v * g.scale : v),
        remote = (v) => (g ? (v - g.zero) / g.scale : v);
      const [min, max] = [display(j.limits.min), display(j.limits.max)].sort((a, b) => a - b);
      const bar = el('input');
      bar.type = 'range';
      bar.min = min;
      bar.max = max;
      bar.step = 'any';
      bar.value = display(q[i]);
      const num = input(round(display(q[i])), 'number', (v) => change(v));
      num.min = min;
      num.max = max;
      function change(v) {
        try {
          jog(i, remote(Math.max(min, Math.min(max, v))));
        } finally {
          syncAxisInputs();
        }
      }
      wire(bar, 'input', () => change(+bar.value));
      bar.dataset.axis = j.id;
      const title = el('span', 'ct-axis', g ? 'Greifer' : j.id.length < 9 ? j.id : j.name.slice(0, 12));
      title.title = j.name;
      body.append(
        row(
          title,
          btn('−', () => change(display(q[i]) - 1)),
          bar,
          btn('+', () => change(display(q[i]) + 1)),
          num,
          g || j.kind === 'prismatic' ? 'mm' : '°',
        ),
      );
    });
    const n = input('P' + (draft.positions.length + 1), 'text', () => {});
    body.append(
      el('h4', '', 'Position merken'),
      row(
        n,
        btn(
          'Merken',
          () => {
            const name = n.value.trim();
            if (!name || draft.positions.some((s) => s.name === name)) throw Error('Eindeutigen Namen eingeben.');
            draft.positions.push({ name, q: [...q] });
            mark();
            render();
          },
          'ct-primary',
        ),
      ),
    );
    for (const p of draft.positions)
      body.append(
        row(
          btn(
            p.name,
            () => {
              check();
              stop(false);
              q = [...p.q];
              draw();
              render();
            },
            'ct-wide',
            'Position anzeigen',
          ),
          btn('Aktualisieren', () => {
            p.q = [...q];
            mark();
          }),
          btn(
            '×',
            () => {
              draft.positions.splice(draft.positions.indexOf(p), 1);
              mark();
              render();
            },
            '',
            'Position entfernen',
          ),
        ),
      );
    body.append(
      btn('Stellung ins Modell übernehmen', async () => {
        check();
        const values = q.map((value, i) => ({ jointId: axes[i].id, value }));
        stop();
        const r = await controller.previewJoints({ action: 'move', values }, { revision });
        controller.apply({ revision, previewId: r.previewId });
      }),
    );
  }
  function toolTab() {
    body.append(el('h4', '', 'Werkzeugmittelpunkt'));
    const choices = project.nodes
      .filter((n) => project.joints?.joints.some((j) => j.childId === n.id))
      .map((n) => [n.id, n.name]);
    body.append(
      label(
        'Flanschteil',
        select([['', 'Kein Werkzeug'], ...choices], draft.tool?.rootId, (id) => {
          if (id) draft.tool = { rootId: id, point: [0, 0, 0] };
          else delete draft.tool;
          mark();
          render();
        }),
      ),
    );
    if (draft.tool) {
      body.append(
        row(
          ...draft.tool.point.map((v, i) =>
            label(
              'XYZ'[i] + ' lokal · mm',
              input(v, 'number', (n) => {
                draft.tool.point[i] = n;
                mark();
              }),
            ),
          ),
        ),
      );
      const dz = input(10, 'number', () => {});
      const shift = (sign) => {
        check();
        stop(false);
        const next = toolSolver(project, draft).vertical(q, sign * Math.abs(dz.valueAsNumber));
        q = next;
        draw();
        renderToolCoords();
      };
      const coords = el('div', 'ct-coords');
      function renderToolCoords() {
        try {
          const m = toolSolver(project, draft).pose(q);
          coords.textContent = 'Welt · ' + m.elements.slice(12, 15).map(round).join(' / ') + ' mm';
        } catch (e) {
          coords.textContent = e.message;
        }
      }
      renderToolCoords();
      body.append(
        coords,
        row(
          btn('↓ Z', () => shift(-1)),
          dz,
          'mm',
          btn('↑ Z', () => shift(1)),
        ),
      );
    }
    body.append(
      el('h4', '', 'Greifer'),
      label(
        'Antrieb',
        select([['', 'Kein Greifer'], ...axes.map((j) => [j.id, j.name])], draft.gripper?.id, (id) => {
          if (id) draft.gripper = { id, zero: 0, scale: 1 };
          else delete draft.gripper;
          mark();
          render();
        }),
      ),
    );
    const g = draft.gripper;
    if (g)
      body.append(
        row(
          label(
            'Öffnung bei 0 · mm',
            input(g.zero, 'number', (v) => {
              g.zero = v;
              mark();
            }),
          ),
          label(
            'mm je Achseinheit',
            input(g.scale, 'number', (v) => {
              g.scale = v;
              mark();
            }),
          ),
        ),
      );
  }
  function stepTab() {
    if (error) {
      body.append(el('div', 'ct-error', error));
      for (const [i, b] of draft.bindings.entries()) {
        const options = (project.joints?.joints ?? []).filter((j) => j.kind === b[1]);
        body.append(
          label(
            b[0],
            select(
              options.map((j) => [j.id, j.name]),
              '',
              (id) => {
                const j = options.find((j) => j.id === id);
                draft.bindings[i] = [id, j.kind, j.parentId, j.childId];
                if (draft.gripper?.id === b[0]) draft.gripper.id = id;
                load(draft);
                mark();
              },
            ),
          ),
        );
      }
      return;
    }
    const list = el('div', 'ct-list');
    for (const [i, s] of draft.steps.entries()) {
      const detail =
        s.kind === 'PTP'
          ? s.target
          : ['PICK', 'DROP'].includes(s.kind)
            ? (project.nodes.find((n) => n.id === s.rootId)?.name ?? 'Teil fehlt')
            : s.value + (s.kind === 'WAIT' ? ' s' : ' mm');
      const b = btn(
        '',
        () => {
          selected = i;
          render();
        },
        (selected === i ? 'chosen ' : '') + (s.disabled ? 'inactive' : ''),
        'Schritt bearbeiten',
      );
      b.dataset.step = i;
      b.append(el('small', '', String(i + 1).padStart(2, '0')), el('b', '', kinds[s.kind]), el('span', '', detail));
      list.append(b);
    }
    const defaults = (kind) =>
      kind === 'PTP'
        ? { kind, target: draft.positions[0]?.name ?? 'Start', speed: 45, accel: 100 }
        : kind === 'WAIT'
          ? { kind, value: 0.5 }
          : kind === 'LIN'
            ? { kind, value: 20, speed: 60, accel: 140 }
            : kind === 'GRIP'
              ? { kind, value: 32, speed: 25, accel: 80 }
              : { kind, rootId: parts[0]?.id ?? '' };
    const parts = project.nodes.filter(
      (n) => !project.joints.joints.some((j) => j.parentId === n.id || j.childId === n.id),
    );
    const pick = select(Object.entries(kinds), 'PTP', () => {});
    const change = () => {
      mark();
      render();
    };
    const insert = (s) => {
      selected = Math.min(selected + 1, draft.steps.length);
      draft.steps.splice(selected, 0, s);
      change();
    };
    const s = draft.steps[selected];
    const swap = (d) => {
      if (!draft.steps[selected + d]) return;
      draft.steps.splice(selected, 1);
      draft.steps.splice((selected += d), 0, s);
      change();
    };
    body.append(
      row(
        pick,
        btn('+ Schritt', () => insert(defaults(pick.value)), 'ct-primary'),
      ),
      list,
    );
    if (s) {
      const edit = (k, v) => {
        s[k] = v;
        change();
      };
      const k = select(Object.entries(kinds), s.kind, (v) => {
        draft.steps[selected] = defaults(v);
        change();
      });
      body.append(
        row(
          k,
          btn('↑', () => swap(-1), '', 'Nach oben'),
          btn('↓', () => swap(1), '', 'Nach unten'),
          btn('⧉', () => insert(structuredClone(s)), '', 'Duplizieren'),
          btn(
            '×',
            () => {
              draft.steps.splice(selected, 1);
              selected = Math.max(0, selected - 1);
              change();
            },
            '',
            'Entfernen',
          ),
        ),
      );
      if (s.kind === 'PTP')
        body.append(
          label(
            'Ziel',
            select(
              draft.positions.map((p) => [p.name, p.name]),
              s.target,
              (v) => edit('target', v),
            ),
          ),
        );
      else if (['DROP', 'PICK'].includes(s.kind))
        body.append(
          label(
            'Werkstück',
            select(
              parts.map((n) => [n.id, n.name]),
              s.rootId,
              (v) => edit('rootId', v),
            ),
          ),
        );
      else
        body.append(
          label(
            s.kind === 'WAIT' ? 'Dauer · s' : s.kind === 'LIN' ? 'Z-Hub · mm' : 'Öffnung · mm',
            input(s.value, 'number', (v) => edit('value', v)),
          ),
        );
      if ('speed' in s) {
        const unit = s.kind === 'PTP' ? '° oder mm' : 'mm';
        body.append(
          row(
            label(
              'Tempo · ' + unit + '/s',
              input(s.speed, 'number', (v) => edit('speed', v)),
            ),
            label(
              'Beschl. · ' + unit + '/s²',
              input(s.accel, 'number', (v) => edit('accel', v)),
            ),
          ),
        );
      }
      body.append(
        row(
          btn(s.disabled ? 'Aktivieren' : 'Deaktivieren', () => edit('disabled', !s.disabled)),
          btn('Schritt zeigen', () => {
            prepare();
            const r = seq.ranges.find((x) => x.index === selected);
            if (r) seek(r.end);
          }),
        ),
      );
      requestAnimationFrame(() => {
        const b = list.children[selected];
        if (b) list.scrollTop = Math.max(0, b.offsetTop - list.clientHeight / 2);
      });
    }
    body.append(
      row(
        btn('Prüfen', () => {
          prepare();
          return checkTable();
        }),
        btn('Mechanik prüfen', () => {
          stop();
          prepare();
          openInspection(seq);
        }),
      ),
    );
  }
  function pathTab() {
    const moving = project.joints.joints.filter((j) => j.kind !== 'fixed');
    pathFields.mode ??=
      moving.length === 4 &&
      moving.filter((j) => j.kind === 'prismatic').length === 2 &&
      project.joints.gears?.length === 1
        ? 'xy'
        : 'space';
    const mode = select(
      [
        ['space', 'Raumbahn · 3D'],
        ['xy', 'XY-Schlitten'],
      ],
      pathFields.mode,
      (value) => {
        pathFields.mode = value;
        render();
      },
    );
    mode.dataset.pathType = '';
    body.append(row(mode));
    clearPath = (pathFields.mode === 'space' ? mountSpatialTab : mountPathTab)({
      body,
      project,
      fields: pathFields,
      el,
      row,
      input,
      label,
      btn,
      check,
      accept(program) {
        if (!permit()) return;
        tab = 2;
        load(program);
        mark();
        prepare();
        message('Neuer Entwurf. Mit Start abspielen und mit Übernehmen im Modell speichern.');
      },
    });
  }
  function render() {
    if (!opened) return;
    clearPath?.();
    clearPath = undefined;
    const items = project.motionPrograms ?? [],
      ids = items.map((v) => [v.id, v.name]);
    if (!items.some((v) => v.id === draft.id)) ids.push([draft.id, 'Neuer Entwurf']);
    const choose = select(ids, draft.id, (id) => {
      if (permit()) load(items.find((a) => a.id === id));
      else render();
    });
    choose.dataset.programs = '';
    head.replaceChildren(
      row(
        choose,
        btn('+ Neu', () => {
          if (permit()) {
            load(newProgram(project));
            mark();
          }
        }),
      ),
      row(
        input(draft.name, 'text', (v) => {
          draft.name = v;
          mark();
        }),
        save,
      ),
    );
    if (items.some((v) => v.id === draft.id) && tab === 2) head.lastChild.append(remove);
    tabs.replaceChildren(
      ...['Achsen', 'Werkzeug', 'Programm', 'Bahn'].map((name, i) =>
        btn(
          name,
          () => {
            if (i === 3) stop();
            tab = i;
            render();
          },
          tab === i ? 'chosen' : '',
        ),
      ),
    );
    body.replaceChildren();
    if (error) tab = 2;
    wrap.classList.toggle('ct-planning', tab === 3);
    [axisTab, toolTab, stepTab, pathTab][tab]();
    loop.checked = draft.loop;
  }
  function prepare() {
    check();
    if (!seq) {
      seq = compileProgram(project, draft);
      probe = null;
      tracks = compileMotionTracks(project, seq);
      slider.max = seq.frames.length - 1;
    }
    return seq;
  }
  function seek(f) {
    frame = Math.min(seq.frames.length - 1, Math.max(0, f));
    q = seq.frames[frame];
    const result = solver.preview(q.map((value, i) => ({ jointId: axes[i].id, value })));
    const placed = tracks.place(result.placements, frame);
    view.setJointPreview(placed);
    showTable(placed);
    preview = true;
    slider.value = frame;
    clock.textContent = (frame / seq.fps).toFixed(1) + ' / ' + ((seq.frames.length - 1) / seq.fps).toFixed(1) + ' s';
    const active = seq.ranges.find((r) => frame >= r.start && frame <= r.end);
    if (tab === 2) {
      const b = body.querySelector('[data-step="' + active?.index + '"]');
      if (!b?.classList.contains('playing')) {
        body.querySelector('.playing')?.classList.remove('playing');
        if (b) {
          b.classList.add('playing');
          b.parentElement.scrollTop = Math.max(0, b.offsetTop - b.parentElement.clientHeight / 2);
        }
      }
    } else if (tab === 0) syncAxisInputs();
  }
  function syncAxisInputs() {
    body.querySelectorAll('input[type=range]').forEach((bar, i) => {
      const g = draft.gripper?.id === axes[i].id ? draft.gripper : null;
      const v = g ? g.zero + q[i] * g.scale : q[i];
      bar.value = v;
      bar.parentElement.querySelector('input[type=number]').value = round(v);
    });
  }
  function tick(now) {
    if (!playing) return;
    try {
      const f = Math.floor(((now - epoch) * rate * seq.fps) / 1000);
      if (f >= seq.frames.length) {
        if (!draft.loop) {
          seek(seq.frames.length - 1);
          stop(false);
          return;
        }
        epoch = now;
        seek(0);
      } else if (f !== frame) seek(f);
      raf = requestAnimationFrame(tick);
    } catch (e) {
      stop();
      message(e.message);
    }
  }
  async function start() {
    if (playing || checking) {
      stop(false);
      return;
    }
    prepare();
    if (!seq.ranges.length) throw Error('Zuerst einen Schritt hinzufügen.');
    if (!(await checkTable())) return;
    check();
    if (frame >= seq.frames.length - 1) frame = 0;
    release = controller.holdRevision(revision, { message: 'Wiedergabe zuerst stoppen.' });
    playing = true;
    head.inert = true;
    body.inert = true;
    loop.disabled = true;
    seek(frame);
    play.textContent = 'Ⅱ Pause';
    epoch = performance.now() - (1000 * frame) / (seq.fps * rate);
    raf = requestAnimationFrame(tick);
  }
  function skip(d) {
    stop(false);
    prepare();
    const ends = [0, ...seq.ranges.map((r) => r.end)];
    seek(d > 0 ? (ends.find((f) => f > frame) ?? ends.at(-1)) : (ends.reverse().find((f) => f < frame) ?? 0));
  }
  const play = btn('▶ Start', start, 'ct-primary'),
    slider = el('input'),
    clock = el('span', 'ct-time', '0,0 s'),
    loop = el('input');
  play.dataset.robotPlay = '';
  slider.type = 'range';
  slider.min = 0;
  slider.max = 1;
  slider.value = 0;
  loop.type = 'checkbox';
  wire(loop, 'change', () => {
    stop();
    draft.loop = loop.checked;
    mark();
  });
  wire(slider, 'input', () => {
    const v = +slider.value;
    stop(false);
    prepare();
    seek(v);
  });
  const speed = select(
    [
      ['.25', '25 %'],
      ['.5', '50 %'],
      ['1', '100 %'],
    ],
    '1',
    (v) => {
      const run = playing;
      stop(false);
      rate = +v;
      if (run)
        start().catch((e) => {
          stop();
          message(e.message);
        });
    },
  );
  const end = btn('■ Stopp', () => {
    stop();
    syncTable();
    render();
  });
  end.dataset.robotStop = '';
  foot.append(
    controls,
    tableStatus,
    row(slider, clock),
    row(
      btn('⏮', () => skip(-1), '', 'Vorheriger Schritt'),
      play,
      end,
      btn('⏭', () => skip(1), '', 'Nächster Schritt'),
    ),
    row(speed, loop, 'Wiederholen'),
    notice,
  );
  wrap.addEventListener('teacherror', (e) => {
    stop();
    message(e.detail);
  });
  wrap.addEventListener('pointerdown', (e) => e.stopPropagation());
  wrap.addEventListener('wheel', (e) => e.stopPropagation());
  wrap.addEventListener('keydown', (e) => e.stopPropagation());
  document.addEventListener(
    'keydown',
    (e) => {
      if (opened && e.key === 'Escape') {
        e.stopPropagation();
        stop();
        syncTable();
        render();
      }
    },
    true,
  );
  function update() {
    const p = controller.readSnapshot();
    if (p !== project && opened) {
      if (controller.projectScope?.() !== scope) {
        dirty = false;
        close();
      } else reset();
    }
    scope = controller.projectScope?.();
    open.disabled = !!active();
    return opened;
  }
  let scope = controller.projectScope?.();
  return { update, stop, sequence: () => (opened ? prepare() : null) };
}
