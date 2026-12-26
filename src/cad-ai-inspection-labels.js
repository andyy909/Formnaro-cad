import * as THREE from 'three';

// A centroid can lie inside a bore, behind a neighboring part or behind the
// clipping plane. Pick an actual visible sample instead, using a small ID pass.
export function labelSamples(bytes, side) {
  const regions = new Map();
  function slotAt(x, y) {
    if (x < 0 || y < 0 || x >= side || y >= side) return 0;
    const p = 4 * ((side - 1 - y) * side + x);
    return bytes[p] + 256 * bytes[p + 1];
  }
  function eachPixel(visit) {
    for (let i = 0; i < side * side; i++) {
      const slot = bytes[4 * i] + 256 * bytes[4 * i + 1];
      if (slot) visit(slot, i % side, side - 1 - Math.floor(i / side));
    }
  }
  eachPixel((slot, x, y) => {
    if (!regions.has(slot)) regions.set(slot, { slot, total: 0, sx: 0, sy: 0, d2: Infinity });
    const p = regions.get(slot);
    p.total++;
    p.sx += x;
    p.sy += y;
  });
  eachPixel((slot, x, y) => {
    const p = regions.get(slot);
    // Prefer points with room for the badge over a centroid near a silhouette.
    let rim = 0;
    while (
      rim < 9 &&
      slotAt(x + rim + 1, y) === slot &&
      slotAt(x - rim - 1, y) === slot &&
      slotAt(x, y + rim + 1) === slot &&
      slotAt(x, y - rim - 1) === slot
    )
      rim++;
    const d2 = (x - p.sx / p.total) ** 2 + (y - p.sy / p.total) ** 2 - rim * side * 2;
    if (d2 < p.d2) {
      p.x = (x + 0.5) / side;
      p.y = (y + 0.5) / side;
      p.d2 = d2;
    }
  });
  return [...regions.values()];
}

export function visibleLabels(renderer, scene, camera, objects, nodes, size, focusId) {
  const side = 384;
  const target = new THREE.WebGLRenderTarget(side, side, { stencilBuffer: true });
  const oldBackground = scene.background,
    originals = new Map();
  const materials = new Map();
  const bytes = new Uint8Array(side * side * 4);
  const solidTags = new Map();
  function capture() {
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, side, side, bytes);
    return labelSamples(bytes, side);
  }
  try {
    scene.background = new THREE.Color(0);
    renderer.setRenderTarget(target);
    for (const { mesh, slot } of objects) {
      const key = slot + ':' + !!mesh.material.clippingPlanes + ':' + !!mesh.material.stencilWrite;
      if (!materials.has(key))
        materials.set(
          key,
          new THREE.MeshBasicMaterial({
            color: new THREE.Color().setRGB((slot % 256) / 255, Math.floor(slot / 256) / 255, 0),
            side: THREE.DoubleSide,
            clippingPlanes: mesh.material.clippingPlanes,
            stencilWrite: mesh.material.stencilWrite,
            stencilFunc: mesh.material.stencilFunc,
            stencilRef: mesh.material.stencilRef,
            stencilWriteMask: mesh.material.stencilWriteMask,
          }),
        );
      originals.set(mesh, mesh.material);
      mesh.visible = !mesh.material.transparent;
      mesh.material = materials.get(key);
    }
    for (const sample of capture()) solidTags.set(sample.slot, sample);
    if (objects.some(({ mesh }) => !mesh.visible)) {
      for (const { mesh } of objects) mesh.visible = true;
      for (const sample of capture()) if (!solidTags.has(sample.slot)) solidTags.set(sample.slot, sample);
    }
  } finally {
    for (const [mesh, material] of originals) {
      mesh.material = material;
      mesh.visible = true;
    }
    scene.background = oldBackground;
    renderer.setRenderTarget(null);
    target.dispose();
    for (const m of materials.values()) m.dispose();
  }
  const scores = (tag) => (nodes[tag.slot - 1].id === focusId ? Infinity : tag.total);
  const labels = [];
  for (const sample of [...solidTags.values()].sort((a, b) => scores(b) - scores(a))) {
    const node = nodes[sample.slot - 1];
    const x = sample.x * size,
      y = sample.y * size;
    const px = Math.min(size - 15, Math.max(15, x)),
      py = Math.min(size - 15, Math.max(15, y));
    if (labels.some((l) => Math.hypot(l.x - px, l.y - py) < 31)) continue;
    labels.push({ number: labels.length + 1, rootId: node.id, name: node.name, x: Math.round(px), y: Math.round(py) });
    if (labels.length >= Math.min(24, Math.floor((size - 48) / 34))) break;
  }
  return labels;
}

export function drawInspectionLabels(ctx, labels, size) {
  ctx.fillStyle = '#182e42';
  ctx.fillRect(size, 0, ctx.canvas.width - size, size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#91b6cc';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText('BAUTEILE IM BILD', size + 16, 23);
  for (const { number, x, y, name, rootId } of labels) {
    const row = 24 + 34 * number;
    for (const [cx, cy] of [
      [x, y],
      [size + 25, row],
    ]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#152a3a';
      ctx.stroke();
      ctx.fillStyle = '#ffcb6e';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#152a3a';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText(String(number), cx, cy + 0.5);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f0f7ff';
    ctx.font = '15px sans-serif';
    const text = String(name || rootId)
      .replace(/[\r\n\t]/g, ' ')
      .slice(0, 100);
    let line = text;
    while (ctx.measureText(line).width > 270) line = line.slice(0, -1);
    ctx.fillText(line + (line.length < text.length ? '…' : ''), size + 48, row);
  }
}
