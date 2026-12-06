const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  assert = require('node:assert/strict');
const { unzipSync, strFromU8 } = require('fflate');
const output = path.resolve(__dirname, '../work/cad-v011/fusion-export'),
  evidence = path.resolve(__dirname, '../work/rueckgabe');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(evidence, { recursive: true });
const profile = fs.mkdtempSync(path.join(output, 'isolated-profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
app.whenReady().then(async () => {
  const errors = [],
    external = [],
    downloads = [],
    started = Date.now();
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (/^https?:/i.test(details.url)) {
      external.push(details.url);
      callback({ cancel: true });
    } else callback({});
  });
  session.defaultSession.on('will-download', (event, item) => {
    const name = item.getFilename(),
      file = path.join(output, name);
    item.setSavePath(file);
    downloads.push({
      name,
      file,
      promise: new Promise((resolve) => item.once('done', (event, state) => resolve(state))),
    });
  });
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 1000,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message);
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  let result;
  try {
    await win.loadFile(path.resolve(__dirname, '../work/cad-v011/native-app/index.html'), { query: { test: '1' } });
    await run(
      `new Promise((resolve,reject)=>{const start=performance.now(),timer=setInterval(()=>{if(window.__cadError){clearInterval(timer);reject(Error(window.__cadError));}else if(window.__cadTest){clearInterval(timer);resolve(true);}else if(performance.now()-start>60000){clearInterval(timer);reject(Error('Native app start timed out'));}},20);})`,
    );
    result = await run(String.raw`(async()=>{
   const a=window.__cadTest,check=(value,message)=>{if(!value)throw Error(message);},wait=async(predicate,message,timeout=90000)=>{const start=performance.now();while(!predicate()){if(performance.now()-start>timeout)throw Error(message);await new Promise(resolve=>setTimeout(resolve,20));}await a.settled();},click=selector=>{const control=document.querySelector(selector);check(control&&!control.disabled,'Missing/enabled actual control '+selector);control.click();},set=(selector,value,event='change')=>{const control=document.querySelector(selector);check(control,'Missing actual field '+selector);control.value=String(value);control.dispatchEvent(new Event(event,{bubbles:true}));},option=value=>document.querySelector('#export-format option[value="'+value+'"]');
   let ticks=0;const timer=setInterval(()=>ticks++,10);await a.loadDemo();
   const revision=a.controller.revision(),before=a.serialize();
   let rejected=false;try{a.workflowSettings.update({export:{format:'exe'}});}catch{rejected=true;}
   check(rejected,'Unknown export format is rejected by the existing preset validation');
   a.workflowSettings.update({export:{format:'fnexchange'}});
   check(a.workflowSettings.get().export.format==='fnexchange','fnexchange is an accepted export preset');
   click('[data-action="export"]');
   check(option('fnexchange'),'fnexchange appears in the CAD model export dialog');
   check(document.querySelector('#export-format').value==='fnexchange','Saved fnexchange preset is preselected');
   document.querySelector('#modal').close();
   a.workflowSettings.update({export:{format:'stl'}});
   a.workbenchUI.setMode('easy');a.workbenchUI.setDomain('mesh');await a.settled();
   click('[data-action="export"]');
   check(!option('fnexchange'),'fnexchange is hidden in the mesh workspace');
   check(!option('step'),'STEP stays hidden in the mesh workspace');
   document.querySelector('#modal').close();
   a.workbenchUI.setDomain('cad');await a.settled();
   click('[data-action="export"]');
   check(option('fnexchange'),'fnexchange appears in the CAD workspace');
   document.querySelector('#modal').close();
   a.workbenchUI.setMode('normal');await a.settled();
   click('[data-action="export"]');set('#export-format','fnexchange');check(option('fnexchange').selected,'fnexchange selected in the dialog');click('#export-confirm');
   await wait(()=>!document.querySelector('#modal').open,'fnexchange dialog export did not finish');
   check(a.controller.revision()===revision,'Exchange dialog export preserves the model revision');
   const direct=await a.exportModel('fnexchange');
   check(direct.extension==='fnexchange'&&direct.mime==='application/zip','Exchange export reports extension fnexchange and mime application/zip');
   check(direct.data instanceof Uint8Array&&direct.data.length>0,'Exchange export returns archive bytes');
   click('[data-action="export"]');set('#export-format','fnexchange');click('#export-confirm');document.querySelector('#modal').close();
   await new Promise(resolve=>setTimeout(resolve,1500));await a.settled();
   check(a.controller.revision()===revision,'Cancelled exchange export preserves the model revision');
   check(a.serialize()===before,'Exports and cancellation preserve the confirmed model');
   click('[data-action="export"]');set('#export-format','step');click('#export-confirm');
   await wait(()=>!document.querySelector('#modal').open,'STEP dialog export did not finish');
   check(a.serialize()===before,'STEP export preserves the confirmed model');
   // --- v2 motion: base, driven spindle, driven slider and a different lead.
   // The confirmed fixed base stays a separate, unconnected part, so a partial
   // selection can contain both screw joints while dropping only the base.
   const created=await a.execute({kind:'batch',commands:[
     {op:'create',type:'box',name:'Grundgestell',size:[40,30,6],pos:[0,0,3],as:'frame'},
     {op:'create',type:'box',name:'Spindel',size:[8,8,24],pos:[0,0,20],as:'spindle'},
     {op:'create',type:'box',name:'Knebel',size:[6,4,4],pos:[0,0,32],as:'knob'},
     {op:'create',type:'box',name:'Schlitten',size:[12,10,8],pos:[20,0,12],as:'slider'},
     {op:'create',type:'box',name:'Mutter',size:[6,6,6],pos:[20,0,18],as:'nut'},
   ]}),ids=created.aliases;
   const addJoint=async request=>{const proposal=await a.controller.previewJoints(request);a.controller.apply({previewId:proposal.previewId,revision:proposal.revision});await a.settled();};
   await addJoint({action:'create',joint:{id:'vise-rotation',name:'Drehgelenk',kind:'revolute',parentId:ids.spindle,childId:ids.knob,origin:[0,0,32],axis:[0,0,1],limits:{min:-360,max:360}}});
   await addJoint({action:'create',joint:{id:'vise-slide',name:'Schiebegelenk',kind:'prismatic',parentId:ids.slider,childId:ids.nut,origin:[20,0,18],axis:[0,0,1],limits:{min:-3,max:21}}});
   await addJoint({action:'drive-create',drive:{id:'vise-drive',name:'Spindelantrieb',kind:'screw',rotary:'vise-rotation',linear:'vise-slide',lead:4,direction:1}});
   await a.mutate(draft=>{draft.joints.bases=[ids.frame,ids.spindle,ids.slider];});
   await a.settled();
   const motionBefore=a.serialize(),motionRevision=a.controller.revision(),frameOccurrence=ids.frame+'-occ';
   check(a.snapshot().joints.bases[0]===ids.frame,'confirmed fixed base is the separate frame');
   const openExchange=async scope=>{a.workbenchUI.setMode('normal');await a.settled();click('[data-action="export"]');set('#export-format','fnexchange');set('#export-scope',scope);click('#export-confirm');};
   // Case 1: both joints contained, fixed base excluded.
   a.select([{rootId:ids.spindle,path:[]},{rootId:ids.knob,path:[]},{rootId:ids.slider,path:[]},{rootId:ids.nut,path:[]}]);await a.settled();
   await openExchange('selection');
   await wait(()=>{const status=document.querySelector('#export-status');return status&&status.textContent.includes('Ausgelassene Verbindungen');},'partial export did not report omitted connections');
   const baseMessage=document.querySelector('#export-status').textContent;
   check(document.querySelector('#modal').open,'partial export keeps the dialog open after a successful download');
   check(baseMessage.includes('vise-drive')&&baseMessage.includes('feste Basis')&&baseMessage.includes(frameOccurrence),'base message names drive, reason and missing base');
   document.querySelector('#modal').close();
   // Case 2: the base is contained, the prismatic joint is missing.
   a.select([{rootId:ids.frame,path:[]},{rootId:ids.spindle,path:[]},{rootId:ids.knob,path:[]}]);await a.settled();
   await openExchange('selection');
   await wait(()=>{const status=document.querySelector('#export-status');return status&&status.textContent.includes('benötigtes Gelenk');},'reverse partial export did not report the excluded joint');
   const jointMessage=document.querySelector('#export-status').textContent;
   check(document.querySelector('#modal').open,'reverse partial export keeps the dialog open');
   check(jointMessage.includes('vise-slide')&&jointMessage.includes(ids.slider+'-occ'),'joint message names joint and missing end');
   document.querySelector('#modal').close();
   // Full export without warnings closes like before.
   a.select([]);await a.settled();
   await openExchange('all');
   await wait(()=>!document.querySelector('#modal').open,'full motion export did not finish');
   check(document.querySelector('#export-status').textContent==='','full motion export leaves no visible warning');
   const directPartial=await a.exportModel('fnexchange',{ids:[ids.spindle,ids.knob,ids.slider,ids.nut]});
   check(Array.isArray(directPartial.skippedConnections)&&directPartial.skippedConnections.length===1,'direct partial export reports skippedConnections');
   check(directPartial.skippedConnections[0].id==='vise-drive'&&directPartial.skippedConnections[0].reason==='fixed_base_excluded'&&directPartial.skippedConnections[0].missingOccurrenceId===frameOccurrence,'direct partial export names the missing fixed base');
   check(a.controller.revision()===motionRevision&&a.serialize()===motionBefore,'motion exports preserve the confirmed model');
   clearInterval(timer);
   return {ready:true,ticks,directBytes:direct.data.length,extension:direct.extension,mime:direct.mime,revision,version:a.getModel().version,motionRevision,frameOccurrence,baseMessage,jointMessage,directPartialSkipped:directPartial.skippedConnections};
  })()`);
    const deadline = Date.now() + 120000;
    while (downloads.length < 7 && Date.now() < deadline) await wait(25);
    const states = await Promise.all(downloads.map((download) => download.promise));
    assert.equal(
      downloads.length,
      7,
      'The two v1 exchanges, partial and full motion exchanges, STEP and the direct partial export start; cancellation starts none',
    );
    assert.ok(
      states.every((state) => state === 'completed'),
      'Every export download completes',
    );
    const exchangeFiles = downloads.filter((download) => download.name.endsWith('.fnexchange')),
      stepFiles = downloads.filter((download) => download.name.endsWith('.step'));
    assert.equal(exchangeFiles.length, 6, 'Six fnexchange files with the expected extension were downloaded');
    assert.equal(stepFiles.length, 1, 'The existing STEP export still downloads a .step file');
    const packages = exchangeFiles.map((download) => {
      const entries = unzipSync(new Uint8Array(fs.readFileSync(download.file))),
        geometry = entries['geometry.step'],
        manifestBytes = entries['manifest.json'];
      assert.ok(geometry && manifestBytes, 'Package contains manifest.json and geometry.step');
      assert.deepEqual(
        Object.keys(entries).sort(),
        ['geometry.step', 'manifest.json'],
        'Package has exactly the two archive entries',
      );
      const manifest = JSON.parse(strFromU8(manifestBytes)),
        step = strFromU8(geometry);
      assert.equal(manifest.format, 'formnaro-cad-exchange', 'Readable exchange manifest format');
      assert.equal(
        manifest.step.sha256,
        crypto.createHash('sha256').update(geometry).digest('hex'),
        'Manifest digest matches the readable STEP bytes',
      );
      assert.ok(step.startsWith('ISO-10303-21;'), 'Readable STEP payload');
      assert.ok(manifest.occurrences.length > 0, 'Manifest lists the exported occurrences');
      return {
        name: download.name,
        bytes: fs.statSync(download.file).size,
        version: manifest.version,
        occurrences: manifest.occurrences.length,
        definitions: manifest.definitions.length,
        groups: (manifest.groups ?? []).map((group) => group.id),
        joints: (manifest.joints ?? []).map((joint) => joint.id),
        drives: manifest.screwDrives ?? [],
        fixedBaseId: manifest.fixedBaseId ?? null,
      };
    });
    assert.equal(packages[0].version, 1, 'The unchanged geometry export stays v1');
    assert.equal(packages[1].version, 1, 'The direct geometry export stays v1');
    const expectations = [
      { index: 2, joints: ['vise-rotation', 'vise-slide'], fixedBaseId: null, drive: false },
      { index: 3, joints: ['vise-rotation'], fixedBaseId: result.frameOccurrence, drive: false },
      { index: 4, joints: ['vise-rotation', 'vise-slide'], fixedBaseId: result.frameOccurrence, drive: true },
      { index: 5, joints: ['vise-rotation', 'vise-slide'], fixedBaseId: null, drive: false },
    ];
    for (const expected of expectations) {
      const current = packages[expected.index];
      assert.equal(current.version, 2, 'Motion package ' + expected.index + ' is v2');
      assert.deepEqual(
        current.joints,
        expected.joints,
        'Motion package ' + expected.index + ' keeps exactly the contained joints',
      );
      assert.deepEqual(current.groups, [], 'Motion package ' + expected.index + ' has no registered group');
      assert.equal(
        current.fixedBaseId,
        expected.fixedBaseId,
        'Motion package ' + expected.index + ' fixed base reference',
      );
      if (!expected.drive) assert.deepEqual(current.drives, [], 'Partial package omits the drive');
    }
    assert.deepEqual(packages[4].drives, [
      {
        id: 'vise-drive',
        rotaryJointId: 'vise-rotation',
        linearJointId: 'vise-slide',
        leadMmPerTurn: 4,
        direction: 1,
      },
    ]);
    assert.deepEqual(packages[2].joints, packages[5].joints);
    assert.equal(result.baseMessage.includes('vise-drive'), true);
    assert.equal(result.jointMessage.includes('vise-slide'), true);
    assert.deepEqual(result.directPartialSkipped, [
      { id: 'vise-drive', reason: 'fixed_base_excluded', missingOccurrenceId: result.frameOccurrence },
    ]);
    const stepText = fs.readFileSync(stepFiles[0].file, 'utf8');
    assert.ok(
      stepText.startsWith('ISO-10303-21;') && stepText.includes('MANIFOLD_SOLID_BREP'),
      'Existing STEP export contains native solids',
    );
    if (errors.length || external.length)
      throw Error('Unexpected errors/network ' + JSON.stringify({ errors, external }));
    const summary = {
      ...result,
      downloads: downloads.map((download) => download.name),
      packages,
      stepBytes: stepFiles[0].file ? fs.statSync(stepFiles[0].file).size : 0,
      errors,
      external,
      elapsedMs: Date.now() - started,
    };
    fs.writeFileSync(path.join(evidence, 'fusion-export-desktop.json'), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(output, 'fusion-export.png'), (await win.webContents.capturePage()).toPNG());
    process.stdout.write(JSON.stringify(summary) + '\n');
    app.exit(0);
  } catch (error) {
    const summary = {
      ready: false,
      error: error.message,
      ...(result ?? {}),
      downloads: downloads.map((download) => download.name),
      errors,
      external,
      elapsedMs: Date.now() - started,
    };
    fs.writeFileSync(path.join(evidence, 'fusion-export-desktop.json'), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(summary, null, 2));
    try {
      fs.writeFileSync(path.join(output, 'failed.png'), (await win.webContents.capturePage()).toPNG());
    } catch {}
    process.stderr.write(error.stack + '\n');
    app.exit(1);
  }
});
