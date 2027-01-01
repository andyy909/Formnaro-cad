import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Disposable graphics only. No cached value is passed to the CAD service,
// picking, transactions or exports. The normal open still verifies the BReps.
const maxBytes = 128 * 1024 * 1024;

function previewStore(key, data) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('formnaro-package-preview-v1', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('graphics');
    open.onerror = open.onblocked = () => reject(Error('Preview unavailable'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('graphics', data ? 'readwrite' : 'readonly');
        const store = tx.objectStore('graphics');
        tx.onabort = () => reject(tx.error);
        if (!data) {
          const read = store.get(key);
          tx.oncomplete = () => resolve(read.result);
        } else {
          // Keep the most recent assembly only, including after Save As.
          store.clear();
          store.put(data, key);
          tx.oncomplete = () => resolve(true);
        }
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export function previewBuffers(bodies, limit = maxBytes) {
  const buffers = [],
    parts = [],
    seen = new Map();
  let bytes = 0;
  for (const body of bodies) {
    const record = body.userData.record;
    if (record?.kind !== 'cad') return;
    let index = seen.get(record.mesh);
    if (index === undefined) {
      const { vertices, triangles, normals } = record.mesh;
      bytes += 4 * (vertices.length + triangles.length + normals.length);
      if (bytes > limit) return;
      index = buffers.length;
      buffers.push({
        positions: new Float32Array(vertices),
        normals: new Float32Array(normals),
        indices: new Uint32Array(triangles),
      });
      seen.set(record.mesh, index);
    }
    parts.push({ id: record.rootId ?? record.id, transform: record.transform, color: record.color, index });
  }
  return parts.length ? { buffers, parts } : undefined;
}

function mountPreview(host, nodes, t) {
  const panel = document.createElement('div'),
    label = document.createElement('div');
  panel.className = 'cad-package-preview';
  panel.style.cssText = 'position:absolute;inset:0;z-index:45;background:#e8eef3;overflow:hidden';
  label.style.cssText =
    'position:absolute;top:15px;left:15px;border-radius:6px;padding:8px 12px;color:#fff;background:#224158;pointer-events:none';
  label.setAttribute('role', 'status');
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  const canvas = renderer.domElement;
  canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:grab';
  panel.append(canvas, label);
  host.append(panel);
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(38, 1, 1, 1e6);
  camera.up.set(0, 0, 1);
  const orbit = new OrbitControls(camera, canvas);
  // Keep view gestures local to this temporary scene, including during drags.
  for (const type of ['pointerdown', 'pointerup', 'pointermove', 'wheel', 'dblclick', 'contextmenu'])
    panel.addEventListener(type, (event) => event.stopPropagation());
  const light = new THREE.DirectionalLight(0xffffff, 2.4);
  light.position.set(-1, -2, 4);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xadbaca, 2.1), light);
  renderer.setClearColor(0xe8eef3);
  const resources = new Set(),
    objects = new THREE.Group();
  scene.add(objects);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.72, side: THREE.DoubleSide });
  resources.add(material);
  let disposed = false;
  function draw() {
    if (!disposed) renderer.render(scene, camera);
  }
  function resize() {
    const w = Math.max(1, panel.clientWidth),
      h = Math.max(1, panel.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }
  const observer = new ResizeObserver(resize);
  function close() {
    disposed = true;
    observer.disconnect();
    orbit.dispose();
    for (const resource of resources) resource.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    panel.remove();
  }
  try {
    const cube = new THREE.BoxGeometry(),
      boxes = new THREE.InstancedMesh(cube, material, nodes.size);
    resources.add(cube);
    resources.add(boxes);
    const bounds = new THREE.Box3();
    let count = 0;
    for (const node of nodes.values()) {
      if (!node.stats?.bounds) continue;
      const { min, max } = node.stats.bounds;
      const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
      const matrix = new THREE.Matrix4().fromArray(node.transform);
      bounds.union(box.clone().applyMatrix4(matrix));
      boxes.setMatrixAt(
        count,
        matrix.multiply(
          new THREE.Matrix4()
            .makeScale(...box.getSize(new THREE.Vector3()).toArray())
            .setPosition(box.getCenter(new THREE.Vector3())),
        ),
      );
      boxes.setColorAt(count++, new THREE.Color(node.color ?? '#8298af'));
    }
    if (!count) throw Error('Missing bounds');
    boxes.count = count;
    objects.add(boxes);
    const size = Math.max(1, bounds.getSize(new THREE.Vector3()).length());
    bounds.getCenter(orbit.target);
    camera.position.copy(orbit.target).addScaledVector(new THREE.Vector3(1, -1.5, 1).normalize(), size * 1.65);
    camera.near = size / 10000;
    camera.far = size * 100;
    orbit.update();
    orbit.addEventListener('change', draw);
    observer.observe(panel);
    label.textContent = t('Grobe Vorschau · CAD wird geprüft', 'Box preview · Checking CAD');
    resize();
    panel.dataset.preview = 'bounds';
  } catch (error) {
    close();
    throw error;
  }
  function detail(data) {
    if (
      disposed ||
      !data ||
      !Array.isArray(data.parts) ||
      data.parts.length > 20000 ||
      !Array.isArray(data.buffers) ||
      data.buffers.length > data.parts.length
    )
      return;
    const ids = new Set(data.parts.map((p) => p.id));
    if (ids.size !== nodes.size || ![...nodes.keys()].every((id) => ids.has(id))) return;
    let bytes = 0;
    const geometries = data.buffers.map(({ positions, normals, indices }) => {
      if (
        !(positions instanceof Float32Array) ||
        !(normals instanceof Float32Array) ||
        !(indices instanceof Uint32Array) ||
        positions.length !== normals.length ||
        positions.length % 3 ||
        indices.length % 3 ||
        (bytes += positions.byteLength + normals.byteLength + indices.byteLength) > maxBytes
      )
        throw Error('Invalid preview');
      const geometry = new THREE.BufferGeometry();
      resources.add(geometry);
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      return geometry;
    });
    const materials = new Map(),
      group = new THREE.Group();
    for (const part of data.parts) {
      const node = nodes.get(part.id),
        color = part.color ?? node.color ?? '#8298af';
      if (
        !Number.isInteger(part.index) ||
        !geometries[part.index] ||
        !Array.isArray(part.transform) ||
        part.transform.length !== 16 ||
        !part.transform.every(Number.isFinite)
      )
        return;
      if (!materials.has(color)) {
        const style = material.clone();
        resources.add(style);
        style.color.set(color);
        materials.set(color, style);
      }
      const mesh = new THREE.Mesh(geometries[part.index], materials.get(color));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(part.transform);
      group.add(mesh);
    }
    objects.clear();
    objects.add(group);
    label.textContent = t('3D-Vorschau · CAD wird geprüft', '3D preview · Checking CAD');
    draw();
    panel.dataset.preview = 'detail';
  }
  return { close, detail };
}

export function createPackagePreview({ host, t, getView, project, current }) {
  const eligible = (model, key) =>
    model.nodes.length >= 80 && /^[0-9a-f]{64}$/.test(key) && model.nodes.every((n) => n.kind === 'cad');
  return {
    show(model, identity, ids) {
      const key = identity.indexSha256;
      if (!eligible(model, key)) return;
      const selected = ids && new Set(ids);
      const nodes = new Map(model.nodes.filter((n) => !selected || selected.has(n.id)).map((n) => [n.id, n]));
      if (!nodes.size) return;
      try {
        const preview = mountPreview(host, nodes, t);
        void previewStore(key)
          .then(preview.detail)
          .catch(() => {});
        return preview.close;
      } catch {
        return;
      }
    },
    remember(identity) {
      const key = identity?.indexSha256,
        model = project();
      if (!eligible(model, key) || !current()) return;
      // Do not delay the Save acknowledgement or collect a later document.
      setTimeout(() => {
        if (project() !== model || !current()) return;
        try {
          const data = previewBuffers(getView().groups.bodies.children);
          if (data) void previewStore(key, data).catch(() => {});
        } catch {
          /* Optional local cache. */
        }
      }, 0);
    },
  };
}
