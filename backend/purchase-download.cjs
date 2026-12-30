// The renderer can only select a bundled source, never a URL or path.
const { libraryIndex, libraryLinks } = require('./purchase-library.mjs');
const { gunzipSync } = require('node:zlib');
const sources = require('./purchase-sources.json');
const { createHash } = require('node:crypto');
const { unzipSync } = require('fflate');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function purchaseRequest(args, { fetchFile = fetch, openPortal } = {}) {
  const external = ['step', 'freecad', 'mosrac'].includes(args?.provider)
    ? libraryIndex(gunzipSync).get(args.id)
    : null;
  if (
    !args ||
    typeof args.provider !== 'string' ||
    (!Object.hasOwn(sources, args.provider) && external?.provider !== args.provider)
  )
    throw Error('Unbekannte CAD-Quelle.');
  const { portal, direct } = external ? libraryLinks(external) : sources[args.provider];
  if (args.action === 'portal') {
    await openPortal(portal);
    return { opened: true };
  }
  if (args.action !== 'download' || !direct || args.id !== (external?.id ?? direct.id))
    throw Error('Diese Variante erfordert das Herstellerportal.');
  if (!Number.isSafeInteger(direct.size) || direct.size <= 0 || direct.size > 128 * 1024 ** 2)
    throw Error('Ungültige Dateigröße.');
  const signal = AbortSignal.timeout(30000);
  const response = await fetchFile(direct.url, {
    redirect: 'error',
    credentials: 'omit',
    signal,
    headers: { 'User-Agent': 'Formnaro/0.166 CAD catalog' },
  });
  const declared = response.headers.get('content-encoding') ? null : response.headers.get('content-length');
  if (response.status !== 200 || !response.body || (declared !== null && Number(declared) !== direct.size)) {
    await response.body?.cancel();
    throw Error('Herstellerdatei nicht verfügbar oder geändert. Bitte das Portal verwenden.');
  }
  const archive = new Uint8Array(direct.size);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > archive.length) throw Error('Unerwartete Downloadgröße.');
    archive.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== archive.length) throw Error('Download unvollständig.');
  if (!direct.archiveSHA256) {
    const valid = direct.blob
      ? createHash('sha1')
          .update('blob ' + offset + '\0')
          .update(archive)
          .digest('hex') === direct.blob
      : digest(archive) === direct.stepSHA256;
    if (!valid || !Buffer.from(archive.subarray(0, 128)).toString().includes('ISO-10303-21;'))
      throw Error('STEP-Datei entspricht nicht dem Suchindex.');
    return { bytes: archive, name: direct.entry };
  }
  if (digest(archive) !== direct.archiveSHA256) throw Error('Download unvollständig oder Herstellerarchiv geändert.');
  // Only expand the pinned entry, never create files from archive paths.
  const bytes = unzipSync(archive, { filter: (f) => f.name === direct.entry && f.originalSize <= 128 * 1024 ** 2 })[
    direct.entry
  ];
  if (!bytes || digest(bytes) !== direct.stepSHA256) throw Error('STEP-Datei nicht bestätigt.');
  return { bytes, name: direct.entry };
}
module.exports = { purchaseRequest };

module.exports.installPurchaseDownloads = function (win) {
  const { ipcMain, shell } = require('electron');
  const channel = 'cad-purchase:request';
  ipcMain.handle(channel, async (event, args) => {
    try {
      if (win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw Error('Ungültiges Fenster.');
      return { ok: true, value: await purchaseRequest(args, { openPortal: (url) => shell.openExternal(url) }) };
    } catch (error) {
      return {
        ok: false,
        error:
          error.message === 'fetch failed'
            ? 'Download fehlgeschlagen. Verbindung prüfen oder Hersteller öffnen.'
            : error.message,
      };
    }
  });
  win.once('closed', () => ipcMain.removeHandler(channel));
};
