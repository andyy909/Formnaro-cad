export function mountLocalAI(api, language, preview, openTraining) {
  if (!api) return;
  const t = (de, en) => (language() === 'en' ? en : de);
  const button = document.createElement('button');
  button.id = 'ai-local';
  button.type = 'button';
  button.textContent = t('Lokale KI', 'Local AI');
  button.title = t('Qwen herunterladen oder offline verwenden', 'Download Qwen or use it offline');
  document.getElementById('ai-chat-settings').before(button);
  button.onclick = async () => {
    const ensure = globalThis.offlinecadDesktop?.ensurePackage;
    if (ensure && !(await ensure('local-ai', language() === 'en').catch(() => false))) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'local-ai';
    document.body.append(dialog);
    const example = t('Erstelle einen Quader 40 x 30 x 10 mm.', 'Create a box 40 x 30 x 10 mm.');
    dialog.setAttribute('aria-labelledby', 'local-title');
    dialog.innerHTML = `<header><strong id="local-title">Qwen3-0.6B · ${t('Lokale KI', 'Local AI')}</strong><button id="local-close" aria-label="${t('Schließen', 'Close')}">×</button></header>
   <div class="local-intro">
    <strong>${t('Kleines Modell, 16 CAD-Module', 'Small model, 16 CAD modules')}</strong>
    <p>${t('Qwen ist mit 0,6 Milliarden Parametern ein sehr kleines Sprachmodell. Mit den 16 optionalen Formnaro-Modulen kann es einfache Grundkörper als CAD-Vorschau zeigen und Bohrungen oder Gewinde vorschlagen.', 'Qwen is a very small language model with 0.6 billion parameters. With the 16 optional Formnaro modules, it can preview basic shapes in CAD and suggest holes or threads.')}</p>
    <p>${t('Am besten klappt eine Aufgabe pro Anfrage mit genauen Maßen. Bei komplexen Baugruppen oder mehreren Schritten stößt Qwen schnell an Grenzen. Prüfe die Maße vor der Übernahme.', 'Try one task per request with precise dimensions. Complex assemblies and multi-step instructions can quickly exceed what Qwen can handle. Check dimensions before applying.')}</p>
   </div>
   <p id="local-state" role="status"></p><progress hidden></progress>
   <section id="local-gpu" hidden>
    <small id="local-card"></small>
    <button id="local-cuda">${t('CUDA herunterladen · 1,99 GB', 'Download CUDA · 1.99 GB')}</button>
   </section>
   <section id="local-setup" hidden>
    <div class="local-example">
     <svg width="86" height="62" viewBox="0 0 86 62" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true">
      <path d="M5 25 36 7 81 24 50 42Z" fill="currentColor" fill-opacity=".08"/>
      <path d="M5 25 50 42V55L5 38Z" fill="currentColor" fill-opacity=".18"/>
      <path d="M50 42 81 24V37L50 55Z" fill="currentColor" fill-opacity=".35"/>
      <path d="M5 38 36 20V7M36 20 81 37" stroke-dasharray="3 3" opacity=".65"/>
     </svg>
     <div><small>${t('Beispiel für die CAD-Vorschau', 'Example CAD preview request')}</small><div>${example}</div></div>
    </div>
    <p>${t('Das Hauptmodell kommt einmalig von Hugging Face. Danach läuft Qwen offline ohne API-Schlüssel. Formnaro bevorzugt eine geeignete NVIDIA-Grafikkarte und nutzt sonst die CPU.', 'Download the base model once from Hugging Face. Qwen then runs offline without an API key. Formnaro uses a compatible NVIDIA GPU when available and falls back to the CPU.')}</p>
    <button id="local-install" class="primary">${t('Qwen herunterladen · 1,51 GB', 'Download Qwen · 1.51 GB')}</button>
    <button id="local-import">${t('Modellordner wählen', 'Choose model folder')}</button>
   </section>
   <section id="local-addons" hidden>
    <strong>${t('16 CAD-Module für Qwen', '16 CAD modules for Qwen')}</strong>
    <p>${t('Von formnaro.de · Für Grundkörper, Bohrungen, Gewinde und das Trainingslabor. Für die lokale CAD-KI brauchst du Qwen und die Module.', 'From formnaro.de · For shapes, holes, threads and the training lab. Local CAD AI requires both Qwen and the modules.')}</p>
    <button id="local-modules" class="primary">${t('Module herunterladen · 294 MB', 'Download modules · 294 MB')}</button>
   </section>
   <section id="local-input" hidden>
    <div class="local-models"><label>${t('Modell', 'Model')} <select id="local-version"></select></label>
    <button id="local-lab">${t('Trainingslabor öffnen', 'Open training lab')}</button></div>
    <small id="local-lab-note"></small>
    <textarea rows="3" maxlength="600" aria-label="CAD">${example}</textarea>
    <button class="primary" id="local-ask">${t('Lokal ausführen', 'Run locally')}</button>
    <button id="local-release">${t('Speicher freigeben', 'Release memory')}</button>
    <pre id="local-answer"></pre>
    <button id="local-preview" hidden>${t('CAD-Vorschau', 'CAD preview')}</button>
   </section>
   <button id="local-cancel" hidden>${t('Abbrechen', 'Cancel')}</button>
   <p role="alert"></p>`;
    const q = (s) => dialog.querySelector(s),
      status = q('#local-state'),
      progress = q('progress'),
      input = q('textarea'),
      answer = q('pre'),
      show = q('#local-preview');
    let timer,
      proposal,
      checked = false,
      running = false;
    async function refresh() {
      const s = await api({ action: 'state' });
      if (!dialog.open) return s;
      const transfer = ['install', 'import', 'cuda', 'modules'].includes(s.busy);
      q('#local-gpu').hidden = !s.cuda?.name || !!s.busy;
      q('#local-cuda').hidden = !!s.cuda?.installed;
      q('#local-cuda').disabled = !!s.training;
      q('#local-card').textContent =
        (s.cuda?.name || '') +
        (s.cuda?.installed
          ? t(' · CUDA installiert', ' · CUDA installed')
          : t(
              ' · Optional für Chat und Training. PyTorch benötigt bei der Installation bis zu 9 GB freien Speicher. Ohne Download läuft Qwen auf der CPU.',
              ' · Optional for chat and training. PyTorch needs up to 9 GB free during setup. Without it Qwen runs on the CPU.',
            ));
      progress.hidden = !transfer;
      progress.max = s.total;
      progress.value = s.done;
      status.textContent = transfer
        ? (s.file || 'Qwen') + ' · ' + Math.floor((100 * s.done) / s.total) + ' %'
        : s.busy === 'ask'
          ? t('Qwen rechnet … Der erste Start kann dauern.', 'Qwen working … First start may take a while.')
          : s.busy
            ? t('Prüfe Modell …', 'Verifying model …')
            : s.loaded
              ? t('Geladen auf ', 'Loaded on ') + s.device
              : s.ready
                ? t('Offline verfügbar', 'Available offline') + (s.cuda?.installed ? ' · GPU / CPU' : ' · CPU')
                : '';
      q('#local-cancel').hidden = !s.busy;
      q('#local-input').hidden = !s.ready || s.busy === 'check';
      q('#local-setup').hidden = s.modelReady || !!s.busy || !checked;
      q('#local-addons').hidden = s.modulesReady || !!s.busy || !checked;
      if (!s.busy && !s.ready && checked)
        status.textContent = s.modelReady
          ? t('Qwen ist bereit. Jetzt CAD-Module herunterladen.', 'Qwen is ready. Download the CAD modules next.')
          : s.modulesReady
            ? t('16 Module bereit. Jetzt Qwen einrichten.', '16 modules ready. Set up Qwen next.')
            : t('Zwei optionale Downloads für die lokale CAD-KI', 'Two optional downloads for local CAD AI');
      q('#local-release').disabled = !s.loaded || !!s.busy;
      const versions = q('#local-version');
      const list = JSON.stringify(s.variants);
      if (versions.dataset.list !== list) {
        const previous = versions.value;
        versions.replaceChildren(
          new Option('Formnaro 14e · Original', ''),
          ...(s.variants || []).map((v) => new Option(v.name + ' · ' + v.id.slice(0, 6), v.id)),
        );
        versions.value = previous;
        versions.dataset.list = list;
      }
      q('#local-lab-note').textContent = s.training
        ? t('Training läuft. Fortschritt im Labor ansehen.', 'Training in progress. Open the lab for details.')
        : t(
            'Eigene Versionen ergänzen die heruntergeladenen Fachmodule.',
            'Personal versions use the downloaded modules for remaining tasks.',
          );
      versions.disabled = q('#local-ask').disabled = !!s.busy || s.training;
      q('#local-lab').disabled = !!s.busy;
      q('#local-release').disabled ||= s.training;
      input.disabled = !!s.busy;
      if ((s.busy || s.training) && !timer) timer = setInterval(() => refresh().catch(fail), 500);
      if (!s.busy && !s.training) {
        clearInterval(timer);
        timer = null;
      }
      return s;
    }
    function fail(e) {
      q('[role=alert]').textContent = e.message;
    }
    function reset() {
      proposal = null;
      show.hidden = true;
      answer.textContent = '';
    }
    q('#local-version').onchange = reset;
    q('#local-lab').onclick = () => {
      dialog.close();
      openTraining();
    };
    input.oninput = reset;
    async function run(action) {
      if (running) return;
      running = true;
      q('[role=alert]').textContent = '';
      try {
        if (action === 'ask') reset();
        const pending = api({
          action,
          variant: q('#local-version').value,
          text: action === 'ask' ? input.value : undefined,
        });
        void refresh().catch(fail);
        const result = await pending;
        if (action === 'ask') {
          answer.textContent = result.answer;
          proposal = result.primitive;
          show.hidden = !proposal;
        }
      } catch (e) {
        fail(e);
      } finally {
        if (action === 'check') checked = true;
        running = false;
        if (dialog.open) await refresh().catch(fail);
      }
    }
    for (const name of ['ask', 'install', 'release', 'import', 'cuda', 'modules'])
      q('#local-' + name).onclick = () => run(name);
    q('#local-cancel').onclick = () => api({ action: 'cancel' }).catch(fail);
    show.onclick = async () => {
      try {
        await preview(proposal);
        dialog.close();
      } catch (e) {
        fail(e);
      }
    };
    q('#local-close').onclick = () => dialog.close();
    dialog.onclose = () => {
      clearInterval(timer);
      dialog.remove();
    };
    dialog.showModal();
    status.textContent = t('Prüfe Modell …', 'Verifying model …');
    refresh()
      .then((s) => {
        if (!dialog.open) return;
        if (s.busy || s.ready) checked = true;
        else void run('check');
      })
      .catch(fail);
  };
}
