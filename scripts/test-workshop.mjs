import { spawnSync } from 'node:child_process';
import electron from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const groups = process.argv.slice(2);
if (!groups.length) {
  groups.push('repair', 'imports', 'large', 'basics', 'edges', 'catalog', 'link', 'cables', 'mechanics', 'machines');
  if (env.FORMNARO_WORKSHOP_PACKAGE) groups.push('freecad');
  if (env.FORMNARO_WORKSHOP_ORCA === '1') groups.push('orca');
}
const failed = [];
for (const group of groups) {
  const temp = path.resolve(tmpdir());
  const out = mkdtempSync(path.join(temp, 'formnaro-workshop-'));
  const result = spawnSync(electron, [path.join(cwd, 'tests/workshop-desktop.cjs'), group], {
    cwd,
    env: { ...env, FORMNARO_WORKSHOP_OUTPUT: out },
    windowsHide: true,
    stdio: 'inherit',
    timeout: 420000,
  });
  if (result.status !== 0) {
    failed.push(group);
    console.error(group, result.error ?? result.status, out);
  } else if (path.dirname(out) === temp && path.basename(out).startsWith('formnaro-workshop-')) {
    rmSync(out, { recursive: true, force: true, maxRetries: 4 });
  }
}
if (failed.length) throw Error('Failed workshop groups: ' + failed.join(', '));
