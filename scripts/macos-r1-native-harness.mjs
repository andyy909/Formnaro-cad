// Native macOS evidence harness shared by the focused r1 regression jobs.
// It starts the packaged app on loopback, connects the renderer and main
// process debuggers and drives the real AppKit save/open panel through the
// existing XCUITest target. Diagnostics stay in the test process.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { open, readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { gpuArguments } from './macos-gpu-args.mjs';

// A translated (Rosetta) run needs a larger budget for long evaluations.
const evalTimeout = Number(process.env.FORMNARO_EVAL_TIMEOUT_MS || 30000);

export async function waitFor(probe, timeout, description) {
  const end = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(200);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + description);
}

export async function connectDebugger(url) {
  const socket = new WebSocket(url);
  await waitFor(() => socket.readyState === WebSocket.OPEN, 15000, 'the loopback debugger');
  const pending = new Map(),
    exceptions = [],
    consoleMessages = [];
  let sequence = 0;
  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data), receive = pending.get(data.id);
    if (receive) {
      pending.delete(data.id);
      receive(data);
    } else if (data.method === 'Runtime.exceptionThrown') {
      exceptions.push(
        data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text,
      );
    } else if (data.method === 'Runtime.consoleAPICalled') {
      consoleMessages.push(
        data.params.args?.map((item) => item.value ?? item.description ?? '').join(' '),
      );
    }
  });
  function send(method, params = {}, timeout = evalTimeout) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('Timed out: ' + method));
      }, timeout);
      pending.set(id, (data) => {
        clearTimeout(timer);
        if (data.error) reject(Error(JSON.stringify(data.error)));
        else resolve(data.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression, timeout = evalTimeout) {
    const reply = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeout,
    );
    if (reply.exceptionDetails)
      throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }
  await send('Runtime.enable');
  return { socket, send, evaluate, exceptions, consoleMessages, close: () => socket.close() };
}

export async function startApp({ bundleDir, resultDir, logName = 'Formnaro-start.log' }) {
  const executable = path.join(bundleDir, 'Formnaro.app/Contents/MacOS/Formnaro');
  const logPath = path.join(resultDir, logName);
  const handle = await open(logPath, 'w');
  let child;
  try {
    child = spawn(
      executable,
      [
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--inspect=127.0.0.1:0',
        ...gpuArguments(),
      ],
      { cwd: bundleDir, stdio: ['ignore', handle.fd, handle.fd], detached: true },
    );
  } finally {
    await handle.close();
  }
  let spawnError;
  child.once('error', (error) => {
    spawnError = error;
  });
  const target = await waitFor(
    async () => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error('Formnaro exited before creating a window: ' + (child.exitCode ?? child.signalCode));
      const port = (await readFile(logPath, 'utf8')).match(
        /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
      )?.[1];
      if (!port) return;
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
          signal: AbortSignal.timeout(2000),
        });
        return (await response.json()).find((item) => item.type === 'page' && item.url.startsWith('file:'));
      } catch {
        return undefined;
      }
    },
    Number(process.env.FORMNARO_START_TIMEOUT_MS || 90000),
    'the packaged Formnaro window',
  );
  const page = await connectDebugger(target.webSocketDebuggerUrl);
  const inspector = await waitFor(
    async () =>
      (await readFile(logPath, 'utf8')).match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1],
    15000,
    'the loopback main-process inspector',
  );
  const main = await connectDebugger(inspector);
  return {
    child,
    target,
    page,
    main,
    logPath,
    async navigateToTest() {
      const testPage = new URL(target.url);
      testPage.searchParams.set('test', '1');
      await page.send('Page.navigate', { url: testPage.href });
      await waitFor(() => page.evaluate('!!window.__cadTest'), 150000, 'the CAD test interface');
    },
    async close(force = true) {
      main.close();
      page.close();
      if (child.exitCode === null && child.signalCode === null) {
        if (!force) {
          try {
            await waitFor(
              () => child.exitCode !== null || child.signalCode !== null,
              15000,
              'the app to exit',
            );
            return;
          } catch {}
        }
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      }
    },
  };
}

export async function startUi({ xcuiProject, uiDir, logPath, resultBundle }) {
  const handle = await open(logPath, 'w');
  let child;
  try {
    child = spawn(
      'xcodebuild',
      [
        'test',
        '-project',
        xcuiProject,
        '-scheme',
        'SavePanelTests',
        '-destination',
        process.arch === 'x64' ? 'platform=macOS,arch=x86_64' : 'platform=macOS,arch=arm64',
        '-parallel-testing-enabled',
        'NO',
        '-derivedDataPath',
        path.join(uiDir, 'build'),
        '-resultBundlePath',
        resultBundle,
      ],
      { stdio: ['ignore', handle.fd, handle.fd] },
    );
  } finally {
    await handle.close();
  }
  let spawnError;
  child.once('error', (error) => {
    spawnError = error;
  });
  const events = async () => {
    const text = await readFile(logPath, 'utf8').catch(() => '');
    return text.split('\n').flatMap((line) => {
      const payload = line.match(/FORMNARO_UI (\{.*\})$/)?.[1];
      if (!payload) return [];
      try {
        return [JSON.parse(payload)];
      } catch {
        return [];
      }
    });
  };
  const running = () => {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error('XCUITest exited before finishing. See ' + path.basename(logPath));
  };
  const tail = async () =>
    (await readFile(logPath, 'utf8').catch(() => '')).split('\n').slice(-30).join('\n');
  const ready = await waitFor(
    async () => {
      running();
      return (await events()).find((response) => response.state === 'ready');
    },
    150000,
    'XCUITest to initialize macOS UI automation',
  ).catch(async (error) => {
    throw Error(error.message + '\nXCUITest log tail:\n' + (await tail()));
  });
  assert.ok(ready.directory, 'XCUITest did not report a writable control directory');
  let number = 0;
  async function click(action, { screenshot = false, name, directory, path: targetPath } = {}) {
    const requestNumber = ++number;
    const request = path.join(ready.directory, 'request-' + requestNumber + '.json');
    const temporary = request + '.tmp';
    await writeFile(
      temporary,
      JSON.stringify({
        action,
        screenshot,
        ...(name ? { name } : {}),
        ...(directory ? { directory } : {}),
        ...(targetPath ? { path: targetPath } : {}),
      }),
    );
    await rename(temporary, request);
    if (action === 'quit') return;
    const proof = await waitFor(
      async () => {
        running();
        return (await events()).find((response) => response.request === String(requestNumber));
      },
      120000,
      'XCUITest to click ' + action,
    ).catch(async (error) => {
      throw Error(error.message + '\nXCUITest log tail:\n' + (await tail()));
    });
    if (proof.error) throw Error(proof.error);
    return proof;
  }
  return {
    child,
    click,
    events,
    tail,
    async finish() {
      await click('quit');
      await waitFor(
        () => child.exitCode !== null || child.signalCode !== null,
        40000,
        'XCUITest to finish',
      ).catch(() => {});
      return child.exitCode;
    },
    kill() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    },
  };
}

export async function installMainDiagnostics(main) {
  return main.evaluate(
    `(() => {
      const electron = process.mainModule.require('electron');
      if (!globalThis.__formnaroMainDiag) {
        globalThis.__formnaroMainDiag = [];
        const dialog = electron.dialog;
        const original = dialog.showSaveDialog.bind(dialog);
        dialog.showSaveDialog = async (win, options) => {
          const entry = { at: Date.now(), event: 'showSaveDialog-enter',
            title: options?.title, defaultPath: options?.defaultPath };
          globalThis.__formnaroMainDiag.push(entry);
          try {
            const result = await original(win, options);
            globalThis.__formnaroMainDiag.push({ at: Date.now(), event: 'showSaveDialog-result',
              canceled: result?.canceled, filePath: result?.filePath });
            return result;
          } catch (error) {
            globalThis.__formnaroMainDiag.push({ at: Date.now(), event: 'showSaveDialog-error',
              message: error?.message });
            throw error;
          }
        };
        const openOriginal = dialog.showOpenDialog.bind(dialog);
        dialog.showOpenDialog = async (win, options) => {
          globalThis.__formnaroMainDiag.push({ at: Date.now(), event: 'showOpenDialog-enter',
            title: options?.title, defaultPath: options?.defaultPath });
          try {
            const result = await openOriginal(win, options);
            globalThis.__formnaroMainDiag.push({ at: Date.now(), event: 'showOpenDialog-result',
              canceled: result?.canceled, filePaths: result?.filePaths });
            return result;
          } catch (error) {
            globalThis.__formnaroMainDiag.push({ at: Date.now(), event: 'showOpenDialog-error',
              message: error?.message });
            throw error;
          }
        };
      }
      return true;
    })()`,
    20000,
  );
}

export const mainDiagnostics = (main) => main.evaluate('globalThis.__formnaroMainDiag ?? []', 20000);
