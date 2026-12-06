// OCCT cannot report a failed allocation inside the kernel: malloc returns null
// and the algorithm then traps on a damaged heap ("table index is out of
// bounds", "null function"). Booleans are the largest native working sets, so
// they run under the request memory budget: a full heap is refused before
// Build, growth beyond the budget is denied and recorded, and the trap that
// follows a denied growth is reported as memory exhaustion instead of an
// unexplained kernel crash. The damaged kernel is still poisoned and retired.
import { CAD_MEMORY_POLICY } from './cad-native-memory.js';
import { cadKernelFailure, poisonCadKernel } from './cad-kernel-fatal.js';

const PAGE = 65536;
const guards = new WeakMap();
const BUILDERS = ['BRepAlgoAPI_BooleanOperation', 'BRepAlgoAPI_BuilderAlgo', 'BRepAlgoAPI_Section', 'BRepAlgoAPI_Splitter'];

export function cadBooleanMemoryMessage(faces) {
  const facets =
    Number.isInteger(faces) && faces >= 1000
      ? ` Beteiligt ist ein Körper mit ${faces} Flächen, typisch für eine STL-Umwandlung.`
      : '';
  return (
    'CAD-Speicherbudget erreicht: Diese boolesche Operation braucht mehr Arbeitsspeicher, als der CAD-Kern zulässt.' +
    facets +
    ' Ausschnittkörper einzeln abziehen, am Netzmodell schneiden oder die STL mit Flächenerkennung umwandeln.' +
    ' Das bestätigte Modell bleibt erhalten.'
  );
}

/** Installs the boolean memory budget on one kernel instance. Idempotent. */
export function installCadMemoryGuard(oc, { limitBytes = CAD_MEMORY_POLICY.stopBytes } = {}) {
  if (!oc?.wasmMemory || guards.has(oc)) return;
  const guard = { defaultLimit: limitBytes, limitBytes, active: 0, exhausted: null, faces: null };
  guards.set(oc, guard);
  const memory = oc.wasmMemory,
    grow = memory.grow.bind(memory);
  // The runtime retries a refused growth with smaller amounts; only a growth
  // that finally fails leaves an exhaustion record behind.
  memory.grow = function (pages) {
    const reservedBytes = memory.buffer.byteLength,
      requestedBytes = reservedBytes + pages * PAGE;
    if (guard.active && requestedBytes > guard.limitBytes) {
      guard.exhausted = { requestedBytes, limitBytes: guard.limitBytes, reservedBytes };
      throw new RangeError('CAD-Speicherbudget der booleschen Operation überschritten.');
    }
    try {
      const previous = grow(pages);
      guard.exhausted = null;
      return previous;
    } catch (error) {
      guard.exhausted = { requestedBytes, limitBytes: null, reservedBytes };
      throw error;
    }
  };
  const wrapped = new Set();
  for (const name of BUILDERS) {
    let holder = oc[name]?.prototype;
    while (holder && !Object.hasOwn(holder, 'Build')) holder = Object.getPrototypeOf(holder);
    if (!holder || wrapped.has(holder)) continue;
    wrapped.add(holder);
    const build = holder.Build;
    holder.Build = function (...args) {
      if (memory.buffer.byteLength >= guard.limitBytes)
        throw Object.assign(Error(cadBooleanMemoryMessage(guard.faces)), {
          code: 'CAD_MEMORY_BUDGET',
          cadBooleanMemory: true,
          cadPhase: 'boolean-memory',
          ...(Number.isInteger(guard.faces) ? { cadOperandFaces: guard.faces } : {}),
        });
      guard.active++;
      guard.exhausted = null;
      try {
        return build.apply(this, args);
      } catch (error) {
        if (guard.exhausted) {
          // Whatever OCCT threw after a refused allocation, its heap is no longer trustworthy.
          poisonCadKernel(oc);
          if (error && typeof error === 'object') {
            error.code ??= 'CAD_KERNEL_FATAL';
            error.cadMemoryExhausted = true;
            if (Number.isInteger(guard.faces)) error.cadOperandFaces = guard.faces;
          }
        }
        throw cadKernelFailure(oc, error);
      } finally {
        guard.active--;
      }
    };
    // Embind's overload dispatcher looks up `overloadTable` on the property it
    // is installed as, which is now this wrapper.
    for (const key of Object.keys(build)) holder.Build[key] = build[key];
  }
}

/** Test and configuration hook; `null` restores the installed default. */
export function setCadBooleanMemoryLimit(oc, bytes) {
  const guard = guards.get(oc);
  if (!guard) throw Error('Der CAD-Speicherwächter ist für diesen Kern nicht installiert.');
  guard.limitBytes = bytes == null ? guard.defaultLimit : bytes;
}

/** Runs native work under the boolean memory budget (used by guarded Build calls). */
export function withCadBooleanMemoryBudget(oc, fn) {
  const guard = guards.get(oc);
  if (!guard) return fn();
  guard.active++;
  try {
    return fn();
  } finally {
    guard.active--;
  }
}

/** Remembers the largest operand face count for the next memory message. */
export function noteCadOperandFaces(oc, faces) {
  const guard = guards.get(oc);
  if (guard) guard.faces = Number.isInteger(faces) ? faces : null;
}

/** The recorded growth failure since the last guarded Build, or null. */
export function cadMemoryExhaustion(oc) {
  const exhausted = guards.get(oc)?.exhausted;
  return exhausted ? { ...exhausted } : null;
}
