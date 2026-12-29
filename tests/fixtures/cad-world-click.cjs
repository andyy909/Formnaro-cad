const assert = require('node:assert/strict');

module.exports = function createWorldClick(win) {
  // Keep the picker clear of the test geometry on short CI desktops.
  const [width, height] = win.getContentSize();
  const zoom = Math.min(1, width / 1500, height / 950);
  win.webContents.setZoomFactor(zoom);

  return async function clickWorld(point) {
    const hit = await win.webContents.executeJavaScript(`(async () => {
      const view = window.__cadTest.view;
      view.setView('top');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { x, y } = view.projectPoint(${JSON.stringify(point)});
      const element = document.elementFromPoint(Math.round(x), Math.round(y));
      return { x, y, onCanvas: element === view.canvas, element: element?.outerHTML.slice(0, 250) };
    })()`);
    assert(hit.onCanvas, JSON.stringify({ point, ...hit }));
    // DOM coordinates are CSS pixels. Electron accepts device-independent pixels.
    const x = Math.round(hit.x * zoom);
    const y = Math.round(hit.y * zoom);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  };
};
