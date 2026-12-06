// macOS expects an application menu for the standard shortcuts (Cmd+C/V/A/Z,
// Cmd+Q, Cmd+W, window handling). Windows and Linux keep the existing windowless
// menu; Electron's roles provide the localized macOS menu titles.
function installApplicationMenu(Menu){
 const menu=Menu??require('electron').Menu;
 menu.setApplicationMenu(menu.buildFromTemplate([
  {role:'appMenu'},
  {role:'editMenu'},
  {role:'windowMenu'},
 ]));
}
module.exports={installApplicationMenu};
