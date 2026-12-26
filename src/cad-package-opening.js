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
    const group = groups.get(sha256) ?? { ids: [], weight: bytes };
    group.ids.push(node.id);
    group.weight += 4000;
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
  return device.hardwareConcurrency >= 8 ? 3 : device.hardwareConcurrency >= 4 ? 2 : 1;
}

export async function preparePackageView(
  project,
  { createWorker, resolveGeometry, quality, concurrency, signal, progress, onError },
) {
  if (project.nodes.length < 80 || ![1, 2, 3].includes(concurrency)) return;
  const bytes = [...geometryRefs(project.nodes).values()].reduce((sum, ref) => sum + ref.bytes, 0);
  // Very large files, partial load sets and mixed projects retain the normal
  // worker's memory and loading policy.
  if (bytes < 1024 * 1024 || bytes > 64 * 1024 * 1024) return;
  const batches = packageBatches(project, concurrency);
  if (!batches) return;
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
        const scene = await client.run(
          {
            job: 'query',
            query: { kind: 'scene' },
            project: input,
            sceneRootIds: ids,
          },
          options,
        );
        const roots = new Set(scene.objects.filter((o) => !o.target.path.length).map((o) => o.id));
        const drawn = new Set(meshes.map((m) => m.rootId ?? m.id));
        if (
          roots.size !== ids.length ||
          drawn.size !== ids.length ||
          ids.some((id) => !roots.has(id) || !drawn.has(id))
        )
          throw Error('Die Anzeige der Baugruppe ist unvollständig.');
        done += ids.length;
        progress(done / project.nodes.length);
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
      return project.nodes.flatMap((n) => groups.get(n.id));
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
