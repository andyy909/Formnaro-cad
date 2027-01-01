const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');

const profile = process.env.FORMNARO_LOCALIZATION_PROFILE;
assert.ok(profile && path.isAbsolute(profile), 'Use npm run test:cad-localization to start with an isolated profile.');
app.setPath('userData', profile);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  try {
    await win.loadFile(path.join(__dirname, '../work/cad-v011/native-app/index.html'), { query: { test: '1' } });
    const js = code => win.webContents.executeJavaScript(code);
    const waitFor = condition => js(`(async()=> {
      for (let tries = 0; tries < 150; tries++) {
        if (window.__cadError) throw Error(window.__cadError);
        if (${condition}) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error('UI did not update: ' + ${JSON.stringify(condition)});
    })()`);
    const label = selector => js(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`);
    const chooseLanguage = lang => js(`(() => {
      const select = document.querySelector('#settings-language');
      select.value = ${JSON.stringify(lang)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor('window.__cadReady');
    await js("document.querySelector('#settings-open').click()");
    await chooseLanguage('en');
    await waitFor("document.documentElement.lang === 'en'");
    const { examples } = require('../packaging/examples/manifest.json');
    const size = id => ' · ' + Math.round(examples.find(e => e.id === id).bytes / 1e6) + ' MB';
    const controls = [
      ['[data-settings-tab="files"]', 'Files', 'Dateien'],
      ['[data-teach]', 'Robot control', 'Robotersteuerung'],
      ['[data-motion-start]', '＋ Motion sequence', '＋ Bewegungsfolge'],
      ['[data-motion-inspect]', 'Check mechanism', 'Mechanik prüfen'],
      ['#settings-tab-context', 'Right click', 'Rechtsklick'],
      ['#settings-theme option[value="system"]', 'Follow Windows (startup default)', 'Wie Windows (Startstandard)'],
      ['#settings-meshDisplayStyle option[value="blue"]', 'Technical · Blue', 'Technisch · Blau'],
      ['[data-action="sketch-on-part"]', 'Sketch on part face …', 'Skizze auf Teilfläche …'],
      ['[data-action="linked-contours"]', 'Linked contours …', 'Konturverknüpfungen …'],
      ['#ai-chat-pick-feature', 'Attach model feature', 'Stelle anhängen'],
      ['[data-example="atlas"] strong', 'ATLAS-5 milling machine', 'ATLAS-5-Fräse'],
      ['[data-example="atlas"] span', 'Motor spindle and feed bearings' + size('atlas'), 'Motorspindel und Vorschublager' + size('atlas')],
      ['[data-example="robot"] strong', 'ATLAS R6 Slim 950', 'ATLAS R6 Slim 950'],
      ['[data-example="lathe"] strong', 'ATLAS T6 · CNC lathe', 'ATLAS T6 · Drehbank'],
      ['[data-example="lathe"] span', 'Linear guides and turret' + size('lathe'), 'Linearführungen und Revolver' + size('lathe')],
      ['[data-example="robot"] span', 'Hand-E K31 and OpenMV N6' + size('robot'), 'Hand-E K31 und OpenMV N6' + size('robot')],
      ['[data-example="vise"] strong', 'Precision vise', 'Präzisionsschraubstock'],
      ['[data-example="vise"] span', 'Tr12×3 lead screw' + size('vise'), 'Trapezspindel Tr12×3' + size('vise')],
    ];
    for (const [selector, en] of controls) assert.equal(await label(selector), en, selector);
    assert.equal(await js("document.querySelector('[data-motion-load]').title"), 'Load motion sequence (JSON)');
    await js("document.querySelector('#settings-done').click(); document.querySelector('[data-action=export]').click()");
    await waitFor("document.querySelector('#export-confirm')?.textContent === 'Export'");
    assert.equal(await label('#export-format option[value="stl"]'), 'STL · 3D printing');
    assert.equal(await label('#export-format option[value="step"]'), 'STEP · CAD solids');
    assert.match(await label('#modal-body > p'), /^Exports include permanently visible parts\..*STEP geometry and a manifest for Fusion\./);
    assert.equal(await label('#export-format option[value="fnexchange"]'), 'fnexchange · Formnaro exchange package');
    await js("document.querySelector('#modal-close').click(); document.querySelector('#settings-open').click()");
    await chooseLanguage('de');
    await waitFor("document.documentElement.lang === 'de'");
    for (const [selector, , de] of controls) assert.equal(await label(selector), de, selector);
    assert.equal(await js("document.querySelector('[data-motion-load]').title"), 'Bewegungsfolge laden (JSON)');
    await js("document.querySelector('#settings-done').click()");
    const checks = await js(`(async () => {
      const a = window.__cadTest;
      const view = a.view;
      const initial = view.viewState();
      view.restoreView({ ...initial, position: [2400, -3100, 2600], target: [400, 500, 300] });
      const moved = view.viewState();
      const pending = a.actions.new();
      document.querySelector('#project-change-cancel').click();
      await pending;
      const cancelled = view.viewState();
      await a.resetProject();
      await a.settled();
      return { initial, moved, cancelled, fresh: view.viewState() };
    })()`);
    for (const [actual, expected] of [[checks.cancelled, checks.moved], [checks.fresh, checks.initial]]) {
      for (const key of ['position', 'target', 'up'])
        assert.ok(actual[key].every((v, i) => Math.abs(v - expected[key][i]) < 1e-8), key);
      assert.equal(actual.projection, expected.projection);
      assert.equal(actual.zoom, expected.zoom);
    }
    console.log('PASS: Windows localization follows the live language switch and export dialog.');
  } finally {
    win.destroy();
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
