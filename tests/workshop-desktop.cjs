// Run one group per fresh Electron profile. No user models or application
// preferences are required. The optional portable run uses the installed ASAR.
const { app, BrowserWindow, session, ipcMain } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { once } = require('node:events');
const base = path.resolve(__dirname, '..'),
  group = process.argv[2];
const pack = process.env.FORMNARO_WORKSHOP_PACKAGE,
  root = pack ? path.resolve(pack) : base;
const out = process.env.FORMNARO_WORKSHOP_OUTPUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-workshop-')),
  profile = path.join(out, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
// No network speech provider or paired tablet in this isolated desktop.
ipcMain.handle('cad-speech:online-status', () => ({ ok: true, value: { configured: false } }));
ipcMain.handle('cad-tablet:faceSketchRecipients', () => ({ ok: true, value: [] }));
const backend = (name) => require(path.join(root, 'backend', name + '.cjs'));
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(async () => {
    const errors = [];
    let win, store, converter;
    const timer = setTimeout(() => {
      console.error(group, 'timeout', out);
      app.exit(1);
    }, 395000);
    try {
      if (pack) {
        Object.defineProperty(app, 'isPackaged', { value: true });
        Object.defineProperty(process, 'resourcesPath', { value: fs.realpathSync(path.dirname(root)) });
      }
      const dialogs = require('../backend/mixed-project-verification.cjs').verificationDialogs(out);
      win = new BrowserWindow({
        show: false,
        width: 1500,
        height: 950,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          offscreen: true,
          backgroundThrottling: false,
          preload: path.join(root, 'preload.cjs'),
          additionalArguments: [
            '--formnaro-portable-data',
            '--formnaro-error-log',
            ...(pack ? ['--formnaro-stl-converter'] : []),
          ],
        },
      });
      session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
        if (/^https?:/.test(d.url)) errors.push(d.url);
        cb({ cancel: /^https?:/.test(d.url) });
      });
      win.webContents.on('console-message', (e) => {
        if (e.level === 'error' && !/WebGL.*CONTEXT_LOST/.test(e.message)) errors.push(e.message);
      });
      win.webContents.on('render-process-gone', (_, v) => errors.push(v.reason));
      const directory = path.join(out, 'Daten');
      backend('program-storage').installProgramStorage(win, { directory, cadOnly: true });
      backend('layouts').installLayouts(win, { directory: path.join(out, 'Layouts') });
      if (group === 'orca')
        backend('orca-slicer').installOrcaSlicer(win, {
          ipcMain,
          dialog: dialogs.exportDialog,
          dataDirectory: directory,
          profileDirectory: profile,
          writeAtomic: backend('program-storage').writeAtomicSync,
        });
      backend('ai-tool-library').installToolLibrary(win, { directory: path.join(out, 'tools'), ipcMain });
      backend('desktop-ai').installDesktopAI(win, { settingsFile: path.join(directory, 'ai-settings.json') });
      store = backend('projects').installProjects(win, {
        directory: path.join(out, 'Projekte'),
        dialog: dialogs.projectDialog,
      });
      backend('files').installFiles(win, { ipcMain, dialog: dialogs.exportDialog });
      backend('error-log').installErrorLog(win, {
        directory: path.join(out, 'errors'),
        version: require('../package.json').version,
      });
      if (pack)
        converter = backend('stl-converter').installStlConverter(win, {
          directory: path.join(path.dirname(root), 'converter'),
          tempRoot: out,
        });
      const run = (code) => win.webContents.executeJavaScript(code);
      await win.loadFile(path.join(root, 'dist/index.html'), { query: { test: '1' } });
      await run(
        'new Promise((r,j)=>{const start=Date.now(),timer=setInterval(()=>{if(window.__cadTest){clearInterval(timer);r();}else if(window.__cadError||Date.now()-start>60000){clearInterval(timer);j(Error(window.__cadError||"Start timeout"));}},30);})',
      );
      await run('window.__cadTest.layoutUI.ready()');
      const checks = group === 'cables'
        ? await require('./fixtures/workshop-cables.cjs').verifyCables(win, { run, files: dialogs.files, out })
        : await require('./fixtures/workshop-cases.cjs').verifyWorkshop(win, { run, group });
      await run('window.__cadTest.controller.dispose();window.__cadTest.view.dispose();');
      const closed = once(win, 'closed');
      win.close();
      await closed;
      if (errors.length) throw Error(errors.join('\n'));
      console.log(group, checks.length, 'checks passed');
    } catch (error) {
      console.error(group, error, errors, out);
      if (win && !win.isDestroyed()) {
        fs.writeFileSync(path.join(out, 'failed.png'), (await win.webContents.capturePage()).toPNG());
        win.destroy();
      }
      throw error;
    } finally {
      clearTimeout(timer);
      await converter?.cancel();
      await store?.close?.();
    }
  })
  .then(
    () => app.exit(0),
    () => app.exit(1),
  );
