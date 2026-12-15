const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const outputArgument = '--formnaro-desktop-test-output=';

function childOutput() {
  const output = process.argv.find(arg => arg.startsWith(outputArgument))?.slice(outputArgument.length);
  if (!output) throw new Error('Start this desktop test with Node.');
  return output;
}

function runDesktopTest(script, prefix, proofPath) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [script, outputArgument + out], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 1260000,
    env,
  });

  if (result.status !== 0 || result.error) {
    console.error(JSON.stringify({ out, error: result.error?.message ?? 'Electron test failed' }));
    // Keep diagnostic files from failed tests outside the profile.
    removeTestDirectory(path.join(out, 'profile'));
    return result.status ?? 1;
  }

  const report = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
  removeTestDirectory(out);
  fs.mkdirSync(path.dirname(proofPath), { recursive: true });
  fs.writeFileSync(proofPath, JSON.stringify({ out, ...report, profileCleaned: true }, null, 2));
  console.log(JSON.stringify({ out, ok: true, checks: report.checks.length }));
  return 0;
}

function removeTestDirectory(directory) {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (fs.lstatSync(directory, { throwIfNoEntry: false })) {
    throw new Error('Desktop test directory still exists: ' + directory);
  }
}

module.exports = { childOutput, runDesktopTest };
