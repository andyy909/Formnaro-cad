import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openFnpack } from '../backend/fnpack.cjs';

// The original vise remains a reference, separate from the four shipped templates.
export async function verifyVise(assembly) {
  const file = fileURLToPath(new URL('../packaging/examples/solid-schraubstock.fnpack', import.meta.url));
  const reader = await openFnpack(file);
  try {
    const { project } = reader.index;
    assert.equal(project.nodes.length, 38);
    assert.equal(project.joints.joints.length, 34);
    assert.equal(project.joints.drives.length, 1);
    const byId = new Map(assembly.nodes.map((node) => [node.id, node]));
    // The complete vise sits on the top at Z=850. Its source solids, local
    // joint frames and relative poses must stay identical to the standalone file.
    for (const node of project.nodes) {
      const expected = structuredClone(node);
      for (const [axis, delta] of [201.5, -340, 850].entries()) expected.transform[12 + axis] += delta;
      assert.deepEqual(byId.get(node.id), expected);
    }
    assert.deepEqual(assembly.joints.drives, project.joints.drives);
    const joints = new Map(assembly.joints.joints.map((joint) => [joint.id, joint]));
    for (const joint of project.joints.joints) assert.deepEqual(joints.get(joint.id), joint);
    assert.ok(assembly.nodes.length > project.nodes.length);
  } finally {
    await reader.close();
  }
}
