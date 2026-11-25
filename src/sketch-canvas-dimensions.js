import './sketch-canvas-dimensions.css';

const NS = 'http://www.w3.org/2000/svg';
const definitions = {
  x: ['X', 'Breite', 'Width'],
  y: ['Y', 'Höhe', 'Height'],
  radius: ['R', 'Radius', 'Radius'],
  length: ['L', 'Länge', 'Length'],
};
const formats = {
  de: new Intl.NumberFormat('de-DE', { maximumFractionDigits: 3 }),
  en: new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }),
};
const offset = 30;
const labelHeight = 28;
const hitHeight = 44;

const add = (p, v, factor = 1) => [p[0] + v[0] * factor, p[1] + v[1] * factor];
const midpoint = (a, b) => a.map((value, k) => (value + b[k]) / 2);
const polyline = (...points) => 'M ' + points.map((point) => point.join(' ')).join(' L ');

function direction(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  return length > 0.01 ? [dx / length, dy / length] : [1, 0];
}

function arrow(tip, forward) {
  const tail = add(tip, forward, -7);
  const normal = [-forward[1], forward[0]];
  return polyline(add(tail, normal, 3), tip, add(tail, normal, -3));
}

function bracket(from, to, normal, gap) {
  const a = add(from, normal, gap), b = add(to, normal, gap);
  const forward = direction(a, b);
  const hasRoomForArrows = Math.hypot(b[0] - a[0], b[1] - a[1]) >= 16;
  return {
    center: midpoint(a, b),
    guides: polyline(from, add(a, normal, 5)) + ' ' + polyline(to, add(b, normal, 5)),
    dimension: polyline(a, b) + (hasRoomForArrows ? ' ' + arrow(a, add([0, 0], forward, -1)) + ' ' + arrow(b, forward) : ''),
  };
}

function projectDimensions(a, b, values, width, height) {
  const results = {};
  const left = Math.min(a[0], b[0]), right = Math.max(a[0], b[0]);
  const top = Math.min(a[1], b[1]), bottom = Math.max(a[1], b[1]);
  const above = top >= offset + hitHeight / 2 + 4 || top >= height - bottom;
  const leftOfShape = left >= offset + 46 || left >= width - right;
  if (Number.isFinite(values.x)) {
    const y = above ? top : bottom;
    results.x = bracket([left, y], [right, y], [0, above ? -1 : 1], offset);
  }
  if (Number.isFinite(values.y)) {
    const x = leftOfShape ? left : right;
    results.y = bracket([x, top], [x, bottom], [leftOfShape ? -1 : 1, 0], offset);
  }
  if (Number.isFinite(values.length)) {
    const [x, y] = direction(a, b);
    const normal = add([0, 0], [-y, x], x >= 0 ? -1 : 1);
    results.length = bracket(a, b, normal, offset);
  }
  if (Number.isFinite(values.radius)) {
    const forward = direction(a, b);
    const leader = add(b, forward, 58);
    results.radius = {
      center: leader,
      guides: polyline(b, leader),
      dimension: polyline(a, b) + ' ' + arrow(b, forward),
    };
  }
  return results;
}

function setAttributes(node, values) {
  for (const [key, value] of Object.entries(values)) node.setAttribute(key, value);
}

function isPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

export function createSketchCanvasDimensions(board, { edit } = {}) {
  const make = (tag, className) => {
    const node = board.ownerDocument.createElementNS(NS, tag);
    node.classList.add(className);
    return node;
  };
  const layer = make('g', 'sketch-canvas-dimensions');
  let activeMeasurement;
  const rows = new Map(Object.entries(definitions).map(([key]) => {
    const group = make('g', 'sketch-canvas-dimension');
    const guides = make('path', 'sketch-canvas-dimension-guides');
    const line = make('path', 'sketch-canvas-dimension-line');
    const anchor = make('g', 'sketch-canvas-dimension-label');
    const hit = make('rect', 'sketch-canvas-dimension-hit');
    const badge = make('rect', 'sketch-canvas-dimension-badge');
    const text = make('text', 'sketch-canvas-dimension-text');
    setAttributes(badge, { y: -labelHeight / 2, height: labelHeight, rx: 5 });
    setAttributes(hit, { y: -hitHeight / 2, height: hitHeight });
    anchor.dataset.sketchCanvasDimension = key;
    for (const type of ['pointerdown', 'pointerup']) anchor.addEventListener(type, (event) => event.stopPropagation());
    const activate = (event) => {
      if (!activeMeasurement?.resize || !edit) return;
      event.preventDefault();
      event.stopPropagation();
      edit(anchor, key, activeMeasurement);
    };
    anchor.addEventListener('click', activate);
    anchor.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    anchor.append(hit, badge, text);
    group.append(guides, line, anchor);
    return [key, {group, guides, line, anchor, hit, badge, text}];
  }));

  function clear() {
    activeMeasurement = undefined;
    layer.remove();
  }

  function render(measurement) {
    const { start, end, values } = measurement ?? {};
    const transform = board.getScreenCTM();
    if (!isPoint(start) || !isPoint(end) || !values || !transform
        || !(Math.abs(transform.a * transform.d - transform.b * transform.c) > Number.EPSILON)) {
      clear();
      return;
    }
    const rect = board.getBoundingClientRect();
    const inverse = transform.inverse().translate(rect.left, rect.top);
    const matrix = [inverse.a, inverse.b, inverse.c, inverse.d, inverse.e, inverse.f];
    if (!matrix.every(Number.isFinite) || !rect.width || !rect.height) {
      clear();
      return;
    }
    // The annotation layer uses CSS-pixel units. CAD points are projected below,
    // so text and touch targets keep their size at any sketch zoom.
    layer.setAttribute('transform', 'matrix(' + matrix.join(' ') + ')');
    const project = ([x, y]) => [
      transform.a * x - transform.c * y + transform.e - rect.left,
      transform.b * x - transform.d * y + transform.f - rect.top,
    ];
    const data = projectDimensions(project(start), project(end), values, rect.width, rect.height);
    activeMeasurement = measurement;
    if (layer.parentNode !== board) board.append(layer);
    const language = board.ownerDocument.documentElement.lang.startsWith('en') ? 'en' : 'de';
    const editable = Boolean(measurement.resize && edit);
    for (const [key, row] of rows) {
      const annotation = data[key];
      if (!annotation) {
        row.group.remove();
        continue;
      }
      const {group, guides, line, anchor, badge, hit, text} = row;
      if (group.parentNode !== layer) layer.append(group);
      guides.setAttribute('d', annotation.guides);
      line.setAttribute('d', annotation.dimension);
      const [axis, name] = [definitions[key][0], definitions[key][language === 'en' ? 2 : 1]];
      const value = formats[language].format(values[key]);
      const title = axis + ' ' + value + ' mm';
      if (text.textContent !== title) text.textContent = title;
      const labelWidth = Math.max(56, text.getComputedTextLength() + 16);
      setAttributes(badge, { x: -labelWidth / 2, width: labelWidth });
      setAttributes(hit, { x: -(labelWidth + 8) / 2, width: labelWidth + 8 });
      const clamp = (value, size, half) => Math.min(Math.max(value, half), Math.max(half, size - half));
      const x = clamp(annotation.center[0], rect.width, labelWidth / 2 + 4);
      const y = clamp(annotation.center[1], rect.height, hitHeight / 2 + 3);
      anchor.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
      anchor.toggleAttribute('data-editable', editable);
      if (editable) {
        setAttributes(anchor, { role: 'button', tabindex: 0, 'aria-label': name + ' ' + value + ' mm' });
      } else {
        for (const attribute of ['role', 'tabindex', 'aria-label']) anchor.removeAttribute(attribute);
      }
    }
  }

  return { render, clear };
}
