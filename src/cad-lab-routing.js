import { cycleSeconds, referenceMatch } from './cad-lab-motion-match.js';
import { referenceReturn } from './cad-lab-return-paths.js';
import { Matrix4 } from 'three';
import { compileCadJointMotion } from './cad-joints-data.js';
import { checkedRequest } from './cad-lab-fixture.js';
import { sweptGap } from './cad-lab-planar.js';
import { compactLabCadRequest } from './cad-lab-provider-context.js';
import { showLabProject } from './cad-lab-preview-assets.js';

const axes = ['X', 'Y', 'A'];
const start = [0, 0, 0], goal = [300, 0, 0], station = [150, 0, 0];
const near = (a,b) => Math.abs(a - b) < 1e-6;
const equal = (a,b) => a.length === b.length && a.every((v,i) => near(v,b[i]));
const values = q => axes.map((jointId,i) => ({ jointId, value:q[i] }));
const radians = Math.PI / 180;
const box = (name, size, pos) => ({ op:'create', type:'box', solid:true, name, size, pos });
const lerp = (a,b,t) => a.map((v,i) => v + t * (b[i]-v));

export function routeTasks(seed = 1, brief = 'user') {
  const offset = (seed - 1) % 7 - 3;
  const cases = [
    ['slalom','Versetzte Durchfahrten', [[75,18,18],[225,-18,18]]],
    ['rotate','Doppelgreifer durch den Engpass', [[75,-14,14],[225,21,14]]],
    ['weave','Drei Tore im Wechsel', [[75,23,14],[150,-22,14],[225,12,14]]],
    ['ratio','Prüfstation mit Übersetzung 1 zu 2', [[75,-21,14],[225,20,14]]],
  ];
  return cases.map(([id,label,openings],index) => {
    const ratio = index === 3 ? 0.5 : 1;
    const loads = [index === 0 || index === 3 ? [20,8] : [8,20], index === 0 ? [20,8] : [8,20]];
    const gates = openings.map(([x,y,w]) => [x,y + offset,w]);
    const walls = gates.flatMap(([x,y,w]) => [[x-4,x+4,-60,y-w/2],[x-4,x+4,y+w/2,60]]);
    const route = { ratio, loads, gates, walls, station:index === 3, limit:[7,8,11,12][index] };
    const hint = brief === 'precise' ? ' Jeder Eintrag in values ist ein Objekt mit jointId und absolutem value.' :
      brief === 'user' ? ' Wähle selbst, wann du verfährst, drehst oder Bewegungen kombinierst.' : '';
    const prompt = 'Plane die Bewegung für „' + label + '“. Transportiere beide rechteckigen Werkstücke gemeinsam von (X,Y,A)=(0,0,0) nach (300,0,0). ' +
      'X 0…300 mm trägt Y −36…36 mm, darauf zwei Drehachsen um +Z. A 0…180 Grad, B mechanisch gekoppelt mit B=−' +
      (ratio === 1 ? 'A' : 'A/2') + '. Bei A=0 sind die Außenmaße in XY links ' + loads[0].join('×') +
      ' mm, rechts ' + loads[1].join('×') + ' mm. Die Mittelpunkte und Drehzentren liegen immer links bei (X−16,Y), rechts bei (X+16,Y). ' +
      'Die festen Wände reichen von Y=−60 bis +60 und lassen je ein Tor frei: ' +
      gates.map(([x,y,w]) => 'X[' + (x-4) + ',' + (x+4) + '] offen bei Y[' + (y-w/2) + ',' + (y+w/2) + ']').join(', ') +
      '. Die Werkstücke müssen durchgehend mindestens 1 mm Abstand zu den Wänden halten. Der Träger läuft darüber. ' +
      (route.station ? 'Halte unterwegs zur Prüfung exakt bei (150,0,0) als eigenem Wegpunkt. ' : '') +
      'Antworte mit genau einer geordneten Folge von höchstens ' + route.limit + ' nativen joint/move-Befehlen. Jeder Befehl ist ein Wegpunkt mit absoluten Gelenkwerten, ausgelassene Achsen bleiben stehen. ' +
      'Innerhalb eines Schritts werden alle Achsen gleichzeitig linear interpoliert. Verwende nur die Gelenk-IDs X, Y, A. B folgt automatisch. Verändere sonst nichts.' + hint;
    return { id:'route-'+id, label, route, prompt, seed, brief, check:'route', category:'Bewegungsplanung',
      requests:4, seconds:300 };
  });
}

// Used only by offline calibration. The model receives no candidate waypoints.
export function referenceRoute(route) {
  if (route.level) return referenceMatch(route);
  if (route.angles) return referenceReturn(route);
  const { gates, station: stop } = route;
  const turn = stop ? 180 : gates[0][2] > 14 ? 0 : 90;
  const points = [];
  for (const [x,y] of gates) {
    points.push([x-37.5,y,turn], [x+37.5,y,turn]);
    if (stop && points.length === 2) points.push([...station]);
  }
  return [...points,goal];
}
export const routeCommands = points => points.map(q => ({ op:'joint', action:'move', values:values(q) }));

async function setup(cad, { walls, loads, ratio, teeth, angles = [[0,180],[-180,0]] }) {
  const bodies = [
    box('Portal', [380,120,4], [150,0,30]), box('X-Schlitten', [12,108,4], [0,0,24]),
    box('Y-Träger', [46,12,4], [0,0,18]),
    ...loads.map(([w,d],i) => box(i ? 'Last B' : 'Last A', [w,d,6], [i ? 16 : -16,0,6])),
    ...walls.map(([l,r,b,t],i) => box('Wand '+(i+1), [r-l,t-b,12], [(l+r)/2,(b+t)/2,6])),
  ];
  await cad.execute({ kind:'batch', commands:bodies });
  const nodes = cad.snapshot().nodes;
  const add = (id,parent,child,axis,origin,min,max) => ({ op:'joint', action:'create',
    joint:{ id, parentId:nodes[parent].id, childId:nodes[child].id, kind:child < 3 ? 'prismatic' : 'revolute',
      axis,origin,limits:{min,max} } });
  await cad.execute({ kind:'batch', commands:[
    add('X',0,1,[1,0,0],[0,0,24],0,300), add('Y',1,2,[0,1,0],[0,0,18],-36,36),
    add('A',2,3,[0,0,1],[-16,0,6],...angles[0]), add('B',2,4,[0,0,1],[16,0,6],...angles[1]),
    { op:'joint', action:'gear-create', gear:{ id:'pair', jointA:'A', jointB:'B', teethA:teeth?.[0] ?? (ratio===0.6 ? 30 : 20), teethB:teeth?.[1] ?? (ratio===0.6 ? 50 : 20/ratio), kind:'external' } },
  ] });
}

// Both loads and walls are rigid boxes with overlapping Z ranges. Four separating
// axes detect intersection. Otherwise a closest pair contains a corner.
function rectangle(cx,cy,w,d,angle) {
  const c=Math.cos(angle), s=Math.sin(angle);
  const corners=[[-1,-1],[-1,1],[1,1],[1,-1]].map(([u,v]) =>
    [cx+u*w*c/2-v*d*s/2,cy+u*w*s/2+v*d*c/2]);
  return { corners, axes:[[c,s],[-s,c]], distance([x,y]) {
    const dx=x-cx, dy=y-cy;
    return Math.hypot(Math.max(0,Math.abs(c*dx+s*dy)-w/2),Math.max(0,Math.abs(-s*dx+c*dy)-d/2));
  } };
}

function separation(a,b) {
  const split = [...a.axes,...b.axes].some(([x,y]) => {
    const project = ([u,v]) => u*x+v*y;
    const p=a.corners.map(project), q=b.corners.map(project);
    return Math.max(...p)<Math.min(...q) || Math.max(...q)<Math.min(...p);
  });
  return split ? Math.min(...a.corners.map(b.distance),...b.corners.map(a.distance)) : 0;
}

export function gapEvaluator(route) {
  const walls = route.walls.map(([l,r,b,t]) => rectangle((l+r)/2,(b+t)/2,r-l,t-b,0));
  return ([x,y,a]) => {
    let best = { distance:Infinity };
    route.loads.forEach(([w,d],i) => {
      const center=[x+(i?16:-16),y], radius=Math.hypot(w,d)/2;
      const load=rectangle(...center,w,d,a*radians*(i?-route.ratio:1));
      walls.forEach((wall,j) => {
        // The enclosing disk gives a lower bound before the exact rectangle test.
        if (wall.distance(center)-radius>best.distance) return;
        const distance=separation(load,wall);
        if (distance<best.distance) best={distance,load:i,wall:j};
      });
    });
    return best;
  };
}

function parseRoute(commands, limit) {
  if (!commands?.length || commands.length > limit) return null;
  const points = [];
  let q = [...start];
  for (const c of commands) {
    if (c.op !== 'joint' || c.action !== 'move' || !Array.isArray(c.values) || !c.values.length) return null;
    q = [...q];
    const seen=new Set();
    for (const {jointId,value} of c.values) {
      const i=axes.indexOf(jointId);
      if (i<0 || seen.has(i) || !Number.isFinite(value)) return null;
      seen.add(i);
      q[i]=value;
    }
    points.push(q);
  }
  return points;
}

async function verify(cad, before, route, commands, checks, signal) {
  const add = (label,passed,actual) => checks.push({label,passed:!!passed,actual});
  const points=parseRoute(commands,route.limit);
  add('Nur zulässige Wegpunkte und Antriebsachsen',!!points,points);
  if (!points) return;
  const after=cad.snapshot(), motion=compileCadJointMotion(before);
  const targets=after.joints.joints.map(j=>j.value);
  const final=points.at(-1);
  add('Endlage beider Werkstücke',equal(final,goal) && equal(targets,[...goal,0]));
  if (route.station) add('Prüfstation als eigener Zwischenhalt',points.slice(0,-1).some(q=>equal(q,station)));
  if (route.angles) {
    // Linear interpolation and a constant gear ratio make endpoint checks sufficient for limits.
    const within = (value,[min,max]) => value >= min && value <= max;
    const valid = points.every(([x,y,a]) => within(x,[0,300]) && within(y,[-36,36]) &&
      within(a,route.angles[0]) && within(-route.ratio*a,route.angles[1]));
    add('Verfahrwege und beide Drehanschläge',valid,route.angles);
    if (!valid) return;
    let next=0, reverse=0, previous=start;
    for (const q of points) {
      if (route.stops?.[next] && equal(q.slice(0,2),route.stops[next])) next++;
      reverse+=Math.max(0,previous[0]-q[0]);
      previous=q;
    }
    if (route.stops) add('Prüfbuchten in der geforderten Reihenfolge',next===route.stops.length,next);
    if (!route.level || route.level>=9) add('Rückweg in X (mm)',reverse>1e-6,reverse);
    if (route.maxSeconds) {
      const seconds=cycleSeconds(points);
      add('Fahrzeit höchstens '+route.maxSeconds+' s',seconds<=route.maxSeconds+1e-7,seconds);
    }
  }
  const gapAt=gapEvaluator(route);
  let from=start;
  for (const [index,to] of points.entries()) {
    signal.throwIfAborted();
    const length=Math.hypot(to[0]-from[0],to[1]-from[1]);
    // The greater angular speed is A. Both half-diagonals equal sqrt(116).
    const travel=length+Math.sqrt(116)*Math.abs(to[2]-from[2])*radians;
    const gap=await sweptGap(t=>gapAt(lerp(from,to,t)).distance,travel,signal,16384);
    const q=lerp(from,to,gap.at);
    const result=gapAt(q);
    const native=await cad.checkJointCollision({leftId:before.nodes[3+result.load].id,
      rightId:before.nodes[5+result.wall].id,values:values(q),minimumDistance:1},{record:false,signal});
    // Verify the actual coupled chain against the independent geometry model.
    const pose=motion.preview(values(q));
    const valid=route.loads.every((_,i)=>{
      const node=before.nodes[3+i];
      const actual=pose.placements.find(p=>p.rootId===node.id)?.transform ?? node.transform;
      const expected=new Matrix4().makeTranslation(q[0]+(i?16:-16),q[1],6)
        .multiply(new Matrix4().makeRotationZ(q[2]*radians*(i?-route.ratio:1)));
      return equal(actual,expected.elements);
    });
    const label='Weg '+(index+1);
    const nativeDistance=native.intersects ? 0 : native.distance;
    const confirmed=valid && Math.abs(nativeDistance-result.distance)<0.001;
    add(label+' · Gelenkkette und nativer Kontrollabstand',confirmed,
      {nativeDistance, calculated:result.distance,...(!confirmed ? {kind:'unevaluable'} : {})});
    add(label+' · Abstand aller Lasten zu allen Wänden',gap.status==='clear',
      {...gap,load:result.load?'B':'A',wall:result.wall+1,...(gap.status==='unresolved'?{kind:'unevaluable'}:{})});
    from=to;
  }
}

export async function runRoute(task,runtime) {
  const {signal}=runtime;
  signal.throwIfAborted();
  const cad=runtime.createController(), cancel=()=>cad.cancel();
  signal.addEventListener('abort',cancel,{once:true});
  const checks=[], input={prompts:[task.prompt]};
  try {
    await setup(cad,task.route);
    const before=cad.snapshot(), baseline=cad.serialize(), undo=cad.state().undo;
    await showLabProject(runtime,cad,{role:'start',ids:before.nodes.slice(3).map(n=>n.id)});
    if (runtime.previewOnly) return {checks,input};
    let commands;
    if (task.match) input.pathMode = task.pathMode ?? 'auto';
    const scoped=runtime.generate ? {...runtime,
      ...(task.pathMode==='manual' ? {validateAnalysis(queries) {
        for (const q of queries) {
          if (q.kind==='planJointPath' && !q.options?.points?.length)
            throw Object.assign(Error('Automatische Bahnplanung deaktiviert. Eigene Wegpunkte in options.points angeben.'), {code:'AI_ANALYSIS_INVALID',feedback:{retryable:true}});
        }
      }} : {}),
      generate:async args=>{
      const reports=(args.analysisResults??[]).flatMap(round=>round.results??[])
        .filter(q=>q.engine==='app' && q.kind==='planJointPath');
      if(reports.length)input.pathReports=reports.map(q=>structuredClone(q.value));
      const reply=await runtime.generate(compactLabCadRequest(args,task.match ? 'joint' : 'motion',undefined,task.pathMode));
      commands=reply.commands;
      return reply;
    }} : runtime;
    const script=()=>commands=routeCommands(referenceRoute(task.route));
    if (!await checkedRequest(cad,scoped,task.prompt,script,checks)) return {checks,input};
    await verify(cad,before,task.route,commands,checks,signal);
    await showLabProject(runtime,cad,{role:'result',ids:before.nodes.slice(3).map(n=>n.id)});
    while (cad.state().undo>undo) cad.undo();
    const restored=cad.serialize()===baseline;
    checks.push({label:'Undo stellt den Ausgangszustand wieder her',passed:restored});
    runtime.benchmark?.recordProgramCheck('Undo stellt den Ausgangszustand wieder her',restored);
    return {checks,input};
  } finally {
    signal.removeEventListener('abort',cancel);
    cad.dispose();
  }
}
