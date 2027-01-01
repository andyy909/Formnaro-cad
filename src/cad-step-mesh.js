import { cadDisplaySnapshot } from './cad-display-cache.js';
import { cadDisplayDeflectionLevels } from './cad-display-scale.js';

// Optional desktop acceleration only. One temporary kernel, never an
// additional worker pool, and no change to the requested display quality.
export async function stepMeshCapacity(
  workers,
  bytes,
  readMemory = () => globalThis.offlinecadDesktop?.cadMemoryStatus?.(),
) {
  if (!(workers >= 2 && bytes >= 1024 ** 2)) return false;
  try {
    const memory = await readMemory();
    return Number.isFinite(memory?.freeBytes) && memory.freeBytes >= 2 * 1024 ** 3;
  } catch {
    return false;
  }
}

// Only the first uncached, single-definition STEP body is eligible. Never
// accept a mesh as evidence about topology, mass, geometry or persistence.
export function stepMeshTask(quality, createWorker, timeout = 30000) {
  if (!quality || !createWorker) return;
  let worker, timer, pending, fingerprint, cacheKey, target;
  function dispose() {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }
  return {
    start(source, checked, cache) {
      if (pending || source.length < 512 * 1024) return;
      // Rigid STEP placements. Other transforms have their own distinct
      // display keys and will automatically take the ordinary path.
      const local = {
        deflection: cadDisplayDeflectionLevels(quality.deflection / (1 + 1e-9))[0],
        angleDegrees: quality.angleDegrees,
      };
      cacheKey = JSON.stringify([source, local]);
      if (cache.get(cacheKey)) return;
      fingerprint = checked;
      pending = new Promise((resolve) => {
        worker = createWorker();
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = (event) => {
          event.preventDefault?.();
          resolve(null);
        };
        worker.onmessageerror = () => resolve(null);
        timer = setTimeout(() => resolve(null), timeout);
        worker.postMessage({ brep: checked, quality: local });
      }).catch(() => null);
    },
    accept(checked, cache) {
      if (pending && fingerprint === checked) target = cache;
    },
    async finish() {
      if (!target) return;
      const data = await pending;
      if (!data) return;
      let mesh;
      try {
        mesh = cadDisplaySnapshot(data);
      } catch {
        // Discard incomplete output. The primary kernel will mesh on demand.
        return;
      }
      const bytes =
        new TextEncoder().encode(cacheKey).length +
        [mesh.vertices, mesh.normals, mesh.triangles, mesh.faceGroups].reduce((n, values) => n + values.length * 8, 0);
      target.set(cacheKey, mesh, bytes);
    },
    dispose,
  };
}
