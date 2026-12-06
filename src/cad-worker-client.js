import { createCadDisplayDecoder } from './cad-display-cache.js';
const MAX_UNION_RETRIES = 4,
  MAX_EXACT_UNIONS = 32;
function aborted(message = 'CAD-Berechnung abgebrochen.') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = 'ABORTED';
  return error;
}

// One persistent worker, recycled on cancellation/crash. There is deliberately
// no import of the mesh kernel. The worker factory is supplied by the host.
export function createCadWorkerClient({
  createWorker,
  confirmed = () => null,
  initialization = () => ({}),
  onError = () => {},
} = {}) {
  if (typeof createWorker !== 'function') throw new TypeError('CAD-Worker-Factory fehlt.');
  let memory = null,
    retirements = 0,
    proofs = [];
  let worker = null,
    generation = 0,
    sequence = 0,
    disposed = false,
    recycleRequested = false,
    heapBytes = 0;
  // Unions whose plain native result was invalid and whose exact recovery did not
  // fit into the same kernel. Later requests start them with the exact identity.
  const exactUnions = new Set(),
    waiting = [];
  const jobs = new Map(),
    displayDecoder = createCadDisplayDecoder();
  let measuring = false,
    measurePayload = false;
  const samples = [];
  let sentMessages = 0,
    receivedMessages = 0,
    sentJsonBytes = 0,
    receivedJsonBytes = 0,
    measurementErrors = 0;
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  function payloadBytes(value) {
    if (!measurePayload) return null;
    try {
      return new TextEncoder().encode(JSON.stringify(value)).byteLength;
    } catch {
      measurementErrors++;
      return null;
    }
  }
  function send(instance, value) {
    sentMessages++;
    const bytes = payloadBytes(value);
    if (bytes !== null) sentJsonBytes += bytes;
    instance.postMessage(value);
  }

  function stop(error) {
    generation++;
    const old = worker;
    worker = null;
    recycleRequested = false;
    heapBytes = 0;
    displayDecoder.clear();
    if (old) {
      old.onmessage = null;
      old.onerror = null;
      old.terminate();
    }
    const pending = [...jobs.values(), ...waiting.splice(0)];
    jobs.clear();
    for (const job of pending) {
      job.cleanup();
      job.reject(error);
    }
  }
  function ensure() {
    if (disposed) throw aborted('CAD-Dienst wurde geschlossen.');
    if (worker) return worker;
    const currentGeneration = ++generation,
      instance = createWorker();
    worker = instance;
    instance.onmessage = ({ data }) => {
      if (worker !== instance || data.generation !== currentGeneration) return;
      receivedMessages++;
      const received = payloadBytes(data);
      if (received !== null) receivedJsonBytes += received;
      const job = jobs.get(data.id);
      if (!job || data.revision !== job.revision) return;
      if (Number.isSafeInteger(data.heapBytes) && data.heapBytes >= 0) heapBytes = data.heapBytes;
      if (data.memory && typeof data.memory === 'object') memory = data.memory;
      if (Array.isArray(data.proofs)) proofs = data.proofs;
      if (data.type === 'hostRequest') {
        if (!Number.isSafeInteger(data.callId) || job.hostCalls.has(data.callId) || job.hostCalls.size >= 500) {
          stop(Object.assign(Error('Ungültige native Worker-Rückfrage.'), { code: 'CAD_HOST_REQUEST' }));
          return;
        }
        job.hostCalls.add(data.callId);
        Promise.resolve()
          .then(() => {
            if (!job.host)
              throw Object.assign(Error('FreeCAD-Abhängigkeit benötigt die Desktop-Parameteraktualisierung.'), {
                code: 'CAD_HOST_UNAVAILABLE',
              });
            return job.host(data.request, { signal: job.hostAbort.signal });
          })
          .then(
            (value) => {
              if (worker === instance && jobs.get(data.id) === job)
                send(instance, {
                  type: 'hostReply',
                  id: data.id,
                  generation: currentGeneration,
                  revision: job.revision,
                  callId: data.callId,
                  ok: true,
                  value,
                });
            },
            (error) => {
              if (worker === instance && jobs.get(data.id) === job)
                send(instance, {
                  type: 'hostReply',
                  id: data.id,
                  generation: currentGeneration,
                  revision: job.revision,
                  callId: data.callId,
                  ok: false,
                  message: error.message,
                  code: error.code,
                  feedback: error.feedback,
                });
            },
          );
        return;
      }
      if (data.type === 'progress') {
        job.progress?.(data.value);
        return;
      }
      if (!['result', 'error'].includes(data.type)) return;
      jobs.delete(data.id);
      if (data.type === 'error' && retryable(job, data.retryExactUnion)) {
        exactUnions.add(data.retryExactUnion);
        if (exactUnions.size > MAX_EXACT_UNIONS) exactUnions.delete(exactUnions.values().next().value);
        job.retries++;
        waiting.push(job);
        recycleRequested = true;
        retireIfIdle();
        return;
      }
      job.cleanup();
      const sample =
        measuring && job.started !== null
          ? {
              job: job.diagnostics.job,
              operation: job.diagnostics.operation ?? null,
              elapsedMs: clock() - job.started,
              resultJsonBytes: received,
              heapBytes,
              ...(data.timing
                ? {
                    workerTiming: data.timing,
                    transportAndQueueMs: Math.max(
                      0,
                      clock() - job.started - data.timing.preparationMs - data.timing.operationMs,
                    ),
                  }
                : {}),
            }
          : null;
      if (sample) {
        samples.push(sample);
        if (samples.length > 128) samples.shift();
      }
      recycleRequested ||= data.recycleWorker === true;
      if (data.type === 'error') {
        const error = new Error(data.message || 'CAD-Berechnung fehlgeschlagen.');
        error.code = data.code || 'CAD_ERROR';
        if (typeof data.bodyId === 'string' && typeof data.stepId === 'string') {
          error.bodyId = data.bodyId;
          error.stepId = data.stepId;
          if (Number.isInteger(data.edgeIndex)) error.edgeIndex = data.edgeIndex;
        }
        if (data.feedback) error.feedback = data.feedback;
        if (typeof data.stack === 'string') error.stack = data.stack;
        try {
          onError(error, { ...job.diagnostics, phase: data.phase });
        } catch {}
        job.reject(error);
        // A lost kernel must not receive the queued jobs of its worker.
        if (error.code === 'CAD_KERNEL_FATAL' || data.kernelLost === true) stop(error);
      } else {
        try {
          const start = sample ? clock() : 0,
            value =
              job.diagnostics.job === 'display' ? displayDecoder.decode(data.result, job.displayMeshes) : data.result;
          if (sample) sample.decodeMs = clock() - start;
          job.resolve(value);
        } catch (error) {
          job.reject(error);
        }
      }
      // Queued jobs must finish before retiring; no rejected results or new
      // model state. A later request initializes from its confirmed snapshot.
      if (worker === instance) retireIfIdle();
    };
    instance.onerror = (event) => {
      if (worker === instance) {
        const error = new Error(event.message || 'CAD-Worker abgestürzt.');
        try {
          onError(error, { source: 'cad-worker-crash' });
        } catch {}
        stop(error);
      }
    };
    try {
      send(instance, {
        type: 'initialize',
        generation: currentGeneration,
        confirmed: confirmed(),
        resources: initialization(),
        proofs,
        ...(exactUnions.size ? { exactUnions: [...exactUnions] } : {}),
      });
    } catch (error) {
      stop(error);
      throw error;
    }
    return instance;
  }
  // A request with host calls may have reached other programs and is never
  // repeated. A union that already ran exactly cannot improve by repetition.
  function retryable(job, key) {
    return (
      typeof key === 'string' &&
      /^[0-9a-f]{64}$/.test(key) &&
      !exactUnions.has(key) &&
      job.retries < MAX_UNION_RETRIES &&
      !job.hostCalls.size
    );
  }
  function dispatch(job) {
    const id = ++sequence;
    try {
      const instance = ensure();
      jobs.set(id, job);
      send(instance, {
        type: 'compute',
        id,
        generation,
        revision: job.revision,
        ...(measuring ? { measureTiming: true } : {}),
        ...(exactUnions.size ? { exactUnions: [...exactUnions] } : {}),
        request: job.displayMeshes ? { ...job.request, knownMeshes: [...job.displayMeshes.keys()] } : job.request,
      });
    } catch (error) {
      jobs.delete(id);
      job.cleanup();
      job.reject(error);
    }
  }
  function retireIfIdle() {
    if (worker && recycleRequested && !jobs.size) {
      const instance = worker;
      generation++;
      retirements++;
      worker = null;
      recycleRequested = false;
      heapBytes = 0;
      displayDecoder.clear();
      instance.onmessage = null;
      instance.onerror = null;
      instance.terminate();
      for (const job of waiting.splice(0)) {
        // Mesh tokens restart in every worker and must not meet older meshes.
        job.displayMeshes &&= new Map();
        dispatch(job);
      }
    }
  }
  function trim() {
    if (heapBytes < 512 * 1024 * 1024) return false;
    recycleRequested = true;
    retireIfIdle();
    return true;
  }
  function run(request, { revision, signal, progress, host } = {}) {
    if (signal?.aborted) return Promise.reject(aborted());
    try {
      ensure();
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => stop(aborted()),
        hostAbort = new AbortController();
      const cleanup = () => {
        hostAbort.abort();
        signal?.removeEventListener('abort', onAbort);
      };
      const diagnostics = {
        source: 'cad-worker',
        job: request.job,
        operation: request.operation?.name ?? request.operation?.kind ?? request.query?.kind,
        nodeCount: request.project?.nodes?.length ?? 0,
        heapBytes,
      };
      const displayMeshes = request.job === 'display' ? displayDecoder.capture() : undefined;
      signal?.addEventListener('abort', onAbort, { once: true });
      dispatch({
        request,
        revision,
        resolve,
        reject,
        cleanup,
        progress,
        host,
        hostAbort,
        hostCalls: new Set(),
        retries: 0,
        diagnostics,
        started: measuring ? clock() : null,
        displayMeshes,
      });
    });
  }
  return {
    run,
    trim,
    measureTransport: (value, { payload = true } = {}) => {
      measuring = !!value;
      measurePayload = measuring && payload;
      samples.length = 0;
      sentMessages = receivedMessages = sentJsonBytes = receivedJsonBytes = measurementErrors = 0;
    },
    transportState: () => ({
      enabled: measuring,
      sentMessages,
      receivedMessages,
      sentJsonUtf8Bytes: measurePayload ? sentJsonBytes : null,
      receivedJsonUtf8Bytes: measurePayload ? receivedJsonBytes : null,
      measurementErrors,
      samples: samples.map((v) => ({ ...v })),
      payloadDefinition:
        'UTF-8 JSON representation of full messages; not Chromium structured-clone wire bytes. Measurement serialization overhead is included in observed request latency.',
    }),
    cancel: () => stop(aborted()),
    dispose: () => {
      disposed = true;
      stop(aborted());
    },
    state: () => ({
      generation,
      running: jobs.size + waiting.length,
      loaded: !!worker,
      disposed,
      heapBytes,
      memory,
      retirements,
      displayCache: displayDecoder.state(),
    }),
  };
}

// CAD and display caches have independent instances and budgets. Eviction calls
// dispose exactly once, so retained OpenCascade handles do not grow unbounded.
export function createCadCache({ maxEntries = 128, maxBytes = 64 * 1024 * 1024, dispose = () => {} } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new TypeError('Ungültige Cachegrenze.');
  const values = new Map();
  let bytes = 0;
  function remove(key) {
    const entry = values.get(key);
    if (!entry) return false;
    values.delete(key);
    bytes -= entry.bytes;
    dispose(entry.value);
    return true;
  }
  function get(key) {
    const entry = values.get(key);
    if (!entry) return undefined;
    values.delete(key);
    values.set(key, entry);
    return entry.value;
  }
  function find(predicate) {
    for (const key of [...values.keys()].reverse()) {
      const entry = values.get(key);
      if (predicate(entry.value, key)) return get(key);
    }
    return undefined;
  }
  function set(key, value, cost) {
    if (!Number.isSafeInteger(cost) || cost < 1) throw new TypeError('CAD-Cache benötigt eine positive Bytegröße.');
    // A too-large value remains owned by the caller; leave an existing entry intact.
    if (cost > maxBytes) return false;
    if (values.get(key)?.value === value)
      throw new TypeError('Dasselbe CAD-Handle darf nicht erneut im Cache gespeichert werden.');
    remove(key);
    while (values.size >= maxEntries || bytes + cost > maxBytes) remove(values.keys().next().value);
    values.set(key, { value, bytes: cost });
    bytes += cost;
    return true;
  }
  return {
    get,
    find,
    set,
    entries: () => [...values].map(([key, entry]) => [key, entry.value]),
    delete: remove,
    clear: () => {
      for (const key of [...values.keys()]) remove(key);
    },
    state: () => ({ entries: values.size, bytes, maxEntries, maxBytes }),
  };
}
