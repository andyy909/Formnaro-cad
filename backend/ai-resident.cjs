'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

// A process owns the CUDA context. Wait for its exit before starting training.
function createResident(python, source, root, base, device = 'auto', modules = '', cudaRoot) {
  let worker = null,
    closing = Promise.resolve(),
    serial = 0,
    status = { phase: 'off' };
  function launch(selected) {
    const proc = spawn(python, ['-I', '-B', '-u', path.join(source, 'runner.py'), root, base, '--resident'], {
      cwd: source,
      env: {
        ...process.env,
        FORMNARO_AI_DEVICE: selected,
        FORMNARO_AI_CUDA_ROOT: selected === 'auto' ? cudaRoot?.() || '' : '',
        FORMNARO_AI_MODULES: modules,
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pending = new Map();
    let end;
    const w = {
      proc,
      pending,
      closed: new Promise((resolve) => {
        end = resolve;
      }),
      stderr: '',
      failure: null,
    };
    worker = w;
    function fail(error) {
      if (!w.failure) w.failure = error;
      for (const call of pending.values()) call.reject(error);
      pending.clear();
      if (worker === w) {
        status = { phase: 'error', parent: status.parent, error: error.message };
        retire();
      }
    }
    proc.stderr.on('data', (data) => {
      w.stderr = (w.stderr + data.toString()).slice(-1400);
    });
    proc.once('error', fail);
    proc.stdin.on('error', fail);
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      const call = pending.get(ev.request);
      if (!call) return;
      if (ev.error || !ev.status || (call.ask && !ev.answer))
        return fail(
          Object.assign(Error(ev.error || 'Unvollständige Antwort des Modellprozesses.'), {
            retryCPU: ev.retryCPU === true,
          }),
        );
      pending.delete(ev.request);
      if (worker === w && ev.request === serial) status = { ...ev.status, phase: 'ready', parent: call.parent };
      call.resolve(ev.answer);
    });
    proc.once('close', (code) => {
      end();
      if (worker === w || pending.size)
        fail(
          w.failure ||
            Object.assign(Error(w.stderr || 'Modellprozess beendet (' + code + ').'), { retryCPU: code === 78 }),
        );
    });
    return w;
  }
  function retire() {
    const w = worker;
    if (!w) return closing;
    worker = null;
    for (const call of w.pending.values()) call.reject(Error('Modellspeicher freigegeben.'));
    w.pending.clear();
    w.proc.stdin.end();
    // The CPU interpreter can still be importing native libraries before it reads stdin.
    if (device === 'cpu' || device === 'auto') {
      const timeout = setTimeout(() => w.proc.kill(), 2000);
      timeout.unref();
      w.closed.then(() => clearTimeout(timeout));
    }
    closing = w.closed;
    return closing;
  }
  function release() {
    serial++;
    status = { phase: 'off' };
    return retire();
  }
  async function request(plan, selected = device) {
    const id = ++serial;
    const ask = typeof plan.text === 'string';
    if (status.parent !== plan.parent || status.phase !== 'ready') status = { phase: 'loading', parent: plan.parent };
    await closing;
    if (id !== serial) throw Error('Modellauswahl geändert.');
    const w = worker || launch(selected);
    return new Promise((resolve, reject) => {
      w.pending.set(id, { resolve, reject, parent: plan.parent, ask });
      w.proc.stdin.write(JSON.stringify({ id, plan }) + '\n');
    }).catch((error) => {
      if (error.retryCPU && selected === 'auto' && serial === id) return request(plan, 'cpu');
      throw error;
    });
  }
  return { request, release, state: () => status };
}
module.exports = { createResident };
