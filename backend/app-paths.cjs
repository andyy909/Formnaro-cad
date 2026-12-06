const path=require('node:path');
// Windows and Linux keep authored data next to the program. A macOS .app bundle
// is a signed container and an unsigned download may start translocated from a
// read-only path, so a packaged macOS app stores the same folders inside the
// per-user profile. Set userData before the first call; electron.cjs already
// points it at the compatible offlinecad profile.
function portableRoot(app,{root,platform=process.platform}={}){
 if(root)return root;
 if(!app.isPackaged)return path.resolve(__dirname,'..');
 if(platform==='darwin')return app.getPath('userData');
 return path.dirname(app.getPath('exe'));
}
module.exports={portableRoot};
