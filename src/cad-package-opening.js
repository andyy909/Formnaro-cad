import { createCadWorkerClient } from './cad-worker-client.js';
import { cadProjectRevision } from './cad-project.js';
import { isGeometryRef, geometryRefs } from './cad-geometry-ref.js';

// Keep repeated bodies on one kernel. The package digest is only a scheduling
// hint. The resolver and native reader still validate every referenced body.
export function packageBatches(project, count) {
  const groups = new Map();
  for (const node of project.nodes) {
    if (node.kind !== 'cad' || !isGeometryRef(node.brep)) return;
    const { sha256, bytes } = node.brep;
    // On wide pools, leave very large bodies more room to run alone.
    // Extra instances reuse the same native geometry within their batch.
    const extra = count > 6 ? 0.6 * Math.max(0, bytes - 1024 * 1024) : 0;
    const group = groups.get(sha256) ?? { ids: [], weight: bytes + extra };
    group.ids.push(node.id);
    group.weight += count > 6 ? 1200 : 4000;
    groups.set(sha256, group);
  }
  if (groups.size < count) return;
  const batches = Array.from({ length: count }, () => ({ ids: [], weight: 0 }));
  for (const group of [...groups.values()].sort((a, b) => b.weight - a.weight)) {
    const next = batches.reduce((a, b) => (a.weight <= b.weight ? a : b));
    next.weight += group.weight;
    next.ids.push(...group.ids);
  }
  return batches.map((b) => b.ids);
}

export function openingConcurrency(device) {
  if (!device || device.deviceMemory < 8) return 1;
  if (device.deviceMemory >= 24 && device.hardwareConcurrency >= 12) return 12;
  if (device.deviceMemory >= 16 && device.hardwareConcurrency >= 12) return 6;
  return device.hardwareConcurrency >= 8 ? 3 : device.hardwareConcurrency >= 4 ? 2 : 1;
}

// Device capacity is just a ceiling. Ask the desktop for current headroom
// on each large open. Hosts without the optional bridge keep the r22 limits.
export async function packageWorkerCount(limit, blocks, bytes, readMemory) {
  if (limit <= 3 || blocks < 120 || bytes < 8 * 1024 ** 2) return Math.min(limit, 3);
  const legacy = Math.min(6, limit);
  let memory;
  try {
    memory = await readMemory?.();
  } catch {
    return legacy;
  }
  if (!Number.isFinite(memory?.freeBytes)) return legacy;
  const free = memory.freeBytes / 1024 ** 3;
  if (free < 3) return 1;
  if (free < 6) return 3;
  if (
    limit <= 6 ||
    blocks < 240 ||
    bytes < 16 * 1024 ** 2 ||
    !Number.isFinite(memory.totalBytes) ||
    memory.totalBytes < 24 * 1024 ** 3
  )
    return legacy;
  if (free >= 9 && limit >= 12) return 12;
  return free >= 7 ? 8 : legacy;
}

export async function preparePackageView(
  project,
  {
    createWorker,
    resolveGeometry,
    quality,
    concurrency,
    signal,
    progress,
    onError,
    included = null,
    previous,
    readMemory = () => globalThis.offlinecadDesktop?.cadMemoryStatus?.(),
  },
) {
  const selected = included && new Set(included);
  const nodes = selected ? project.nodes.filter((node) => selected.has(node.id)) : project.nodes;
  if (
    selected &&
    (nodes.length !== included.length || project.nodes.some((node) => node.kind !== 'cad' || !isGeometryRef(node.brep)))
  )
    return;
  if (nodes.length < 80 || ![1, 2, 3, 6, 8, 12].includes(concurrency)) return;
  const refs = geometryRefs(nodes);
  const bytes = [...refs.values()].reduce((sum, ref) => sum + ref.bytes, 0);
  // Very large files and mixed projects retain the normal
  // worker's memory and loading policy.
  if (bytes < 1024 * 1024 || bytes > 64 * 1024 * 1024) return;
  const count = previous
    ? Math.min(concurrency, 3)
    : await packageWorkerCount(concurrency, refs.size, bytes, readMemory);
  signal?.throwIfAborted();
  const batches = packageBatches({ nodes }, count);
  // One slice also describes nonresident roots from catalogue metadata alone.
  const omitted = selected ? project.nodes.filter((n) => !selected.has(n.id)).map((n) => n.id) : [];
  if (!batches) return;
  if (previous) {
    // Only the controller's private native result for identical inputs is eligible.
    // Read the new package again, even if a different source had the same hashes.
    await resolveGeometry(project, included, { signal, fresh: true });
    signal?.throwIfAborted();
    progress(1);
    return {
      revision: previous.revision,
      scene: structuredClone(previous.scene),
      meshes: previous.meshes.map(({ mesh, ...record }) => ({
        ...structuredClone(record),
        mesh: Object.isFrozen(mesh) ? mesh : structuredClone(mesh),
      })),
    };
  }
  const clients = batches.map(() => createCadWorkerClient({ createWorker, onError, confirmed: () => project }));
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  let done = 0;
  try {
    signal?.throwIfAborted();
    const slices = await Promise.all(
      batches.map(async (ids, index) => {
        const client = clients[index];
        const input = await resolveGeometry(project, ids, { signal: abort.signal });
        const options = { revision: cadProjectRevision(input), signal: abort.signal };
        const meshes = await client.run(
          {
            job: 'display',
            colored: true,
            primeScene: true,
            project: input,
            ids,
            quality,
          },
          options,
        );
        const sceneRootIds = index === 0 ? ids.concat(omitted) : ids;
        const scene = await client.run(
          {
            job: 'query',
            query: { kind: 'scene' },
            project: input,
            sceneRootIds,
          },
          options,
        );
        const roots = new Set(scene.objects.filter((o) => !o.target.path.length).map((o) => o.id));
        const drawn = new Set(meshes.map((m) => m.rootId ?? m.id));
        if (
          roots.size !== sceneRootIds.length ||
          sceneRootIds.some((id) => !roots.has(id)) ||
          drawn.size !== ids.length ||
          ids.some((id) => !roots.has(id) || !drawn.has(id))
        )
          throw Error('Die Anzeige der Baugruppe ist unvollständig.');
        done += ids.length;
        progress(done / nodes.length);
        return { meshes, scene };
      }),
    );
    abort.signal.throwIfAborted();
    const merge = (records, key) => {
      const groups = new Map();
      for (const item of records) {
        const id = key(item);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(item);
      }
      return project.nodes.flatMap((n) => groups.get(n.id) ?? []);
    };
    const revision = cadProjectRevision(project);
    return {
      revision,
      meshes: merge(
        slices.flatMap((s) => s.meshes),
        (m) => m.rootId ?? m.id,
      ),
      scene: {
        ...slices[0].scene,
        revision,
        objects: merge(
          slices.flatMap((s) => s.scene.objects),
          (o) => o.target.rootId,
        ),
      },
    };
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    for (const client of clients) client.dispose();
  }
}
