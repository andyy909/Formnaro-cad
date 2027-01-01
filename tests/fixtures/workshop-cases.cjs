exports.verifyWorkshop = async (win, { run, group }) => {
  const checks = [];
  const call = (fn, ...args) => run('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  await call(async () => {
    const a = window.__cadTest;
    window.a = a;
    window.q = (s) => document.querySelector(s);
    window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.wait = async (fn, ms = 20000) => {
      let t = Date.now();
      while (!fn()) {
        if (Date.now() - t > ms)
          throw Error(
            'Zeit ' + fn + ' ' + q('#joint-mechanics output')?.textContent + ' ' + q('#joint-status')?.textContent,
          );
        await sleep(60);
      }
    };
    window.set = (s, v) => {
      let e = q(s);
      if (!e) throw Error('fehlt ' + s);
      e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      if (e.value !== String(v)) throw Error('kein Wert ' + v + ' ' + s);
    };
    window.click = (s) => {
      let e = q(s);
      if (!e || e.disabled) throw Error('gesperrt ' + s);
      e.click();
    };
    window.reset = async () => {
      a.cancel();
      q('#modal')?.close();
      await sleep(150);
      await a.resetProject();
      await a.settled();
      await sleep(100);
    };
    window.openM = async () => {
      await a.jointsUI.open();
      await wait(() => q('#joint-mechanics'));
      q('#joint-mechanics').open = true;
    };
    window.act = async (k) => {
      let o = q('#joint-mechanics output');
      o.textContent = '';
      click('#joint-mechanics [data-' + k + ']');
      await wait(
        () => o.textContent && !o.textContent.includes('läuft') && q('#joint-mechanics [data-abort]').hidden,
        90000,
      );
      return o.textContent;
    };
    window.selectM = (k, v) => set('#joint-mechanics [data-' + k + ']', v);
    window.build = async (k) => {
      await reset();
      await openM();
      selectM('kind', k);
      let r = await act('build');
      if (q('#joint-mechanics [data-apply]').disabled) throw Error(r);
      let before = a.undoDepth();
      click('#joint-mechanics [data-apply]');
      await wait(() => a.getModel().nodes.length > 0);
      await a.settled();
      let p = a.getModel();
      if (p.nodes.some((n) => !(n.stats?.volume > 0)) || a.undoDepth() !== before + 1)
        throw Error('Volumen oder Undo ' + JSON.stringify(p.nodes.map((n) => n.stats?.volume)));
      return [p.nodes.map((n) => n.name), p.joints?.joints.length, r];
    };

    window.pick = (...ids) => a.select(ids.map((rootId) => ({ rootId, path: [] })));
    window.pause = async () => {
      await sleep(150);
      await a.settled();
      await sleep(120);
    };
    window.create = async (commands) => {
      await reset();
      await a.controller.execute({ kind: 'batch', commands });
      await a.refresh();
      await pause();
      a.view.fit();
      let ids = a.getModel().nodes.map((n) => n.id);
      pick(...ids);
      await pause();
      return ids;
    };
    window.boxes = async (n = 1) =>
      create(
        Array.from({ length: n }, (_, i) => ({
          op: 'create',
          type: 'box',
          size: [20, 20, 20],
          pos: [5 * i, 0, 0],
          name: 'Teil ' + i,
        })),
      );
    window.check = (ok, m) => {
      if (!ok) throw Error(String(m));
    };
  });

  const test = async (k, fn, ...args) => {
    try {
      const v = await call(fn, ...args);
      checks.push(k);
      console.log('PASS', k);
      return v;
    } catch (e) {
      throw Error(k + ' — ' + e.message, { cause: e });
    }
  };
  const point = async (xyz) => {
    const p = await call((v) => {
      let p = a.projectPoint(v);
      return { x: Math.round(p.x), y: Math.round(p.y) };
    }, xyz);
    for (let type of ['mouseMove', 'mouseDown', 'mouseUp'])
      win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 400));
  };
  if (group === 'basics') {
    for (let [op, vol] of [
      ['group', 10000],
      ['intersect', 6000],
      ['difference', 2000],
    ])
      await test(
        op,
        async (op, vol) => {
          let ids = await boxes(2);
          if (op === 'difference') {
            pick(ids[1]);
            await pause();
            click('#hole-btn');
            await pause();
            pick(...ids);
            await pause();
          }
          await a.actions[op === 'difference' ? 'group' : op]();
          await pause();
          let v = a.getModel().nodes[0].stats.volume;
          check(Math.abs(v - vol) < 0.01, v);
          await a.actions.ungroup();
          await pause();
          check(a.getModel().nodes.length === 2, 'ungroup');
          return v;
        },
        op,
        vol,
      );
    await test('bundle', async () => {
      await boxes(2);
      a.actions.bundle();
      set('#container-name', 'Testordner');
      click('#container-confirm');
      await pause();
      let p = a.getModel();
      check(
        p.nodes.every((n) => n.folderId === p.folders.at(-1)?.id && n.folderId),
        'Ordnerverweis',
      );
      return p.folders.at(-1).name;
    });
    await test('hide/show-all', async () => {
      await boxes(2);
      await a.actions.hide();
      await pause();
      check(
        a.getModel().nodes.every((n) => n.hidden),
        'hide',
      );
      await a.actions['show-all']();
      await pause();
      check(
        a.getModel().nodes.every((n) => !n.hidden),
        'show',
      );
      return 2;
    });
    await test('workplane-top/reset-plane', async () => {
      await boxes();
      await a.actions['workplane-top']();
      await pause();
      let top = a.getModel().workplane.origin[2];
      check(top === 10, top);
      await a.actions['reset-plane']();
      await pause();
      check(a.getModel().workplane.origin[2] === 0, 'Z');
      return top;
    });
    for (let kind of ['line', 'grid', 'circle'])
      await test(
        'array ' + kind,
        async (kind) => {
          await boxes();
          a.actions.array();
          set('#array-kind', kind);
          set('#array-count', 6);
          click('#array-apply');
          await pause();
          let data = a.getModel().nodes.map((n) => n.transform.slice(12, 15));
          check(data.length === 6 && new Set(data.map(String)).size === 6, JSON.stringify(data));
          return data;
        },
        kind,
      );
    for (let mode of ['opening', 'insert'])
      await test(
        'general-fit ' + mode,
        async (mode) => {
          await boxes();
          a.actions['general-fit']();
          set('#general-fit-kind', mode);
          click('#general-fit-save');
          await pause();
          click('#general-fit-apply');
          await pause();
          let b = await a.controller.query('bounds', {
            targets: a.selection(),
            frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          });
          let d = b.max.map((x, i) => x - b.min[i]);
          check(
            Math.abs(d[0] - (mode === 'opening' ? 20.4 : 19.6)) < 0.001 && Math.abs(d[2] - 20) < 0.001,
            JSON.stringify(d),
          );
          return d;
        },
        mode,
      );
    await test('inspect collision', async () => {
      await boxes(2);
      a.actions.inspect();
      click('#inspect-collision');
      await pause();
      let txt = q('#modal').innerText;
      check(/6.?000/.test(txt), txt);
      return txt.slice(0, 200);
    });
    await test('wall pick', async () => {
      await boxes();
      a.view.setView('top');
      a.view.fit();
      await pause();
      a.actions.inspect();
      click('#inspect-wall');
      await pause();
      return !!q('[data-wall-run]');
    });
    await point([0, 0, 10]);
    await test('wall result', async () => {
      click('[data-wall-run]');
      await pause();
      let v = q('[data-wall-result]').innerText;
      check(/20/.test(v), v);
      return v;
    });
    await test('help', async () => {
      await reset();
      a.actions.help();
      await pause();
      let t = q('#modal').innerText;
      check(t.length > 100, t);
      return t.slice(0, 100);
    });
  }
  if (group === 'imports') {
    await test('demo + projects', async () => {
      await reset();
      await a.actions.demo();
      await pause();
      let ns = a.getModel().nodes;
      check(ns.length > 0, 'kein Demo-Modell');
      await a.actions.projects();
      await pause();
      let t = q('#modal').innerText;
      return [ns.length, t.slice(0, 100)];
    });
    await test('OBJ', async () => {
      await reset();
      let text = ['o Test', 'v 0 0 0', 'v 10 0 0', 'v 0 10 0', 'f 1 2 3', ''].join('\n');
      await a.importFile(new File([text], 'Dreieck.obj'));
      await pause();
      let n = a.getModel().nodes[0];
      check(n.mesh.triangles.length === 3, n.kind);
      return [n.kind, n.mesh.verts];
    });
    for (let fmt of ['dxf', 'svg'])
      await test(
        fmt,
        async (fmt) => {
          await reset();
          let text =
            fmt === 'dxf'
              ? [
                  0,
                  'SECTION',
                  2,
                  'ENTITIES',
                  0,
                  'LWPOLYLINE',
                  8,
                  'Kontur',
                  90,
                  4,
                  70,
                  1,
                  10,
                  0,
                  20,
                  0,
                  10,
                  30,
                  20,
                  0,
                  10,
                  30,
                  20,
                  20,
                  10,
                  0,
                  20,
                  20,
                  0,
                  'ENDSEC',
                  0,
                  'EOF',
                  '',
                ].join('\n')
              : '<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="20mm" viewBox="0 0 30 20"><path d="M0 0H30V20H0Z"/></svg>';
          await a.importFile(new File([text], 'Profil.' + fmt), { dxfUnit: 1, asSketch: true });
          await pause();
          set('[data-sketch-dimension="height"]', 4);
          click('#sketch-preview');
          await pause();
          check(!q('#sketch-apply').disabled, q('#sketch-message').innerText);
          click('#sketch-apply');
          await pause();
          let n = a.getModel().nodes[0];
          check(Math.abs(n.stats.volume - 2400) < 0.01, n.stats.volume);
          return [n.stats.volume, n.stats.bounds];
        },
        fmt,
      );
    await test('CAD fit + counterpart', async () => {
      await boxes();
      a.actions['general-fit']();
      set('#general-fit-gap', '0,55');
      click('#general-fit-save');
      await pause();
      let p = q('#general-fit-preset');
      set('#general-fit-preset', p.options[1].value);
      set('#general-fit-kind', 'opening');
      let v = q('#general-fit-result').innerText;
      click('#general-fit-hole');
      await pause();
      let n = a.getModel().nodes.at(-1);
      check(
        !n.solid &&
          Math.abs(n.recipe.size[0] * n.transform[0] - 21.1) < 1e-6 &&
          Math.abs(n.recipe.size[1] * n.transform[5] - 21.1) < 1e-6 &&
          n.transform[10] === 1 &&
          a.getModel().nodes.length === 2,
        v,
      );
      return [v, n.recipe.size, n.transform.slice(0, 11)];
    });
    await test('mesh fit preset', async () => {
      await reset();
      a.workbenchUI.setMode('easy');
      a.workbenchUI.setDomain('mesh');
      await pause();
      click('.shape-tile[data-type="box"]');
      await pause();
      a.workbenchUI.setMode('normal');
      await pause();
      pick(a.getModel().nodes[0].id);
      a.actions['mesh-more']();
      await pause();
      set('#extra-kind', 'fit');
      await pause();
      set('#extra-fit-kind', 'opening');
      set('#extra-gap', '0,55');
      click('#extra-preset-save');
      await pause();
      check(
        q('#extra-fit-kind').value === 'opening' && q('#extra-gap').value === '0,55' && q('#extra-preset').value,
        'mesh fit reset',
      );
      return [q('#extra-fit-kind').value, q('#extra-gap').value, q('#extra-preset').value];
    });
  }
  if (group === 'link') {
    for (let kind of ['line', 'grid', 'circle', 'mirror'])
      await test(
        'linked ' + kind,
        async (kind) => {
          await boxes();
          a.actions.array();
          click('#array-linked');
          await pause();
          set('#linked-kind', kind);
          if (kind === 'mirror') set('#linked-offset', 30);
          else set('#linked-count', 6);
          click('#linked-preview');
          await pause();
          check(!q('#linked-apply').disabled, q('#linked-status').textContent);
          click('#linked-apply');
          await pause();
          let p = a.getModel();
          check(
            p.linkedPatterns?.patterns[0]?.kind === kind && p.nodes.length === (kind === 'mirror' ? 2 : 6),
            p.nodes.length,
          );
          return p.nodes.length;
        },
        kind,
      );
    await test('teach XYZ', async () => {
      let ids = await create(
        [0, 60].map((x) => ({ op: 'create', type: 'box', size: [10, 10, 10], pos: [x, 0, 50], name: 'Teil ' + x })),
      );
      let c = a.controller;
      c.apply(
        await c.previewJoints({
          action: 'create',
          joint: {
            id: 'slide',
            name: 'Schlitten',
            kind: 'prismatic',
            parentId: ids[0],
            childId: ids[1],
            origin: [0, 0, 50],
            axis: [0, 0, 1],
            limits: { min: -20, max: 20 },
          },
        }),
      );
      await a.refresh();
      await pause();
      click('[data-teach]');
      await pause();
      window.b = async (t) => {
        let e = [...document.querySelectorAll('.cad-teach button')].find(
          (x) => x.innerText.trim().replace(' •', '') === t,
        );
        check(e && !e.disabled, 'kein ' + t);
        e.click();
        await pause();
      };
      window.txt = () => q('.ct-note').innerText;
      await b('Werkzeug');
      set('.ct-body select', ids[1]);
      await pause();
      let start = q('.ct-coords').innerText;
      await b('↑ Z');
      let raised = q('.ct-coords').innerText;
      check(start !== raised, start);
      await b('Achsen');
      await b('Merken');
      return [start, raised];
    });
    await test('teach programme', async () => {
      await b('Programm');
      await b('+ Schritt');
      let target = [...document.querySelectorAll('.ct-body select')].find((e) => e.innerText.includes('P2'));
      target.value = 'P2';
      target.dispatchEvent(new Event('change'));
      await pause();
      await b('Prüfen');
      await sleep(550);
      return txt();
    });
    await test('teach apply', async () => {
      await b('Übernehmen');
      let p = a.getModel().motionPrograms?.[0];
      check(p, txt());
      return [p.name, p.positions, p.steps];
    });
    await test('play', async () => {
      await b('▶ Start');
      let v = [txt(), q('.ct-time').innerText];
      await b('■ Stopp');
      check(!v[0].includes('gesperrt') && !v[1].includes('/ 0.0 s'), v);
      return v;
    });
    await test('checks', async () => {
      await b('Programm');
      await b('Mechanik prüfen');
      await sleep(800);
      let text = q('#motion-inspection').innerText;
      click('#motion-inspection [data-end]');
      check(/Geprüft.*21 Stellungen/.test(text), text);
      return text.slice(0, 320);
    });
    await test('hide one pair without clearing or editing the inspection', async () => {
      const ids = await boxes(2);
      const c = a.controller;
      c.apply(await c.previewJoints({
        action: 'create',
        joint: { id: 'travel', name: 'Führung', kind: 'prismatic', parentId: ids[0], childId: ids[1],
          origin: [0, 0, 0], axis: [0, 0, 1], limits: { min: -10, max: 10 } },
      }));
      await a.refresh();
      await pause();
      if (!q('.cad-teach')?.offsetWidth) click('[data-teach]');
      await pause();
      await b('Programm');
      const before = a.serialize();
      const inspect = async () => {
        await b('Mechanik prüfen');
        await wait(() => q('#motion-inspection [data-list] button'));
      };
      await inspect();
      const scope = '#motion-inspection ';
      const summary = q(scope + 'output').textContent;
      const toggle = () => {
        click(scope + '[data-list] button');
        click(scope + '[data-hide]');
        check(!q(scope + '[data-list] button'), 'Paar weiterhin sichtbar');
        check(q(scope + 'output').textContent === summary && q(scope + 'output').dataset.clear === 'false', summary);
        check(q(scope + '[data-hidden-count]').textContent.includes('1 ausgeblendet'), 'Zähler fehlt');
      };
      toggle();
      click(scope + '[data-restore]');
      toggle();
      click(scope + '[data-end]');
      await inspect();
      check(q(scope + '[data-restore]').hidden, 'Ausblendung blieb über Prüfung hinaus erhalten');
      click(scope + '[data-end]');
      check(a.serialize() === before, 'Prüfung hat das Projekt geändert');
      return summary;
    });
  }
  if (group === 'mechanics') {
    for (let save of [false, true])
      for (let mode of ['opening', 'insert'])
        await test(
          'fit ' + mode + ' save=' + save,
          async (mode, save) => {
            await boxes();
            a.actions['general-fit']();
            set('#general-fit-kind', mode);
            set('#general-fit-gap', '0,55');
            set('#general-fit-name', 'Beispiel ' + mode);
            let before = q('#general-fit-result').innerText;
            if (save) {
              click('#general-fit-save');
              await pause();
            }
            let after = q('#general-fit-result').innerText,
              kind = q('#general-fit-kind').value,
              gap = q('#general-fit-gap').value;
            click('#general-fit-apply');
            await pause();
            let b = await a.controller.query('bounds', {
              targets: a.selection(),
              frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            });
            let d = b.max.map((x, i) => +(x - b.min[i]).toFixed(4));
            check(
              before === after &&
                mode === kind &&
                gap === '0,55' &&
                d[0] === (mode === 'opening' ? 21.1 : 18.9) &&
                d[1] === d[0] &&
                d[2] === 20,
              'Passungsfehler ' + d,
            );
            return { before, after, kind, gap, d };
          },
          mode,
          save,
        );
    await test('purchase', async () => {
      await boxes();
      a.actions.library();
      click('#library-purchases');
      await pause();
      let count = q('#pc-count').innerText;
      click('#pc-fav');
      await sleep(600);
      let first = q('#pc-list button[aria-pressed=true]')?.innerText;
      click('#pc-insert');
      await wait(() => !q('#purchase')?.inert);
      await pause();
      let ns = a.getModel().nodes;
      check(ns.length > 1, q('#modal').innerText.slice(-450));
      return [count, first, ns.at(-1).name, ns.at(-1).stats.volume];
    });
    await test('shaft & bore', async () => {
      let ids = await create([
        { op: 'create', type: 'cylinder', size: [20, 20, 30], pos: [0, 0, 0], name: 'Welle' },
        { op: 'create', type: 'tube', size: [30, 30, 18], pos: [0, 0, 0], params: { wall: 4.9 }, name: 'Buchse' },
      ]);
      await openM();
      selectM('task', 'fit');
      selectM('left', ids[0]);
      selectM('right', ids[1]);
      return ids;
    });
    for (let [task, key] of [
      ['fit', 'fit'],
      ['fit', 'pair'],
      ['tolerances', 'limits-check'],
      ['load', 'calculate'],
      ['fit', 'align'],
    ])
      await test(
        key,
        async (t, k) => {
          selectM('task', t);
          if (k === 'calculate') selectM('load-case', 'shaft');
          const msg = await act(k);
          check(
            {
              fit: /Spiel radial 0,1 mm/,
              pair: /Abstand 0[.,]1 mm/,
              'limits-check': /Grenzmaße erfüllt/,
              calculate: /Biegespannung/,
              align: /./,
            }[k].test(msg),
            msg,
          );
          return msg;
        },
        task,
        key,
      );
    for (let mode of ['all', 'cut', 'explode', 'clear'])
      await test(
        'camera ' + mode,
        async (m) => {
          selectM('task', 'inspect');
          selectM('mode', m);
          let v = await act('inspect');
          check(q('#joint-mechanics img').src.length > 1000 && !q('#joint-mechanics figure').hidden, v);
          return v;
        },
        mode,
      );
    await test('lead', async () => {
      let ids = await create(
        [0, 140].map((x) => ({ op: 'create', type: 'box', size: [10, 10, 10], pos: [x, 0, 0], name: 'Port ' + x })),
      );
      await openM();
      selectM('task', 'route');
      selectM('left', ids[0]);
      selectM('right', ids[1]);
      return act('route');
    });
    for (let k of ['cable', 'add-lead', 'plan-lead'])
      await test(
        k,
        async (k) => {
          selectM('task', k === 'cable' ? 'route' : 'follow');
          let s = await act(k);
          check(!q('#joint-mechanics [data-apply]').disabled, s);
          return s;
        },
        k,
      );
    await test('lead apply', async () => {
      click('#joint-mechanics [data-apply]');
      await pause();
      check(a.getModel().followCables?.length === 1, 'kein Kabel');
      await openM();
      selectM('task', 'follow');
      return q('#joint-mechanics [data-live]').innerText;
    });
    for (let k of ['optimize', 'remove-lead'])
      await test(
        k,
        async (k) => {
          let s = await act(k);
          check(
            !q('#joint-mechanics [data-apply]').disabled || (k === 'optimize' && s.includes('Vorhandener Bogen passt')),
            s,
          );
          return s;
        },
        k,
      );
    await test('drive', async () => {
      await build('linearGuide');
      await openM();
      let ids = a.getModel().nodes.map((n) => n.id);
      selectM('task', 'fit');
      selectM('left', ids[1]);
      selectM('right', ids[0]);
      return act('drive');
    });
    for (let method of ['discrete', 'continuous'])
      await test(
        'travel ' + method,
        async (m) => {
          selectM('task', 'travel');
          set('#joint-motion input[type=range]', 5);
          await pause();
          selectM('method', m);
          const msg = await act('travel');
          check(msg.includes(m === 'discrete' ? 'ohne Überschneidung' : 'Freier Fahrweg'), msg);
          return msg;
        },
        method,
      );
    await test('screw load', async () => {
      await build('screwDrive');
      await openM();
      selectM('task', 'load');
      selectM('left', a.getModel().nodes[0].id);
      const text = await act('calculate');
      check(text.includes('Spindel unter Druck'), text);
      return text;
    });
  }
  if (group === 'machines') {
    const expected = {
      screwDrive: [9, 8],
      bearing: [5, 4],
      shaft: [1, 0],
      linearGuide: [2, 1],
      coupling: [14, 13],
      boltedJoint: [6, 5],
      gearPair: [5, 4],
      driveUnit: [11, 10],
      cable: [5, 4],
      toolHolder: [5, 4],
    };
    const kinds = await call(async () => {
      await openM();
      return [...q('#joint-mechanics [data-kind]').options].map((x) => x.value);
    });
    for (const k of Object.keys(expected)) if (!kinds.includes(k)) throw Error('Missing assembly ' + k);
    for (const k of kinds)
      await test(
        k,
        async (k, expected) => {
          const [names, joints] = await build(k);
          check(
            names.length > 0 && (!expected || (names.length === expected[0] && (joints ?? 0) === expected[1])),
            'Parts or joints changed ' + k,
          );
        },
        k,
        expected[k],
      );
  }
  if (group === 'edges') {
    await test('chamfer', async () => {
      await boxes();
      await a.actions.chamfer();
      await pause();
      click('[data-edge-all]');
      await pause();
      click('[data-edge-preview]');
      await wait(() => !q('[data-edge-apply]').disabled);
      click('[data-edge-apply]');
      await pause();
      let v = a.getModel().nodes[0].stats.volume;
      check(v > 7000 && v < 8000, v);
      return v;
    });
    await test('drill', async () => {
      await boxes();
      a.view.setView('top');
      a.view.fit();
      await a.actions.drill();
      await pause();
      if (!q('[data-drill-associative]').checked) click('[data-drill-associative]');
      return q('[data-ref-status]').textContent;
    });
    await point([0, 0, 10]);
    await test('drill apply', async () => {
      await pause();
      check(!q('[data-ref-preview]').disabled, q('[data-ref-status]').textContent);
      click('[data-ref-preview]');
      await wait(() => !q('[data-ref-apply]').disabled, 5000);
      click('[data-ref-apply]');
      await pause();
      let n = a.getModel().nodes[0];
      check(n.drill, 'ohne Bohrung');
      return n.stats.volume;
    });
    await test('drill-edit', async () => {
      let n = a.getModel().nodes[0];
      pick(n.id);
      a.actions['drill-edit']();
      await pause();
      set('[data-edit-field="diameter"]', 6);
      click('[data-edit-preview]');
      await wait(() => !q('[data-edit-apply]').disabled, 5000);
      click('[data-edit-apply]');
      await pause();
      let v = a.getModel().nodes[0].stats.volume;
      check(Math.abs(v - (8000 - 180 * Math.PI)) < 0.01, v);
      return v;
    });
  }
  if (group === 'freecad') {
    for (let kind of ['revolution', 'defeature']) {
      await test(
        kind + ' source',
        async (kind) => {
          if (kind === 'revolution')
            await create([{ op: 'create', type: 'box', size: [5, 10, 1], pos: [7.5, 0, -0.5] }]);
          else {
            let ids = await create([
              { op: 'create', type: 'box', size: [30, 20, 5], pos: [0, 0, 0] },
              { op: 'create', type: 'cylinder', size: [10, 10, 15], pos: [0, 0, 0] },
            ]);
            pick(ids[1]);
            await pause();
            click('#hole-btn');
            await pause();
            pick(...ids);
            await pause();
            await a.actions.group();
            await pause();
          }
          a.view.setView(kind === 'revolution' ? 'top' : 'iso');
          a.view.fit();
          await a.actions['cad-' + kind]();
          await wait(() => a.advancedFreeCADUI.state()?.available, 45000);
          click('[data-advanced-pick]');
          return a.getModel().nodes[0].stats.volume;
        },
        kind,
      );
      await point(kind === 'revolution' ? [7.5, 0, 0] : [-2, 2.6, 0]);
      await test(
        kind + ' result',
        async (kind) => {
          let s = a.advancedFreeCADUI.state();
          check(s.faces.length, q('[data-advanced-status]').innerText);
          let face = s.faces[0];
          click('[data-advanced-preview]');
          await sleep(250);
          await wait(() => !a.advancedFreeCADUI.state()?.running, 70000);
          check(
            !q('[data-advanced-apply]').disabled,
            JSON.stringify(face) + ' ' + q('[data-advanced-status]').textContent,
          );
          click('[data-advanced-apply]');
          await pause();
          let v = a.getModel().nodes.at(-1).stats.volume;
          check(Math.abs(v - (kind === 'revolution' ? 750 * Math.PI : 3000)) < 0.01, v);
          return [face, v];
        },
        kind,
      );
    }
  }
  if (group === 'orca') {
    await test('orca', async () => {
      await boxes();
      click('#orca-open');
      await wait(() => q('#orca-status') && !q('#orca-status').textContent.includes('gesucht'));
      await pause();
      let choices = [];
      for (let key of ['machine', 'process', 'filament']) {
        let s = q('#orca-' + key);
        choices.push(s.options.length);
        if (!s.value) {
          let opts = [...s.options].filter((o) => o.value && !o.disabled);
          let choose =
            opts.find((o) =>
              (key === 'machine' ? /Kobra S1.*0\.4/i : key === 'process' ? /0\.20.*Standard/i : /PLA/i).test(
                o.textContent,
              ),
            ) || opts[0];
          check(choose, q('#orca-status').textContent);
          set('#orca-' + key, choose.value);
          await pause();
        }
      }
      return [choices, q('#orca-status').innerText];
    });
    await test('slice', async () => {
      check(!q('#orca-slice').disabled, q('#orca-status').innerText);
      click('#orca-slice');
      await sleep(600);
      await wait(() => !q('#orca-slice').disabled, 100000);
      let text = q('#orca-report').innerText;
      check(/Schichten/.test(text), q('#orca-status').innerText);
      return text;
    });
  }
  if (group === 'catalog') {
    await test('Katalog Montage', async () => {
      await create([{ op: 'create', type: 'tube', size: [170, 170, 20], params: { wall: 21 }, pos: [0, 0, 10] }]);
      window.catalog = async (i) => {
        a.actions.library();
        click('#library-purchases');
        await pause();
        await wait(() => q('#pc-list button[data-part]'));
        let e = [...document.querySelectorAll('#pc-list button[data-part]')][i];
        e.click();
        await pause();
        return e.innerText;
      };
      let label = await catalog(0);
      click('#pc-mount');
      await sleep(600);
      await wait(() => !q('#purchase')?.inert);
      await pause();
      let ns = a.getModel().nodes;
      check(ns.length > 1, q('#pc-file-state')?.textContent);
      return [label, ns.map((n) => n.name)];
    });
    await test('Variante', async () => {
      if (q('#modal').open) q('#modal').close();
      await pause();
      let ns = a.getModel().nodes;
      if (ns.length === 1) {
        await catalog(0);
        click('#pc-insert');
        await sleep(500);
        await wait(() => !q('#purchase')?.inert);
        await pause();
        ns = a.getModel().nodes;
      }
      pick(ns[1].id);
      await pause();
      let label = await catalog(1);
      click('#pc-replace');
      await sleep(600);
      await wait(() => !q('#purchase')?.inert);
      await pause();
      let result = a.getModel().nodes.map((n) => n.name);
      check(!q('#modal').open && result.some((x) => x.includes('FHA-25C-100')), q('#pc-file-state')?.textContent);
      return [label, result];
    });
  }
  if (group === 'large') {
    // Generated at test time so no private STL or binary fixture is required.
    const { denseBoxMesh } = await import('./mesh-reduce-fixtures.mjs');
    const mesh = await denseBoxMesh(75);
    const bytes = Buffer.alloc(84 + (50 * mesh.triangles.length) / 3);
    bytes.writeUInt32LE(mesh.triangles.length / 3, 80);
    mesh.triangles.forEach((v, i) => {
      for (let j = 0; j < 3; j++)
        bytes.writeFloatLE(mesh.verts[3 * v + j], 96 + 50 * Math.floor(i / 3) + 12 * (i % 3) + 4 * j);
    });
    await test(
      'Large STL: 50 percent reduction, retained source, export and Undo',
      async (bytes) => {
        await reset();
        await a.importFile(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], 'Grid.stl'), {
          asMesh: true,
        });
        await pause();
        const n = a.getModel().nodes[0];
        pick(n.id);
        await pause();
        const before = a.serialize(),
          count = n.mesh.triangles.length / 3;
        check(count === 67500, count);
        await a.actions['mesh-large-reduce']();
        await pause();
        set('#mesh-reduce-target', count / 2);
        check(await a.meshReduceUI.preview(), q('#mesh-reduce-status').textContent);
        check(
          a.serialize() === before && a.meshReduceUI.state().report.targetReached,
          'target missed or source changed',
        );
        check(await a.meshReduceUI.apply(), 'apply');
        await pause();
        const m = a.getModel().nodes[0];
        check(
          m.mesh.triangles.length / 3 === count / 2 && m.meshSource.sources[0].mesh.triangles.length / 3 === count,
          'triangle count',
        );
        const ex = await a.controller.exportModel({ format: 'stl', ids: [m.id] });
        check(ex.data.byteLength && !ex.warnings?.length, JSON.stringify(ex.warnings));
        await a.actions.undo();
        await pause();
        check(before === a.serialize(), 'undo');
      },
      bytes.toString('base64'),
    );
  }
  if (group === 'repair') {
    await test('STL with open top: context action, export, Undo and Redo', async () => {
      await reset();
      const pts = [
        [-10, -10, 0],
        [10, -10, 0],
        [10, 10, 0],
        [-10, 10, 0],
        [-10, -10, 10],
        [10, -10, 10],
        [10, 10, 10],
        [-10, 10, 10],
      ];
      const faces = [
        [0, 2, 1],
        [0, 3, 2],
        [0, 1, 5],
        [0, 5, 4],
        [1, 2, 6],
        [1, 6, 5],
        [2, 3, 7],
        [2, 7, 6],
        [3, 0, 4],
        [3, 4, 7],
      ];
      const data = new DataView(new ArrayBuffer(84 + 50 * faces.length));
      data.setUint32(80, faces.length, true);
      faces.forEach((f, i) =>
        f.forEach((p, j) => pts[p].forEach((value, k) => data.setFloat32(96 + 50 * i + 12 * j + k * 4, value, true))),
      );
      await a.importFile(new File([data.buffer], 'Offen.stl'), { asMesh: true });
      await pause();
      const n = a.getModel().nodes[0];
      check(n.mesh.triangles.length === 30, 'import filled the opening');
      pick(n.id);
      a.view.fit();
      await pause();
      window.repairMenu = async () => {
        const row = q('#object-list [data-root-id="' + n.id + '"]');
        check(row, 'missing object row');
        row.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 100 }),
        );
        await wait(() => q('[data-context-action="mesh-quick-repair"]'), 3000);
        let button = q('[data-context-action="mesh-quick-repair"]');
        check(button.innerText === 'Reparieren' && !button.disabled, 'no Repair action');
        return button;
      };
      const before = a.serialize(),
        depth = a.undoDepth();
      a.view.setView('top');
      a.view.fit();
      await pause();
      const p = a.projectPoint([0, 0, 0]);
      a.view.canvas.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }),
      );
      await wait(() => q('[data-context-action="mesh-quick-repair"]'), 3000);
      click('[data-context-action="mesh-quick-repair"]');
      await pause();
      await wait(() => a.undoDepth() === depth + 1, 8000);
      await pause();
      const repaired = a.getModel().nodes[0];
      check(
        !q('#modal').open &&
          repaired.mesh.triangles.length === 36 &&
          repaired.meshSource.sources[0].mesh.triangles.length === 30,
        'repair/source',
      );
      const ex = await a.controller.exportModel({ format: 'stl', ids: [n.id] });
      check(!ex.warnings?.length, 'STL warnings');
      const after = a.serialize();
      (await repairMenu()).click();
      await pause();
      check(a.serialize() === after && a.undoDepth() === depth + 1, 'healthy model changed');
      await a.actions.undo();
      await pause();
      check(a.serialize() === before, 'undo changed original');
      await a.actions.redo();
      await pause();
      check(a.serialize() === after, 'redo');
    });
    await test('CAD context does not show mesh repair', async () => {
      const [id] = await boxes();
      const row = q('#object-list [data-root-id="' + id + '"]');
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 100 }));
      await wait(() => q('#cad-context-menu'));
      check(!q('[data-context-action="mesh-quick-repair"]'), 'repair on CAD');
    });
  }
  if (!checks.length) throw Error('Unknown group ' + group);
  return checks;
};
