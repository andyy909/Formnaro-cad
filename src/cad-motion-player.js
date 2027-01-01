import catalog from '../packaging/examples/manifest.json';
import { compileProgram } from './cad-motion-program.js';
import {mountTeach} from './cad-teach.js';
import { compileMotionTracks } from './cad-motion-tracks.js';
import {openMotionInspection} from './cad-motion-inspection-ui.js';
import { validateMotionSequence } from './cad-motion-sequence.js';
import { cadJointCounts } from './cad-joint-limits.js';
import './cad-motion-player.css';

// Offline trajectories for the R6 example and compatible earlier project copies.
const exampleProgramId = catalog.examples.find(e => e.id === 'robot').programId;
const presets = Object.values(import.meta.glob('./motion-presets/*.json', { eager: true, import: 'default' }));

export function mountMotionPlayer({ host, welcome, controller, view, open, ready, toast, t }) {
  const panel = document.createElement('div');
  panel.id = 'cad-motion-player';
  panel.hidden = true;
  panel.innerHTML = '<button type="button" class="primary" data-motion-start></button>' +
    '<output aria-live="off"></output><button type="button" data-motion-load>…</button>';
  const inspect=document.createElement('button');
  inspect.type='button';
  inspect.dataset.motionInspect='';
  panel.append(inspect);
  const rate=document.createElement('select');
  rate.dataset.a2Speed='';
  rate.title='ATLAS R6 · Zeitmaß der Vorschau';
  rate.setAttribute('aria-label',rate.title);
  rate.innerHTML='<option value="24">Film · 56 s</option><option value="8">Langsam · 168 s</option><option value="griff">Bodengriff · 24 s</option>';
  rate.style.cssText='max-width:178px;font-size:13px;background:#243c50;color:#fff;min-height:32px';
  panel.insertBefore(rate, inspect);
  const own=()=>selected?.name==='ATLAS R6 · A2 Bodengriff';
  const timing=()=> !own()? [0,selected?.frames?.length,selected?.fps] : rate.value==='griff'?[1056,1248,8]:[0,1344,Number(rate.value)];
  rate.onchange=()=>update();
  host.append(panel);
  const play = panel.querySelector('[data-motion-start]');
  const load = panel.querySelector('[data-motion-load]');
  const clock = panel.querySelector('output');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  let languageLabel;
  let custom, selected, running, current, starting = false, demo;
  const seconds = value => Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');

  const teach=mountTeach({host,panel,controller,view,ready,toast,t,active:()=>running||starting,openInspection:sequence=>openMotionInspection({view,controller,sequence,host})});
  function update() {
    teach.update();
    const project = controller.readSnapshot();
    const loadLabel = t('Bewegungsfolge laden') + ' (JSON)';
    if (current !== project || languageLabel !== loadLabel) {
      languageLabel = loadLabel;
      load.title = loadLabel;
      load.setAttribute('aria-label', loadLabel);
      inspect.textContent = t('Mechanik prüfen');
      current = project;
      const joints = project.joints?.joints ?? [];
      panel.hidden = !project.motionPrograms?.length && !joints.some(j => j.kind !== 'fixed');
      const byId = new Map(joints.map(j => [j.id, j]));
      selected = [custom, ...presets].find(p => p &&
        (p.name !== 'ATLAS R6 PRO - Roboterarm' || !byId.has('A7')) &&
        (!p.tracks || p.tracks.every(track => project.nodes.some(n => n.id === track.rootId))) && p.bindings.every(([id, kind, a, b]) => {
        const joint = byId.get(id);
        return joint && joint.kind === kind && joint.parentId === a && joint.childId === b;
      }));
      // Recompile the example's saved program after edits. Never start it on open.
      const program = !selected && project.motionPrograms?.find(p => p.id === exampleProgramId);
      if (program) {
        try { selected = compileProgram(project, program); }
        catch { /* Edited joints may invalidate the program. Keep manual teaching available. */ }
      }
      const { movingTotal, fixedTotal } = cadJointCounts(joints);
      panel.title = movingTotal + ' ' + t('bewegliche Gelenke') + ' · ' + fixedTotal + ' ' + t('feste Verbindungen');
    }
    const blocked = starting || controller.state().busy;
    if (demo) demo.disabled = blocked || !!running || !window.__cadReady;
    rate.hidden=!own();
    rate.disabled=blocked || !!running;
    inspect.disabled = load.disabled = blocked || !!running;
    play.disabled = blocked && !running;
    if (running) {
      play.textContent = '■ ' + t('Stopp');
      play.title = t('Wiedergabe stoppen') + ' (Esc)';
    } else {
      play.textContent = selected ? '▶ Play' : '＋ ' + t('Bewegungsfolge');
      play.title = selected?.name ?? load.title;
      clock.hidden = !selected;
      clock.textContent = selected ? seconds((timing()[1]-timing()[0])/timing()[2]) : '';
    }
  }

  async function start() {
    if (running) { running.abort(); return; }
    if (starting || controller.state().busy) return;
    update();
    if (!selected) { input.click(); return; }
    try {
      ready();
      const { jointIds } = selected;
      const [begin,end,fps]=timing();
      const frames=selected.frames.slice(begin,end);
      const tracks = compileMotionTracks(controller.readSnapshot(), selected);
      running = new AbortController();
      panel.classList.add('playing');
      update();
      let frame = 0;
      await controller.motionSequence({ revision: controller.revision(), jointIds, frames, fps }, {
        signal: running.signal,
        view: {
          setJointPreview(placements) {
            view.setJointPreview(tracks.place(placements, begin+frame));
            frame++;
            clock.textContent = seconds(frame / fps) + ' / ' + seconds(frames.length / fps);
            panel.style.setProperty('--played', (100 * frame / frames.length) + '%');
          },
          clearJointPreview: options => view.clearJointPreview(options),
        },
      });
    } catch (e) {
      if (e.code !== 'ABORTED' && e.name !== 'AbortError') toast(e.message);
    } finally {
      running = null;
      panel.classList.remove('playing');
      panel.style.removeProperty('--played');
      update();
    }
  }
  inspect.onclick=()=>{
    if(starting||running||controller.state().busy)return;
    try{update();ready();openMotionInspection({view,controller,sequence:selected,host});}
    catch(e){toast(e.message);}
  };
  play.onclick = start;
  load.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      ready();
      if (file.size > 2 * 1024 * 1024) throw Error(t('Datei zu groß (maximal 2 MiB).'));
      const revision = controller.revision();
      const data = JSON.parse(await file.text());
      if (revision !== controller.revision() || running) throw Error(t('Modell geändert. Datei erneut wählen.'));
      const { frames, jointIds, fps } = validateMotionSequence({ fps: 24, ...data, revision });
      const joints = controller.readSnapshot().joints?.joints ?? [];
      const bindings = jointIds.map(id => {
        const j = joints.find(j => j.id === id);
        if (!j || j.kind === 'fixed') throw Error(t('Kein bewegliches Gelenk') + ' · ' + id);
        return [id, j.kind, j.parentId, j.childId];
      });
      custom = { frames, jointIds, fps, bindings, name: file.name };
      current = null;
      update();
      toast(file.name + ' · ' + frames.length + ' ' + t('Stellungen') + ' · ▶ Play');
    } catch (e) { toast(e.message); }
  };

  const example = presets.find(p => p.example === 'motionDemo' && !p.jointIds.includes('A7'));
  if (example && window.offlinecadDesktop?.openProject) {
    demo = document.createElement('button');
    demo.id = 'motion-demo';
    demo.type = 'button';
    const label = '▶ Play · ' + example.name + ' · ' + seconds(example.frames.length / example.fps);
    demo.textContent = label;
    welcome.querySelector('.welcome-examples').before(demo);
    demo.onclick = async () => {
      if (starting || running || controller.readSnapshot().nodes.length) return;
      starting = true;
      demo.textContent = t('Beispiel wird geladen …');
      update();
      let opened = false;
      try {
        opened = await open({ id: example.example, name: example.name });
        if (opened) {
          custom = null;
          current = null;
          // Frame the complete travel, including poses outside the initial bounds.
          // Only the explicit demo changes the camera. Replay respects the user's view.
          if (example.framing) {
            const { center, width, height } = example.framing;
            const aspect = view.canvas.clientWidth / Math.max(1, view.canvas.clientHeight);
            const extent = Math.max(width / aspect, height) / 1.8;
            const [x, y, z] = center;
            const camera = view.camera();
            const distance = 6000;
            const zoom = camera.isOrthographicCamera ? camera.top / extent :
              (distance - example.framing.depth / 2) * Math.tan(camera.fov * Math.PI / 360) / extent;
            view.restoreView({ ...view.viewState(), target: center, up: [0, 0, 1],
              position: [x, y - distance, z], zoom });
          } else view.fit(undefined, { tight: true });
          await view.renderReady();
        }
      } catch (e) { toast(e.message); }
      finally { starting = false; demo.textContent = label; update(); }
      if (opened && selected === example) await start();
    };
  }
  update();
  return { update, sequence:()=>{update();return teach.sequence()??selected;} };
}
