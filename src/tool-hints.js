// Press-and-hold hints for tool buttons. A hint appears only after the control was
// pressed without moving, so tapping and dragging keep working unchanged. The text
// comes from the given hintFor function; the element's own title stays untouched.
const HOLD_MS = 520;
const MOVE_TOLERANCE = 8;
const EDGE = 8;

export function installToolHints({
  root = document,
  hintFor,
  holdMs = HOLD_MS,
  moveTolerance = MOVE_TOLERANCE,
  enabled = () => true,
} = {}) {
  if (!root || typeof root.addEventListener !== 'function') {
    throw new TypeError('installToolHints braucht ein Dokument als root.');
  }
  if (typeof hintFor !== 'function') throw new TypeError('installToolHints braucht hintFor.');
  const doc = typeof root.createElement === 'function' ? root : root.ownerDocument,
    view = root.defaultView ?? doc?.defaultView ?? null,
    setTimer = typeof view?.setTimeout === 'function' ? view.setTimeout.bind(view) : setTimeout,
    clearTimer = typeof view?.clearTimeout === 'function' ? view.clearTimeout.bind(view) : clearTimeout,
    holder = root.body ?? root.documentElement ?? root;
  let bubble = null,
    timer = null,
    pressed = null;

  function allowed() {
    return Boolean(enabled());
  }
  function close() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    pressed = null;
    if (bubble) bubble.hidden = true;
  }
  function candidate(node) {
    const parent = (element) => element.parentElement ?? element.parentNode ?? null;
    for (let element = node; element && element !== root; element = parent(element)) {
      if (typeof element.getAttribute !== 'function') continue;
      const text = hintFor(element);
      if (typeof text === 'string' && text.trim()) return { element, text: text.trim() };
    }
    return null;
  }
  function host(element) {
    // Inside an open dialog the bubble has to live in the same top layer, otherwise
    // the dialog would cover it.
    return (typeof element.closest === 'function' ? element.closest('dialog[open]') : null) ?? holder;
  }
  function place(element) {
    const rect = element.getBoundingClientRect?.() ?? {},
      own = bubble.getBoundingClientRect?.() ?? {},
      width = Number(rect.width) || 0,
      height = Number(rect.height) || 0,
      bubbleWidth = Number(own.width) || 0,
      bubbleHeight = Number(own.height) || 0,
      viewportWidth = Number(view?.innerWidth) || 0,
      viewportHeight = Number(view?.innerHeight) || 0,
      left = Number(rect.left) || 0,
      top = Number(rect.top) || 0,
      bottom = Number(rect.bottom) || top + height;
    let x = left + width / 2 - bubbleWidth / 2,
      y = top - bubbleHeight - EDGE;
    if (y < EDGE) y = bottom + EDGE;
    if (viewportWidth) x = Math.min(x, viewportWidth - bubbleWidth - EDGE);
    if (viewportHeight) y = Math.min(y, viewportHeight - bubbleHeight - EDGE);
    bubble.style.left = Math.round(Math.max(x, EDGE)) + 'px';
    bubble.style.top = Math.round(Math.max(y, EDGE)) + 'px';
  }
  function show(element, text) {
    if (!bubble) {
      bubble = doc.createElement('div');
      bubble.className = 'tool-hint';
      bubble.hidden = true;
      bubble.setAttribute?.('aria-hidden', 'true');
    }
    const parent = host(element);
    if (bubble.parentNode !== parent) parent.appendChild(bubble);
    bubble.textContent = text;
    bubble.hidden = false;
    place(element);
  }
  function down(event) {
    if (!event || event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
    close();
    if (!allowed()) return;
    const found = candidate(event.target);
    if (!found) return;
    pressed = { ...found, x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 };
    timer = setTimer(() => {
      timer = null;
      if (!pressed || !allowed()) return;
      show(pressed.element, pressed.text);
    }, Math.max(0, Number(holdMs) || 0));
  }
  function move(event) {
    if (!pressed || !event) return;
    const dx = (Number(event.clientX) || 0) - pressed.x,
      dy = (Number(event.clientY) || 0) - pressed.y;
    if (Math.hypot(dx, dy) > moveTolerance) close();
  }
  const listeners = [
    ['pointerdown', down],
    ['pointermove', move],
    ['pointerup', close],
    ['pointercancel', close],
    ['scroll', close],
    ['contextmenu', close],
  ];
  for (const [type, handler] of listeners) root.addEventListener(type, handler, true);

  return {
    close,
    dispose() {
      close();
      for (const [type, handler] of listeners) root.removeEventListener(type, handler, true);
      if (bubble) {
        if (typeof bubble.remove === 'function') bubble.remove();
        else bubble.parentNode?.removeChild?.(bubble);
        bubble = null;
      }
    },
  };
}
