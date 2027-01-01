const path = require('node:path');
exports.verifyCables = async (win, { run, files, out }) => {
  files.save = path.join(__dirname, '../../packaging/examples/atlas-5.fnpack');
  const { openFnpack } = require('../../backend/fnpack.cjs');
  const { evaluateFollowCable } = await import('../../src/cad-follow-cable.js');
  const f = await openFnpack(files.save),
    p = f.index.project,
    d = p.followCables.find((c) => c.id === 'lead-z-sensor'),
    r = evaluateFollowCable(p, d);
  const pp = structuredClone(p);
  try {
    if (!r.ok || r.minRadius < d.bendRadius || r.reserve < 0 || r.reserve > 15) throw Error(r.summary);
    // Keep the entire project and load the nearby solids needed for this view.
    pp.workspace.loadSet = pp.nodes
      .filter(
        (n) =>
          p.followCables.some((c) => [c.leftId, c.rightId].includes(n.id)) ||
          /Näherungsschalter|Kühlrippe|Tülle|Mediendurchführung|Z-Motor|Portalbalken|Z-Servo|Kühlwasser|Servomotor/.test(
            n.name,
          ) ||
          n.name.includes('Kühlwasser-Vorlauf'),
      )
      .map((n) => n.id);
    pp.workspace.version = 5;
    files.save = path.join(out, 'Atlas-Z.fnpack');
    await require('../../backend/fnpack.cjs').writeFnpack(files.save, { project: pp, source: f });
  } finally {
    await f.close();
  }
  const launch = async (fn, ...args) => run('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const checks = [];
  const pass = (x) => {
    console.log('PASS', x);
    checks.push(x);
  };
  await launch(async () => {
    window.a = window.__cadTest;
    window.q = (s) => document.querySelector(s);
    window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.wait = async (fn) => {
      let n = 0;
      while (!fn()) {
        if (n++ > 200)
          throw Error('timeout ' + fn + ' ' + (q('#cable-editor output')?.textContent || q('#toast')?.innerText));
        await sleep(100);
      }
    };
    await a.resetProject();
    a.workbenchUI.setMode('normal');
    await a.openProject();
    await a.settled();
    window.wire = () => a.getModel().followCables?.find((c) => c.id === 'lead-z-sensor');
    if (wire()?.length !== 54) throw Error('wrong project ' + a.getModel().nodes.length);
    window.before = a.serialize();
    window.depth = a.undoDepth();
    window.cam = () =>
      a.view.restoreView({
        projection: 'orthographic',
        position: [-600, -350, 760],
        up: [0, 0, 1],
        target: [-75, -48, 598],
        zoom: Math.abs(a.view.camera().right - a.view.camera().left) / 175 || 4,
      });
    cam();
    cam();
    await sleep(300);
  });
  pass('ATLAS 5');
  const geo = await launch(
    (ids) =>
      Object.fromEntries(
        ids.map((id) => [
          id,
          a.view.motionSurfaces(id).map(({ mesh, transform }) => ({
            mesh: { vertices: Array.from(mesh.vertices ?? mesh.verts), triangles: Array.from(mesh.triangles) },
            transform: Array.from(transform),
          })),
        ]),
      ),
    pp.workspace.loadSet,
  );
  const { contactResolver, refineCable } = await import('../../src/cad-motion-contact.js');
  const { compileCableScene } = await import('../../src/cad-follow-cable.js');
  const { compileCadJointMotion } = await import('../../src/cad-joints-data.js');
  const motion = compileCadJointMotion(p),
    scene = compileCableScene(p),
    resolver = contactResolver((id) => geo[id] ?? []);
  let samples = 0;
  for (const j of p.joints.joints.filter((j) => j.kind === 'prismatic')) {
    for (let i = 0; i <= 40; i++) {
      const value = j.limits.min + ((j.limits.max - j.limits.min) * i) / 40;
      motion.reset();
      const poses = motion.preview([{ jointId: j.id, value }]).placements;
      const report = refineCable(scene(poses).check(d), d, new Map(poses.map((m) => [m.rootId, m])), resolver);
      if (!report.ok || report.reserve < 2 || report.minRadius < d.bendRadius)
        throw Error(j.id + ' ' + value + ' ' + report.summary);
      samples++;
    }
  }
  if (samples !== 123) throw Error('Missing axis');
  pass('Sensor lead across X, Y and Z limits (123 samples)');
  const menu = async (action) => {
    const result = await launch(
      async (points, action) => {
        cam();
        const canvas = a.view.canvas;
        const point = points
          .filter((v, i) => i % 5 === 0)
          .map((v) => a.view.projectPoint(v))
          .find((p) => a.view.cableHit({ clientX: p.x, clientY: p.y })?.id === 'lead-z-sensor');
        if (!point)
          throw Error(
            'no visible wire ' +
              JSON.stringify([
                a.view.followCableState().map((s) => s.summary),
                a.view.projectPoint(points[0]),
                canvas.getBoundingClientRect(),
              ]),
          );
        return { x: Math.round(point.x), y: Math.round(point.y) };
      },
      r.points.slice(8, -8).sort((a, b) => Math.abs(a[0] + 74) - Math.abs(b[0] + 74)),
      action,
    );
    const mouse = async (button) => {
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
        win.webContents.sendInputEvent({ type, ...result, button, clickCount: 1 });
        await new Promise((r) => setTimeout(r, 90));
      }
    };
    await mouse('left');
    if (!(await run("q('#toast')?.innerText"))?.includes('Sensorleitung')) throw Error('left click failed');
    await mouse('right');
    await launch(async (action) => {
      await wait(() => q('[data-context-action="cable-' + action + '"]'));

      q('[data-context-action="cable-' + action + '"]').click();
      await wait(() => q('#cable-editor[open]'));
    }, action);
  };
  await menu('remove');
  await launch(async () => {
    q('#cable-editor button[type=button]').click();
    await wait(() => !q('#cable-editor'));
    if (a.serialize() !== before || a.undoDepth() !== depth) throw Error('cancel changed model');
  });
  pass('Cancel deletion');
  for (const action of ['edit', 'route', 'remove']) {
    await menu(action);
    await launch(async (action) => {
      const set = (name, value) => {
        const el = q('#cable-editor [name="' + name + '"]');
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const apply = () => q('#cable-editor button[type=submit]').click();
      if (action !== 'remove') {
        if (action === 'edit') set('diameter', 2.2);
        else {
          set('length', 55);
          set('direction1', 0.15);
        }
        apply();
        await wait(() => q('#cable-editor button[type=submit]')?.innerText === 'Übernehmen');
        if (a.serialize() !== before) throw Error('preview mutated');
      }
      apply();
      await wait(() => !q('#cable-editor'));
      await a.settled();
      await sleep(300);
      if (
        a.undoDepth() !== depth + 1 ||
        (action === 'edit'
          ? wire()?.diameter !== 2.2
          : action === 'route'
            ? wire()?.length !== 55 || wire()?.direction[1] !== 0.15
            : wire() || a.getModel().followCables.length !== 2)
      )
        throw Error('apply ' + action);
      const after = a.serialize();
      await a.actions.undo();
      await a.settled();
      if (a.serialize() !== before) throw Error('undo ' + action);
      await a.actions.redo();
      await a.settled();
      if (a.serialize() !== after) throw Error('redo ' + action);
      await a.actions.undo();
      await a.settled();
      await sleep(400);
    }, action);
    pass(action + ' + undo/redo');
  }
  return checks;
};
