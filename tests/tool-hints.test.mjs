import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pcToolHint } from '../src/tool-hint-texts.js';
import { installToolHints } from '../src/tool-hints.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeElement(tag, ownerDocument) {
  const element = {
    tagName: tag.toUpperCase(),
    attributes: {},
    children: [],
    className: '',
    dataset: {},
    hidden: false,
    ownerDocument,
    parentElement: null,
    parentNode: null,
    rect: { left: 0, top: 0, width: 0, height: 0 },
    style: {},
    textContent: '',
    title: '',
    getAttribute(name) {
      return name in this.attributes ? this.attributes[name] : null;
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getBoundingClientRect() {
      const { left, top, width, height } = this.rect;
      return { left, top, width, height, right: left + width, bottom: top + height };
    },
    matches() {
      return false;
    },
    closest(selector) {
      for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
      return null;
    },
    appendChild(child) {
      child.parentNode?.removeChild(child);
      this.children.push(child);
      child.parentNode = this;
      child.parentElement = this;
      return child;
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      child.parentNode = null;
      child.parentElement = null;
    },
    remove() {
      this.parentNode?.removeChild(this);
    },
  };
  return element;
}

function fakeDocument({ width = 1200, height = 800, bubbleRect } = {}) {
  const listeners = new Map();
  const document = {
    defaultView: { innerWidth: width, innerHeight: height },
    documentElement: { lang: 'de' },
    addEventListener(type, handler, options) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ handler, capture: options === true || Boolean(options?.capture) });
    },
    removeEventListener(type, handler, options) {
      const capture = options === true || Boolean(options?.capture),
        entries = listeners.get(type) ?? [],
        index = entries.findIndex((entry) => entry.handler === handler && entry.capture === capture);
      if (index >= 0) entries.splice(index, 1);
    },
    createElement(tag) {
      const element = fakeElement(tag, document);
      if (bubbleRect) element.rect = { ...bubbleRect };
      return element;
    },
    dispatch(type, event = {}) {
      for (const { handler } of [...(listeners.get(type) ?? [])]) handler(event);
      return event;
    },
    listenerCount() {
      return [...listeners.values()].reduce((sum, entries) => sum + entries.length, 0);
    },
  };
  document.body = fakeElement('body', document);
  return document;
}

function button(root, { left = 100, top = 200, width = 44, height = 44, layoutKey = 'save' } = {}) {
  const element = fakeElement('button', root);
  element.rect = { left, top, width, height };
  if (layoutKey) element.dataset.layoutKey = layoutKey;
  root.body.appendChild(element);
  return element;
}

function press(root, target, { x = 110, y = 210, buttonNumber = 0, isPrimary = true } = {}) {
  return root.dispatch('pointerdown', {
    target,
    clientX: x,
    clientY: y,
    button: buttonNumber,
    isPrimary,
    preventDefault() {
      throw new Error('Werkzeughinweise dürfen die Bedienung nicht blockieren.');
    },
    stopPropagation() {
      throw new Error('Werkzeughinweise dürfen die Bedienung nicht blockieren.');
    },
  });
}

const bubble = (root) => root.body.children.find((child) => child.className === 'tool-hint') ?? null;

test('a held control shows its hint and keeps the existing title', async () => {
  const root = fakeDocument({ bubbleRect: { left: 0, top: 0, width: 200, height: 40 } }),
    save = button(root),
    hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  save.title = 'Speichern (Strg+S)';
  const expected = pcToolHint(save);
  assert.match(expected, /Speichert das vollständige Projekt/);
  assert.notEqual(expected, save.title);

  press(root, save);
  assert.equal(bubble(root), null, 'Hinweis erscheint sofort statt erst beim Halten');
  await wait(20);
  const tip = bubble(root);
  assert.ok(tip, 'kein Hinweis nach dem Halten');
  assert.equal(tip.hidden, false);
  assert.equal(tip.textContent, expected);
  assert.equal(tip.getAttribute('aria-hidden'), 'true', 'Hinweis wird doppelt vorgelesen');
  assert.equal(save.title, 'Speichern (Strg+S)', 'title wurde verändert');
  hints.dispose();
});

test('the hint sits above the control and stays inside the window', async () => {
  const placed = fakeDocument({ bubbleRect: { left: 0, top: 0, width: 200, height: 40 } }),
    middle = button(placed),
    hints = installToolHints({ root: placed, hintFor: pcToolHint, holdMs: 5 });
  press(placed, middle);
  await wait(20);
  const tip = bubble(placed);
  assert.equal(tip.style.left, '22px');
  assert.equal(tip.style.top, '152px');
  hints.dispose();

  const corner = fakeDocument({ bubbleRect: { left: 0, top: 0, width: 200, height: 40 } }),
    topLeft = button(corner, { left: 0, top: 10, width: 20, height: 20, layoutKey: 'undo' }),
    cornerHints = installToolHints({ root: corner, hintFor: pcToolHint, holdMs: 5 });
  press(corner, topLeft, { x: 5, y: 15 });
  await wait(20);
  const topLeftTip = bubble(corner);
  assert.equal(topLeftTip.style.top, '38px', 'Hinweis ragt oben heraus statt unter dem Werkzeug');
  assert.equal(topLeftTip.style.left, '8px', 'Hinweis ragt links heraus');

  const edge = fakeDocument({ bubbleRect: { left: 0, top: 0, width: 200, height: 40 } }),
    bottomRight = button(edge, { left: 1180, top: 780, width: 20, height: 20, layoutKey: 'redo' }),
    edgeHints = installToolHints({ root: edge, hintFor: pcToolHint, holdMs: 5 });
  press(edge, bottomRight, { x: 1190, y: 790 });
  await wait(20);
  const edgeTip = bubble(edge);
  assert.equal(edgeTip.style.left, '992px');
  assert.equal(edgeTip.style.top, '732px');
  hints.dispose();
  cornerHints.dispose();
  edgeHints.dispose();
});

test('moving, releasing, scrolling and closing hide the hint and cancel a pending one', async () => {
  const root = fakeDocument(),
    save = button(root),
    hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  press(root, save);
  root.dispatch('pointermove', { target: save, clientX: 111, clientY: 215 });
  await wait(20);
  assert.equal(bubble(root).hidden, false, 'Fingerzittern innerhalb der Toleranz verhinderte den Hinweis');

  press(root, save);
  root.dispatch('pointermove', { target: save, clientX: 109, clientY: 219 });
  await wait(20);
  assert.equal(bubble(root).hidden, true, 'Bewegung über die Toleranz zeigt noch einen Hinweis');

  press(root, save);
  await wait(20);
  assert.equal(bubble(root).hidden, false);
  root.dispatch('pointermove', { target: save, clientX: 140, clientY: 250 });
  assert.equal(bubble(root).hidden, true, 'Ziehen lässt den Hinweis stehen');

  press(root, save);
  await wait(20);
  root.dispatch('pointerup', { target: save });
  assert.equal(bubble(root).hidden, true);
  press(root, save);
  await wait(20);
  root.dispatch('scroll', {});
  assert.equal(bubble(root).hidden, true);
  press(root, save);
  await wait(20);
  root.dispatch('contextmenu', { target: save });
  assert.equal(bubble(root).hidden, true);

  press(root, save);
  hints.close();
  await wait(20);
  assert.equal(bubble(root).hidden, true, 'close() ließ den wartenden Hinweis erscheinen');
  hints.dispose();
});

test('enabled() suppresses hints before and during the hold', async () => {
  const root = fakeDocument(),
    save = button(root);
  let open = false;
  const hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5, enabled: () => open });
  press(root, save);
  await wait(20);
  assert.equal(bubble(root), null, 'Hinweis im Layout-Bearbeitungsmodus');

  open = true;
  press(root, save);
  open = false;
  await wait(20);
  assert.equal(bubble(root), null, 'Hinweis erschien nach dem Abschalten');

  open = true;
  press(root, save);
  await wait(20);
  assert.equal(bubble(root).hidden, false);
  hints.dispose();
});

test('right click, a second finger and controls without a hint stay untouched', async () => {
  const root = fakeDocument(),
    save = button(root),
    hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  press(root, save, { buttonNumber: 2 });
  await wait(20);
  assert.equal(bubble(root), null, 'Rechtsklick zeigt einen Hinweis');
  press(root, save, { isPrimary: false });
  await wait(20);
  assert.equal(bubble(root), null, 'zweiter Finger zeigt einen Hinweis');

  const plain = button(root, { layoutKey: '' });
  press(root, plain);
  await wait(20);
  assert.equal(bubble(root), null, 'Werkzeug ohne Text zeigt einen leeren Hinweis');
  hints.dispose();
});

test('an inner span uses the hint of its control and title stays a fallback', async () => {
  const root = fakeDocument(),
    undo = button(root, { layoutKey: 'undo' }),
    span = fakeElement('span', root);
  undo.appendChild(span);
  const hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  press(root, span);
  await wait(20);
  assert.equal(bubble(root).textContent, pcToolHint(undo));
  hints.dispose();

  const fallback = fakeDocument(),
    custom = button(fallback, { layoutKey: '' });
  custom.attributes.title = 'Eigener Titel';
  const fallbackHints = installToolHints({ root: fallback, hintFor: pcToolHint, holdMs: 5 });
  press(fallback, custom);
  await wait(20);
  assert.equal(bubble(fallback).textContent, 'Eigener Titel');
  fallbackHints.dispose();
});

test('a hint inside an open dialog stays in the dialog and its top layer', async () => {
  const root = fakeDocument(),
    dialog = fakeElement('dialog', root),
    save = button(root);
  dialog.matches = (selector) => selector === 'dialog[open]';
  dialog.appendChild(save);
  root.body.appendChild(dialog);
  const hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  press(root, save);
  await wait(20);
  assert.equal(bubble(root), null);
  const tip = dialog.children.find((child) => child.className === 'tool-hint');
  assert.ok(tip, 'Hinweis liegt hinter dem Dialog');
  assert.equal(tip.hidden, false);
  hints.dispose();
});

test('the installer listens in the capture phase, blocks nothing and disposes cleanly', async () => {
  const root = fakeDocument(),
    save = button(root),
    hints = installToolHints({ root, hintFor: pcToolHint, holdMs: 5 });
  assert.equal(root.listenerCount(), 6);
  press(root, save);
  root.dispatch('pointermove', { target: save, clientX: 130, clientY: 230 });
  root.dispatch('pointerup', { target: save });
  hints.dispose();
  assert.equal(root.listenerCount(), 0);
  assert.equal(bubble(root), null, 'Hinweis blieb nach dispose im Dokument');
  press(root, save);
  await wait(20);
  assert.equal(bubble(root), null, 'Listener leben nach dispose weiter');
});

test('the PC window installs the hints once at start, without the layout editor', () => {
  const source = readFileSync(new URL('../src/cad-main.js', import.meta.url), 'utf8');
  assert.match(source, /import '\.\/tool-hints\.css';/);
  assert.match(source, /import \{installToolHints\} from '\.\/tool-hints\.js';/);
  assert.match(source, /import \{pcToolHint\} from '\.\/tool-hint-texts\.js';/);
  assert.equal([...source.matchAll(/installToolHints\(/g)].length, 1, 'Hinweise werden mehrfach oder gar nicht eingebunden');
  assert.match(source, /installToolHints\(\{hintFor:pcToolHint,enabled:\(\)=>!layoutUI\.isActive\(\)\}\)/);
});
