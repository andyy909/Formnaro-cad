// The CAD worker may only report a fraction at the end of a large batch.
// Leave the bar indeterminate until it actually reports progress.
export function createTaskFeedback(document, viewport, language) {
  const panel = document.createElement('div');
  panel.className = 'cad-task-feedback';
  panel.hidden = true;
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  panel.setAttribute('aria-atomic', 'true');
  panel.innerHTML = '<div><strong></strong><time aria-hidden="true"></time></div><div><span></span></div><div class="cad-operation-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div>';
  const title = panel.querySelector('strong');
  const detail = panel.querySelector('span');
  const bar = panel.querySelector('.cad-operation-track');
  const layers = [];
  const clock = panel.querySelector('time');
  let timer;
  function tick() {
    const seconds = Math.floor((Date.now() - layers[0].started) / 1000);
    clock.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  const labels = {
    open: ['Projekt wird geladen', 'Loading project'],
    undo: ['Rückgängig', 'Undoing change'],
    redo: ['Wiederholen', 'Redoing change'],
    file: ['Datei lesen', 'Reading file'],
    read: ['Projekt prüfen', 'Checking project'],
    geometry: ['Geometrie aufbauen', 'Building geometry'],
    render: ['3D-Ansicht aktualisieren', 'Updating 3D view'],
    history: ['Änderung anwenden', 'Applying change'],
    layout: ['Arbeitsbereich laden', 'Loading workspace'],
  };
  document.body.append(panel);
  const label = (id) => labels[id][language() === 'en' ? 1 : 0];
  function paint() {
    const current = layers.at(-1);
    if (!current) {
      if (panel.hidePopover && panel.matches(':popover-open')) panel.hidePopover();
      clearInterval(timer);
      timer = undefined;
      panel.hidden = true;
      viewport.removeAttribute('aria-busy');
      return;
    }
    if (timer === undefined) {
      tick();
      timer = setInterval(tick, 1000);
    }
    viewport.setAttribute('aria-busy', 'true');
    const { task, phase, fraction } = current;
    title.textContent = label(task);
    const measured = fraction > 0 && fraction < 1;
    detail.textContent = label(phase) + (measured ? ' · ' + Math.floor(fraction * 100) + ' %' : '');
    bar.setAttribute('aria-label', label(phase));
    if (measured) {
      bar.setAttribute('aria-valuenow', String(Math.floor(fraction * 100)));
      bar.style.setProperty('--task-progress', fraction * 100 + '%');
    } else bar.removeAttribute('aria-valuenow');
    panel.hidden = false;
    // A project may also be opened from the modal project chooser.
    if (panel.showPopover && !panel.matches(':popover-open')) {
      panel.popover = 'manual';
      panel.showPopover();
    }
  }
  function begin(task, phase) {
    const item = { task, phase, fraction: null, started: Date.now() };
    layers.push(item);
    paint();
    return {
      stage(next) {
        item.phase = next;
        item.fraction = null;
        if (layers.at(-1) === item) paint();
      },
      finish() {
        const index = layers.indexOf(item);
        if (index < 0) return;
        layers.splice(index, 1);
        paint();
      },
    };
  }
  function progress(value) {
    const item = layers.at(-1);
    if (item?.phase !== 'geometry' || !Number.isFinite(value)) return;
    item.fraction = value;
    paint();
  }
  return { begin, progress };
}
