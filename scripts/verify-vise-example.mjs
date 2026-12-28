import assert from 'node:assert/strict';

export async function verifyVise(project) {
  // The vise is a stand-alone assembly. Its workpiece stays still as the
  // carriage and the nut travel together on the right-hand screw.
  assert.equal(project.nodes.length, 36);
  assert.equal(project.joints.joints.length, 34);
  assert.equal(project.joints.drives.length, 1);
  const [drive] = project.joints.drives;
  assert.equal(drive.kind, 'screw');
  assert.equal(drive.lead, 3);
  assert.equal(drive.direction, -1);
  const joints = new Map(project.joints.joints.map((j) => [j.id, j]));
  const rotary = joints.get(drive.rotary);
  const linear = joints.get(drive.linear);
  assert.equal(rotary.kind, 'revolute');
  assert.equal(linear.kind, 'prismatic');
  assert.deepEqual(linear.limits, { min: 0, max: 27 });
  const threads = project.nodes.filter((n) => n.recipe?.type === 'thread');
  assert.equal(threads.length, 2);
  const screw = threads.find((n) => n.id === rotary.childId);
  const nut = threads.find((n) => n.recipe.params.kind === 'nut');
  assert.equal(screw.recipe.params.kind, 'external');
  assert.equal(screw.recipe.params.length, 124);
  // Keep the nut entry square to avoid a thin, unstable mesh at the thread runout.
  assert.equal(nut.recipe.params.leadIn, 0);
  assert.ok(project.joints.joints.some((j) =>
    j.kind === 'fixed' && j.parentId === linear.childId && j.childId === nut.id));
  for (const { recipe: { params } } of threads) {
    assert.equal(params.profile, 'trapezoid');
    assert.equal(params.diameter, 12);
    assert.equal(params.pitch * params.starts, drive.lead);
    assert.equal(params.hand, 'right');
  }
}
