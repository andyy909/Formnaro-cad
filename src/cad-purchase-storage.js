import { catalogInfo, originalStep } from './cad-purchase-catalog.js';
import { createCadProject } from './cad-project.js';
import { purchaseThumbnail } from './cad-purchase-thumbnail.js';

// V1 values are File objects and remain readable until explicitly replaced.
// V2 keeps one payload per digest. An assignment and its garbage collection
// share one transaction, so an interrupted download never evicts a good file.
async function transaction(write, run) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('formnaro-purchased-parts', 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('step')) req.result.createObjectStore('step');
      req.result.createObjectStore('assets');
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Error('Bitte ältere Formnaro-Fenster schließen.'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['step', 'assets'], write ? 'readwrite' : 'readonly');
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? Error('Speichern abgebrochen.'));
      run(tx.objectStore('step'), tx.objectStore('assets'), (value) => {
        result = value;
      });
    });
  } finally {
    db.close();
  }
}
export async function localStep(id) {
  return transaction(false, (links, assets, done) => {
    const read = links.get(id);
    read.onsuccess = () => {
      const ref = read.result;
      if (!ref) return;
      if (ref instanceof Blob) {
        done({ file: ref, name: ref.name, size: ref.size });
        return;
      }
      const stored = assets.get(ref.digest);
      stored.onsuccess = () => {
        if (stored.result) done({ ...ref, ...stored.result });
      };
    };
  });
}
export async function localSummary() {
  if (typeof indexedDB === 'undefined') return { entries: new Map(), bytes: 0 };
  return transaction(false, (links, assets, done) => {
    const entries = new Map(),
      seen = new Set();
    let bytes = 0;
    const cursor = links.openCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) {
        done({ entries, bytes });
        return;
      }
      const { digest, size, thumb, inspection, sourceHash } = c.value;
      if (!digest || !seen.has(digest)) bytes += size;
      seen.add(digest);
      entries.set(c.key, { size, digest, thumb, inspection, sourceHash });
      c.continue();
    };
  });
}
function replace(id, entry) {
  return transaction(true, (links, assets) => {
    const read = links.get(id);
    read.onsuccess = () => {
      const previous = read.result?.digest;
      if (entry) {
        const { digest, file, thumb } = entry;
        const existing = assets.getKey(digest);
        existing.onsuccess = () => {
          if (!existing.result) assets.put({ file }, digest);
        };
        links.put(
          {
            digest,
            name: file.name,
            size: file.size,
            thumb,
            inspection: entry.inspection,
            sourceHash: entry.sourceHash,
          },
          id,
        );
      } else links.delete(id);
      if (previous && previous !== entry?.digest) {
        const list = links.getAll();
        list.onsuccess = () => {
          if (!list.result.some((r) => r.digest === previous)) assets.delete(previous);
        };
      }
    };
  });
}
export const forgetStep = (id) => replace(id, null);
async function hash(bytes) {
  const data = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(data), (v) => v.toString(16).padStart(2, '0')).join('');
}
export async function stepOperation(id, pos) {
  const entry = await localStep(id);
  if (!entry) throw Error('Zuerst eine STEP-Datei zuordnen.');
  const bytes = new Uint8Array(await entry.file.arrayBuffer());
  if (entry.digest && (await hash(bytes)) !== entry.digest)
    throw Error('Lokale Datei beschädigt. Bitte erneut zuordnen.');
  return { kind: 'catalogStep', bytes, id, pos };
}
export function availability(item, info) {
  return {
    localBytes: info?.size ?? 0,
    original: !!info && originalStep(item, info.digest),
    ...(item.checksum ? { libraryMatch: !!info && info.sourceHash === item.checksum } : {}),
    ...(info?.inspection && (!item.checksum || info.sourceHash === item.checksum)
      ? { inspection: info.inspection }
      : {}),
    acquisition: item.downloadBytes ? 'download' : 'portal',
  };
}
export async function assignStep(controller, id, file, signal) {
  const item = catalogInfo(id);
  if (!/\.(step|stp)$/i.test(file.name) || !file.size || file.size > 128 * 1024 ** 2)
    throw Error('Eine STEP-Datei bis 128 MiB wählen.');
  const bytes = new Uint8Array(await file.arrayBuffer()),
    digest = await hash(bytes);
  signal?.throwIfAborted();
  // Keep the bytes independently of a file in the user's Downloads folder.
  const snapshot = new File([bytes], file.name, { type: 'model/step' });
  const probe = await controller.preview(
    { kind: 'catalogStep', bytes, id, pos: [0, 0, 0], inspect: true },
    { project: createCadProject() },
  );
  let thumb;
  try {
    const display = await controller.display(probe.project, undefined, { ids: probe.project.nodes.map((n) => n.id) });
    thumb = purchaseThumbnail(display);
  } catch {
    /* A graphics budget limit must not discard a valid STEP. */
  } finally {
    controller.discard(probe.previewId);
  }
  signal?.throwIfAborted();
  const inspection = probe.report?.purchase;
  const entry = { file: snapshot, digest, thumb, inspection, sourceHash: item.checksum };
  await replace(id, entry);
  return availability(item, { ...entry, size: file.size });
}
export async function acquireStep(controller, args, signal) {
  if (
    !args ||
    Object.keys(args).some((k) => !['action', 'id'].includes(k)) ||
    !['portal', 'download'].includes(args.action)
  )
    throw Error('Herstelleraktion wählen.');
  const { id, action } = args,
    item = catalogInfo(id),
    api = globalThis.offlinecadDesktop;
  if (!api?.purchaseRequest) throw Error('Herstellerzugriff erfordert den Desktop.');
  if (action === 'download') {
    if (!item.downloadBytes) throw Error('Diese Variante erfordert das Herstellerportal.');
    const prior = await localStep(id);
    if (prior) {
      if (!(item.checksum ? prior.sourceHash === item.checksum : originalStep(item, prior.digest)))
        throw Error('Zugeordnete Datei zuerst ausdrücklich entfernen.');
      return availability(item, prior);
    }
  }
  signal?.throwIfAborted();
  const result = await api.purchaseRequest({ provider: item.provider, id, action });
  if (action === 'portal') return { opened: true, id };
  signal?.throwIfAborted();
  if (await localStep(id)) throw Error('Lokale Zuordnung während des Downloads geändert.');
  return assignStep(controller, id, new File([result.bytes], result.name), signal);
}

const favoriteKey = 'formnaro.purchase.favorites.v1';
export function catalogFavorites() {
  try {
    const ids = JSON.parse(globalThis.localStorage?.getItem(favoriteKey) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((i) => typeof i === 'string') : []);
  } catch {
    return new Set();
  }
}
export function catalogFavorite(args) {
  if (!args || Object.keys(args).length !== 2 || typeof args.favorite !== 'boolean')
    throw Error('Kaufteil und Favoritenstatus wählen.');
  const { id, favorite } = args;
  catalogInfo(id);
  const ids = catalogFavorites();
  if (favorite) ids.add(id);
  else ids.delete(id);
  globalThis.localStorage.setItem(favoriteKey, JSON.stringify([...ids]));
  return { id, favorite };
}
