import { libraryLabels } from '../backend/purchase-library.mjs';
import { catalogInfo, catalogPage, categories } from './cad-purchase-catalog.js';
import {
  acquireStep,
  catalogFavorites,
  catalogFavorite,
  assignStep,
  availability,
  forgetStep,
  localSummary,
  stepOperation,
} from './cad-purchase-storage.js';
import './cad-purchase.css';
const icons = import.meta.glob('./purchase-icons/*.webp', { eager: true, query: '?url', import: 'default' });
function icon(item) {
  if (item.checksum) {
    const scan = item.inspection;
    const glyphs = {
      electronics: 'M11 11h30v30H11z M17 17h18v18H17z M6 18h5 M6 26h5 M6 34h5 M41 18h5 M41 26h5 M41 34h5',
      fastener: 'M12 16l7-7 12 4 1 7 15 15-10 10-15-15-7-1z M24 31l9-9 M28 35l9-9 M32 39l9-9',
    };
    const path = glyphs[item.category] ?? 'M26 5L46 16V37L26 48 6 37V16z M6 16L26 27 46 16M26 27V48';
    let body = '<path stroke="#52758b" fill="none" stroke-width="2.4" d="' + path + '"/>';
    if (scan) {
      const r = 20 / scan.diameterMm;
      body =
        '<circle cx="26" cy="26" r="20" fill="#527185"/><circle cx="26" cy="26" r="15" fill="#9db7c7"/><circle cx="26" cy="26" r="' +
        r * scan.clearanceMm +
        '" fill="#edf4f8"/>';
      for (const h of scan.holes.slice(0, 40))
        body +=
          '<circle cx="' +
          (26 + 2 * r * h.offsetMm[0]) +
          '" cy="' +
          (26 + 2 * r * h.offsetMm[1]) +
          '" r="' +
          Math.max(0.7, h.diameterMm * r) +
          '" fill="#253b4c"/>';
    }
    return (
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52">' + body + '</svg>')
    );
  }
  const name =
    item.provider === 'ru'
      ? item.id.toLowerCase()
      : item.provider === 'tbm'
        ? 'tbm' + item.id.slice(-2)
        : item.provider;
  return icons['./purchase-icons/' + name + '.webp'];
}
const size = (n) =>
  n >= 1048576
    ? (n / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 2 }) + ' MiB'
    : Math.ceil(n / 1024) + ' KiB';
const fields = {
  diameter: 'Außen-Ø · mm',
  length: 'Länge · mm',
  bore: 'Durchgang · mm',
  shaftDiameter: 'Welle · mm',
  voltage: 'Spannung · V',
  massG: 'Masse · g',
  ratio: 'Untersetzung',
  rpm: 'Max. Drehzahl · min⁻¹',
  stallNm: 'Stillstand · Nm',
  peakNm: 'Spitze · Nm',
  continuousNm: 'Dauer bei 60 K · Nm',
  ratedNm: 'Nennmoment · Nm',
  repeatedPeakNm: 'Wiederholte Spitze · Nm',
  dynamicKN: 'Dynamisch · kN',
  staticKN: 'Statisch · kN',
};
export function openPurchaseCatalog({ controller, getSelection, modal, safe, toast, fit, close }) {
  modal(
    'Kaufteile',
    `<section id="purchase">
 <nav id="pc-sections" class="pc-actions" aria-label="Katalogbereiche"></nav>
 <div class="pc-filters"><input type="search" placeholder="Suchen · Hersteller, Baureihe oder Norm" aria-label="Kaufteile durchsuchen" id="pc-query"><select id="pc-source" aria-label="Datenquelle"><option value="all">Alle Quellen</option></select><select id="pc-category" aria-label="Kategorie"><option value="">Alle Kategorien</option></select></div>
 <details><summary>Einbauraum und Leistung filtern</summary><div id="pc-limits"></div><label>Hersteller <input id="pc-maker" type="search" maxlength="100"></label></details>
 <div class="pc-line"><small id="pc-count"></small><small id="pc-space"></small><button id="pc-fav" aria-pressed="false">☆ Merken</button></div><div class="pc-browser"><div id="pc-list" aria-label="Treffer"></div><article id="pc-details"></article></div>
 <div id="pc-controls">
 <div class="pc-line"><span>Montagepunkt in mm</span><div id="pc-pos"></div></div>
 <div class="pc-actions"><button id="pc-insert" class="primary">Maßmodell einsetzen</button><button id="pc-mount">Auf Auswahl montieren</button><button id="pc-replace">Variante wechseln</button></div>
 <p id="pc-help"></p>
 <div id="pc-drop">
 <input id="pc-file" type="file" accept=".stp,.step" hidden>
 <div class="pc-actions"><button id="pc-download" class="primary" hidden>Original herunterladen</button><button id="pc-portal">Hersteller öffnen ↗</button><button id="pc-attach">STEP hinzufügen</button><button id="pc-step" class="primary" disabled>STEP einsetzen</button><button id="pc-forget" disabled>Lokal entfernen</button></div>
 <small id="pc-file-state" role="status"></small>
 <small>STEP hier ablegen · bis 128 MiB · Einsatz zentriert in Datei­ausrichtung, ohne automatische Gelenke.</small>
 </div>
 </div></section>`,
  );
  const $ = (key) => document.getElementById('pc-' + key);
  const root = document.getElementById('purchase');
  const add = (parent, tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };
  for (const [key, value] of Object.entries(categories)) $('category').add(new Option(value, key));
  let section = 'all',
    favorites = catalogFavorites();
  for (const [key, title] of Object.entries(libraryLabels)) $('source').add(new Option(title, key));
  for (const [key, title] of Object.entries({
    robot: 'Geprüfte Roboterteile',
    all: 'Alle Bauteile',
    manufacturers: 'Hersteller',
    local: 'Heruntergeladen',
    favorites: 'Favoriten',
  })) {
    const btn = add($('sections'), 'button', title);
    btn.dataset.section = key;
    btn.onclick = () => {
      section = key;
      selected = '';
      render();
    };
  }
  const limits = {
    maxDiameter: 'Außen-Ø bis mm',
    minBore: 'Bohrung ab mm',
    maxMassG: 'Masse bis g',
    minRpm: 'Drehzahl ab min⁻¹',
    ratio: 'Untersetzung',
    minStallNm: 'Stillstand ab Nm',
    minContinuousNm: 'Dauer ab Nm',
    minRatedNm: 'Nennwert ab Nm',
    minPeakNm: 'Spitze ab Nm',
  };
  for (const [key, label] of Object.entries(limits)) {
    const field = add(add($('limits'), 'label', label), 'input', '');
    field.id = 'pc-' + key;
    field.type = 'number';
    field.min = '0';
    field.max = '1000000';
    field.step = 'any';
    field.oninput = render;
  }
  for (const axis of ['X', 'Y', 'Z']) {
    const field = add(add($('pos'), 'label', axis), 'input', '');
    field.type = 'number';
    field.step = 'any';
    field.value = '0';
    field.id = 'pc-' + axis;
  }
  let selected = '',
    loading = false,
    entries = new Map(),
    storageError = false;
  async function refresh() {
    try {
      const data = await localSummary();
      entries = data.entries;
      $('space').textContent = 'Lokale STEP-Dateien · ' + size(data.bytes);
      storageError = false;
    } catch {
      storageError = true;
      $('space').textContent = 'Lokaler Speicher nicht verfügbar.';
    }
    if (root.isConnected) render();
  }
  const selection = getSelection(),
    target = selection.length === 1 && !selection[0].path?.length ? selection[0].rootId : null;
  $('mount').disabled = $('replace').disabled = !target;
  $('help').textContent = target
    ? 'Montage mittig auf der lokalen +Z-Seite der Auswahl. Lochbild und Passung gesondert prüfen. Wechsel nur bei gleicher Schnittstelle.'
    : 'Für Montage oder Wechsel zuerst ein Hauptteil markieren. Freies Einsetzen entlang +Z. Geprüft werden CAD-Volumenkörper in dieser Stellung.';
  function show(id) {
    selected = id;
    $('fav').textContent = favorites.has(id) ? '★ Gemerkt' : '☆ Merken';
    $('fav').setAttribute('aria-pressed', String(favorites.has(id)));
    const item = catalogInfo(id),
      panel = $('details');
    panel.replaceChildren();
    for (const button of $('list').children) button.setAttribute('aria-pressed', String(button.dataset.part === id));
    const cached = entries.get(id),
      status = availability(item, cached);
    const stale = !!cached && status.libraryMatch === false;
    const img = add(panel, 'img', '');
    img.src = (cached?.sourceHash === item.checksum && cached?.thumb) || icon(item);
    img.alt = !stale && cached?.thumb ? 'Lokales STEP' : 'Schematische Ansicht';
    img.className = 'pc-hero';
    add(
      panel,
      'small',
      item.manufacturer + ' · ' + (!stale && cached?.thumb ? 'STEP-Ansicht' : 'Schema · ' + item.quality),
    );
    $('insert').disabled = item.quality !== 'Maßmodell';
    $('insert').parentElement.hidden = $('insert').disabled;
    $('help').hidden = $('insert').disabled;
    $('pos').parentElement.hidden = $('insert').disabled && !cached;
    $('pos').previousElementSibling.textContent = cached
      ? $('insert').disabled
        ? 'STEP-Mittelpunkt in mm'
        : 'Montagepunkt / STEP-Mitte in mm'
      : 'Montagepunkt in mm';
    $('mount').disabled = $('replace').disabled = !target || $('insert').disabled;
    add(panel, 'h3', item.title ?? id);
    const scan = status.inspection ?? item.inspection;
    if (item.checksum) add(panel, 'small', libraryLabels[item.provider] + ' · ' + categories[item.category]);
    if (scan) {
      const result = add(panel, 'div', '');
      result.className = 'pc-report';
      add(
        result,
        'strong',
        scan.partial ? 'Teilprüfung · Flächenlimit erreicht' : 'Geometrie geprüft · ' + scan.solids + ' Volumenkörper',
      );
      add(
        result,
        'div',
        scan.sizeMm.join(' × ') + ' mm' + (scan.axis ? ' · mögliche Drehachse ' + scan.axis : ' · Achse offen'),
      );
      add(
        result,
        'div',
        scan.clearanceMm ? 'Durchgang geprüft mit Ø ' + scan.clearanceMm + ' mm' : 'Durchgang nicht bestätigt',
      );
      if (scan.holeCount) add(result, 'div', scan.holeCount + ' mögliche Bohrungspositionen');
      for (const g of scan.patterns.slice(0, 5))
        add(result, 'div', g.count + ' × Ø ' + g.holeMm + ' · Lochkreis Ø ' + g.pcdMm + ' mm');
    }
    const grid = add(panel, 'dl', '');
    for (const [key, label] of Object.entries(fields))
      if (item[key] !== undefined && !(scan && key === 'bore')) {
        const box = add(grid, 'div', '');
        add(box, 'dt', label);
        add(box, 'dd', item[key].toLocaleString('de-DE'));
      }
    for (const [label, circle] of [
      ['Gehäuse', item.housing],
      ['Abtrieb', item.output],
    ])
      if (circle)
        add(panel, 'p', label + ' · ' + circle.count + ' × ' + circle.thread + ' auf Ø ' + circle.pcd + ' mm');
    if (item.bearing) add(panel, 'p', 'Abtriebslager integriert');
    add(panel, 'p', item.note);
    const details = add(panel, 'details', '');
    add(details, 'summary', item.checksum ? 'Quelle und Nutzungsbedingungen' : 'Datenblatt und CAD-Portal');
    if (item.checksum) add(panel, 'small', item.reference);
    add(details, 'p', item.reference + ' · geprüft ' + item.checked);
    for (const [title, url] of [
      ['Datenblatt', item.source],
      ['CAD-Portal', item.cad],
    ]) {
      if (item.checksum && title === 'CAD-Portal') continue;
      const input = add(add(details, 'label', item.checksum ? 'Quelle' : title), 'input', '');
      input.readOnly = true;
      input.value = url;
      input.onclick = () => input.select();
    }
    $('step').disabled = !cached || stale;
    $('forget').disabled = !cached;
    $('attach').hidden = !!item.checksum && !!cached;
    $('portal').textContent = item.checksum ? 'Quelle öffnen ↗' : 'Hersteller öffnen ↗';
    $('portal').disabled = !globalThis.offlinecadDesktop?.purchaseRequest;
    $('download').hidden = !item.downloadBytes || !!cached || $('portal').disabled;
    $('download').textContent =
      (item.checksum && item.provider !== 'mosrac' ? 'STEP laden · ' : 'Original herunterladen · ') +
      size(item.downloadBytes);
    $('file-state').textContent = stale
      ? 'Lokale Datei veraltet. Zum Aktualisieren erst die lokale Zuordnung entfernen und dann neu laden.'
      : cached
        ? (status.original
            ? 'Herstellerdatei geprüft'
            : status.libraryMatch
              ? 'Bibliotheksdatei geprüft'
              : 'Lokal zugeordnet · Herkunft und Variante selbst prüfen') +
          ' · ' +
          size(cached.size)
        : storageError
          ? 'Speicher nicht verfügbar.'
          : item.downloadBytes
            ? item.checksum
              ? 'Lokale Kopie · Quelle und Bedingungen vor Weitergabe beachten.'
              : 'Herstellerarchiv · passende STEP-Datei wird einzeln gespeichert.'
            : ['ru', 'tbm'].includes(item.provider)
              ? 'CAD-Download beim Hersteller mit Anmeldung.'
              : 'Im Herstellerportal die Ausführung wählen und als STEP laden.';
  }
  function render() {
    const q = { section, source: $('source').value, query: $('query').value, manufacturer: $('maker').value.trim() };
    if ($('category').value) q.category = $('category').value;
    for (const key of Object.keys(limits)) if ($(key).value) q[key] = $(key).valueAsNumber;
    for (const btn of $('sections').children) btn.setAttribute('aria-pressed', String(btn.dataset.section === section));
    const list = $('list');
    list.replaceChildren();
    let result;
    try {
      result = catalogPage(q, entries, favorites, selected);
    } catch {
      add(list, 'p', 'Filterwerte prüfen.');
    }
    $('count').textContent = (result?.total ?? 0).toLocaleString('de-DE') + ' Treffer';
    $('controls').hidden = $('fav').hidden = !result?.total;
    if (!result?.total) {
      selected = '';
      $('details').textContent =
        section === 'favorites'
          ? 'Noch kein passender Favorit. Bauteile mit ☆ merken.'
          : section === 'local'
            ? 'Keine passenden lokalen STEP-Dateien.'
            : 'Kein passendes Kaufteil. Filter anpassen.';
      return;
    }
    function page(data) {
      list.replaceChildren();
      if (data.offset > 0) {
        const back = add(list, 'button', '‹ Vorherige 40');
        back.onclick = () => jump(data.offset - 40);
      }
      function jump(offset) {
        const result = catalogPage({ ...q, offset }, entries, favorites);
        if (!result.items.length) return render();
        page(result);
        show(result.items[0].id);
        list.scrollTop = 0;
      }
      for (const item of data.items) {
        const cached = entries.get(item.id);
        const btn = add(list, 'button', (favorites.has(item.id) ? '★ ' : '') + (item.title ?? item.id));
        btn.dataset.part = item.id;
        const img = document.createElement('img');
        img.alt = '';
        img.src = (cached?.sourceHash === item.checksum && cached?.thumb) || icon(item);
        btn.prepend(img);
        add(
          btn,
          'small',
          (libraryLabels[item.provider] ?? item.manufacturer) +
            (item.diameter ? ' · Ø ' + item.diameter.toLocaleString('de-DE') : '') +
            (cached ? (item.checksum && cached.sourceHash !== item.checksum ? ' · veraltet' : ' · lokal') : '') +
            (item.inspection ? ' · geprüft' : ''),
        );
        btn.onclick = () => show(item.id);
      }
      if (data.nextOffset !== null) {
        const more = add(list, 'button', 'Weitere anzeigen');
        more.onclick = () => jump(data.nextOffset);
      }
    }
    page(result);
    show(result.items.some((b) => b.id === selected) ? selected : result.items[0].id);
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }
  function pos() {
    return ['X', 'Y', 'Z'].map((k) => $(k).valueAsNumber);
  }
  function perform(fn) {
    return safe(async () => {
      if (loading || !selected) return;
      loading = true;
      root.inert = true;
      try {
        await fn(selected);
      } catch (error) {
        if (root.isConnected) $('file-state').textContent = error.message;
        throw error;
      } finally {
        loading = false;
        root.inert = false;
      }
    });
  }
  function action(key, fn) {
    $(key).onclick = () => perform(fn);
  }
  async function run(operation) {
    const result = await controller.execute(operation);
    close();
    fit?.();
    toast(result.warnings?.[0] ?? 'Kaufteil übernommen.');
    return result;
  }
  for (const key of ['insert', 'mount', 'replace'])
    action(key, (id) =>
      run({
        kind: 'batch',
        commands: [
          {
            op: 'catalog_' + key,
            id,
            ...(key === 'insert' ? { pos: pos() } : key === 'mount' ? { parentId: target } : { target }),
          },
        ],
      }),
    );
  $('attach').onclick = () => $('file').click();
  function accept(file) {
    if (!file) return;
    return perform(async (id) => {
      if (entries.has(id) && !confirm('Lokale Zuordnung für ' + id + ' ersetzen?')) return;
      $('file-state').textContent = 'STEP wird geprüft …';
      await assignStep(controller, id, file);
      await refresh();
    });
  }
  $('file').onchange = () => {
    const file = $('file').files[0];
    $('file').value = '';
    accept(file);
  };
  const drop = $('drop');
  for (const name of ['dragover', 'dragleave', 'drop'])
    root.addEventListener(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      drop.classList.toggle('pc-over', name === 'dragover');
      if (name === 'drop') {
        if (event.dataTransfer.files.length !== 1) {
          $('file-state').textContent = 'Eine einzelne STEP-Datei ablegen.';
          return;
        }
        accept(event.dataTransfer.files[0]);
      }
    });
  action('portal', (id) => acquireStep(controller, { id, action: 'portal' }));
  action('download', async (id) => {
    $('file-state').textContent = 'STEP-Datei wird geladen und geprüft …';
    await acquireStep(controller, { id, action: 'download' });
    await refresh();
  });
  action('forget', async (id) => {
    await forgetStep(id);
    await refresh();
  });
  action('step', async (id) => {
    const revision = controller.revision(),
      scope = controller.projectScope?.();
    const op = await stepOperation(id, pos());
    if (controller.revision() !== revision || scope !== controller.projectScope?.())
      throw Error('Modell geändert. Kaufteil erneut auswählen.');
    return run(op);
  });
  action('fav', async (id) => {
    catalogFavorite({ id, favorite: !favorites.has(id) });
    favorites = catalogFavorites();
    render();
  });
  $('source').onchange = render;
  $('maker').oninput = render;
  $('query').oninput = render;
  $('category').onchange = render;
  render();
  void refresh();
}
