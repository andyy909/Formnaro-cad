import { Group, Mesh, MeshStandardMaterial, TubeGeometry, CatmullRomCurve3, LineCurve3, Vector3 } from 'three';
import { contactResolver, refineCable } from './cad-motion-contact.js';
import { compileCableScene } from './cad-follow-cable.js';

// Own selection channel, separate from body geometry and manufacturing exports.
export function createFollowCableView({ visible, invalidate, motionSurfaces }) {
  const group = new Group();
  let owner,
    compile,
    resolver,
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
      if (owner !== project) {
        clear();
        owner = project;
        compile = compileCableScene(project);
        resolver = motionSurfaces && contactResolver(motionSurfaces);
      }
      const list = preview ?? project.followCables ?? [];
      const remaining = new Map(group.children.map((m) => [m.userData.cable, m]));
      reports = [];
      let pose;
      const moves = new Map(placements.map((m) => [m.rootId, m]));
      for (const definition of list) {
        const { id, diameter, color } = definition;
        try {
          const raw = (pose ??= compile(placements)).check(definition);
          const { points, ...report } = resolver ? refineCable(raw, definition, moves, resolver) : raw;
          const tint = report.ok ? color : report.uncertain ? '#ffb52e' : '#ff2044';
          const prior = remaining.get(definition);
          // Obstacles may change even if the path did not. Always update the report.
          if (prior && prior.userData.ends.every((v, i) => v === (i < 3 ? report.start[i] : report.end[i - 3]))) {
            prior.material.color.set(tint);
            remaining.delete(definition);
            reports.push({ id, ...report });
            continue;
          }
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
              new MeshStandardMaterial({ color: tint, roughness: 0.65 }),
            );
            mesh.userData.cable = definition;
            mesh.userData.ends = [...report.start, ...report.end];
            group.add(mesh);
          }
          reports.push({ id, ...report });
        } catch (error) {
          reports.push({ id, ok: false, summary: definition.name + ' · ' + error.message, warnings: [error.message] });
        }
      }
      for (const mesh of remaining.values()) {
        group.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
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
    resetSurfaces() {
      resolver = null;
      owner = null;
    },
    dispose: clear,
    highlight(id) {
      for (const mesh of group.children)
        mesh.material.emissive.setHex(mesh.userData.cable.id === id ? 0x287eff : 0);
      invalidate('follow-cable');
    },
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
