// CAD-only operations shared by the new model service and independent proofs.
// The caller owns the OCCT module and every returned TopoDS_Shape. This module
// never imports Manifold, creates CAD from a mesh, or treats a mesh as evidence.
import { checkedSplineVolume } from './cad-spline-volume.js';
import { createCadCache } from './cad-worker-client.js';
import { validateAffineMatrix } from './cad-project.js';
import { cadCleanExportTriangles } from './cad-export-triangles.js';
import { assertCadKernelUsable, cadKernelFailure } from './cad-kernel-fatal.js';
import { CAD_MEMORY_POLICY } from './cad-native-memory.js';
import { noteCadOperandFaces } from './cad-memory-guard.js';
import { cadGeometryDigest } from './cad-geometry-digest.js';
const EPS = 1e-10;
const MAX_TOPOLOGY_ENTITIES = 200000;
const MAX_DISPLAY_COORDINATES = 3000000;
const MAX_DISPLAY_INDICES = 6000000;
// Native integration and exact affine/Boolean identities provide volume proofs.
// No caller-provided project stats are accepted. A BRep fingerprint
// prevents mutable native handles (including shared TShapes) from retaining a
// stale proof after a geometric change. Rendering triangulations are omitted.
const affineVolumes = new WeakMap(),
  volumeBreps = new WeakMap(),
  recoveredBooleans = new WeakSet(),
  MAX_VOLUME_PROOFS = 64,
  MAX_VOLUME_PROOF_BYTES = 32 * 1024 * 1024;
// Proofs are keyed by current native bytes, never by a mutable TShape handle or
// caller-provided stats. OCCT may share/change TShapes across Boolean results.
const solidProofs = new WeakMap();
function solidProofStore(oc) {
  let store = solidProofs.get(oc);
  if (!store) {
    store = { items: new Map(), bytes: 0, hits: 0, misses: 0 };
    solidProofs.set(oc, store);
  }
  return store;
}
function rememberSolidProof(oc, brep, value) {
  const store = solidProofStore(oc),
    bytes = brep.length * 2 + 512,
    previous = store.items.get(brep);
  if (previous) {
    store.bytes -= previous.bytes;
    store.items.delete(brep);
  }
  if (bytes > MAX_VOLUME_PROOF_BYTES) return;
  store.items.set(brep, { value: structuredClone(value), bytes });
  store.bytes += bytes;
  while (store.items.size > MAX_VOLUME_PROOFS || store.bytes > MAX_VOLUME_PROOF_BYTES) {
    const [key, item] = store.items.entries().next().value;
    store.items.delete(key);
    store.bytes -= item.bytes;
  }
}
export function cadSolidProofCacheState(oc) {
  const store = solidProofStore(oc);
  return {
    entries: store.items.size,
    bytes: store.bytes,
    hits: store.hits,
    misses: store.misses,
    maxEntries: MAX_VOLUME_PROOFS,
    maxBytes: MAX_VOLUME_PROOF_BYTES,
  };
}
function volumeFingerprint(oc, shape) {
  return typeof oc.FormnaroCadBridge?.WriteNoTriangles === 'function'
    ? oc.FormnaroCadBridge.WriteNoTriangles(shape)
    : writeCadBrep(oc, shape);
}
function rememberVolume(oc, shape, volume, brep) {
  affineVolumes.set(shape, { oc, volume, brep });
  let store = volumeBreps.get(oc);
  if (!store) {
    store = { items: new Map(), bytes: 0 };
    volumeBreps.set(oc, store);
  }
  const bytes = brep.length * 2,
    previous = store.items.get(brep);
  if (previous) {
    store.bytes -= previous.bytes;
    store.items.delete(brep);
  }
  if (bytes > MAX_VOLUME_PROOF_BYTES) return;
  store.items.set(brep, { volume, bytes });
  store.bytes += bytes;
  while (store.items.size > MAX_VOLUME_PROOFS || store.bytes > MAX_VOLUME_PROOF_BYTES) {
    const [key, value] = store.items.entries().next().value;
    store.items.delete(key);
    store.bytes -= value.bytes;
  }
}

function uniqueEntities(oc, shape, type) {
  const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum[type]),
    buckets = new Map(),
    items = [];
  try {
    while (explorer.More()) {
      const item = explorer.Current(),
        key = oc.ReplicadShapeHasher.HashCode(item, 2147483647),
        bucket = buckets.get(key) || [];
      if (bucket.some((previous) => previous.IsSame(item))) item.delete();
      else {
        bucket.push(item);
        buckets.set(key, bucket);
        items.push(item);
        if (items.length > MAX_TOPOLOGY_ENTITIES) throw Error('CAD-Topologie überschreitet die Projektgrenze.');
      }
      explorer.Next();
    }
    return items;
  } catch (error) {
    items.forEach((item) => item.delete());
    throw error;
  } finally {
    explorer.delete();
  }
}

export function cadNativeCapabilities(oc) {
  return Object.freeze({
    stepAssembly: typeof oc?.FormnaroCadBridge?.ReadStepAssemblyJson === 'function',
    exactBounds: typeof oc?.BRepBndLib?.AddOptimal === 'function',
    generalAffine:
      typeof oc?.FormnaroCadBridge?.Transform === 'function' || typeof oc?.BRepBuilderAPI_GTransform === 'function',
    rayHits: typeof oc?.FormnaroCadBridge?.RayHitsJson === 'function',
    directWriteNoTriangles: typeof oc?.FormnaroCadBridge?.WriteNoTriangles === 'function',
    solidPointClassification: typeof oc?.FormnaroCadBridge?.ClassifyPoint === 'function',
    doubleExportMesh: typeof oc?.FormnaroCadBridge?.ExportMeshJson === 'function',
    copyAndCleanWriteNoTriangles:
      typeof oc?.BRepTools?.Clean === 'function' &&
      typeof oc?.BRepToolsWrapper?.Read === 'function' &&
      typeof oc?.BRepToolsWrapper?.Write === 'function',
    displayFaceMapping: typeof oc?.ReplicadMeshExtractor?.extract === 'function',
  });
}

export function cadBounds(oc, shape) {
  assertCadKernelUsable(oc);
  if (shape.IsNull()) throw Error('Keine CAD-Geometrie für Grenzen.');
  const box = new oc.Bnd_Box();
  try {
    // Both switches deliberately false: ignore display triangulations and do
    // not inflate construction dimensions by topological shape tolerances.
    if (oc.FormnaroCadBridge?.AddSolidBounds) oc.FormnaroCadBridge.AddSolidBounds(shape, box);
    else oc.BRepBndLib.AddOptimal(shape, box, false, false);
    if (box.IsVoid() || box.IsWhole()) throw Error('Keine endlichen CAD-Grenzen.');
    const min = [box.GetXMin(), box.GetYMin(), box.GetZMin()],
      max = [box.GetXMax(), box.GetYMax(), box.GetZMax()];
    if ([...min, ...max].some((v) => !Number.isFinite(v))) throw Error('Keine endlichen CAD-Grenzen.');
    return { min, max, size: min.map((v, i) => max[i] - v), center: min.map((v, i) => (max[i] + v) / 2) };
  } finally {
    box.delete();
  }
}

export function cadVolume(oc, shape, { projection = 'plane' } = {}) {
  assertCadKernelUsable(oc);
  if (!['plane', 'point'].includes(projection)) throw Error('Unbekannte native CAD-Volumenprojektion.');
  return volumeWithFingerprint(oc, shape, projection, volumeFingerprint(oc, shape));
}
function volumeWithFingerprint(oc, shape, projection, brep, bounds) {
  const proof = affineVolumes.get(shape);
  if (proof) {
    if (proof.oc === oc && proof.brep === brep) return proof.volume;
    affineVolumes.delete(shape);
  }
  const cached = volumeBreps.get(oc)?.items.get(brep);
  if (cached) {
    rememberVolume(oc, shape, cached.volume, brep);
    return cached.volume;
  }
  const props = new oc.GProp_GProps();
  let point, normal, plane;
  // For the unit normal n, div(n*(n·(P-P0)))=1. Thus OCCT's plane-flux
  // integral has the same signed closed volume as its point-flux integral.
  // It avoids near-zero radial flux and pathological adaptive iterations on
  // generally transformed NURBS. Use scoped quadrature only on validated solids.
  try {
    let error;
    if (projection === 'point')
      error = oc.BRepGProp.VolumePropertiesGK(shape, props, 1e-10, true, true, false, false, false);
    else {
      point = new oc.gp_Pnt(...(bounds ?? cadBounds(oc, shape)).center);
      normal = new oc.gp_Dir(1, Math.SQRT2, Math.sqrt(3));
      plane = new oc.gp_Pln(point, normal);
      if (bounds) {
        const integrated = checkedSplineVolume(oc, shape, brep, plane, point, normal);
        if (integrated !== null) {
          rememberVolume(oc, shape, integrated, brep);
          return integrated;
        }
      }
      error = oc.BRepGProp.VolumePropertiesGK(shape, props, plane, 1e-10, true, true, false, false, false);
    }
    const volume = props.Mass();
    if (!Number.isFinite(error) || error < 0 || !Number.isFinite(volume))
      throw Error('CAD-Volumenintegration ist fehlgeschlagen.');
    rememberVolume(oc, shape, volume, brep);
    return volume;
  } finally {
    plane?.delete();
    normal?.delete();
    point?.delete();
    props.delete();
  }
}

// Skipping solid subtrees leaves only occurrences outside solids. An outside
// occurrence may still reference an entity in a solid, so keep the full
// identity check in that case. Count occurrences as a cheap upper bound on
// unique entities, falling back to exact counting for heavily shared topology.
function coveredWithinLimit(oc, shape, type) {
  const target = oc.TopAbs_ShapeEnum[type];
  const outside = new oc.TopExp_Explorer(shape, target, oc.TopAbs_ShapeEnum.TopAbs_SOLID);
  try {
    if (outside.More()) return false;
  } finally {
    outside.delete();
  }
  const all = new oc.TopExp_Explorer(shape, target);
  try {
    let count = 0;
    for (; all.More(); all.Next()) if (++count > MAX_TOPOLOGY_ENTITIES) return false;
    return true;
  } finally {
    all.delete();
  }
}

export function validateCadSolid(oc, shape) {
  return validateNativeResult(oc, shape);
}

// A service snapshot needs precisely the post-validation bytes. Never reuse
// the incoming file bytes or the pre-analyzer fingerprint on a cache miss.
export function writeValidatedCadBrep(oc, shape) {
  const record = {};
  record.stats = validateNativeResult(oc, shape, undefined, record);
  if (!brepHasNoTriangulation(record.brep))
    throw Error('CAD-Speicherung enthält unerlaubte Triangulierung oder Polygonpuffer.');
  return record;
}

// Only internal native operations can supply a derived volume. Capture the
// current BRep once for both proof stores, before any topology operations.
function validateNativeResult(oc, shape, derivedVolume, record) {
  assertCadKernelUsable(oc);
  if (shape.IsNull()) throw Error('Die CAD-Operation ergibt keinen Körper.');
  const brep = volumeFingerprint(oc, shape);
  if (derivedVolume !== undefined) rememberVolume(oc, shape, derivedVolume, brep);
  const store = solidProofStore(oc),
    cached = store.items.get(brep);
  if (cached) {
    store.hits++;
    store.items.delete(brep);
    store.items.set(brep, cached);
    if (record) record.brep = brep;
    return structuredClone(cached.value);
  }
  store.misses++;
  const check = new oc.BRepCheck_Analyzer(shape);
  let solids = [];
  try {
    solids = uniqueEntities(oc, shape, 'TopAbs_SOLID');
    if (!check.IsValid()) {
      const error = Error('Keine gültige CAD-Geometrie.');
      error.code = 'INVALID_CAD_TOPOLOGY';
      throw error;
    }
    if (!solids.length) throw Error('Keine gültigen CAD-Körper.');
    // An OCCT compound can be valid while also holding open faces, edges or
    // vertices. Every geometric entity must belong to one of its solids.
    for (const type of ['TopAbs_SHELL', 'TopAbs_FACE', 'TopAbs_WIRE', 'TopAbs_EDGE', 'TopAbs_VERTEX']) {
      if (coveredWithinLimit(oc, shape, type)) continue;
      const all = uniqueEntities(oc, shape, type),
        covered = [];
      try {
        for (const solid of solids) for (const entity of uniqueEntities(oc, solid, type)) covered.push(entity);
        const buckets = new Map();
        for (const entity of covered) {
          const key = oc.ReplicadShapeHasher.HashCode(entity, 2147483647),
            bucket = buckets.get(key) || [];
          bucket.push(entity);
          buckets.set(key, bucket);
        }
        if (
          all.some(
            (entity) =>
              !buckets
                .get(oc.ReplicadShapeHasher.HashCode(entity, 2147483647))
                ?.some((candidate) => candidate.IsSame(entity)),
          )
        )
          throw Error('CAD-Ergebnis enthält offene oder unzugeordnete Geometrie außerhalb der Körper.');
      } finally {
        covered.forEach((entity) => entity.delete());
        all.forEach((entity) => entity.delete());
      }
    }
    // The independent display copy may start after topology and coverage.
    // The final fingerprint must still match before the mesh can be used.
    record?.onTopology?.(brep);
    const bounds = cadBounds(oc, shape);
    const volume = volumeWithFingerprint(oc, shape, 'plane', brep, bounds);
    if (!Number.isFinite(volume) || volume <= 1e-10) throw Error('Keine gültigen CAD-Körper mit positivem Volumen.');
    const result = { solids: solids.length, volume, bounds };
    const checkedBrep = volumeFingerprint(oc, shape);
    rememberSolidProof(oc, checkedBrep, result);
    if (record) record.brep = checkedBrep;
    return result;
  } finally {
    solids.forEach((solid) => solid.delete());
    check.delete();
  }
}

// Face count of the most detailed operand. Faceted bodies (STL conversions)
// make boolean working sets large; a memory failure names this count.
function cadOperandFaces(oc, shapes) {
  let most = 0;
  for (const shape of shapes) {
    const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE);
    let faces = 0;
    try {
      for (; explorer.More(); explorer.Next()) faces++;
    } finally {
      explorer.delete();
    }
    most = Math.max(most, faces);
  }
  return most;
}

/** One Cut and one Common for all tools. Common supplies a native volume proof
 * even for overlapping cutters and generally affine operands; no summed hole
 * volumes or display meshes establish the result. Inputs stay non-destructive. */
export function cadCutMany(oc, left, tools, { allowEmpty = false } = {}) {
  assertCadKernelUsable(oc);
  if (!Array.isArray(tools) || !tools.length) throw Error('CAD-Schnitt benötigt Schneidkörper.');
  if (tools.length === 1) return cadBoolean(oc, 'difference', left, tools[0], { allowEmpty });
  const leftVolume = validateCadSolid(oc, left).volume;
  for (const tool of tools) validateCadSolid(oc, tool);
  noteCadOperandFaces(oc, cadOperandFaces(oc, [left, ...tools]));
  let argumentsList, toolsList, result, common;
  function build(type) {
    const builder = new oc[type]();
    let shape;
    try {
      builder.SetArguments(argumentsList);
      builder.SetTools(toolsList);
      builder.SetNonDestructive(true);
      builder.Build();
      if (builder.HasErrors?.()) throw Error('Gemeinsamer CAD-Schnitt fehlgeschlagen.');
      shape = builder.Shape();
      return shape;
    } catch (error) {
      shape?.delete();
      throw error;
    } finally {
      builder.delete();
    }
  }
  function volumetric(shape) {
    if (shape.IsNull()) return false;
    const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID);
    try {
      return explorer.More();
    } finally {
      explorer.delete();
    }
  }
  try {
    argumentsList = new oc.NCollection_List_TopoDS_Shape();
    toolsList = new oc.NCollection_List_TopoDS_Shape();
    argumentsList.Append(left);
    for (const tool of tools) toolsList.Append(tool);
    result = build('BRepAlgoAPI_Cut');
    if (!volumetric(result) && allowEmpty) {
      result.delete();
      result = null;
      return null;
    }
    common = build('BRepAlgoAPI_Common');
    const cutVolume = volumetric(common) ? validateCadSolid(oc, common).volume : 0;
    if (cutVolume < 0 || cutVolume > leftVolume + leftVolume * 1e-8)
      throw Error('Native CAD-Schnittmasse widerspricht dem Körpervolumen.');
    const volume = leftVolume - cutVolume;
    validateNativeResult(oc, result, volume > leftVolume * 1e-8 ? volume : undefined);
    return result;
  } catch (error) {
    result?.delete();
    error.cadPhase ??= 'boolean-batch-cut';
    throw cadKernelFailure(oc, error);
  } finally {
    common?.delete();
    argumentsList?.delete();
    toolsList?.delete();
  }
}

// A service owns a small, bounded set of intermediate native results.
// Retain the original handle: serializing and reading back can normalize axes
// and change the topology bytes. Never put these handles in project history.
export function createCadGroupFusion(oc, { maxEntries = 64, maxBytes = 8 * 1024 ** 2 } = {}) {
  const cache = createCadCache({
    maxEntries: Math.min(64, maxEntries),
    maxBytes: Math.min(8 * 1024 ** 2, maxBytes),
    dispose: ({ shape }) => shape.delete(),
  });
  return {
    fuse: (shapes) => fuseMany(oc, shapes, true, cache),
    clear: cache.clear,
  };
}

function groupSubtrees(oc, list, cache) {
  // Use only actual placed solids in their original reduction order, after
  // compound expansion and clustering. Never bypass an exact recovery retry.
  if (!cache || list.length < 4 || exactUnions.get(oc)?.size || !cadNativeCapabilities(oc).directWriteNoTriangles)
    return null;
  const inputs = [];
  let remaining = cache.state().maxBytes;
  for (const { shape } of list) {
    const data = volumeFingerprint(oc, shape);
    remaining -= data.length * 2;
    if (remaining < 0) return null;
    inputs.push(data);
  }
  return {
    key(start, end) {
      if (end - start === list.length || end - start > 32) return;
      const leaves = inputs.slice(start, end);
      if (leaves.reduce((size, data) => size + data.length, 0) <= 512 * 1024) return JSON.stringify(leaves);
    },
    restore(key) {
      const saved = cache.get(key);
      if (!saved) return;
      // Non-destructive Boolean operations may still share subshapes. Check
      // current bytes before using a proof. A clone owns its own reference
      // even if the cache evicts this entry while building the other branch.
      if (volumeFingerprint(oc, saved.shape) !== saved.brep) {
        cache.delete(key);
        return;
      }
      return { shape: saved.shape.clone(), proof: saved.proof, owned: true };
    },
    remember(key, unit) {
      const brep = volumeFingerprint(oc, unit.shape);
      const cost = (key.length + brep.length) * 2 + 512;
      if (cost > cache.state().maxBytes) return;
      const shape = unit.shape.clone();
      try {
        cache.set(key, { shape, brep, proof: unit.proof }, cost);
      } catch (error) {
        shape.delete();
        throw error;
      }
    },
  };
}

/** Fast native Fuse for strictly separated bodies. Only full native bounds
 * establish separation; touching/overlapping bodies use inclusion-exclusion.
 * Group construction can balance those proven two-operand operations.
 * A failed batch leaves its operands available for the sequential fallback. */
export function cadFuseMany(oc, shapes, { balanced = false } = {}) {
  return fuseMany(oc, shapes, balanced);
}

function fuseMany(oc, shapes, balanced, cache) {
  assertCadKernelUsable(oc);
  if (!Array.isArray(shapes) || !shapes.length) throw Error('CAD-Vereinigung benötigt Körper.');
  noteCadOperandFaces(oc, cadOperandFaces(oc, shapes));
  const entry = (shape) => ({
    shape,
    proof: { ...validateCadSolid(oc, shape), tolerance: maximumShapeTolerance(oc, shape) },
  });
  function apart(left, right) {
    const gap = left.tolerance + right.tolerance + 1e-6;
    return [0, 1, 2].some(
      (k) => left.bounds.max[k] + gap < right.bounds.min[k] || right.bounds.max[k] + gap < left.bounds.min[k],
    );
  }
  // Bounds can only prove separation, never contact. A pair that is not proven
  // separate is treated as interacting and keeps both bodies in one cluster.
  function fuseSeparated(list) {
    let combined;
    try {
      // Native bounds or a native two-solid union prove that these bodies are
      // disjoint: their union is exactly their common compound. Building it through OCCT's boolean would
      // copy every body and spend a full BOP working set (observed: more than
      // 1 GB for one 1780-face STL body) without changing a single byte of
      // geometry.
      combined = new oc.TopoDS_Compound();
      const compoundBuilder = new oc.TopoDS_Builder();
      try {
        compoundBuilder.MakeCompound(combined);
        for (const unit of list) compoundBuilder.Add(combined, unit.shape);
      } finally {
        compoundBuilder.delete();
      }
      const checked = validateNativeResult(
        oc,
        combined,
        list.reduce((sum, unit) => sum + unit.proof.volume, 0),
      );
      if (checked.solids !== list.reduce((sum, unit) => sum + unit.proof.solids, 0))
        throw Error('Getrennte CAD-Körper wurden verändert.');
      return combined;
    } catch (error) {
      combined?.delete();
      throw cadKernelFailure(oc, error);
    }
  }
  function release(list) {
    for (const unit of list) if (unit.owned) unit.shape.delete();
  }
  // Joins one single-solid body with a list of single-solid bodies that are
  // already known to be separate. Every boolean has exactly one solid per side:
  // a pair without contact keeps both bodies instead of forming a compound that
  // would enter the next boolean. Ownership moves to the returned list.
  function join(components, unit) {
    const reach = unit.proof,
      rest = [];
    let current = unit;
    try {
      for (let i = 0; i < components.length; i++) {
        const other = components[i];
        if (apart(reach, other.proof)) {
          rest.push(other);
          continue;
        }
        const shape = cadBoolean(oc, 'union', other.shape, current.shape);
        let proof;
        try {
          proof = validateCadSolid(oc, shape);
          if (proof.solids > 1) {
            // Two solids are only acceptable as the untouched operands.
            const sum = other.proof.volume + current.proof.volume;
            if (Math.abs(proof.volume - sum) > sum * UNION_EVIDENCE)
              throw Error('Native CAD-Vereinigung trennt überlappende Körper.');
          }
        } catch (error) {
          shape.delete();
          throw error;
        }
        if (proof.solids > 1) {
          shape.delete();
          rest.push(other);
          continue;
        }
        release([other, current]);
        components[i] = { owned: false };
        current = { shape, proof: { ...proof, tolerance: maximumShapeTolerance(oc, shape) }, owned: true };
      }
      rest.push(current);
      return rest;
    } catch (error) {
      release(components);
      release([current]);
      throw cadKernelFailure(oc, error);
    }
  }
  const borrowed = (unit) => ({ ...unit, owned: false });
  // Returns the separate single-solid bodies of one interacting cluster.
  function fuseCluster(list) {
    if (balanced && list.length > 2) {
      const subtrees = groupSubtrees(oc, list, cache);
      function combine(start, end) {
        if (end - start === 1) return [borrowed(list[start])];
        const key = subtrees?.key(start, end);
        const reused = key && subtrees.restore(key);
        if (reused) return [reused];
        const middle = start + Math.floor((end - start) / 2);
        let left = combine(start, middle),
          right;
        try {
          right = combine(middle, end);
        } catch (error) {
          release(left);
          throw error;
        }
        while (right.length) {
          const unit = right.shift();
          try {
            left = join(left, unit);
          } catch (error) {
            release(right);
            throw error;
          }
        }
        if (key && left.length === 1 && left[0].owned) {
          try {
            subtrees.remember(key, left[0]);
          } catch (error) {
            release(left);
            throw error;
          }
        }
        return left;
      }
      // Boolean associations can encounter different native edge cases. Keep
      // the established left-to-right calculation available after a failure.
      try {
        return combine(0, list.length);
      } catch (error) {
        // A trap or a missing memory budget must not be followed by more work.
        if (cadKernelFailure(oc, error).code === 'CAD_KERNEL_FATAL' || error.retryExactUnion) throw error;
      }
    }
    let components = [borrowed(list[0])];
    for (const unit of list.slice(1)) components = join(components, borrowed(unit));
    return components;
  }
  // A union is exactly the union of all solids of its operands. Expanding
  // compounds keeps every boolean, and its exact recovery, between two single
  // solids. Clustering by native bounds skips bodies that cannot interact.
  const solids = [],
    units = [];
  try {
    for (const shape of shapes) {
      const items = uniqueEntities(oc, shape, 'TopAbs_SOLID');
      if (items.length <= 1) {
        items.forEach((item) => item.delete());
        units.push(entry(shape));
        continue;
      }
      for (const item of items) {
        solids.push(item);
        units.push(entry(item));
      }
    }
    const clusterOf = units.map((_, index) => index),
      root = (index) => {
        while (clusterOf[index] !== index) index = clusterOf[index] = clusterOf[clusterOf[index]];
        return index;
      };
    for (let i = 0; i < units.length; i++)
      for (let j = i + 1; j < units.length; j++)
        if (!apart(units[i].proof, units[j].proof)) clusterOf[root(j)] = root(i);
    const clusters = new Map();
    units.forEach((unit, index) => {
      const key = root(index);
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(unit);
    });
    const fused = [];
    try {
      for (const cluster of clusters.values()) fused.push(...fuseCluster(cluster));
      if (fused.length === 1) {
        const only = fused.pop();
        // The caller always receives its own handle and an independent body.
        return only.owned ? only.shape : readCadBrep(oc, writeCadBrep(oc, only.shape));
      }
      return fuseSeparated(fused);
    } finally {
      // Borrowed inputs stay owned by the caller; only our own results are freed.
      release(fused);
    }
  } finally {
    solids.forEach((solid) => solid.delete());
  }
}

// OCCT can build an unorientable shell for an otherwise valid Boolean input.
// Use the exact set identity, with temporary inverted solids, rather than
// healing/moving faces or increasing the construction tolerance. The inverted
// operands are never stored, validated as finite solids, or returned.
function dualCadBoolean(oc, operation, left, right) {
  const union = operation === 'union',
    inverted = (union ? left : right).Complemented();
  const builder = new oc[operation === 'difference' ? 'BRepAlgoAPI_Common' : 'BRepAlgoAPI_Cut']();
  let argumentsList, toolsList, result;
  try {
    argumentsList = new oc.NCollection_List_TopoDS_Shape();
    toolsList = new oc.NCollection_List_TopoDS_Shape();
    argumentsList.Append(union ? inverted : left);
    toolsList.Append(union ? right : inverted);
    builder.SetArguments(argumentsList);
    builder.SetTools(toolsList);
    builder.SetNonDestructive(true);
    builder.SetCheckInverted(true);
    builder.Build();
    if (builder.HasErrors?.()) throw Error('Äquivalente CAD-Operation fehlgeschlagen.');
    result = builder.Shape();
    if (union) {
      const finite = result.Complemented();
      result.delete();
      result = finite;
    }
    const solids = result.IsNull() ? null : new oc.TopExp_Explorer(result, oc.TopAbs_ShapeEnum.TopAbs_SOLID);
    let volumetric;
    try {
      volumetric = !!solids?.More();
    } finally {
      solids?.delete();
    }
    // An invalid nonempty primary result is not evidence of complete removal.
    if (!volumetric) throw Error('Äquivalente CAD-Operation liefert keinen nachgewiesenen Körper.');
    // Integrate the actual finite result; the auxiliary Common of the original
    // algorithm may itself be the source of the invalid topology.
    validateCadSolid(oc, result);
    return result;
  } catch (error) {
    result?.delete();
    throw error;
  } finally {
    builder.delete();
    inverted.delete();
    toolsList?.delete();
    argumentsList?.delete();
  }
}

// A bounded OCCT fuzzy calculation merges coincident intersection entities;
// it never modifies the saved operands. Normal successful operations retain
// their original precision. The recovery ceiling is one micrometre in mm.
export const CAD_BOOLEAN_RECOVERY_TOLERANCE = 0.001;
function invalidUnionGeometry(cause) {
  const error = Error(
    'Die CAD-Vereinigung ergibt keine gültige Geometrie. Nahezu deckungsgleiche Flächen an der Verbindungsstelle oder die Herkunft des STL-Körpers prüfen.',
  );
  error.code = 'INVALID_CAD_TOPOLOGY';
  if (cause) error.cause = cause;
  return error;
}
// A recovery repeats a full boolean. Once the failed attempt has already grown
// the kernel's working set, repeating it would leave the kernel's own memory
// envelope and end as an unrelated allocation trap on a damaged kernel. Refuse
// the retry and report the original geometric defect instead.
// The caller can repeat the request on a fresh kernel and announce this union, so
// that its exact set identity runs first and needs only one working set.
const exactUnions = new WeakMap();
export function setCadExactUnions(oc, keys) {
  exactUnions.set(oc, new Set(keys));
}
function exactUnionKey(oc, left, right) {
  return cadGeometryDigest(volumeFingerprint(oc, left) + '\n' + volumeFingerprint(oc, right));
}
function recoveryFits(oc, reservedBefore) {
  const reserved = oc?.wasmMemory?.buffer?.byteLength ?? 0;
  return reserved + Math.max(0, reserved - reservedBefore) < CAD_MEMORY_POLICY.stopBytes;
}
// Relative volume and absolute bounds allowance for a native union. Native bounds
// of curved faces carry OCCT's 1e-7 confusion gap, which differs between a body
// and the same surface inside a union; it is no growth of the geometry.
const UNION_EVIDENCE = 1e-6;
// Necessary conditions only: the result integral lies between the larger operand
// and the operand sum, and the body stays inside the operand bounds. This does
// not measure the overlap; that would need a second full boolean.
function proveUnion(oc, result, leftProof, rightProof) {
  const checked = validateCadSolid(oc, result),
    lv = leftProof.volume,
    rv = rightProof.volume,
    slack = Math.max(lv, rv) * UNION_EVIDENCE,
    reject = (message) => {
      throw Object.assign(Error(message), { code: 'INVALID_CAD_TOPOLOGY' });
    };
  if (checked.volume < Math.max(lv, rv) - slack || checked.volume > lv + rv + slack)
    reject('Native CAD-Vereinigungsmasse widerspricht den Operandvolumen.');
  for (let axis = 0; axis < 3; axis++) {
    const min = Math.min(leftProof.bounds.min[axis], rightProof.bounds.min[axis]),
      max = Math.max(leftProof.bounds.max[axis], rightProof.bounds.max[axis]),
      edge = Math.max(UNION_EVIDENCE, (max - min) * UNION_EVIDENCE);
    if (checked.bounds.min[axis] < min - edge || checked.bounds.max[axis] > max + edge)
      reject('Native CAD-Vereinigung überschreitet die Operandgrenzen.');
  }
}
function exactUnion(oc, left, right, leftProof, rightProof) {
  const result = dualCadBoolean(oc, 'union', left, right);
  try {
    proveUnion(oc, result, leftProof, rightProof);
    return result;
  } catch (error) {
    result.delete();
    throw error;
  }
}
function recoverCadBoolean(oc, operation, left, right, leftProof, rightProof) {
  let last;
  try {
    return operation === 'union'
      ? exactUnion(oc, left, right, leftProof, rightProof)
      : dualCadBoolean(oc, operation, left, right);
  } catch (error) {
    // Neither a lost kernel nor a full heap can run a fuzzy retry.
    const failure = cadKernelFailure(oc, error);
    if (failure.code === 'CAD_KERNEL_FATAL' || failure.code === 'CAD_MEMORY_BUDGET') throw failure;
    last = error;
  }
  // Fuzzy healing silently merges near-coincident coplanar faces. On a real
  // STL-reconstructed body that turned a valid 767 mm³ union into 364 mm³ or
  // 552 mm³ while still passing BRepCheck, i.e. it removed material without any
  // error. A union is therefore only ever recovered by the exact set identity
  // above; subtraction and intersection keep their bounded fuzzy fallback.
  if (operation === 'union') throw invalidUnionGeometry(last);
  const type = { union: 'BRepAlgoAPI_Fuse', difference: 'BRepAlgoAPI_Cut', intersection: 'BRepAlgoAPI_Common' }[
    operation
  ];
  // Small/thin operands get a proportionally smaller ceiling. A recovery may
  // not consume a narrow cutter or a thin remaining construction as rounding.
  const ceiling = Math.min(
    CAD_BOOLEAN_RECOVERY_TOLERANCE,
    ...leftProof.bounds.size.map((v) => v * 1e-4),
    ...rightProof.bounds.size.map((v) => v * 1e-4),
  );
  for (const tolerance of [ceiling / 10, ceiling]) {
    const builder = new oc[type]();
    let args, tools, result;
    try {
      args = new oc.NCollection_List_TopoDS_Shape();
      tools = new oc.NCollection_List_TopoDS_Shape();
      args.Append(left);
      tools.Append(right);
      builder.SetArguments(args);
      builder.SetTools(tools);
      builder.SetNonDestructive(true);
      builder.SetFuzzyValue(tolerance);
      builder.Build();
      if (builder.HasErrors?.()) throw Error('Begrenzte CAD-Schnittberechnung fehlgeschlagen.');
      result = builder.Shape();
      const checked = validateCadSolid(oc, result),
        lv = leftProof.volume,
        rv = rightProof.volume,
        slack = Math.max(lv, rv) * 1e-8;
      if (
        (operation === 'difference' && checked.volume > lv + slack) ||
        (operation === 'intersection' && checked.volume > Math.min(lv, rv) + slack) ||
        (operation === 'union' && (checked.volume < Math.max(lv, rv) - slack || checked.volume > lv + rv + slack))
      )
        throw Error('Wiederhergestelltes CAD-Ergebnis widerspricht den Operandvolumen.');
      const bounds =
        operation === 'union'
          ? {
              min: leftProof.bounds.min.map((v, k) => Math.min(v, rightProof.bounds.min[k])),
              max: leftProof.bounds.max.map((v, k) => Math.max(v, rightProof.bounds.max[k])),
            }
          : leftProof.bounds;
      if (
        checked.bounds.min.some((v, k) => v < bounds.min[k] - tolerance) ||
        checked.bounds.max.some((v, k) => v > bounds.max[k] + tolerance)
      )
        throw Error('Wiederhergestelltes CAD-Ergebnis überschreitet die Operandgrenzen.');
      return result;
    } catch (error) {
      result?.delete();
      if (cadKernelFailure(oc, error).code === 'CAD_KERNEL_FATAL') throw error;
      last = error;
    } finally {
      builder.delete();
      tools?.delete();
      args?.delete();
    }
  }
  throw last;
}

export function cadBoolean(oc, operation, left, right, { allowEmpty = false } = {}) {
  assertCadKernelUsable(oc);
  const types = { union: 'BRepAlgoAPI_Fuse', difference: 'BRepAlgoAPI_Cut', intersection: 'BRepAlgoAPI_Common' },
    type = types[operation];
  if (!type) throw Error('Unbekannte CAD-Operation.');
  // The two-operand constructor builds immediately in destructive mode. It
  // can change shared operand tolerances/pcurves before their validation or
  // before the independent Common used as a volume proof. Configure first.
  const leftProof = validateCadSolid(oc, left),
    rightProof = validateCadSolid(oc, right),
    reservedBefore = oc?.wasmMemory?.buffer?.byteLength ?? 0;
  noteCadOperandFaces(oc, cadOperandFaces(oc, [left, right]));
  if (operation === 'union' && exactUnions.get(oc)?.size && exactUnions.get(oc).has(exactUnionKey(oc, left, right))) {
    try {
      const result = exactUnion(oc, left, right, leftProof, rightProof);
      recoveredBooleans.add(result);
      return result;
    } catch (error) {
      const failure = cadKernelFailure(oc, error);
      failure.cadPhase ??= 'boolean-union';
      if (failure.code === 'CAD_KERNEL_FATAL' || failure.code === 'CAD_MEMORY_BUDGET') throw failure;
      throw invalidUnionGeometry(failure);
    }
  }
  let builder = new oc[type](),
    argumentsList,
    toolsList,
    result;
  // The Common below and a recovery need their own working set; never keep two.
  const release = () => {
    const done = builder;
    builder = null;
    done?.delete();
  };
  try {
    argumentsList = new oc.NCollection_List_TopoDS_Shape();
    toolsList = new oc.NCollection_List_TopoDS_Shape();
    argumentsList.Append(left);
    toolsList.Append(right);
    builder.SetArguments(argumentsList);
    builder.SetTools(toolsList);
    builder.SetNonDestructive(true);
    builder.Build();
    if (typeof builder.HasErrors === 'function' && builder.HasErrors()) throw Error('CAD-Operation fehlgeschlagen.');
    result = builder.Shape();
    release();
    const solids = result.IsNull() ? null : new oc.TopExp_Explorer(result, oc.TopAbs_ShapeEnum.TopAbs_SOLID);
    let volumetric;
    try {
      volumetric = !!solids?.More();
    } finally {
      solids?.delete();
    }
    if (!volumetric && allowEmpty) {
      result.delete();
      return null;
    }
    // Only a difference runs another boolean before the normal native check.
    // Unions and intersections reach that same analyzer directly.
    if (volumetric && operation === 'difference' && !solidProofStore(oc).items.has(volumeFingerprint(oc, result))) {
      const topology = new oc.BRepCheck_Analyzer(result);
      try {
        if (!topology.IsValid()) {
          const error = Error('Keine gültige CAD-Geometrie.');
          error.code = 'INVALID_CAD_TOPOLOGY';
          throw error;
        }
      } finally {
        topology.delete();
      }
    }
    // Inclusion/exclusion integrates only the actual native intersection;
    // unchanged affine NURBS faces do not need an expensive second integral.
    // Every nonempty returned body still passes all production topology checks.
    let derivedVolume;
    if (volumetric && operation !== 'intersection') {
      const lv = leftProof.volume,
        rv = rightProof.volume;
      if (operation === 'union') {
        // The former inclusion/exclusion volume needed a second full boolean
        // (Common), which doubles peak kernel memory. Integrate the result.
        proveUnion(oc, result, leftProof, rightProof);
        return result;
      } else {
        const common = cadBoolean(oc, 'intersection', left, right, { allowEmpty: true });
        let cv, recoveredCommon;
        try {
          cv = common ? cadVolume(oc, common) : 0;
          recoveredCommon = !!common && recoveredBooleans.has(common);
        } finally {
          common?.delete();
        }
        if (cv < 0 || cv > Math.min(lv, rv) + Math.max(lv, rv) * 1e-8)
          throw Error('Native CAD-Schnittmasse widerspricht den Operandvolumen.');
        const derived = lv - cv;
        // Near-total subtraction can lose the remaining tiny mass through
        // cancellation; integrate that actual native remnant instead.
        // A recovered auxiliary intersection can have a different tolerance
        // envelope. Integrate this actual result instead of borrowing its mass.
        if (!recoveredCommon && derived > Math.max(lv, rv) * 1e-8) derivedVolume = derived;
      }
    }
    validateNativeResult(oc, result, derivedVolume);
    return result;
  } catch (error) {
    result?.delete();
    result = null;
    if (cadKernelFailure(oc, error).code === 'CAD_KERNEL_FATAL') {
      error.cadPhase ??= 'boolean-' + operation;
      throw error;
    }
    if (error.code === 'INVALID_CAD_TOPOLOGY') {
      if (!recoveryFits(oc, reservedBefore)) {
        error.cadPhase ??= 'boolean-' + operation;
        throw operation === 'union'
          ? Object.assign(invalidUnionGeometry(error), { retryExactUnion: exactUnionKey(oc, left, right) })
          : error;
      }
      try {
        const recovered = recoverCadBoolean(oc, operation, left, right, leftProof, rightProof);
        recoveredBooleans.add(recovered);
        return recovered;
      } catch (alternative) {
        alternative.cadPhase ??= 'boolean-' + operation + '-recovery';
        throw alternative;
      }
    }
    error.cadPhase ??= 'boolean-' + operation;
    throw error;
  } finally {
    release();
    toolsList?.delete();
    argumentsList?.delete();
  }
}

export function brepHasNoTriangulation(data) {
  if (typeof data !== 'string') return false;
  const count = (label) => {
    const match = data.match(new RegExp('(?:^|\\n)' + label + '\\s+(\\d+)(?:\\s|$)'));
    return match ? Number(match[1]) : null;
  };
  return count('Triangulations') === 0 && count('Polygon3D') === 0 && count('PolygonOnTriangulations') === 0;
}

export function writeCadBrep(oc, shape) {
  assertCadKernelUsable(oc);
  let result;
  if (cadNativeCapabilities(oc).directWriteNoTriangles) result = oc.FormnaroCadBridge.WriteNoTriangles(shape);
  else {
    // Read/Write is an independent geometric copy, unlike a TopoDS copy which
    // shares TShape caches. Clean must never strip the caller's display data.
    const copy = oc.BRepToolsWrapper.Read(oc.BRepToolsWrapper.Write(shape));
    try {
      oc.BRepTools.Clean(copy, true);
      result = oc.BRepToolsWrapper.Write(copy);
    } finally {
      copy.delete();
    }
  }
  if (!brepHasNoTriangulation(result))
    throw Error('CAD-Speicherung enthält unerlaubte Triangulierung oder Polygonpuffer.');
  return result;
}

export function readValidatedCadBrep(oc, data, onTopology) {
  assertCadKernelUsable(oc);
  if (!brepHasNoTriangulation(data)) throw Error('CAD-BRep muss triangulierungsfrei sein.');
  const shape = oc.BRepToolsWrapper.Read(data);
  try {
    if (!onTopology) return { shape, stats: validateCadSolid(oc, shape) };
    const proof = { onTopology };
    const stats = validateNativeResult(oc, shape, undefined, proof);
    return { shape, stats, checkedBrep: proof.brep };
  } catch (error) {
    shape.delete();
    throw cadKernelFailure(oc, error);
  }
}

export function readCadBrep(oc, data) {
  return readValidatedCadBrep(oc, data).shape;
}

function matrixInfo(matrix) {
  const maximum = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.abs(matrix[i]))),
    cols = [0, 1, 2].map((i) => matrix.slice(i * 4, i * 4 + 3).map((v) => v / maximum)),
    lengths = cols.map((v) => Math.hypot(...v)),
    unit = cols.map((v, i) => v.map((x) => x / lengths[i])),
    dot = (a, b) => a.reduce((v, x, i) => v + x * b[i], 0);
  const [a, b, c] = unit;
  return {
    similarity:
      Math.max(...lengths) - Math.min(...lengths) <= EPS * Math.max(...lengths) &&
      [dot(a, b), dot(a, c), dot(b, c)].every((v) => Math.abs(v) <= EPS),
  };
}

export function cadAffineVolume(volume, matrix) {
  validateAffineMatrix(matrix);
  if (!Number.isFinite(volume) || volume <= 0) throw Error('Natives CAD-Quellvolumen muss positiv und endlich sein.');
  const determinant =
      matrix[0] * (matrix[5] * matrix[10] - matrix[9] * matrix[6]) -
      matrix[4] * (matrix[1] * matrix[10] - matrix[9] * matrix[2]) +
      matrix[8] * (matrix[1] * matrix[6] - matrix[5] * matrix[2]),
    result = volume * Math.abs(determinant);
  if (!Number.isFinite(result) || result <= 0) throw Error('Affines CAD-Volumen liegt außerhalb des Zahlenbereichs.');
  return result;
}

function maximumShapeTolerance(oc, shape) {
  let maximum = 0;
  for (const [type, cast] of [
    ['TopAbs_FACE', 'Face'],
    ['TopAbs_EDGE', 'Edge'],
    ['TopAbs_VERTEX', 'Vertex'],
  ]) {
    const entities = uniqueEntities(oc, shape, type);
    try {
      for (const raw of entities) {
        const entity = oc.TopoDS[cast](raw);
        try {
          const tolerance = oc.BRep_Tool.Tolerance(entity);
          if (!Number.isFinite(tolerance) || tolerance < 0)
            throw Error('Affine CAD-Geometrie besitzt keine endliche Konstruktionstoleranz.');
          maximum = Math.max(maximum, tolerance);
        } finally {
          entity.delete();
        }
      }
    } finally {
      entities.forEach((entity) => entity.delete());
    }
  }
  return maximum;
}

function nativeGeometrySections(brep) {
  const sections = [
    ['Curves', 'Polygon3D'],
    ['Surfaces', 'Triangulations'],
  ].map(([first, last]) => {
    const start = brep.indexOf('\n' + first + ' '),
      end = brep.indexOf('\n' + last + ' ', start + 1);
    if (start < 0 || end <= start) throw Error('Native affine CAD-Geometrie lässt sich nicht unabhängig prüfen.');
    return brep.slice(start, end);
  });
  return sections;
}

function repairAffineParameters(oc, shape, source) {
  const analyzer = new oc.BRepCheck_Analyzer(shape);
  let valid;
  try {
    valid = analyzer.IsValid();
  } finally {
    analyzer.delete();
  }
  if (valid) return;
  if (typeof oc.BRepLib?.SameParameter !== 'function')
    throw Error('Affine CAD-Kurven benötigen die native Parameterreparatur.');
  const maximumBefore = maximumShapeTolerance(oc, shape),
    before = writeCadBrep(oc, shape),
    sourceBefore = writeCadBrep(oc, source),
    geometryBefore = nativeGeometrySections(before);
  // A general native transform retains its 3D curves/surfaces, but converted
  // trimmed screw faces can lose matching edge/pcurve parameters. Recompute
  // those native parameters without changing the source body or its matrix.
  oc.BRepLib.SameParameter(shape, 1e-7, true);
  // Retain the pre-existing transformed tolerance envelope; there is no fixed
  // budget floor that could silently relax a small source feature.
  if (maximumShapeTolerance(oc, shape) > maximumBefore * (1 + 1e-9))
    throw Error('Affine CAD-Parameterreparatur überschreitet die ursprüngliche Konstruktionstoleranz.');
  const geometryAfter = nativeGeometrySections(writeCadBrep(oc, shape));
  if (
    geometryBefore.some((value, index) => value !== geometryAfter[index]) ||
    sourceBefore !== writeCadBrep(oc, source)
  )
    throw Error('Affine CAD-Parameterreparatur hat ursprüngliche 3D-Geometrie verändert.');
  // The caller performs the full solid/membership/volume validation next.
}

export function transformCad(oc, shape, matrix) {
  assertCadKernelUsable(oc);
  matrix = validateAffineMatrix(matrix);
  const info = matrixInfo(matrix),
    capabilities = cadNativeCapabilities(oc);
  if (!info.similarity && !capabilities.generalAffine)
    throw Error('CAD-Kern benötigt BRepBuilderAPI_GTransform für ungleichmäßige Skalierung oder Scherung.');
  // The volume change of every nonsingular affine map is exactly |det(A)|.
  // Integrate the original native body, rather than reintegrating the many
  // NURBS patches created by a general GTransform at prohibitive cost.
  const volume = cadAffineVolume(cadVolume(oc, shape), matrix);
  let tr, builder, result;
  try {
    if (!info.similarity) {
      tr = new oc.gp_GTrsf();
      for (let row = 0; row < 3; row++)
        for (let col = 0; col < 4; col++) tr.SetValue(row + 1, col + 1, matrix[col * 4 + row]);
      tr.SetForm();
      if (capabilities.generalAffine && typeof oc.FormnaroCadBridge?.Transform === 'function')
        result = oc.FormnaroCadBridge.Transform(shape, tr);
      else {
        builder = new oc.BRepBuilderAPI_GTransform(shape, tr, true);
        result = builder.Shape();
      }
    } else {
      tr = new oc.gp_Trsf();
      tr.SetValues(...[0, 1, 2].flatMap((row) => [matrix[row], matrix[4 + row], matrix[8 + row], matrix[12 + row]]));
      builder = new oc.BRepBuilderAPI_Transform(shape, tr, true, false);
      result = builder.Shape();
    }
    repairAffineParameters(oc, result, shape);
    validateNativeResult(oc, result, volume);
    return result;
  } catch (error) {
    if (result) affineVolumes.delete(result);
    result?.delete();
    throw cadKernelFailure(oc, error);
  } finally {
    builder?.delete();
    tr?.delete();
  }
}

export function cadRayHits(oc, shape, { origin, direction, near = 0, far = 1e9, tolerance = 1e-7 } = {}) {
  assertCadKernelUsable(oc);
  if (!cadNativeCapabilities(oc).rayHits)
    throw Error('CAD-Strahlschnitt benötigt die native IntCurvesFace-Schnittstelle.');
  if (
    ![origin, direction].every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) ||
    Math.hypot(...direction) === 0 ||
    ![near, far, tolerance].every(Number.isFinite) ||
    near < 0 ||
    far <= near ||
    tolerance <= 0
  )
    throw Error('Ungültiger CAD-Strahl.');
  const largest = Math.max(...direction.map(Math.abs)),
    scaled = direction.map((v) => v / largest),
    point = new oc.gp_Pnt(...origin),
    dir = new oc.gp_Dir(...scaled);
  try {
    return JSON.parse(oc.FormnaroCadBridge.RayHitsJson(shape, point, dir, near, far, tolerance));
  } finally {
    dir.delete();
    point.delete();
  }
}

export function cadClassifyPoint(oc, shape, point, { tolerance = 1e-7 } = {}) {
  assertCadKernelUsable(oc);
  if (!cadNativeCapabilities(oc).solidPointClassification)
    throw Error('CAD-Konturzuordnung benötigt den nativen Körperklassifikator.');
  if (
    !Array.isArray(point) ||
    point.length !== 3 ||
    !point.every(Number.isFinite) ||
    !Number.isFinite(tolerance) ||
    tolerance <= 0
  )
    throw Error('Ungültiger CAD-Klassifikationspunkt.');
  const nativePoint = new oc.gp_Pnt(...point);
  try {
    const state = oc.FormnaroCadBridge.ClassifyPoint(shape, nativePoint, tolerance);
    if (!['inside', 'outside', 'boundary'].includes(state))
      throw Error('CAD-Klassifikator liefert keinen eindeutigen Zustand.');
    return state;
  } finally {
    nativePoint.delete();
  }
}

export function cadExportMesh(oc, shape, { deflection = 0.01, angleDegrees = 5 } = {}) {
  if (!cadNativeCapabilities(oc).doubleExportMesh) throw Error('CAD-Export benötigt die native Double-Tessellierung.');
  if (
    !Number.isFinite(deflection) ||
    deflection < 1e-7 ||
    !Number.isFinite(angleDegrees) ||
    angleDegrees <= 0 ||
    angleDegrees > 180
  )
    throw Error('Ungültige CAD-Exportqualität; die native Mindestdeflektion beträgt 0,0000001 mm.');
  const copy = oc.BRepToolsWrapper.Read(writeCadBrep(oc, shape));
  let result;
  try {
    result = JSON.parse(oc.FormnaroCadBridge.ExportMeshJson(copy, deflection, (angleDegrees * Math.PI) / 180));
  } finally {
    copy.delete();
  }
  const { vertices, triangles, faceGroups } = result;
  if (
    ![vertices, triangles, faceGroups].every((v) => Array.isArray(v) && v.length > 0 && v.length % 3 === 0) ||
    vertices.length > MAX_DISPLAY_COORDINATES ||
    triangles.length > MAX_DISPLAY_INDICES ||
    faceGroups.length > 120000 ||
    vertices.some((v) => !Number.isFinite(v)) ||
    triangles.some((v) => !Number.isSafeInteger(v) || v < 0 || v >= vertices.length / 3)
  )
    throw Error('Ungültige CAD-Exportpuffer.');
  let offset = 0;
  for (let i = 0; i < faceGroups.length; i += 3) {
    if (
      !faceGroups.slice(i, i + 3).every(Number.isSafeInteger) ||
      faceGroups[i] !== offset ||
      faceGroups[i + 1] <= 0 ||
      faceGroups[i + 1] % 3 ||
      faceGroups[i + 2] <= 0
    )
      throw Error('Ungültige CAD-Exportflächen.');
    offset += faceGroups[i + 1];
  }
  if (offset !== triangles.length) throw Error('Unvollständige CAD-Exportflächen.');
  return cadCleanExportTriangles(result);
}

export function cadDisplayMesh(oc, shape, quality) {
  return displayFromCopy(oc, writeCadBrep(oc, shape), quality);
}

export function cadDisplayMeshFromBrep(oc, brep, quality) {
  assertCadKernelUsable(oc);
  if (!brepHasNoTriangulation(brep)) throw Error('CAD-BRep muss triangulierungsfrei sein.');
  return displayFromCopy(oc, brep, quality);
}

function displayFromCopy(oc, brep, { deflection = 0.02, angleDegrees = 8 } = {}) {
  if (
    !Number.isFinite(deflection) ||
    deflection <= 0 ||
    !Number.isFinite(angleDegrees) ||
    angleDegrees <= 0 ||
    angleDegrees > 180
  )
    throw Error('Ungültige CAD-Anzeigequalität.');
  // OCCT meshing also updates transient shape flags/tolerances. Tessellate an
  // independent geometric BRep copy so native mass proofs and source geometry
  // remain byte-identical at every display/export quality.
  const copy = oc.BRepToolsWrapper.Read(brep);
  let raw;
  try {
    raw = oc.ReplicadMeshExtractor.extract(copy, deflection, (angleDegrees * Math.PI) / 180, false);
    const vertexSize = raw.getVerticesSize(),
      normalSize = raw.getNormalsSize(),
      indexSize = raw.getTrianglesSize(),
      groupSize = raw.getFaceGroupsSize();
    if (
      ![vertexSize, normalSize, indexSize, groupSize].every((v) => Number.isSafeInteger(v) && v > 0 && v % 3 === 0) ||
      vertexSize > MAX_DISPLAY_COORDINATES ||
      indexSize > MAX_DISPLAY_INDICES ||
      groupSize > 120000 ||
      normalSize !== vertexSize
    )
      throw Error('CAD-Anzeigenetz überschreitet die Projektgrenze oder besitzt ungültige Puffer.');
    const buffer = oc.wasmMemory.buffer,
      floats = (pointer, size) => Array.from(new Float32Array(buffer, pointer >>> 0, size)),
      uints = (pointer, size) => Array.from(new Uint32Array(buffer, pointer >>> 0, size));
    const result = {
      vertices: floats(raw.getVerticesPtr(), vertexSize),
      normals: floats(raw.getNormalsPtr(), normalSize),
      triangles: uints(raw.getTrianglesPtr(), indexSize),
      faceGroups: uints(raw.getFaceGroupsPtr(), groupSize),
    };
    if (
      result.vertices.some((v) => !Number.isFinite(v)) ||
      result.normals.some((v) => !Number.isFinite(v)) ||
      result.triangles.some((v) => v >= vertexSize / 3)
    )
      throw Error('Ungültige CAD-Anzeigepuffer.');
    const faces = uniqueEntities(oc, copy, 'TopAbs_FACE'),
      byHash = new Map();
    try {
      // Replicad stores memory-identity hashes, which change after BRep reads.
      // Replace them with this body's one-based unique TopExp face index, the
      // same convention used by the native CAD ray bridge. A hash collision is
      // an ambiguity, never grounds for silently selecting a different face.
      for (let i = 0; i < faces.length; i++) {
        const hash = oc.ReplicadShapeHasher.HashCode(faces[i], 2147483647),
          ids = byHash.get(hash) || [];
        ids.push(i + 1);
        byHash.set(hash, ids);
      }
      let offset = 0;
      for (let i = 0; i < groupSize; i += 3) {
        if (result.faceGroups[i] !== offset || result.faceGroups[i + 1] % 3 || !result.faceGroups[i + 1])
          throw Error('Ungültige CAD-Flächenzuordnung.');
        const ids = byHash.get(result.faceGroups[i + 2]);
        if (!ids || ids.length !== 1) throw Error('CAD-Flächenzuordnung ist unbekannt oder mehrdeutig.');
        result.faceGroups[i + 2] = ids[0];
        offset += result.faceGroups[i + 1];
      }
      if (offset !== indexSize) throw Error('Unvollständige CAD-Flächenzuordnung.');
    } finally {
      faces.forEach((face) => face.delete());
    }
    return result;
  } finally {
    raw?.delete();
    copy.delete();
  }
}
