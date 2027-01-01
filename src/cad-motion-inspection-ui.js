import { inspectMotion, inspectionPose } from './cad-motion-inspection.js';
import { poseValues } from './cad-route-motion.js';
import { createMotionMarks } from './cad-motion-marks.js';

export function openMotionInspection({ view, controller, sequence, host }) {
  const revision = controller.revision(),
    project = controller.readSnapshot();
  const dialog = document.createElement('dialog');
  dialog.id = 'motion-inspection';
  dialog.innerHTML = `<header><strong>Mechanik prüfen</strong><button type="button" data-end>Abbrechen</button></header>
  <div data-info></div>
  <progress></progress><output aria-live="polite"></output>
  <section hidden><select aria-label="Befunde filtern"><option value="all">Alle Befunde</option><option value="cable">Leitungen und Gelenke</option><option value="new">Neue Hüllboxpaare</option><option value="base">Auch in Grundstellung</option><option value="apart">Getrennte Netzoberflächen</option></select>
  <div data-list></div><button data-more hidden>Weitere anzeigen</button>
  <p data-detail></p><button data-native hidden>Volumenschnitt dieser Stellung prüfen</button>
  <button data-hide hidden>Diesen Befund ausblenden</button><button data-restore hidden>Ausblendungen zurücksetzen</button>
  <small data-hidden-count></small></section>
  <small>Stichproben · Kabel am Dreiecksnetz, bewegliche Körperpaare über Hüllboxen und Netzbereiche. Einschluss nur per Volumenprüfung erkennbar. Gelb bedeutet möglichen Kontakt. Eine erfolgreiche Volumenprüfung schließt Berührung nicht aus. Keine Prüfung zwischen den Bildern oder innerhalb starrer Baugruppen.</small>`;
  host.append(dialog);
  const el = (q) => dialog.querySelector(q);
  const bar = el('progress'),
    summary = el('output'),
    end = el('[data-end]'),
    detail = el('[data-detail]'),
    native = el('[data-native]');
  const marks = createMotionMarks(view),
    camera = view.viewState(),
    job = new AbortController();
  const { signal } = job;
  const hiddenMeshes = [];
  const dismissed = new Set();
  const hitKey = h => JSON.stringify([h.leftId, h.rightId, h.frame, h.level]);
  let populate = () => {};
  function restoreParts() {
    for (const mesh of hiddenMeshes) mesh.visible = true;
    hiddenMeshes.length = 0;
  }
  let active,
    preview = false,
    busy = false;
  const current = () => {
    signal.throwIfAborted();
    if (controller.revision() !== revision)
      throw Object.assign(Error('Modell geändert. Prüfung erneut starten.'), { code: 'STALE_REVISION' });
  };
  function close() {
    if (signal.aborted) return;
    job.abort();
    restoreParts();
    marks.dispose();
    if (preview) {
      view.clearJointPreview({ restore: true });
      if (controller.revision() === revision) view.restoreView(camera);
    }
    dialog.close();
    dialog.remove();
  }
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  dialog.onclose = close;
  dialog.onkeydown = (e) => e.stopPropagation();
  end.onclick = close;
  el('[data-info]').textContent = sequence
    ? sequence.name + ' · ' + sequence.frames.length + ' Bilder plus Grundstellung'
    : 'Nur Grundstellung · keine Bewegungsfolge geladen';
  dialog.showModal();
  function show(hit) {
    if (busy) return;
    try {
      current();
      active = hit;
      restoreParts();
      marks.clear();
      const tracked = hit.frame > 0 && sequence?.tracks?.some(t => t.rootId === hit.leftId || t.rootId === hit.rightId);
      native.hidden = !hit.body || tracked;
      el('[data-hide]').hidden = !hit.body;
      detail.textContent = hit.text + (tracked ? ' · Die native Einzelmessung unterstützt nur Gelenkstellungen.' : '');
      if (hit.invalid) {
        if (preview) {
          view.clearJointPreview({ restore: true });
          view.restoreView(camera);
          preview = false;
        }
        return;
      }
      const { placements } = inspectionPose(project, sequence, hit.frame);
      preview = true;
      view.setJointPreview(placements);
      marks.show({ ...hit, points: { from: hit.point, to: hit.point } });
      for (const mesh of view.groups.bodies.children) {
        if (mesh.visible && ![hit.leftId, hit.rightId].includes(mesh.userData.rootId)) {
          hiddenMeshes.push(mesh);
          mesh.visible = false;
        }
      }
      const width = hit.body ? Math.max(50, hit.depth) : 60;
      const [x, y, z] = hit.point;
      view.restoreView({ ...camera, target: hit.point, position: [x + 1800, y - 3300, z + 1700], up: [0, 0, 1] });
      view.focusWorldPoints([hit.point.map((x) => x - width), hit.point.map((x) => x + width)]);
      detail.textContent += ' · Teile isoliert';
      if (hit.measurement) detail.textContent += ' · ' + hit.measurement;
    } catch (error) {
      detail.textContent = error.message;
    }
  }
  native.onclick = async () => {
    if (!active?.body || busy) return;
    const { leftId, rightId, frame } = active;
    try {
      current();
      busy = true;
      native.disabled = true;
      detail.textContent = 'CAD-Körper werden gemessen …';
      const report = await controller.analyze(
        [
          {
            engine: 'app',
            kind: 'measure_clearance',
            id: 'motion-pair',
            options: { leftId, rightId, values: poseValues(sequence, frame - 1) },
          },
        ],
        { signal, reportBudget: 30000 },
      );
      current();
      const r = report.results[0].value;
      const clear = r.passed === true && r.intersects === false && r.volume === 0;
      const confirmed = r.intersects === true && r.volume > 0;
      if (r.method === 'native-brep' && (clear || confirmed)) {
        resetPreview();
        if (confirmed) el('select').value = 'all';
        await refresh();
        return;
      }
      active.measurement = 'Volumenschnitt ungeklärt.';
      detail.textContent = active.text + ' · ' + active.measurement;
    } catch (error) {
      detail.textContent = error.message;
    } finally {
      busy = false;
      native.disabled = false;
    }
  };
  el('[data-hide]').onclick = () => {
    if (!active?.body || busy) return;
    dismissed.add(hitKey(active));
    resetPreview();
    populate();
  };
  function resetPreview() {
    active = null;
    restoreParts();
    marks.clear();
    if (preview) {
      view.clearJointPreview({ restore: true });
      view.restoreView(camera);
      preview = false;
    }
    detail.textContent = '';
    native.hidden = true;
    el('[data-hide]').hidden = true;
  }
  el('[data-restore]').onclick = () => {
    dismissed.clear();
    populate();
  };
  function render(r) {
    const warnings = r.findings.length;
    const confirmed = r.pairs.filter(h => h.level === 'bad').length;
    const pending = r.pairs.length - confirmed;
    const visible = new Set([...r.pairs, ...r.separated].map(hitKey));
    for (const key of dismissed) if (!visible.has(key)) dismissed.delete(key);
    summary.textContent =
      (r.complete ? 'Geprüft' : 'Abgebrochen') +
      ' · ' +
      r.frames +
      (r.frames === 1 ? ' Stellung · ' : ' Stellungen · ') +
      (r.leads ? r.tests + ' Kabelprüfungen' : 'Keine mitlaufenden Leitungen definiert') +
      (r.minReserve !== null
        ? ' · min. Reserve ' +
          r.minReserve.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
          ' mm'
        : '') +
      '\n' +
      (r.leads && r.complete && !warnings
        ? 'Kabel ohne Befund'
        : warnings + (warnings === 1 ? ' Befund' : ' Befunde') + (r.leads ? ' bei Leitungen und Gelenken' : ' bei Gelenken')) +
      (r.resolvedPairs ? '\n' + r.resolvedPairs + (r.resolvedPairs === 1 ? ' Körperpaar' : ' Körperpaare') +
        ' ohne Volumenschnitt' + (r.volumeReviewed ? ' · gespeicherte Prüfung stimmt überein' : '') : '') +
      (confirmed ? '\n' + confirmed + ' mit Volumenschnitt' : '') +
      (pending ? '\n' + pending + (pending === 1 ? ' möglicher Kontakt' : ' mögliche Kontakte') + ' (ungeprüft)' : '') +
      (r.separated.length ? ' · ' + r.separated.length + ' mit getrennten Netzoberflächen' : '');
    summary.dataset.clear = String(r.complete && !warnings && !r.pairs.length && !r.separated.length);
    const hits = [...r.findings, ...r.pairs],
      list = el('[data-list]'),
      more = el('[data-more]'),
      filter = el('select');
    let limit = 30;
    populate = function () {
      const items =
        filter.value === 'apart'
          ? r.separated.filter((h) => !dismissed.has(hitKey(h)))
          : hits.filter(
              (h) =>
                !dismissed.has(hitKey(h)) && (filter.value === 'all' ||
                (filter.value === 'cable' ? !h.body : h.body && h.initial === (filter.value === 'base'))),
            );
      el('[data-restore]').hidden = !dismissed.size;
      el('[data-hidden-count]').textContent = dismissed.size
        ? dismissed.size + ' ausgeblendet · Gesamtzahlen unverändert · nur in dieser Prüfung · keine Freigabe'
        : '';
      list.replaceChildren();
      for (const h of items.slice(0, limit)) {
        const button = document.createElement('button');
        h.button = button;
        button.dataset.level = h.level;
        button.textContent = (h.frame ? 'Bild ' + h.frame : 'Grundstellung') + ' · ' + h.text;
        button.onclick = () => {
          show(h);
          detail.scrollIntoView({ block: 'nearest' });
        };
        list.append(button);
      }
      more.hidden = limit >= items.length;
      if (!items.length) list.textContent = 'Keine Befunde in dieser Auswahl.';
    };
    filter.onchange = () => {
      limit = 30;
      populate();
    };
    more.onclick = () => {
      limit += 30;
      populate();
    };
    populate();
    el('section').hidden = !hits.length && !r.separated.length;
  }
  async function refresh() {
    bar.hidden = false;
    end.textContent = 'Abbrechen';
    el('section').hidden = true;
    summary.dataset.clear = 'false';
    try {
      const result = await inspectMotion(project, sequence, view.motionSurfaces, {
        signal,
        current,
        progress: (value, total) => {
          bar.max = total;
          bar.value = value;
          summary.textContent = value + ' / ' + total + ' Stellungen';
        },
      });
      current();
      render(result);
    } catch (error) {
      summary.textContent = error.message;
    } finally {
      bar.hidden = true;
      end.textContent = 'Schließen';
    }
  }
  refresh();
}
