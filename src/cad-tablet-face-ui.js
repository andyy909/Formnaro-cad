import {BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial} from 'three';

function markFace(object, faceIndex) {
  const geometry = object.geometry;
  const groups = geometry?.userData.cadFaceGroups;
  const positions = geometry?.getAttribute('position');
  if (!positions || !geometry.index || !groups) return null;
  const vertices = [];
  for (let group = 0; group < groups.length; group += 3) {
    if (groups[group + 2] !== faceIndex) continue;
    for (let i = groups[group]; i < groups[group] + groups[group + 1]; i++) {
      const index = geometry.index.getX(i);
      vertices.push(positions.getX(index), positions.getY(index), positions.getZ(index));
    }
  }
  if (!vertices.length) return null;
  const overlay = new BufferGeometry();
  overlay.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
  return new Mesh(overlay, new MeshBasicMaterial({
    color: 0x00bcd4, transparent: true, opacity: 0.55, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }));
}

function clearMark(mark) {
  if (!mark) return;
  mark.removeFromParent();
  mark.geometry.dispose();
  mark.material.dispose();
}

export function createCadTabletFaceUI({
  host, desktop, controller, view, ready, preparePick, pair, paired, partForHit, hasParts, canReplaceReturned, openReturned, toast, t,
}) {
  if (!host || !desktop?.beginTabletTransfer || !desktop.tabletFaceSketchRecipients) return null;

  const controls = document.createElement('div');
  controls.id = 'tablet-face-controls';
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'tablet-face-sketch';
  button.className = 'primary';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.id = 'tablet-face-cancel';
  cancel.onclick = stop;
  const picker = document.createElement('select');
  picker.hidden = true;
  picker.setAttribute('aria-label', t('Tablet für Flächenskizze'));
  controls.append(picker, button, cancel);
  host.append(controls);

  let recipients = [];
  let selection;
  let preparing = false;
  let sending = false;
  let pending;
  let recipientSignature = '';
  const returned = [];

  function refresh() {
    const connected = recipients.length > 0;
    const available = connected && hasParts();
    const count = selection?.faces.size ?? 0;
    controls.classList.toggle('picking', !!selection);
    picker.hidden = recipients.length < 2;
    picker.disabled = !!selection || preparing || sending || !!pending;
    cancel.hidden = !selection;
    cancel.disabled = sending;
    if (cancel.textContent !== t('Abbrechen')) cancel.textContent = t('Abbrechen');
    button.disabled = preparing || sending || !!pending || (connected && !available) ||
      (!!selection && (!count || selection.running));
    const label = !connected ? t('Tablet koppeln') : !selection ? t('Flächen ans Tablet') :
      count === 0 ? t('Flächen anklicken') : count === 1 ? t('1 Fläche senden') : t('Flächen senden') + ' (' + count + ')';
    if (button.textContent !== label) button.textContent = label;
    if (connected) {
      button.removeAttribute('aria-haspopup');
    } else {
      button.setAttribute('aria-haspopup', 'dialog');
    }
    button.title = !connected ? t('QR-Code auf dem PC anzeigen') :
      !available ? t('Öffne ein Modell mit einer sichtbaren CAD-Fläche.') : selection
      ? [...selection.faces.values()].map(({packet}) => packet.name).join('\n') ||
        t('Ebene CAD-Flächen anklicken. Ein zweiter Klick entfernt die Fläche aus der Auswahl.')
      : t('Ebene CAD-Flächen als bearbeitbare Skizzen ans Tablet senden');
  }

  function stop() {
    if (!selection) return;
    selection.abort.abort();
    for (const {mark} of selection.faces.values()) clearMark(mark);
    selection = null;
    view.setInteraction(null);
    view.invalidate('tablet-face-selection');
    refresh();
  }

  function isCurrent(job) {
    return job === selection && job.scope === controller.projectScope() &&
      job.revision === controller.revision();
  }

  async function pick(ray, _event, hit) {
    const job = selection;
    if (!job || job.running || sending || !isCurrent(job)) return;
    const part = partForHit(hit);
    if (!part) {
      toast(t('Bitte eine sichtbare ebene CAD-Fläche anklicken.'));
      return;
    }
    job.running = true;
    refresh();
    const options = {signal: job.abort.signal};
    try {
      const camera = view.camera();
      camera.updateMatrixWorld(true);
      const axes = camera.matrixWorld.elements;
      const viewAxes = {right: axes.slice(0, 3), up: axes.slice(4, 7)};
      const face = await controller.query('rayPick', {ray, ids: [part.id], withGeometryDigest: true}, options);
      if (!isCurrent(job)) return;
      if (!face) throw Error(t('Keine CAD-Fläche getroffen.'));
      const key = JSON.stringify([part.id, face.faceIndex]);
      const chosen = job.faces.get(key);
      if (chosen) {
        job.faces.delete(key);
        clearMark(chosen.mark);
        view.invalidate('tablet-face-selection');
        return;
      }
      if (job.faces.size >= 32) throw Error(t('Zwischen 1 und 32 Flächen pro Sendevorgang auswählen.'));
      const {sketch, frame} = await controller.query(
        'tabletFaceSketch', {nodeId: part.id, faceIndex: face.faceIndex, viewAxes}, options,
      );
      if (!isCurrent(job) || partForHit(hit)?.id !== part.id) return;
      const suffix = ' · Fläche ' + face.faceIndex;
      const packet = {
        name: part.name.slice(0, 200 - suffix.length) + suffix,
        sketch, frame, opening: job.scope,
        binding: {targetId: part.id, point: face.point, normal: face.normal, geometryDigest: face.geometryDigest},
      };
      const mark = markFace(hit.object, face.faceIndex);
      if (mark) {
        hit.object.add(mark);
        view.invalidate('tablet-face-selection');
      }
      job.faces.set(key, {packet, mark});
    } catch (error) {
      if (error.name !== 'AbortError' && isCurrent(job)) toast(error.message);
    } finally {
      job.running = false;
      refresh();
    }
  }

  async function send(job) {
    if (job.running || sending || !job.faces.size) return;
    if (!isCurrent(job)) {
      stop();
      toast(t('Das Modell wurde geändert. Flächen erneut auswählen.'));
      return;
    }
    try {
      ready();
      sending = true;
      refresh();
      const faces = [...job.faces.values()].map(({packet}) => packet);
      const {id} = await desktop.queueTabletFaceSketches({recipientId: job.recipientId, faces});
      pending = {id, recipientId: job.recipientId, count: faces.length, expires: Date.now() + 5 * 60 * 1000};
      stop();
      toast(t(faces.length === 1 ? 'Flächenskizze wartet auf das Tablet …' : 'Flächenskizzen warten auf das Tablet …'));
    } catch (error) {
      toast(error.message);
    } finally {
      sending = false;
      refresh();
    }
  }

  button.onclick = async () => {
    if (selection) {
      return send(selection);
    }
    const recipientId = picker.value;
    try {
      ready();
      if (!recipients.length) {
        pair();
        return;
      }
      if (!recipients.some(item => item.recipientId === recipientId)) return;
      preparing = true;
      refresh();
      const scope = controller.projectScope();
      await preparePick();
      if (scope !== controller.projectScope()) return;
      ready();
      selection = {recipientId, scope: controller.projectScope(), revision: controller.revision(),
        abort: new AbortController(), running: false, faces: new Map()};
      view.setInteraction(pick);
      refresh();
      toast(t('Ebene CAD-Flächen anklicken. Ein zweiter Klick entfernt die Fläche aus der Auswahl.'));
    } catch (error) {
      toast(error.message);
    } finally {
      preparing = false;
      refresh();
    }
  };

  function openNextReturn() {
    while (returned.length && returned[0].opening !== controller.projectScope()) returned.shift();
    if (!returned.length || selection || preparing || sending) return;
    if (!canReplaceReturned(returned[0])) {
      try { ready(); }
      catch { return; }
    }
    openReturned(returned.shift());
  }

  async function poll() {
    try { openNextReturn(); }
    catch (error) { toast(error.message); }
    try {
      const hadRecipient = recipients.length > 0;
      recipients = await desktop.tabletFaceSketchRecipients();
      if (!hadRecipient && recipients.length) paired();
      if (selection && (!hasParts() || selection.scope !== controller.projectScope() ||
        selection.revision !== controller.revision() ||
        !recipients.some(item => item.recipientId === selection.recipientId))) stop();
      const devices = recipients.map(({recipientId, name}) => [recipientId, name]);
      const signature = JSON.stringify(devices);
      if (signature !== recipientSignature) {
        const selected = picker.value;
        picker.replaceChildren(...devices.map(([id, name]) => new Option(name, id)));
        if (devices.some(([id]) => id === selected)) picker.value = selected;
        recipientSignature = signature;
      }
      if (pending && recipients.some(item => item.recipientId === pending.recipientId && item.receipt === pending.id)) {
        toast(t(pending.count === 1 ? 'Flächenskizze ist auf dem Tablet angekommen.' :
          'Alle gesendeten Flächenskizzen sind auf dem Tablet angekommen.'));
        pending = null;
      } else if (pending && Date.now() >= pending.expires) {
        toast(t(pending.count === 1 ? 'Das Tablet hat den Empfang der Flächenskizze nicht bestätigt.' :
          'Das Tablet hat den Empfang der Auswahl nicht vollständig bestätigt.'));
        pending = null;
      }
      refresh();
    } catch {
      recipients = [];
      stop();
      refresh();
    } finally {
      setTimeout(poll, 400);
    }
  }
  refresh();
  void poll();
  return {stop, receiveReturned(imported) {
    if (returned.length >= 8) throw Error(t('Am PC warten bereits mehrere Flächenskizzen.'));
    returned.push(imported);
    openNextReturn();
    return {status: returned.includes(imported) ? 'queued' : 'opened'};
  }};
}
