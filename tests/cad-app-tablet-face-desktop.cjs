const assert = require('node:assert/strict');
const {mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BrowserWindow, ipcMain, session} = require('electron');

async function main() {
  const profile = await mkdtemp(join(tmpdir(), 'formnaro-tablet-face-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((request, callback) =>
    callback({cancel: /^https?:/.test(request.url)}));
  const win = new BrowserWindow({
    show: false, width: 1500, height: 950,
    webPreferences: {
      preload: resolve(__dirname, '../preload.cjs'), sandbox: true,
      backgroundThrottling: false, contextIsolation: true,
    },
  });
  require('../backend/program-storage.cjs').installProgramStorage(win, {directory:join(profile,'data'), cadOnly:true});
  require('../backend/layouts.cjs').installLayouts(win, {directory:join(profile,'layouts')});
  require('../backend/projects.cjs').installProjects(win, {directory:join(profile,'projects')});
  require('../backend/desktop-ai.cjs').installDesktopAI(win, {settingsFile:join(profile,'ai-settings.json')});
  ipcMain.handle('cad-speech:online-status', () => ({ok:true, value:{hasKey:false}}));
  let receipt, shouldFail = true;
  const batches = [];
  ipcMain.handle('cad-tablet:faceSketchRecipients', () => ({
    ok: true, value: [{recipientId:'test-tablet', name:'Testtablet', receipt}],
  }));
  ipcMain.handle('cad-tablet:queueFaceSketches', (_event, batch) => {
    if (shouldFail) return {ok:false, error:'Test: Übertragung vor Annahme abgelehnt.'};
    batches.push(batch);
    return {ok: true, value: {id:'last'}};
  });
  const run = script => win.webContents.executeJavaScript(script);
  const send = 'document.getElementById("tablet-face-sketch")';
  const cancel = 'document.getElementById("tablet-face-cancel")';
  const wait = async condition => {
    for (let i = 0; i < 300; i++) {
      if (await run(condition)) return;
      await delay(50);
    }
    throw Error('Timed out: ' + condition + '\n' + await run(`${send}?.outerHTML + ' ' + document.getElementById('toast')?.textContent`));
  };
  const selected = count => wait(`!${send}.disabled && ${send}.textContent === ${JSON.stringify(
    count === 1 ? '1 Fläche senden' : 'Flächen senden (' + count + ')',
  )}`);
  const markCount = () => run(`(() => {
    let count = 0;
    window.__cadTest.view.scene.traverse(object => {
      if (object.isMesh && object.material?.color?.getHex() === 0x00bcd4) count++;
    });
    return count;
  })()`);
  async function pick(point) {
    const {x, y} = await run(`window.__cadTest.projectPoint(${JSON.stringify(point)})`);
    const {debugger: input} = win.webContents;
    await input.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved', x, y});
    await input.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed', x, y, button:'left', buttons:1, clickCount:1});
    await input.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased', x, y, button:'left', buttons:0, clickCount:1});
  }
  try {
    win.webContents.debugger.attach('1.3');
    await win.loadFile(resolve(process.argv[2] ?? join(__dirname, '../dist/index.html')), {query:{test:'1'}});
    await wait('!!window.__cadTest');
    await run(`(async () => {
      const cad = window.__cadTest;
      if (!document.getElementById('ai-chat-body').hidden) document.getElementById('ai-chat-toggle').click();
      await cad.resetProject();
      await cad.execute({kind:'batch',commands:[
        {op:'create',type:'box',name:'Links',size:[20,20,10],pos:[-20,0,5]},
        {op:'create',type:'box',name:'Rechts',size:[20,20,10],pos:[20,0,5]},
      ]});
      cad.select([]);
      cad.view.setView('iso');
      cad.view.fit();
      await cad.settled();
      window.savedModel = cad.serialize();
    })()`);
    await wait(`!${send}.disabled && ${send}.textContent === 'Flächen ans Tablet'`);
    await run(`${send}.click()`);
    await wait(`!${cancel}.hidden && ${send}.disabled`);
    await run(`window.__cadTest.view.setView('top'); window.__cadTest.view.fit()`);
    await pick([-20, 0, 10]);
    await selected(1);
    await pick([20, 0, 10]);
    await selected(2);
    assert.equal(await markCount(), 2);
    await pick([-20, 0, 10]);
    await selected(1);
    await pick([-20, 0, 10]);
    await selected(2);
    await run(`window.__cadTest.view.setView('front'); window.__cadTest.view.fit()`);
    await pick([-20, -10, 5]);
    await selected(3);
    assert.equal(await markCount(), 3);
    assert.equal(batches.length, 0);
    await run(`${send}.click()`);
    await wait(`document.getElementById('toast').textContent.includes('vor Annahme abgelehnt')`);
    await selected(3);
    shouldFail = false;
    await run(`${send}.click()`);
    await wait(`${cancel}.hidden && ${send}.disabled`);
    assert.equal(await markCount(), 0);
    assert.equal(batches.length, 1);
    const [{recipientId, faces}] = batches;
    assert.equal(recipientId, 'test-tablet');
    assert.deepEqual(faces.map(({name}) => name.split(' · ')[0]), ['Rechts','Links','Links']);
    assert.notEqual(faces[1].name, faces[2].name);
    assert.equal(faces[1].binding.targetId, faces[2].binding.targetId);
    assert.notEqual(faces[0].binding.targetId, faces[1].binding.targetId);
    assert.ok(faces.every(({sketch}) => sketch.elements.length === 4));
    assert.equal(await run('window.savedModel === window.__cadTest.serialize()'), true);
    receipt = 'first';
    await delay(850);
    assert.equal(await run(`${send}.disabled`), true);
    receipt = 'last';
    await wait(`!${send}.disabled && document.getElementById('toast').textContent.includes('sind auf dem Tablet angekommen')`);
    await run(`${send}.click()`);
    await wait(`!${cancel}.hidden`);
    await run(`${cancel}.click()`);
    await wait(`${cancel}.hidden && !${send}.disabled`);
    assert.equal(batches.length, 1);
    console.log('Tablet face selection: 3 faces, deselection, retry, batch, receipt and cancel passed.');
  } finally {
    win.destroy();
    await rm(profile, {recursive:true, force:true, maxRetries:3, retryDelay:100});
  }
}

main().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
