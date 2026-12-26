import * as THREE from 'three';
import { cadDisplayGeometry } from './cad-renderer-geometry.js';
import { setCadCutoutMaterial } from './cad-cutout-display.js';
import { inspectionFrame } from './cad-ai-inspection-frame.js';
import { visibleLabels, drawInspectionLabels } from './cad-ai-inspection-labels.js';

// Count front/back crossings for each clipped solid. This fills the cut without
// a native Boolean and leaves through-bores open. The stencil is cleared for
// each record so adjacent solids cannot erase each other's section.
function cutFaces(plane, scene, resources) {
  const mask = (side, operation) =>
    new THREE.MeshBasicMaterial({
      side,
      clippingPlanes: [plane],
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: operation,
    });
  const back = mask(THREE.BackSide, THREE.IncrementWrapStencilOp);
  const front = mask(THREE.FrontSide, THREE.DecrementWrapStencilOp);
  const capGeometry = new THREE.PlaneGeometry(1, 1);
  resources.push(back, front, capGeometry);
  const tints = ['#e1a553', '#6faac6', '#84b59a', '#b690ce'].map((value) => new THREE.Color(value));
  return (mesh, index, slot) => {
    const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix);
    if (!plane.intersectsBox(box)) return;
    for (const [offset, m] of [back, front].entries()) {
      const proxy = new THREE.Mesh(mesh.geometry, m);
      proxy.matrixAutoUpdate = false;
      proxy.matrix.copy(mesh.matrix);
      proxy.renderOrder = index * 3 + offset;
      scene.add(proxy);
    }
    const surface = new THREE.MeshBasicMaterial({
      color: mesh.material.color.clone().lerp(tints[(slot - 1) % tints.length], 0.57),
      side: THREE.DoubleSide,
      stencilWrite: true,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilRef: 0,
    });
    resources.push(surface);
    setCadCutoutMaterial(surface, true);
    const cap = new THREE.Mesh(capGeometry, surface);
    cap.renderOrder = index * 3 + 2;
    cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal);
    plane.projectPoint(box.getCenter(new THREE.Vector3()), cap.position);
    cap.scale.setScalar(box.getSize(new THREE.Vector3()).length() * 1.02);
    cap.onAfterRender = (renderer) => renderer.clearStencil();
    scene.add(cap);
    return cap;
  };
}

export function renderInspection(project, display, options) {
  const { roots, camera, plane, report } = inspectionFrame(project, display, options);
  const fast = options.quality === 'fast',
    size = fast ? 640 : 1080;
  const renderer = new THREE.WebGLRenderer({ antialias: !fast, preserveDrawingBuffer: true, stencil: !!plane });
  const resources = [];
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(size, size);
    renderer.localClippingEnabled = !!plane;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#e6eff5');
    const light = new THREE.DirectionalLight(0xfffcf5, 2.4);
    light.position.set(-0.6, 0.8, 1).applyQuaternion(camera.quaternion);
    const rim = new THREE.DirectionalLight(0xc3e6ff, 1.35);
    rim.position.set(1, -0.4, -0.3).applyQuaternion(camera.quaternion);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8097ae, 1.95), light, rim);
    const addSection = plane && cutFaces(plane, scene, resources);
    const transparent = new Set(options.transparentIds);
    const objects = [],
      nodes = [];
    let index = 0;
    for (const [id, { node, records }] of roots) {
      const slot = nodes.push(node);
      for (const { record, transform } of records) {
        const geometry = cadDisplayGeometry(record.mesh, record.kind !== 'cad');
        resources.push(geometry);
        const opacity = transparent.has(id) ? (options.opacity ?? 0.2) : (record.opacity ?? node.opacity ?? 1);
        const material = new THREE.MeshStandardMaterial({
          color: record.color ?? node.color ?? '#8294aa',
          roughness: 0.65,
          metalness: 0.1,
          side: THREE.DoubleSide,
          clippingPlanes: plane ? [plane] : null,
          opacity,
          transparent: opacity < 1,
          depthWrite: opacity >= 1,
        });
        resources.push(material);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(transform);
        mesh.renderOrder = 100000;
        scene.add(mesh);
        objects.push({ mesh, slot });
        if (addSection && !material.transparent && record.kind === 'cad') {
          const cap = addSection(mesh, index++, slot);
          if (cap) objects.push({ mesh: cap, slot });
        }
      }
    }
    const legend = options.labels ? visibleLabels(renderer, scene, camera, objects, nodes, size, options.focusId) : [];
    renderer.render(scene, camera);
    const canvas = document.createElement('canvas');
    canvas.width = size + (legend.length ? 342 : 0);
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(renderer.domElement, 0, 0);
    if (legend.length) drawInspectionLabels(ctx, legend, size);
    return {
      images: [{ name: 'Formnaro-Inspektion.png', mimeType: 'image/png', dataUrl: canvas.toDataURL('image/png') }],
      views: [plane ? 'Schnittansicht' : 'Inspektionsansicht'],
      scope:
        'Orthographic display mesh. Section hatching is a visual approximation on opaque CAD solids. Labels identify a subset of visible roots. Explosion offsets are visual only. No dimensional or collision proof.',
      camera: { ...report, width: canvas.width, height: size, viewportSize: size },
      legend,
    };
  } finally {
    for (const resource of resources) resource.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
