const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {portableRoot}=require('../backend/app-paths.cjs');
const packagedApp={isPackaged:true,getPath:key=>key==='exe'?path.join('/Applications','Formnaro.app','Contents','MacOS','Formnaro'):path.join('/Users','tester','Library','Application Support','offlinecad')};
test('Windows and Linux keep portable data next to the packaged executable',()=>{
 assert.equal(portableRoot(packagedApp,{platform:'linux'}),path.dirname(packagedApp.getPath('exe')));
 assert.equal(portableRoot(packagedApp,{platform:'win32'}),path.dirname(packagedApp.getPath('exe')));
});
test('macOS uses the per-user profile because the bundle may run translocated',()=>{
 const root=portableRoot(packagedApp,{platform:'darwin'});
 assert.equal(root,path.join('/Users','tester','Library','Application Support','offlinecad'));
 assert(!root.includes('.app'));
});
test('An explicit root keeps practice and verification profiles independent',()=>{
 assert.equal(portableRoot(packagedApp,{root:'/tmp/practice',platform:'darwin'}),'/tmp/practice');
 assert.equal(portableRoot(packagedApp,{root:'/tmp/practice',platform:'linux'}),'/tmp/practice');
});
test('The development checkout keeps data in the repository',()=>{
 const source={isPackaged:false,getPath:()=>{throw Error('packaged paths only');}};
 assert.equal(portableRoot(source,{platform:'linux'}),path.resolve(__dirname,'..'));
 assert.equal(portableRoot(source,{platform:'darwin'}),path.resolve(__dirname,'..'));
 assert.equal(portableRoot(source,{platform:'win32'}),path.resolve(__dirname,'..'));
});
