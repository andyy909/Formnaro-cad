const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path');
const runtime=require('../backend/freecad-runtime.cjs');

test('A fresh managed runtime reached through a directory junction runs an isolated native measurement',async t=>{
 assert.equal(process.platform,'win32');
 const source=runtime.resolveRuntime();assert(source.available&&source.bundled,'Prepared managed runtime required for this Windows integration test');
 const parent=path.resolve('work/freecad-junction-regression');await fs.mkdir(parent,{recursive:true});const temporary=await fs.mkdtemp(path.join(parent,'case-'));
 assert.equal(path.dirname(temporary),parent);
 t.after(async()=>{const actual=await fs.realpath(temporary);assert.equal(path.dirname(actual),await fs.realpath(parent));assert(path.basename(actual).startsWith('case-'));await fs.rm(temporary,{recursive:true,force:true});});
 // Run this file first on a freshly provisioned runtime in the Windows job.
 // A second multi-gigabyte copy is unnecessary. Check the physical grant
 // explicitly, including on subsequent runs with an already initialized ACL.
 const physical=await fs.realpath(process.env.FORMNARO_FRESH_FREECAD || source.root);
 const moduleRoot=path.join(temporary,'linked-application');
 const hasGrant=()=>require('node:child_process').execFileSync('powershell.exe',[
  '-NoProfile','-NonInteractive','-Command',
  "$ErrorActionPreference='Stop'; $rules=[IO.Directory]::GetAccessControl($env:QA_CAD_ROOT).GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); "+
  "[bool]($rules | Where-Object { $_.IdentityReference.Value -eq 'S-1-15-2-1' -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band 131241) -eq 131241 -and ($_.InheritanceFlags -band 3) -eq 3 })"
 ],{windowsHide:true,encoding:'utf8',env:{...process.env,QA_CAD_ROOT:physical}}).trim();
 const before=hasGrant();
 if(process.env.FORMNARO_FRESH_FREECAD)assert.equal(before,'False','Expected a freshly prepared CAD runtime');
 t.diagnostic('Existing physical AppContainer read/execute grant: '+before);
 await fs.cp(path.resolve('backend'),path.join(moduleRoot,'backend'),{recursive:true});await fs.mkdir(path.join(moduleRoot,'freecad-runtime'),{recursive:true});await fs.symlink(physical,path.join(moduleRoot,'freecad-runtime/runtime'),'junction');
 const freecad=require(path.join(moduleRoot,'backend/freecad.cjs'));
 const result=await freecad.run({inspectOnly:true,script:{version:1,code:"measurements={'radius':Part.makeCircle(3.125).Curve.Radius}"}});
 assert.equal(result.measurements.radius,3.125);
 assert.equal(hasGrant(),'True','Physical runtime must be readable by the CAD container');
 assert.equal(sync.realpathSync(freecad.status().executable),path.join(physical,'bin/FreeCADCmd.exe'));
});
