const {installNavigationGuard}=require('./navigation-guard.cjs');
// One installer belongs to one BrowserWindow. The popup rule, the guarded
// reload wrapper and the close flush keep their flags and the originally
// bound reload for exactly that window's lifetime.
function installAppWindow(win,{entry,query}={}){
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const reloadWindow=win.reload.bind(win);let reloadPending=false;
  win.reload=()=>{
    if(reloadPending||win.isDestroyed())return;
    reloadPending=true;
    void win.webContents.executeJavaScript('window.__formnaroFlushRecovery?.() ?? true').then(saved=>{
      if(saved===true&&!win.isDestroyed())reloadWindow();
    }).catch(error=>console.error('Autosicherung beim Neuladen: '+error.message)).finally(()=>{reloadPending=false;});
  };
  let closeApproved=false,closePending=false;
  win.on('close',event=>{
    if(closeApproved||win.webContents.isLoadingMainFrame())return;
    event.preventDefault();
    if(closePending)return;
    closePending=true;
    win.webContents.executeJavaScript('window.__formnaroFlushRecovery?.() ?? true').then(saved=>{
      if(saved===true&&!win.isDestroyed()){closeApproved=true;win.close();}
    }).catch(error=>console.error('Autosicherung beim Schließen: '+error.message)).finally(()=>{closePending=false;});
  });
  installNavigationGuard(win,{entry,query});
}
// Each window owns one queue for its long-lived services. Register once,
// preserve installation order and let later services finish even on failure.
const cleanupByWindow = new WeakMap();
function onWindowClosed(win, cleanup) {
  let queue = cleanupByWindow.get(win);
  if (!queue) {
    queue = [];
    cleanupByWindow.set(win, queue);
    win.once('closed', () => {
      cleanupByWindow.delete(win);
      const report = error => console.error('Fehler beim Schließen des Fensters:', error);
      for (const dispose of queue) {
        try {
          Promise.resolve(dispose()).catch(report);
        } catch (error) {
          report(error);
        }
      }
    });
  }
  queue.push(cleanup);
}
module.exports={installAppWindow,onWindowClosed};
