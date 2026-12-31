// Startseite: R6-Banner, ATLAS-5-Achsen, Modus-Reiter und Vorher/Nachher-Regler.
// Sprachabhängige Texte stehen als JSON im Element #home-data der jeweiligen Seite.
(() => {
  const data = JSON.parse(document.getElementById('home-data').textContent);
  const base = data.base || '';
  // ATLAS R6: frames 800–1039 are the same still at 24 fps.
  function setupBanner() {
    const film = document.getElementById('r6-film');
    const panel = film.closest('.screen');
    const mill = document.getElementById('atlas');
    const header = document.querySelector('header');
    const controls = document.querySelector('.film-controls');
    const play = document.getElementById('r6-play');
    const sound = document.getElementById('r6-sound');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const label = (de, en) => document.documentElement.lang === 'en' ? en : de;
    const holdAt = 800 / 24;
    const returnAt = 1038 / 24;
    let phase = 'intro';
    let manualPause = reduced.matches;
    let visible = false;
    let crossing, spin;

    // Load the printed O only when the film reaches the loss scene.
    const sheet = new Image();
    sheet.alt = '';
    sheet.onload = sheet.onerror = checkPosition;
    const letter = document.createElement('div');
    letter.id = 'r6-o';
    letter.setAttribute('aria-hidden', 'true');
    letter.append(sheet);

    function clearLetter() {
      crossing?.cancel();
      spin?.cancel();
      crossing = spin = null;
      letter.remove();
    }

    function rollLetter(top) {
      // Scroll only starts the shot. Both transforms share a timeline, so a
      // second wheel event cannot interrupt the arc or restart the rotation.
      const width = document.documentElement.clientWidth;
      const height = Math.max(1, window.innerHeight - top);
      const size = Math.min(120, Math.max(76, width * .085), height * .25);
      const path = [], frames = [];
      let lastX, lastY, roll = 0, time = 0;
      for (let i = 0; i <= 420; i++) {
        const p = .5 - .5 * Math.cos(Math.PI * i / 420);
        const bow = 4 * p * (1 - p);
        const x = width + size * .42 - (width + size * .84) * p;
        const y = top + height * (.085 + .705 * bow);
        const projected = size * (.64 + .36 * bow);
        if (i) {
          // The film letter is oval. Roll by the length of the arc, using
          // its mean radius in the rendered image, and coast uphill.
          const turn = Math.hypot(x - lastX, y - lastY) / (.394 * projected);
          roll += turn;
          time += turn / (1 + .22 * bow);
        }
        lastX = x;
        lastY = y;
        const lift = projected * .034 * (1 - Math.cos(2 * roll));
        path.push({offset: time, transform: `translate3d(${x}px,${y - lift}px,0) scale(${projected / 192})`});
        // 8 × 8 Blender views cover half a turn. Step between cells without blending.
        const cell = Math.round(roll * 64 / Math.PI) % 64;
        frames.push({offset: time, easing: 'step-end',
          transform: `translate(${-(cell % 8) * 12.5}%, ${-Math.floor(cell / 8) * 12.5}%)`});
      }
      for (const keys of [path, frames]) for (const key of keys) key.offset /= time;
      const timing = {duration: Math.min(6125, Math.max(4250, time * 105)), fill: 'both'};
      document.body.append(letter);
      crossing = letter.animate(path, timing);
      spin = sheet.animate(frames, timing);
      crossing.onfinish = () => {
        clearLetter();
        if (visible && !manualPause && phase === 'away') bringBack();
      };
    }

    function describe(button, title, icon) {
      button.title = title;
      button.setAttribute('aria-label', title);
      button.querySelector('path:last-child').setAttribute('d', icon);
    }

    function updateButtons() {
      if (phase === 'finished') {
        describe(play, label('Film wiederholen', 'Replay film'), 'M5 5v-3L0 7l5 5V8a8 8 0 1 1-1 8l-2 1A10 10 0 1 0 5 5');
      } else if (film.paused) {
        const action = phase === 'waiting' || phase === 'away'
          ? label('Das O zurückholen', 'Bring back the O')
          : label('Film abspielen', 'Play film');
        describe(play, action, 'M6 3v18l15-9Z');
      } else {
        describe(play, label('Film anhalten', 'Pause film'), 'M5 4h5v16H5ZM14 4h5v16h-5Z');
      }
      if (film.muted) {
        describe(sound, label('Ton einschalten', 'Unmute'), 'M16 10l5 5m0-5-5 5');
      } else {
        describe(sound, label('Ton ausschalten', 'Mute'), 'M16 9q3 3 0 6M19 5q7 7 0 14');
      }
    }

    function start() {
      film.play().catch(error => {
        if (error.name === 'AbortError') return;
        manualPause = true;
        updateButtons();
      });
    }

    function bringBack() {
      clearLetter();
      phase = 'return';
      film.currentTime = returnAt;
      start();
    }

    function checkPosition() {
      const rect = film.getBoundingClientRect();
      const top = header.getBoundingClientRect().bottom;
      const available = Math.min(rect.height, window.innerHeight - top);
      const shown = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, top);
      const fraction = available > 0 ? Math.max(0, shown / available) : 0;
      // Start once after the automatic stop, when the visitor has scrolled
      // past the mill heading into the viewer.
      if (phase === 'waiting' && sheet.complete && !document.hidden && panel.getBoundingClientRect().bottom <= top
          && mill.getBoundingClientRect().top <= top - Math.min(120, (window.innerHeight - top) * .13)) {
        phase = 'away';
        if (!reduced.matches && sheet.naturalWidth && letter.animate) rollLetter(top);
      }
      const next = !document.hidden && fraction >= (visible ? .55 : .8);
      if (visible === next) return;
      visible = next;
      if (!visible) film.pause();
      else if (!manualPause && phase === 'away' && !crossing) bringBack();
      else if (!manualPause && (phase === 'intro' || phase === 'return')) start();
    }

    film.addEventListener('timeupdate', () => {
      if (phase !== 'intro' || manualPause) return;
      if (film.currentTime >= holdAt - 6 && !reduced.matches && !sheet.src) sheet.src = base + 'r6-o.webp';
      if (film.currentTime < holdAt) return;
      phase = 'waiting';
      film.pause();
      checkPosition();
      updateButtons();
    });
    film.addEventListener('ended', () => {
      phase = 'finished';
      updateButtons();
    });
    for (const event of ['play', 'pause', 'volumechange']) film.addEventListener(event, updateButtons);
    play.addEventListener('click', () => {
      manualPause = !film.paused;
      if (manualPause) return film.pause();
      if (phase === 'waiting' || phase === 'away') return bringBack();
      if (phase === 'finished') {
        phase = 'intro';
        film.currentTime = 0;
      }
      start();
    });
    sound.addEventListener('click', () => { film.muted = !film.muted; });
    reduced.addEventListener('change', () => {
      if (reduced.matches) {
        clearLetter();
        manualPause = true;
        film.pause();
      }
    });
    window.addEventListener('scroll', checkPosition, { passive: true });
    window.addEventListener('resize', checkPosition);
    window.addEventListener('pageshow', checkPosition);
    document.addEventListener('visibilitychange', checkPosition);
    updateButtons();
    controls.hidden = false;
    checkPosition();
  }
  if (document.getElementById('r6-film')) setupBanner();

  const atlas = document.getElementById('atlas');
  if(atlas) new IntersectionObserver(async ([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    try {
      const { mount } = await new Promise((resolve,reject)=>{
        const loader=document.createElement('script');
        loader.src=base+'atlas-3d/formnaro.js';
        loader.onload=()=>resolve(window.FormnaroViewer);
        loader.onerror=reject;
        document.head.append(loader);
      });
      await mount(document.getElementById('atlas-viewer'));
    } catch (error) {
      console.warn('ATLAS-5: 3D unavailable', error);
      atlas.replaceChildren(document.getElementById('atlas-fallback').content);
      atlas.setAttribute('aria-labelledby', 'atlas-legacy-title');
      startRecordingViewer();
    }
  }, { rootMargin: '400px 0px' }).observe(atlas);

  function startRecordingViewer() {
    // ATLAS-5: fünf Achsregler. Jede Achse ist in der Aufnahme als Abschnitt gespeichert:
    // Grundstellung -> Endlage + -> Grundstellung -> Endlage - -> Grundstellung (Sinusverlauf).
    const segs = [[0, 24], [24, 24], [48, 24], [72, 24], [96, 24], [120, 32]];
    const img = document.getElementById('frame'), imgB = document.getElementById('frame2');
    const readout = document.getElementById('readout'), play = document.getElementById('play');
    const icon = document.getElementById('playIcon'), playLabel = document.getElementById('playLabel');
    const sliders = [...document.querySelectorAll('.axis-range')];
    const src = i => base + 'atlas-5-frames/' + String(i).padStart(3, '0') + '.webp?v=3';
    const cache = [];
    const load = seg => { const [s, n] = segs[seg]; for (let i = s; i < s + n; i++) if (!cache[i]) { cache[i] = new Image(); cache[i].src = src(i); } };
    // Das letzte X-Bild wiederholt die Grundstellung.
    const xSteps = segs[0][1] - 1;
    const xPositions = Array.from({ length: xSteps }, (_, i) => Math.sin(2 * Math.PI * i / xSteps));
    const nearestXFrame = v => xPositions.reduce((best, position, i) =>
      Math.abs(position - v) < Math.abs(xPositions[best] - v) ? i : best, 0);

    // Bildposition (gebrochen) innerhalb eines Abschnitts für einen Reglerwert v in [-1, 1].
    const framePos = (seg, v) => {
      if (seg === 0) return nearestXFrame(v);
      const n = segs[seg][1], q = Math.asin(Math.max(-1, Math.min(1, Math.abs(v)))) / (2 * Math.PI) * (n - 1);
      return v >= 0 ? q : (n - 1) / 2 + q;
    };
    const showPos = (seg, p) => {
      if (seg === 0) {
        // Bei Querfahrt würde eine Überblendung den Fräskopf doppelt zeigen.
        imgB.style.opacity = '0';
        img.src = src(p);
        return;
      }
      const s = segs[seg][0], a = Math.floor(p), t = p - a;
      img.src = src(s + a);
      imgB.src = src(s + Math.min(a + 1, segs[seg][1] - 1));
      imgB.style.opacity = t.toFixed(2);
    };
    const label = i => document.querySelector(`label[for="ax-${i}"]`).textContent.trim();
    let timer = null, anim = null;
    const stopDemo = () => {
      clearInterval(timer); timer = null;
      icon.setAttribute('d', 'M3 1.5v11l9-5.5z'); playLabel.textContent = data.play;
    };
    // Andere Regler weich in die Grundstellung zurückfahren.
    const homeOthers = active => {
      cancelAnimationFrame(anim);
      const others = sliders.filter((r, i) => i !== active && +r.value !== 0);
      if (!others.length) return;
      const t0 = performance.now(), from = others.map(r => +r.value);
      const step = now => {
        const k = Math.min(1, (now - t0) / 250);
        others.forEach((r, j) => { r.value = Math.round(from[j] * (1 - k)); });
        if (k < 1) anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    };
    sliders.forEach((r, i) => r.addEventListener('input', () => {
      stopDemo(); load(i); homeOthers(i);
      const v = +r.value / 100;
      showPos(i, framePos(i, v));
      readout.textContent = v === 0 ? data.home : label(i) + ' ' + (v > 0 ? '+' : '−') + Math.abs(+r.value) + ' %';
    }));
    document.getElementById('home').addEventListener('click', () => {
      stopDemo(); sliders.forEach(r => { r.value = 0; }); showPos(0, 0); readout.textContent = data.home;
    });
    // "Alle Achsen vorführen": den gemeinsamen Abschnitt abspielen, Regler zeigen Grundstellung.
    const startDemo = () => {
      load(5); sliders.forEach(r => { r.value = 0; });
      icon.setAttribute('d', 'M2.5 1.5h3v11h-3zM8.5 1.5h3v11h-3z'); playLabel.textContent = data.pause;
      readout.textContent = data.axes[5];
      let f = 0;
      timer = setInterval(() => { f = (f + 1) % segs[5][1]; showPos(5, f); }, 80);
    };
    play.addEventListener('click', () => (timer ? stopDemo() : startDemo()));
    // Bilder erst laden, wenn die Fräse in Sichtweite kommt.
    new IntersectionObserver(([entry], obs) => {
      if (entry.isIntersecting) { segs.forEach((_, i) => load(i)); obs.disconnect(); }
    }, { rootMargin: '300px 0px' }).observe(img);
  }

  // Modi
  const tabs = [...document.querySelectorAll('.tab')];
  const setMode = (t, focus) => {
    tabs.forEach(x => { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; });
    const m = data.modes[t.dataset.mode];
    document.getElementById('p-mode').setAttribute('aria-labelledby', t.id);
    const im = document.getElementById('m-img'); im.src = base + m.img; im.alt = m.alt;
    document.getElementById('m-who').textContent = m.who;
    const list = document.getElementById('m-list'); list.replaceChildren(...m.list.map(s => { const li = document.createElement('li'); li.textContent = s; return li; }));
    const lv = document.getElementById('m-level');
    lv.replaceChildren(...[1, 2, 3, 4].map(i => { const sp = document.createElement('span'); if (i <= m.level) sp.className = 'on'; return sp; }), document.createTextNode(' ' + data.levelLabel));
    lv.setAttribute('aria-label', data.levelLabel + ' ' + m.level + ' / 4');
    const link = document.getElementById('m-link'); link.textContent = m.example; link.dataset.downloadEvent = 'download-' + m.href.split('/').pop().split('.')[0].toLowerCase(); link.href = m.href.startsWith('http') ? m.href : base + m.href;
    if (focus) t.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => setMode(t));
    t.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      setMode(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length], true);
    });
  });
  if(tabs.length)setMode(tabs[0]);

  // Vorher/Nachher
  document.querySelectorAll('.compare').forEach(cmp => {
    const cut = cmp.querySelector('input');
    cut.addEventListener('input', () => cmp.style.setProperty('--cut', cut.value + '%'));
  });
})();
