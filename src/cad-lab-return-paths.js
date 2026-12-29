// All walls are [xmin,xmax,ymin,ymax]. The carrier moves above the walls.
// Each opening is narrower than a vertical load. The effective A interval
// is the intersection of its own limits and those imposed by B.
export function returnTasks(seed = 1, brief = 'user') {
  const d = (seed - 1) % 7 - 3;
  const vertical = [8,20], horizontal = [20,8];
  const cases = [
    {
      id:'dock', label:'Prüfbucht mit Sackgasse', limit:8, ratio:1,
      loads:[horizontal,horizontal], angles:[[-35,55],[-48,35]],
      walls:[[65+d,222,-60,-7],[65+d,222,7,15],[222,230,-60,15]],
      stops:[[186+d,0]],
    },
    {
      id:'chicane', label:'Versetzte Sperrwände', limit:10, ratio:1,
      loads:[vertical,vertical], angles:[[0,88],[-84,0]],
      walls:[[40,48,-60,7],[40,150+d,7,17],[119-d,232,-17,-7],[232,240,-17,60]],
    },
    {
      id:'twin', label:'Zwei Prüfbuchten mit Untersetzung', limit:12, ratio:0.5,
      loads:[horizontal,vertical], angles:[[0,176],[-87,0]],
      walls:[[65+d,222,-60,-33],[65+d,222,-19,-7],[65+d,222,7,19],[222,230,-60,19]],
      stops:[[180+d,-26],[174-d,0]],
    },
    {
      id:'maze', label:'Fünf Gänge mit doppelter Umkehr', limit:14, ratio:1,
      loads:[vertical,vertical], angles:[[-87,0],[0,85]],
      walls:[[40,46,-60,25],[40,148+d,25,27],[114-d,238,7,10],
        [46,165-d,-10,-7],[126+d,238,-27,-25],[238,244,-25,60]],
    },
  ];
  return cases.map(({id,label,...route}) => {
    const { loads, angles, walls, stops, ratio, limit } = route;
    const interval = ([min,max]) => '[' + min + ',' + max + ']';
    const prompt = 'Plane die Fahrt „' + label + '“ von (X,Y,A)=(0,0,0) nach (300,0,0). ' +
      'X 0…300 mm trägt Y −36…36 mm. Auf Y drehen zwei rechteckige Lasten um +Z. ' +
      'Jeweils Mittelpunkt und Drehzentrum, XY-Maße bei A=0 in mm: links (X−16,Y) ' + loads[0].join('×') +
      ', rechts (X+16,Y) ' + loads[1].join('×') + '. Winkelgrenzen in Grad: A ' + interval(angles[0]) +
      ', B ' + interval(angles[1]) + '. Gekoppelt: B=−' + (ratio === 1 ? 'A' : 'A/2') + '. ' +
      'Feste Wände als X[min,max] Y[min,max] in mm: ' +
      walls.map(w => 'X' + interval(w) + ' Y' + interval(w.slice(2))).join(', ') +
      '. Beide Lasten müssen durchgehend mindestens 1 mm Abstand zu jeder Wand halten. Der Träger fährt darüber. ' +
      (stops ? 'Vor dem Ziel in dieser Reihenfolge jeweils als eigener Wegpunkt bei (X,Y) halten: ' +
        stops.map(p => '(' + p.join(',') + ')').join(', dann ') + '. Winkel dort frei. ' : '') +
      'Gib eine geordnete Folge von höchstens ' + limit + ' nativen joint/move-Befehlen aus. ' +
      'Pro Befehl ein Wegpunkt mit absoluten Werten für X, Y, A. Ausgelassene Achsen bleiben stehen. ' +
      'Alle Achsen bewegen sich im Schritt gleichzeitig linear. B folgt automatisch. Verändere sonst nichts.' +
      (brief === 'precise' ? ' Jeder Eintrag in values enthält jointId und value.' :
        brief === 'user' ? ' Wähle die gesamte Bahn selbst.' : '');
    return { id:'return-'+id, label, route, prompt, seed, brief, check:'route', category:'Rückwärtsplanung',
      requests:4, seconds:300 };
  });
}

// Offline calibration only. These points are never part of a task or prompt.
export function referenceReturn({ stops, ratio, angles }) {
  const end = [300,0,0];
  if (stops) {
    const a = ratio === 1 ? 0 : 174;
    return [...stops.flatMap(([x,y]) => [[0,y,a],[x,y,a],[0,y,a]]),
      [0,27,a],[300,27,a],end].filter(([x,y,v],i) => i || x || y || v);
  }
  if (angles[0][0] === 0) return [[0,27,84],[190,27,84],[190,0,84],[81,0,84],
    [81,-27,84],[300,-27,84],end];
  return [[0,34,-85],[200,34,-85],[200,17,-85],[80,17,-85],[80,0,-85],
    [200,0,-85],[200,-17,-85],[80,-17,-85],[80,-34,-85],[300,-34,-85],end];
}
