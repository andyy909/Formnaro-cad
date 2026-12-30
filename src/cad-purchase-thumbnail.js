import { Vector3, Matrix4, Box3 } from 'three';
// Orthographic CPU raster. Only the small RGBA buffer survives the import.
// The same view is used for generated envelopes and local manufacturer's files.
export function purchasePixels(records, size = 256) {
  const right = new Vector3(1, 0.75, 0).normalize(),
    toward = new Vector3(0.75, -1, 0.87).normalize();
  const up = new Vector3().crossVectors(toward, right);
  const view = new Matrix4().makeBasis(right, up, toward).transpose(),
    bounds = new Box3();
  const light = new Vector3(-0.4, 0.65, 0.7).normalize(),
    v = new Vector3();
  const meshes = [];
  let budget = 1500000;
  for (const { mesh, transform, color } of records) {
    if (!mesh?.vertices) continue;
    budget -= mesh.triangles.length / 3;
    if (budget < 0) throw Error('Zu viele Dreiecke für das Vorschaubild.');
    const m = view.clone().multiply(new Matrix4().fromArray(transform)),
      points = new Float32Array(mesh.vertices.length);
    for (let i = 0; i < points.length; i += 3) {
      v.fromArray(mesh.vertices, i).applyMatrix4(m);
      bounds.expandByPoint(v);
      v.toArray(points, i);
    }
    meshes.push({
      points,
      indices: mesh.triangles,
      color: /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : 0x829bb2,
    });
  }
  if (bounds.isEmpty()) throw Error('Keine sichtbare Geometrie.');
  const center = bounds.getCenter(new Vector3()),
    span = bounds.getSize(new Vector3()),
    scale = (size * 0.84) / Math.max(span.x, span.y, 0.001);
  const data = new Uint8ClampedArray(size * size * 4),
    zbuf = new Float32Array(size * size).fill(-Infinity);
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    n = new Vector3(),
    edge = new Vector3();
  for (const { points, indices, color } of meshes) {
    for (let i = 0; i < points.length; i += 3) {
      points[i] = (points[i] - center.x) * scale + size / 2;
      points[i + 1] = (points[i + 1] - center.y) * scale + size / 2;
      points[i + 2] = (points[i + 2] - center.z) * scale;
    }
    for (let i = 0; i < indices.length; i += 3) {
      a.fromArray(points, indices[i] * 3);
      b.fromArray(points, indices[i + 1] * 3);
      c.fromArray(points, indices[i + 2] * 3);
      n.subVectors(b, a).cross(edge.subVectors(c, a));
      const area = n.z;
      if (Math.abs(area) < 1e-8) continue;
      n.normalize();
      if (n.z < 0) n.negate();
      const k = 0.48 + 0.68 * Math.max(0, n.dot(light));
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))),
        x1 = Math.min(size - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))),
        y1 = Math.min(size - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / area,
            w = ((y - a.y) * (b.x - a.x) - (x - a.x) * (b.y - a.y)) / area;
          if (u < 0 || w < 0 || u + w > 1) continue;
          const z = a.z + u * (b.z - a.z) + w * (c.z - a.z),
            idx = (size - 1 - y) * size + x;
          if (z <= zbuf[idx]) continue;
          zbuf[idx] = z;
          data[idx * 4] = (color >> 16) * k;
          data[idx * 4 + 1] = ((color >> 8) & 255) * k;
          data[idx * 4 + 2] = (color & 255) * k;
          data[idx * 4 + 3] = 255;
        }
    }
  }
  return data;
}
export function purchaseThumbnail(display) {
  const canvas = document.createElement('canvas'),
    out = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  out.width = out.height = 128;
  canvas.getContext('2d').putImageData(new ImageData(purchasePixels(display.meshes), 256, 256), 0, 0);
  out.getContext('2d').drawImage(canvas, 0, 0, 128, 128);
  return out.toDataURL('image/webp', 0.86);
}
