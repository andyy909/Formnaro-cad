import atlas from '../packaging/examples/atlas-5.fnpack?url';
import lathe from '../packaging/examples/atlas-t6.fnpack?url';
import robot from '../packaging/examples/atlas-r6-slim-950.fnpack?url';
import vise from '../packaging/examples/schraubstock.fnpack?url';
import atlasImage from './assets/welcome/atlas.png';
import latheImage from './assets/welcome/lathe.png';
import robotImage from './assets/welcome/robot.png';
import viseImage from './assets/welcome/vise.png';
import './cad-welcome.css';
import catalog from '../packaging/examples/manifest.json';

export const welcomeExamples = [
  { id: 'atlas', name: 'ATLAS-5-Fräse', detail: 'Motorspindel und Vorschublager', url: atlas, image: atlasImage },
  { id: 'lathe', name: 'ATLAS T6 · Drehbank', detail: 'Linearführungen und Revolver', url: lathe, image: latheImage },
  { id: 'robot', name: 'ATLAS R6 Slim 950', detail: 'Hand-E K31 und OpenMV N6', url: robot, image: robotImage },
  { id: 'vise', name: 'Präzisionsschraubstock', detail: 'Trapezspindel Tr12×3', url: vise, image: viseImage },
];

// Deliberately scoped to this window lifetime, never to project contents or disk.
export function mountCadWelcome({ root, open, safe, t = (v) => v }) {
  let dismissed = false,
    loading = false,
    ready = false;
  const thumbnails = new AbortController();
  const dismiss = () => {
    dismissed = true;
    thumbnails.abort();
    root.hidden = true;
  };
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'welcome-close';
  close.textContent = '×';
  close.setAttribute('aria-label', t('Begrüßung schließen'));
  close.title = t('Für diesen Programmstart schließen');
  close.onclick = dismiss;
  root.prepend(close);
  const list = document.createElement('div');
  list.className = 'welcome-examples';
  list.setAttribute('aria-label', t('Beispielprojekte'));
  for (const example of welcomeExamples) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'welcome-example';
    button.dataset.example = example.id;
    button.disabled = true;
    const image = document.createElement('img');
    image.src = example.image;
    image.alt = '';
    image.width = 240;
    image.height = 160;
    const name = document.createElement('strong');
    name.textContent = t(example.name);
    const detail = document.createElement('span');
    const size = Math.round(catalog.examples.find((e) => e.id === example.id).bytes / 1e6);
    const description = t(example.detail) + ' · ' + size + ' MB';
    button.title = t('Beim ersten Öffnen herunterladen und lokal speichern');
    detail.textContent = description;
    button.append(image, name, detail);
    button.onclick = () =>
      safe(async () => {
        if (loading || !ready) return;
        loading = true;
        detail.textContent = t('Beispiel wird geladen …');
        list.setAttribute('aria-busy', 'true');
        for (const b of list.children) b.disabled = true;
        try {
          if (await open(example)) dismiss();
        } finally {
          loading = false;
          detail.textContent = description;
          list.removeAttribute('aria-busy');
          for (const b of list.children) b.disabled = !ready;
        }
      });
    list.append(button);
  }
  const recent = document.createElement('section');
  recent.className = 'welcome-history';
  recent.hidden = true;
  const heading = document.createElement('h2');
  heading.textContent = t('Zuletzt verwendete Modelle');
  const history = document.createElement('div');
  history.className = 'welcome-examples';
  recent.append(heading, history);
  const recovery = document.createElement('button');
  recovery.type = 'button';
  recovery.dataset.restoreAutosave = '';
  recovery.textContent = t('Autosicherung wiederherstellen');
  recovery.hidden = true;

  function setRecovery(restore) {
    recovery.hidden = false;
    recovery.onclick = () =>
      safe(async () => {
        if (loading || !ready) return;
        loading = true;
        recovery.disabled = true;
        try {
          if (await restore()) dismiss();
        } finally {
          loading = false;
          recovery.disabled = false;
        }
      });
  }

  function showRecent(entries) {
    history.replaceChildren();
    let queue = Promise.resolve();
    for (const entry of entries.slice(0, 3)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'welcome-example';
      button.dataset.recentProject = entry.id;
      const preview = document.createElement('div');
      preview.className = 'welcome-recent-preview';
      preview.textContent = '◇';
      preview.setAttribute('aria-hidden', 'true');
      const name = document.createElement('strong');
      name.textContent = entry.name;
      name.dataset.noTranslate = '';
      button.append(preview, name);
      history.append(button);
      button.onclick = () =>
        safe(async () => {
          if (loading || !ready) return;
          loading = true;
          for (const b of history.children) b.disabled = true;
          try {
            if (await entry.open()) dismiss();
          } finally {
            loading = false;
            for (const b of history.children) b.disabled = false;
          }
        });
      if (entry.thumbnail)
        queue = queue
          .then(() => (dismissed ? null : entry.thumbnail(thumbnails.signal)))
          .then((src) => {
            if (!src || !button.isConnected || dismissed) return;
            const image = document.createElement('img');
            image.src = src;
            image.alt = '';
            image.width = 240;
            image.height = 160;
            preview.replaceChildren(image);
          })
          .catch(() => {});
    }
    recent.hidden = !history.children.length;
  }
  root.querySelector('[data-action="demo"]')?.remove();
  root.append(list, recent, recovery);
  return {
    dismiss,
    showRecent,
    setRecovery,
    setReady() {
      ready = true;
      for (const b of list.children) b.disabled = loading;
    },
    update({ hasContent = false, hasPreview = false } = {}) {
      if (hasContent || hasPreview) dismiss();
      root.hidden = dismissed;
    },
    dismissed: () => dismissed,
  };
}
