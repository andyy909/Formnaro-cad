import { Group, Mesh, MeshStandardMaterial, TubeGeometry, CatmullRomCurve3, LineCurve3, Vector3 } from 'three';
import { evaluateFollowCable } from './cad-follow-cable.js';

// Display-only, never part of CAD picking, body geometry or manufacturing export.
export function createFollowCableView({ visible, invalidate }) {
  const group = new Group();
  let owner,
    preview = null,
    placements = [],
    reports = [];
  function clear() {
    for (const mesh of group.children) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    group.clear();
    reports = [];
  }
  function sync(project, force = false) {
    if (!project) return;
    if (force || owner !== project) {
      clear();
      owner = project;
      for (const definition of preview ?? project.followCables ?? []) {
        const { id, diameter, color } = definition;
        try {
          const { points, ...report } = evaluateFollowCable(project, definition, placements);
          const path = points.map((p) => new Vector3(...p));
          if (path.length > 2 || path[0].distanceTo(path[1]) > 1e-8) {
            const curve = path.length > 2 ? new CatmullRomCurve3(path) : new LineCurve3(...path);
            const mesh = new Mesh(
              new TubeGeometry(
                curve,
                path.length > 2 ? Math.min(96, Math.max(32, path.length)) : 1,
                diameter / 2,
                10,
                false,
              ),
              new MeshStandardMaterial({ color: report.ok ? color : '#ff2044', roughness: 0.65 }),
            );
            mesh.userData.cable = definition;
            group.add(mesh);
          }
          reports.push({ id, ...report });
        } catch (error) {
          reports.push({ id, ok: false, summary: definition.name + ' · ' + error.message, warnings: [error.message] });
        }
      }
    }
    for (const mesh of group.children) {
      const { leftId, rightId } = mesh.userData.cable;
      mesh.visible = [leftId, rightId].every((id) => {
        const node = project.nodes.find((n) => n.id === id);
        return node && visible(node, project);
      });
    }
  }
  return {
    group,
    sync,
    dispose: clear,
    state: () => structuredClone(reports),
    pose(project, next) {
      placements = next;
      sync(project, true);
    },
    preview(project, next) {
      if (next === preview) return;
      preview = next;
      sync(project, true);
      invalidate('follow-cable');
    },
  };
}
