import { returnTasks } from './cad-lab-return-paths.js';

const loads = [[20,8],[20,8]];
const end = [300,0,0];
const speeds = [60,32,180];

// Ideal cycle time with synchronous linear axes. Acceleration is excluded.
export function cycleSeconds(points) {
  let total=0, from=[0,0,0];
  for (const to of points) {
    total+=Math.max(...to.map((v,i)=>Math.abs(v-from[i])/speeds[i]));
    from=to;
  }
  return total;
}

function gate(x,y,half) {
  return [[x-3,x+3,-60,y-half],[x-3,x+3,y+half,60]];
}

// Horizontal partition cut into two matching slots, sometimes with a third
// aperture that cannot accommodate the second workpiece at its fixed pitch.
function partition(left,right,y,center,half,extra,stagger=false) {
  const slots=stagger ? [[center-16.04,5.15],[center+16.04,5.21]] : [[center-16,half],[center+16,half]];
  if (extra!==undefined) slots.push([extra,half]);
  const edges=slots.sort(([a],[b])=>a-b).flatMap(([x,r])=>[+(x-r).toFixed(4),+(x+r).toFixed(4)]);
  const bounds=[left,...edges,right];
  return bounds.flatMap((x,i)=>i%2 ? [] : [[x,bounds[i+1],y-1,y+1]]);
}

function task(id,label,route,seed,brief) {
  const { angles, ratio, walls, limit, maxSeconds }=route;
  const gear=route.teeth ? '−'+route.teeth[0]+'A/'+route.teeth[1] : ratio===1 ? '−A' : ratio===0.6 ? '−3A/5' : '−A/3';
  const prompt='Transportiere zwei rechteckige Werkstücke gemeinsam von (X,Y,A)=(0,0,0) nach (300,0,0). ' +
    'X 0…300 mm trägt Y −36…36 mm. Drehzentren und Mittelpunkte links (X−16,Y), rechts (X+16,Y). ' +
    'Beide drehen um +Z. XY-Maße bei A=0 in mm: links '+route.loads[0].join('×')+', rechts '+route.loads[1].join('×')+
    '. Winkel in Grad: A ['+angles[0]+'], B ['+angles[1]+'], B='+gear+'. '+
    'Beide Werkstücke müssen durchgehend mindestens 1 mm Abstand zu allen festen Wänden halten. Der Träger läuft darüber. '+
    'Wandrechtecke in mm, je [Xmin,Xmax,Ymin,Ymax]: '+JSON.stringify(walls)+'. '+
    (maxSeconds ? 'Maximale Fahrzeit '+maxSeconds+' s. Pro Schritt zählen max(|ΔX|/60, |ΔY|/32, |ΔA|/180) Sekunden, ohne Beschleunigung. Zeiten addieren. ' : '')+
    'Gib eine Folge aus höchstens '+limit+' nativen joint/move-Befehlen aus. Ein Wegpunkt pro Befehl, absolute Werte nur für X, Y, A. '+
    'Ausgelassene Achsen bleiben stehen. Im Schritt werden alle Achsen gleichzeitig linear interpoliert, B folgt automatisch. Verändere sonst nichts.'+
    (brief==='precise' ? ' Jeder Eintrag in values enthält jointId und value.' : brief==='user' ? ' Wähle die Bahn selbst.' : '');
  return {id:'match-'+id,label,route,prompt,seed,brief,check:'route',requests:4,seconds:300};
}

function entryTasks(seed,brief,d) {
  const base={angles:[[0,90],[-90,0]],ratio:1,loads};
  return [
    task('straight','Gerade durch das Tor',{...base,level:1,limit:3,walls:gate(150+d,0,12)},seed,brief),
    task('offset','Seitlicher Versatz',{...base,level:2,limit:5,walls:gate(150,20+d,10)},seed,brief),
    task('turn','Drehung am Engpass',{...base,level:3,limit:5,walls:gate(150+d,0,7),loads:[[8,20],[8,20]]},seed,brief),
  ];
}

function chamber(level,seed,brief,d,finale) {
  const names=['Doppelöffnung','Drei Kammern','Rücklauf in der Mitte',
    'Blinde Durchlässe','Gekoppelte Drehung im Takt','Mehrfachumdrehung im Takt'];
  const reverse=level>=9, distract=level>=10, timed=level>=11;
  const ratio=finale ? finale.teeth[0]/finale.teeth[1] : level===12 ? 0.6 : level===11 || level===9 ? 1/3 : 1;
  const sign=level===10 || level===12 ? -1 : 1;
  const side=(seed%2 ? 1 : -1)*(level===11 ? -1 : 1);
  const half=finale?.half ?? (level===7 ? 7 : level<=9 ? 6.5 : 5.5);
  const ports=[18+d,reverse ? 191-d : 109+d,reverse ? 109+d : 191-d,282-d];
  const walls=level===7 ? [
    ...partition(-35,147,16,ports[0],half),...gate(150,32,half),
    ...partition(153,335,16,ports[3],half),
  ] : [
    ...partition(-35,67,16,ports[0],half,distract ? -19 : undefined,finale?.stagger),
    ...gate(70,32,half),
    ...partition(73,227,16,ports[1],half,distract ? 117+d : undefined,finale?.stagger),
    [148,152,half,15],[148,152,-15,-half],
    ...partition(73,227,-16,ports[2],half,distract ? 183-d : undefined,finale?.stagger),
    ...gate(230,-32,half),
    ...partition(233,335,-16,ports[3],half,distract ? 319 : undefined,finale?.stagger),
  ];
  const angle=finale?.angle ?? (level===12 ? 458 : ratio===1 ? 94 : 277);
  const follower=finale?.follower ?? (level===12 ? 271 : 91);
  const route={level,seed,ratio,loads,angles:sign===1 ? [[0,angle],[-follower,0]] : [[-angle,0],[0,follower]],
    walls:walls.map(([l,r,b,t])=>side===1 ? [l,r,b,t] : [l,r,-t,-b]),
    limit:level===7 ? 12 : timed ? 17 : 22,
    ...(timed ? {maxSeconds:level===11 ? 19.5 : 27.5} : {}),
    ...(finale ? {teeth:finale.teeth,maxSeconds:finale.seconds} : {})};
  // Keep the solution independent of the order in which the walls are presented.
  if (distract) route.walls.sort((a,b)=>Math.sin(seed+a[0]*7+a[2])-Math.sin(seed+b[0]*7+b[2]));
  if (finale) return task('final-'+finale.id,finale.label,route,seed,brief);
  return task('chamber-'+level,names[level-7],route,seed,brief);
}

export function finalTasks(seed=1,brief='user') {
  const cases=[
    {id:'mesh',label:'Feinabstimmung der Zahnräder',teeth:[37,62],half:5.2,angle:480,follower:280,seconds:27.5},
    {id:'tempo',label:'Überlappende Achsbewegungen',teeth:[20,60],half:5.5,angle:277,follower:91,seconds:18.6},
    {id:'precision',label:'Ungleiche Passfenster im Takt',teeth:[37,86],half:5.5,angle:660,follower:290,seconds:34.45,stagger:true},
  ];
  return cases.map((f,i)=>({...chamber(i===1 ? 11 : 12,seed,brief,(seed-1)%7-3,f),
    match:true,category:'Finale',label:(i+1)+' · '+f.label}));
}

export function matchTasks(seed,brief,earlier) {
  const d=(seed-1)%7-3;
  const middle=[earlier[1],earlier[3],returnTasks(seed,brief)[1]];
  const tasks=[...entryTasks(seed,brief,d),...middle,...Array.from({length:6},(_,i)=>chamber(i+7,seed,brief,d))];
  return tasks.map((t,i)=>({...t,category:['Einstieg','Fortgeschritten','Experten','Spitzenklasse'][Math.floor(i/3)],
    match:true,label:String(i+1).padStart(2,'0')+' · '+t.label}));
}

// Only the offline controller uses these witnesses. Neither prompts nor
// exported plans contain reference moves, time-optimal paths or hints.
export function referenceMatch({ level, seed, walls, angles, ratio, teeth }) {
  if (level===1) return [end];
  if (level===2) {
    const y=walls[0][3]+10;
    return [[0,y,0],[300,y,0],end];
  }
  if (level===3) return [[0,0,90],[300,0,90],end];
  const y=walls.find(w=>w[0]===(level===7 ? 147 : 67) && w[2]===-60)[3]>0 ? 32 : -32;
  const shift=(seed-1)%7-3;
  const offset=teeth?.[1]===86 ? -0.03 : 0;
  const l=18+shift+offset, r=282-shift+offset;
  if (teeth) {
    // At the ports the small angular errors of the two axes must balance.
    // Use spare axis travel in the turning chambers for the short cycles.
    const turn=teeth[1]===62 ? -450.91 : teeth[1]===86 ? -629.27 : 270;
    const dy=Math.sign(y)*3, outer=y-dy, x1=191-shift+offset, x2=109+shift+offset;
    return [[l,dy,turn],[l,outer,turn],[39,y,0],[101,y,0],[x1,outer,turn],[x1,dy,turn],
      [180,0,0],[120,0,0],[x2,-dy,turn],[x2,-outer,turn],[199,-y,0],[261,-y,0],
      [r,-outer,turn],[r,-dy,turn],end];
  }
  const a=(angles[0][0]<0 ? -1 : 1)*(ratio===0.6 ? 450 : ratio===1 ? 90 : 270);
  if (level===7) return [[l,0,a],[l,y,a],[100,y,0],[200,y,0],[r,y,a],[r,0,a],end];
  const [u,v,p,q]=level===8 ? [109+shift,191-shift,120,180] : [191-shift,109+shift,180,120];
  return [[l,0,a],[l,y,a],[39,y,0],[101,y,0],[u,y,a],[u,0,a],[p,0,0],[q,0,0],
    [v,0,a],[v,-y,a],[199,-y,0],[261,-y,0],[r,-y,a],[r,0,a],end];
}
