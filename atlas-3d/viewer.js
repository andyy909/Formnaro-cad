import * as T from './three.js';
import { views, names, tr } from './views.js';
const V = T.Vector3,
  M = T.Matrix4,
  Q = T.Quaternion;
async function load() {
  const response = await fetch(new URL('./mill.bin', import.meta.url));
  if (!response.ok) throw Error('ATLAS-5 ' + response.status);
  const b = await response.arrayBuffer();
  const data = await new Response(
    new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer();
  const size = new DataView(data).getUint32(0, true);
  const { parts, axes } = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size)));
  const buf = data.slice(size + 4),
    map = new Map();
  const objects = parts.map(([[offset, n, t, lo, span], base, color, alpha, hidden], i) => {
    if (!map.has(offset)) {
      const raw = new Uint16Array(buf, offset, 3 * n),
        xyz = new Float32Array(raw.length);
      for (let j = 0; j < xyz.length; j++) xyz[j] = lo[j % 3] + (span[j % 3] * raw[j]) / 65535;
      const off = offset + 6 * n,
        tri = n > 65535 ? new Uint32Array(buf.slice(off, off + 12 * t)) : new Uint16Array(buf, off, 3 * t);
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(xyz, 3));
      g.setIndex(new T.BufferAttribute(tri, 1));
      g.computeVertexNormals();
      map.set(offset, g);
    }
    const mesh = new T.Mesh(map.get(offset), null);
    mesh.matrixAutoUpdate = false;
    return { i, mesh, color, alpha, hidden, base: new M().fromArray(base) };
  });
  return { objects, axes };
}
// Interpolate each rigid group around its own axis. Linear travel is the zero-angle case.
function pose(track, k, f) {
  const a = new M().fromArray(track[k]);
  if (!f) return a;
  const b = new M().fromArray(track[k + 1]),
    rel = b.clone().multiply(a.clone().invert());
  const q = new Q().setFromRotationMatrix(rel).normalize();
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const d = new V().setFromMatrixPosition(rel),
    v = new V(q.x, q.y, q.z),
    sn = v.length();
  const step = new M().makeRotationFromQuaternion(new Q().slerp(q, f));
  if (sn < 0.00001) return step.setPosition(d.multiplyScalar(f)).multiply(a);
  v.divideScalar(sn);
  const linear = v.clone().multiplyScalar(v.dot(d)),
    across = d.clone().sub(linear);
  const pivot = across
    .clone()
    .multiplyScalar(0.5)
    .addScaledVector(v.cross(across), (0.5 * q.w) / sn);
  return step.setPosition(pivot.clone().sub(pivot.applyMatrix4(step)).addScaledVector(linear, f)).multiply(a);
}
const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
// Mesh indices in mill.bin. Fade outer panels and their fittings, keeping drives and rails visible.
const covers = [
  [
    tr('Portal', 'Gantry'),
    tr('Blick auf den X-Antrieb', 'Reveal the X drive'),
    [9, 10, 11, 12, 13, 27, 34, ...range(69, 76), ...range(254, 261), ...range(266, 272), ...range(277, 280)],
  ],
  [
    tr('Spindelgehäuse', 'Spindle housing'),
    tr('Rotor und Spindellager', 'Rotor and spindle bearings'),
    [35, 36, 40, ...range(77, 80), ...range(281, 302), ...range(309, 316), 452],
  ],
  [
    tr('Rundtisch', 'Rotary table'),
    tr('Blick auf den Direktantrieb', 'Reveal the direct drive'),
    [59, 60, 61, 62, 67, ...range(120, 125), ...range(371, 374), 380, 448],
  ],
  [
    tr('Maschinenbett', 'Machine bed'),
    tr('Blick auf den Y-Vorschub', 'Reveal the Y feed screw'),
    [
      0,
      20,
      126,
      ...range(135, 143),
      ...range(147, 157),
      ...range(161, 164),
      206,
      ...range(333, 340),
      ...range(354, 357),
    ],
  ],
];

export async function mount(host) {
  if (!window.DecompressionStream) throw Error('No gzip support');
  const rr = new T.WebGLRenderer({ alpha: true, antialias: true });
  const root = host.attachShadow({ mode: 'open' });
  const $ = (s) => root.querySelector(s);
  root.innerHTML = `
 <link rel="stylesheet" href="${new URL('./viewer.css', import.meta.url)}">
 <div class="layout" inert>
  <div class="toolbar"><slot name="title"></slot><div class="tools"><button id="tour"></button><button id="demo"></button><button id="reset">${tr('Grundstellung', 'Home position')}</button></div></div>
  <aside aria-label="${tr('Ansichten', 'Views')}"></aside>
  <div id="stage">
   <div class="bar"><span id="label"></span><div class="actions"><button id="out">−</button><button id="in">+</button><button id="home">⛶</button></div></div>
   <div id="tip">${tr('Ziehen zum Drehen · Mausrad oder zwei Finger zum Zoomen', 'Drag to rotate · Scroll or pinch to zoom')}</div>
   <div id="loading" role="status">${tr('3D-Modell wird geladen …', 'Loading 3D model …')}</div>
  </div>
  <div class="covers" role="group" aria-labelledby="coverTitle">
   <strong id="coverTitle">${tr('Durchsichtig machen', 'Make transparent')}</strong>
  </div>
  <div class="info"><div class="line"><h3></h3><button id="play"></button></div>
   <p></p><div id="axislist"></div></div>
 </div>`;
  const stage = $('#stage'),
    play = $('#play'),
    tour = $('#tour'),
    demo = $('#demo');
  const scene = new T.Scene(),
    cam = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 50000);
  const stylesheet = $('link');
  const ready = new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = reject;
  });
  let index,
    view,
    axis,
    slider,
    frame,
    last,
    phase,
    mode,
    elapsed,
    visible = true;
  const buttons = [],
    sliders = new Map();
  const [model] = await Promise.all([load(), ready]).catch((error) => {
    rr.dispose();
    throw error;
  });
  rr.domElement.setAttribute('aria-label', tr('ATLAS-5 in 3D', '3D view of ATLAS-5'));
  stage.prepend(rr.domElement);
  cam.up.set(0, 0, 1);
  const controls = new T.OrbitControls(cam, rr.domElement);
  controls.minZoom = 0.42;
  controls.maxZoom = 14;
  controls.zoomToCursor = true;
  const draw = () => rr.render(scene, cam);
  controls.addEventListener('change', draw);
  scene.add(new T.HemisphereLight(0xfffcfa, 0xbfd2ef, 1.53));
  for (const [x, y, z, c, p] of [
    [-0.48, -0.61, 1, 0xfff6ea, 2.4],
    [0.65, 0.88, 0.57, 0xd4eaff, 2.8],
    [0.87, -0.47, 0.05, 0xc0e4ff, 1.2],
    [-1, 0.3, -0.25, 0xffd099, 0.42],
  ]) {
    const l = new T.DirectionalLight(c, p);
    l.position.set(x, y, z);
    scene.add(l);
  }
  function paint(i, color, alpha) {
    const m = new T.MeshStandardMaterial({
      color,
      roughness: 0.43,
      metalness: 0.18,
      side: T.DoubleSide,
      transparent: alpha < 1,
      opacity: alpha,
    });
    if ([63, 64, 447, 448, 452].includes(i)) m.flatShading = true;
    let code = '';
    if (index === 1 || (index === 0 && i === 450)) {
      if (i === 452)
        code =
          'vec2 a=p.xy-vec2(-35.,-112.);if(length(a)>24.1 || (a.y<5. && a.x> -15. && (p.z<434.||p.z>504.)))discard;if(p.z>434.&&p.z<504.){if(a.y< -11. && a.x> -14.)discard;diffuseColor.rgb=vec3(.86,.21,.038);}';
      if (i === 450)
        code =
          'vec2 a=vLocal.xy-vec2(-35.,-112.);if(vLocal.z>435.&&vLocal.z<503.){diffuseColor.rgb=vec3(.009,.41,.47);if(cos(atan(a.y,a.x)*10.)>.94)diffuseColor.rgb*=.5;}';
    }
    if (index === 2) {
      if (i === 447) m.color.set('#e17739');
      if (i === 448)
        code =
          'float r=length(p.xy);if(p.z> -3.4&&r>44.&&r<80.)discard;if(r>33.&&r<43.&&abs(vLocal.x)<1.&&vLocal.y< -55.)diffuseColor.rgb=vec3(.008,.33,.41);';
      if (i === 449) code = 'if(p.z> -1.)discard;if(length(p.xy)>46.)diffuseColor.rgb=vec3(.01,.46,.49);';
    }
    if (index === 5 && i === 389) m.color.set('#c89245');
    if (code) {
      m.customProgramCacheKey = () => code;
      m.onBeforeCompile = (s) => {
        s.vertexShader =
          'varying vec3 vLocal;varying vec3 worldPos;\n' +
          s.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvLocal=position;worldPos=(modelMatrix*vec4(position,1.)).xyz;',
          );
        const pos =
          index === 2
            ? 'vec3(worldPos.x,dot(worldPos-vec3(0.,-55.,215.),vec3(0.,.9781476,.2079117)),dot(worldPos-vec3(0.,-55.,215.),vec3(0.,-.2079117,.9781476)))'
            : 'worldPos';
        s.fragmentShader =
          'varying vec3 vLocal;varying vec3 worldPos;\n' +
          s.fragmentShader.replace(
            '#include <color_fragment>',
            '#include <color_fragment>\n{vec3 p=' + pos + ';' + code + '}',
          );
      };
    }
    return m;
  }
  const group = new T.Group();
  scene.add(group);
  let shown = [],
    wires = [];
  function size() {
    if (!view || !stage.clientWidth || !stage.clientHeight) return;
    const w = stage.clientWidth,
      h = stage.clientHeight,
      r = w / h,
      d = Math.max(view[6], view[7] / r) * 0.5;
    cam.left = -d * r;
    cam.right = d * r;
    cam.top = d;
    cam.bottom = -d;
    cam.updateProjectionMatrix();
    rr.setDrawingBufferSize(w, h, Math.min(2, devicePixelRatio));
    draw();
  }
  function home() {
    if (!view) return;
    controls.target.set(...view[4]);
    cam.position
      .set(...view[5])
      .normalize()
      .multiplyScalar(11000)
      .add(controls.target);
    cam.up.set(0, 0, 1);
    cam.zoom = 1;
    cam.lookAt(controls.target);
    controls.update();
    size();
  }
  for (const [name, title, click] of [
    ['in', tr('Vergrößern', 'Zoom in'), 1.25],
    ['out', tr('Verkleinern', 'Zoom out'), 0.8],
    ['home', tr('Ansicht einpassen', 'Fit view'), 0],
  ]) {
    const b = $('#' + name);
    b.title = title;
    b.setAttribute('aria-label', title);
    b.onclick = () => {
      if (!click) return home();
      cam.zoom = T.MathUtils.clamp(cam.zoom * click, 0.42, 14);
      cam.updateProjectionMatrix();
      draw();
    };
  }
  function position(value) {
    const a = model.axes[axis],
      s = T.MathUtils.clamp(((value - a.lo) / (a.hi - a.lo)) * a.N, 0, a.N),
      k = Math.floor(s);
    const mm = a.tracks.map((t) => pose(t, k, s - k));
    for (const o of shown) {
      const delta = mm[a.map[o.i]];
      o.mesh.matrix.copy(o.base);
      if (delta) o.mesh.matrix.premultiply(delta);
      o.mesh.matrixWorldNeedsUpdate = true;
    }
    wires.forEach((w, i) => {
      const [, diameter, list] = a.cables[i],
        p = list.length === 1 ? list[0] : list[Math.round(s)];
      if (w.last === p) return;
      const pts = [];
      for (let j = 0; j < p.length; j += 3) pts.push(new V(p[j], p[j + 1], p[j + 2]));
      w.geometry.dispose();
      w.geometry = new T.TubeGeometry(
        new T.CatmullRomCurve3(pts),
        Math.min(96, pts.length),
        diameter / 2,
        8,
        false,
      );
      w.last = p;
    });
    slider.value = value;
    slider.parentElement.querySelector('output').textContent = format(axis, value);
    draw();
  }
  function format(key, v) {
    return Math.round(v) + ('XYZ'.includes(key) ? ' mm' : '°');
  }
  function button(text, parent, click) {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = click;
    parent.append(b);
    return b;
  }
  function glass(k, on) {
    buttons[k].setAttribute('aria-pressed', String(on));
    if (index !== 0) return;
    for (const i of covers[k][2]) {
      const o = model.objects[i],
        m = o.mesh.material;
      m.transparent = on || o.alpha < 1;
      m.opacity = on ? 0.16 : o.alpha;
      m.depthWrite = !on;
      m.side = on ? T.FrontSide : T.DoubleSide;
      m.needsUpdate = true;
    }
  }
  covers.forEach(([name, hint], k) => {
    const b = button(name, $('.covers'), () => {
      glass(k, b.getAttribute('aria-pressed') !== 'true');
      draw();
    });
    b.title = hint;
    b.setAttribute('aria-pressed', 'false');
    buttons.push(b);
  });
  function select(key) {
    axis = key;
    for (const [k, input] of sliders) {
      const base = model.axes[k].base;
      input.value = base;
      input.parentElement.querySelector('output').textContent = format(k, base);
      input.parentElement.querySelector('button').setAttribute('aria-pressed', String(k === axis));
    }
    slider = sliders.get(axis);
    position(model.axes[axis].base);
    updateLabels();
  }
  function makeSlider(key) {
    const { lo, hi } = model.axes[key];
    const row = document.createElement('div');
    const b = button(key, row, () => {
      stop();
      select(key);
    });
    b.title = names[key];
    b.setAttribute('aria-label', key + ' · ' + names[key]);
    const label = document.createElement('label');
    label.textContent = names[key];
    label.htmlFor = 'slider-' + key;
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min: lo, max: hi, step: 0.1, id: label.htmlFor });
    input.setAttribute('aria-label', key + ' · ' + names[key]);
    input.oninput = () => {
      const value = +input.value;
      stop();
      if (axis !== key) select(key);
      position(value);
    };
    const out = document.createElement('output');
    out.htmlFor.add(input.id);
    row.append(label, input, out);
    sliders.set(key, input);
    return row;
  }
  function show(j) {
    index = j;
    view = views[j];
    for (const [k, b] of [...$('aside').children].entries()) b.setAttribute('aria-pressed', String(j === k));
    const tab = $('aside').children[j];
    if (tab.parentElement.scrollWidth > tab.parentElement.clientWidth)
      tab.parentElement.scrollLeft = tab.offsetLeft - tab.parentElement.offsetLeft - 3;
    for (const o of group.children) {
      o.material.dispose();
      if (o.last) o.geometry.dispose();
    }
    group.clear();
    shown = model.objects.filter((o) => !o.hidden && (!view[8] || view[8].includes(o.i)));
    for (const o of shown) {
      o.mesh.material = paint(o.i, o.color, o.alpha);
      group.add(o.mesh);
    }
    const keys = view[3].split(' ');
    wires =
      j === 0
        ? model.axes[keys[0]].cables.map(([c]) => {
            const mesh = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ color: c }));
            group.add(mesh);
            return mesh;
          })
        : [];
    $('.layout').classList.toggle('detail', j !== 0);
    if (!j)
      buttons.forEach((b, k) => {
        if (b.getAttribute('aria-pressed') === 'true') glass(k, true);
      });
    $('h3').textContent = view[0] + ' · ' + view[1];
    $('p').textContent = view[2];
    $('#label').textContent = 'ATLAS-5   /   ' + String(j + 1).padStart(2, '0') + ' — 06';
    sliders.clear();
    $('#axislist').replaceChildren(...keys.map(makeSlider));
    select(keys[0]);
    home();
  }
  function updateLabels() {
    for (const [b, key, title] of [
      [tour, 'tour', tr('Rundgang', 'Tour')],
      [demo, 'demo', tr('Alle Achsen vorführen', 'Run all axes')],
      [play, 'play', tr('Start', 'Play') + ' ' + axis],
    ]) {
      b.textContent = mode === key ? (key === 'play' ? 'Ⅱ Pause' : tr('■ Stopp', '■ Stop')) : '▶ ' + title;
      b.setAttribute('aria-pressed', String(mode === key));
    }
  }
  function stop() {
    mode = null;
    cancelAnimationFrame(frame);
    updateLabels();
  }
  function start(key) {
    const active = mode === key;
    stop();
    if (active) return;
    if (key !== 'play') show(0);
    mode = key;
    elapsed = 0;
    last = 0;
    const a = model.axes[axis];
    phase = Math.asin(T.MathUtils.clamp((2 * (+slider.value - a.lo)) / (a.hi - a.lo) - 1, -1, 1));
    updateLabels();
    frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    const dt = last && visible && !document.hidden ? Math.min(0.12, (now - last) / 1000) : 0;
    last = now;
    elapsed += dt;
    if (mode === 'demo' || mode === 'tour') {
      if (elapsed >= 6) {
        elapsed = 0;
        if (mode === 'tour') {
          if (index === views.length - 1) {
            stop();
            show(0);
            return;
          }
          show(index + 1);
        } else {
          const keys = [...sliders.keys()];
          if (axis === keys.at(-1)) {
            stop();
            select(keys[0]);
            return;
          }
          select(keys[keys.indexOf(axis) + 1]);
        }
      }
      // Start and finish each pass at the saved CAD position.
      const a = model.axes[axis],
        t = elapsed / 6;
      const fullSweep = a.base === a.lo;
      const peak = fullSweep || t < 0.5 ? a.hi : a.lo;
      position(a.base + (peak - a.base) * Math.sin((fullSweep ? 1 : 2) * Math.PI * t) ** 2);
    } else {
      const a = model.axes[axis];
      phase += (dt * Math.PI) / (axis === 'X' ? 13 : 5.5);
      position(a.lo + (a.hi - a.lo) * (0.5 + 0.5 * Math.sin(phase)));
    }
    frame = requestAnimationFrame(tick);
  }
  play.onclick = () => start('play');
  tour.onclick = () => start('tour');
  demo.onclick = () => start('demo');
  $('#reset').onclick = () => {
    stop();
    buttons.forEach((_, k) => glass(k, false));
    select(axis);
    home();
  };
  views.forEach(([title, sub], i) => {
    const b = button('', $('aside'), () => {
      stop();
      show(i);
    });
    b.className = 'opt';
    b.innerHTML = '<img alt=""><span>' + title + '<small>' + sub + '</small></span>';
    b.firstChild.src = new URL('./view' + i + '.webp', import.meta.url);
  });
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) requestAnimationFrame(draw);
  }).observe(stage);
  let resizeFrame;
  // Redraw after the resized WebGL buffer has reached the compositor.
  new ResizeObserver(() => {
    size();
    clearTimeout(resizeFrame);
    resizeFrame = setTimeout(draw, 120);
  }).observe(stage);
  show(0);
  $('#loading').hidden = true;
  $('.layout').inert = false;
}
