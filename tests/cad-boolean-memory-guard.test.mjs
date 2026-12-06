import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { cadBoolean, setCadExactUnions } from '../src/cad-native-kernel.js';
import { cadGeometryDigest } from '../src/cad-geometry-digest.js';
import { isCadKernelPoisoned, poisonCadKernel } from '../src/cad-kernel-fatal.js';
import {
  cadMemoryExhaustion,
  setCadBooleanMemoryLimit,
  withCadBooleanMemoryBudget,
} from '../src/cad-memory-guard.js';
import { createCadWorkerRuntime } from '../src/cad-worker-runtime.js';
import { createCadWorkerClient } from '../src/cad-worker-client.js';
import { createCadProject, cadProjectRevision } from '../src/cad-project.js';

const quiet = { print: () => {}, printErr: () => {} };
function boxes(service) {
  const node = (id, x) =>
    service.nativeNode(
      { type: 'box', size: [10, 10, 10] },
      { id, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1] },
    );
  return [service.worldShape(node('a', 0)), service.worldShape(node('b', 5))];
}

test('boolean pre-check refuses before Build when the heap is at the budget and keeps the kernel usable', async () => {
  const oc = await loadCadKernel(quiet),
    service = createCadService({ oc }),
    [left, right] = boxes(service);
  try {
    setCadBooleanMemoryLimit(oc, 1);
    assert.throws(
      () => cadBoolean(oc, 'difference', left, right),
      (error) => error.code === 'CAD_MEMORY_BUDGET' && error.cadBooleanMemory === true,
    );
    assert.equal(isCadKernelPoisoned(oc), false);
    assert.equal(cadMemoryExhaustion(oc), null);
    setCadBooleanMemoryLimit(oc, null);
    const result = cadBoolean(oc, 'difference', left, right);
    assert.equal(result.IsNull(), false);
    result.delete();
  } finally {
    left.delete();
    right.delete();
    service.dispose();
  }
});

test('an exact union reports the boolean memory budget and the current operand face count', async () => {
  const oc = await loadCadKernel(quiet),
    service = createCadService({ oc }),
    [left, right] = boxes(service);
  try {
    const key = cadGeometryDigest(
      oc.FormnaroCadBridge.WriteNoTriangles(left) + '\n' + oc.FormnaroCadBridge.WriteNoTriangles(right),
    );
    setCadExactUnions(oc, [key]);
    setCadBooleanMemoryLimit(oc, oc.wasmMemory.buffer.byteLength);
    assert.throws(() => cadBoolean(oc, 'union', left, right), {
      code: 'CAD_MEMORY_BUDGET',
      cadBooleanMemory: true,
      cadOperandFaces: 6,
    });
    assert.equal(isCadKernelPoisoned(oc), false);
  } finally {
    left.delete();
    right.delete();
    service.dispose();
  }
});

test('heap growth beyond the boolean budget is denied and recorded only inside a boolean', async () => {
  const oc = await loadCadKernel(quiet),
    memory = oc.wasmMemory;
  setCadBooleanMemoryLimit(oc, memory.buffer.byteLength + 65536);
  assert.throws(() => withCadBooleanMemoryBudget(oc, () => memory.grow(2)), RangeError);
  const exhausted = cadMemoryExhaustion(oc);
  assert.ok(exhausted, 'denied growth must be recorded');
  assert.ok(exhausted.requestedBytes > exhausted.limitBytes);
  // Outside a boolean the kernel keeps its normal growth limit.
  const before = memory.buffer.byteLength;
  memory.grow(1);
  assert.equal(memory.buffer.byteLength, before + 65536);
});

test('native destructors are skipped on a poisoned kernel so cleanup cannot mask the trap', async () => {
  const oc = await loadCadKernel(quiet),
    service = createCadService({ oc }),
    [left, right] = boxes(service);
  poisonCadKernel(oc);
  assert.doesNotThrow(() => left.delete());
  assert.equal(left.isDeleted(), false, 'no native destructor may run on a damaged heap');
  const builder = new oc.BRepAlgoAPI_Cut();
  assert.doesNotThrow(() => builder.delete());
  right.delete();
});

test('a trap after exhausted kernel memory blocks queued native work', { timeout: 10000 }, async () => {
  const oc = await loadCadKernel(quiet);
  let boxCalls = 0;
  oc.BRepPrimAPI_MakeBox = new Proxy(oc.BRepPrimAPI_MakeBox, {
    construct(target, args) {
      if (++boxCalls === 1)
        throw Object.assign(new WebAssembly.RuntimeError('table index is out of bounds'), {
          cadMemoryExhausted: true,
          cadOperandFaces: 2183,
        });
      return Reflect.construct(target, args);
    },
  });
  let receive;
  const replies = new Promise((resolve) => {
      receive = resolve;
    }),
    project = createCadProject(),
    revision = cadProjectRevision(project),
    terminal = [];
  const runtime = createCadWorkerRuntime({
    createKernel: async () => oc,
    postMessage: (value) => {
      if (value.type === 'error' || value.type === 'result') {
        terminal.push(value);
        if (terminal.length === 2) receive(terminal);
      }
    },
  });
  runtime.receive({ type: 'initialize', generation: 1, confirmed: project });
  const request = { job: 'create', project, recipe: { type: 'box', size: [10, 10, 10] } };
  for (const id of [1, 2]) runtime.receive({ type: 'compute', generation: 1, id, revision, request });
  try {
    const [error, queued] = await replies;
    assert.equal(error.code, 'CAD_MEMORY_BUDGET');
    assert.equal(error.kernelLost, true);
    assert.equal(boxCalls, 1, 'a queued job may never enter the lost kernel');
    assert.equal(queued.type, 'error');
    assert.equal(queued.code, 'CAD_KERNEL_FATAL');
    assert.equal(queued.kernelLost, true);
  } finally {
    runtime.dispose();
  }
});

test('trap after exhausted kernel memory is reported as memory budget and replaces the worker', async () => {
  let receive;
  const reply = new Promise((resolve) => {
      receive = resolve;
    }),
    project = createCadProject(),
    revision = cadProjectRevision(project);
  const runtime = createCadWorkerRuntime({
    createKernel: async () => {
      throw Object.assign(new WebAssembly.RuntimeError('table index is out of bounds'), {
        cadMemoryExhausted: true,
        cadOperandFaces: 2183,
      });
    },
    postMessage: (value) => {
      if (value.type === 'error') receive(value);
    },
  });
  runtime.receive({ type: 'initialize', generation: 1, confirmed: project });
  runtime.receive({ type: 'compute', generation: 1, id: 1, revision, request: { job: 'scene', project } });
  const error = await reply;
  runtime.dispose();
  assert.equal(error.code, 'CAD_MEMORY_BUDGET');
  assert.equal(error.kernelLost, true);
  assert.equal(error.recycleWorker, true);
  assert.equal(error.proofs, undefined);
  assert.match(error.message, /Speicherbudget/);
  assert.match(error.message, /2183 Flächen/);
  assert.match(error.message, /einzeln/);
  assert.doesNotMatch(error.message, /Fehlerbericht/);
  assert.equal(error.feedback.nextAction, 'stop');
  assert.equal(error.feedback.retryable, false);

  // The queued second job must not reach the damaged kernel of the same worker.
  const workers = [],
    client = createCadWorkerClient({
      confirmed: () => ({ name: 'Bestätigt' }),
      createWorker: () => {
        const worker = {
          messages: [],
          stopped: false,
          postMessage(data) {
            this.messages.push(data);
          },
          terminate() {
            this.stopped = true;
          },
          send(data) {
            this.onmessage?.({ data });
          },
        };
        workers.push(worker);
        return worker;
      },
    });
  const first = client.run({ job: 'command' }, { revision: 'a' }),
    second = client.run({ job: 'query' }, { revision: 'a' }),
    worker = workers[0];
  worker.send({ ...worker.messages[1], ...error, id: worker.messages[1].id, generation: worker.messages[1].generation, revision: 'a' });
  await assert.rejects(first, { code: 'CAD_MEMORY_BUDGET' });
  await assert.rejects(second, { code: 'CAD_MEMORY_BUDGET' });
  assert.equal(worker.stopped, true);
  assert.equal(client.state().running, 0);
  client.dispose();
});
