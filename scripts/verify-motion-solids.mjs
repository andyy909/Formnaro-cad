import { motionPoses } from '../src/cad-route-motion.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export async function verifySolids(project, seq, report, file, python, dir) {
  const frames = new Map(),
    jobs = [];
  for (const pair of report.pairs.filter((p) => !p.initial)) {
    if (!frames.has(pair.frame)) frames.set(pair.frame, []);
    frames.get(pair.frame).push(pair);
  }
  for await (const { frame, pose, moves } of motionPoses(project, seq)) {
    for (const pair of frames.get(frame) ?? []) {
      const job = { ...pair };
      for (const side of ['left', 'right']) {
        const id = pair[side + 'Id'];
        assert(!moves.get(id)?.absent);
        job[side] = Array.from(pose.transforms.get(id));
        job[side + 'Top'] = moves.get(id)?.clipTop;
      }
      jobs.push(job);
    }
  }
  const input = path.join(dir, 'pairs.json'),
    output = path.join(dir, 'solids.jsonl');
  fs.writeFileSync(input, JSON.stringify(jobs));
  const result = spawnSync(
    python,
    ['-I', '-B', fileURLToPath(new URL('./verify-robot.py', import.meta.url)), file, input, output],
    { windowsHide: true, encoding: 'utf8', timeout: 900000 },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const rows = fs
    .readFileSync(output, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  assert.equal(rows.length, jobs.length);
  assert.equal(rows.length, report.pairs.filter((p) => !p.initial).length);
  return { checked: rows.length, hits: rows.filter((r) => r.volume > 1e-5) };
}
