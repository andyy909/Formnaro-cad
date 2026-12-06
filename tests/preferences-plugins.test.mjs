import test from 'node:test';import assert from 'node:assert/strict';
import {DEFAULTS,validatePreferences,loadPreferences} from '../src/preferences.js';import {parsePlugin,loadPlugins,label} from '../src/cad-plugin-manifest.js';import legacy from './fixtures/legacy-compatibility.json' with {type:'json'};
const EXAMPLE_PLUGIN=legacy.examplePlugin;import {translateText} from '../src/i18n.js';
test('Preferences validate persisted values and recover from corrupt/incompatible settings',()=>{assert.deepEqual(loadPreferences({getItem:()=>'{bad'}),DEFAULTS);const s={...DEFAULTS,theme:'dark',language:'en',handleSize:20,segments:512};assert.deepEqual(loadPreferences({getItem:()=>JSON.stringify(s)}),s);for(const bad of [{handleSize:100},{language:'fr'},{rotationSnap:17},{segments:900},{constructor:5}])assert.throws(()=>validatePreferences(bad));});
test('A new profile starts dark and stored appearance choices are preserved', () => {
  const restore = value => loadPreferences({getItem: () => value === null ? null : JSON.stringify(value)});
  assert.equal(restore(null).theme, 'dark');
  assert.equal(restore({language: 'en'}).theme, 'dark');
  for (const theme of ['light', 'dark', 'system']) {
    assert.equal(restore({theme}).theme, theme);
  }
});
test('Local plugins validate templates, duplicate IDs and bounded geometry fields',()=>{const p=parsePlugin(EXAMPLE_PLUGIN);assert.equal(p.shapes.length,3);assert.equal(label(p.name,'en'),'Workshop templates');assert.notEqual(p,EXAMPLE_PLUGIN);for(const change of [p=>delete p.id,p=>p.scripts=['code'],p=>p.shapes.push(p.shapes[0]),p=>p.shapes[0].nodes[0].size=[-1,2,3],p=>p.shapes[0].nodes[0].params.wall=-1,p=>p.shapes[0].nodes[0].type='unknown']){const bad=structuredClone(EXAMPLE_PLUGIN);change(bad);assert.throws(()=>parsePlugin(bad));}});
test('Plugin persistence skips corrupt packs and duplicate installations',()=>{const good={manifest:EXAMPLE_PLUGIN,enabled:true};const loaded=loadPlugins({getItem:()=>JSON.stringify([{},good,good])});assert.equal(loaded.length,1);assert.equal(loaded[0].enabled,true);assert.deepEqual(loadPlugins({getItem:()=>'{bad'}),[]);});
test('English localization covers native parameters, dynamic measurements and roundtrips',()=>{assert.equal(translateText('  Einstellungen ','en'),'  Settings ');assert.equal(translateText('Radius / Fasenmaß (mm)','en'),'Radius / chamfer size (mm)');assert.equal(translateText('Gruppe aus 8 Formen','en'),'Group of 8 shapes');assert.equal(translateText('N: Mitte ausrichten','en'),'N: align centre');assert.equal(translateText('Loch in der Modellhistorie bearbeiten','en'),'Edit hole in model history');assert.equal(translateText('Einstellungen','de'),'Einstellungen');});

test('Corner grip sizes restore independently from existing side and height grip settings',()=>{
 const restore=value=>loadPreferences({getItem:()=>JSON.stringify(value)});
 assert.equal(restore({handleSize:20}).cornerHandleSize,9);
 assert.equal(restore({handleSize:20}).handleSize,20);
 for(const cornerHandleSize of [7,9,20]){
  const prefs=restore({handleSize:20,cornerHandleSize});
  assert.equal(prefs.cornerHandleSize,cornerHandleSize);
  assert.equal(prefs.handleSize,20);
 }
 for(const cornerHandleSize of [6,21,8.5,'9'])assert.throws(()=>validatePreferences({cornerHandleSize}));
 assert.equal(translateText('Eckgriffgröße','de'),'Eckgriffgröße');
 assert.equal(translateText('Eckgriffgröße','en'),'Corner handle size');
});

test('STL style defaults migrate and six persisted styles validate',()=>{assert.equal(validatePreferences({}).meshDisplayStyle,'blue');for(const meshDisplayStyle of ['blue','white','sand','graphite','fusion','solidworks'])assert.equal(loadPreferences({getItem:()=>JSON.stringify({meshDisplayStyle})}).meshDisplayStyle,meshDisplayStyle);assert.throws(()=>validatePreferences({meshDisplayStyle:'unknown'}));});
