import { cadPoint } from './cad-affine.js';
import './cad-cable-editor.css';

export function openCableEditor({ controller, view, cable, action, english, toast }) {
  const t = (de,en) => english ? en : de;
  const revision = controller.revision(), scope = controller.projectScope();
  const project = controller.readSnapshot();
  const d = project.followCables?.find(c => c.id === cable.id);
  if (!d) throw Error(t('Leitung nicht gefunden.', 'Cable not found.'));
  const removal = action === 'cable-remove', route = action === 'cable-route';
  const dialog = document.createElement('dialog');
  dialog.id = 'cable-editor';
  const form = document.createElement('form');
  dialog.append(form);
  function add(tag, text, parent = form) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  const title = removal ? t('Leitung löschen?', 'Delete cable?') : route ?
    t('Leitung neu verlegen', 'Reroute cable') : t('Leitung bearbeiten','Edit cable');
  dialog.setAttribute('aria-label',title);
  add('strong',title);
  const fields = {};
  function input(parent,key,label,value,type='number') {
    const el = add('input','',add('label',label,parent));
    el.name=key; el.type=type; el.required=true; el.value=value;
    if(type==='number') el.step='any';
    fields[key]=el;
  }
  if (removal) add('p',d.name);
  else {
    input(form,'name',t('Name','Name'),d.name,'text');
    fields.name.maxLength=200;
    const row=add('section');
    input(row,'length',t('Länge (mm)','Length (mm)'),d.length);
    input(row,'diameter','Ø (mm)',d.diameter);
    input(row,'color',t('Farbe','Color'),d.color,'color');
    const more=add('section');
    input(more,'bendRadius',t('Mindestradius (mm)','Min. radius (mm)'),d.bendRadius);
    input(more,'clearance',t('Abstand (mm)','Clearance (mm)'),d.clearance);
    const details=add('details');
    details.open=route;
    add('summary',t('Verlauf und Anschlüsse','Path and connections'),details);
    for(const [key,label,owner,point] of [
      ['start','Start',d.leftId,d.startLocal],['end',t('Ende','End'),d.rightId,d.endLocal],
      ['direction',t('Bogenrichtung · Vektor','Bend direction · vector'),null,d.direction]
    ]) {
      const part=project.nodes.find(n=>n.id===owner);
      const values=part?cadPoint(part.transform,point):point;
      add('small',label+(part?' · '+part.name+' (mm)':''),details);
      const group=add('section','',details);
      values.forEach((v,i)=>input(group,key+i,'XYZ'[i],v));
    }
    add('small',t('Start und Ende in Weltkoordinaten. Die Anschlussteile bleiben zugeordnet.',
      'Start and end in world coordinates. Attached parts stay linked.'),details);
  }
  const status=add('output');
  status.setAttribute('aria-live','polite');
  const buttons=add('footer');
  const cancel=add('button',t('Abbrechen','Cancel'),buttons);
  cancel.type='button'; cancel.onclick=()=>dialog.close();
  const submit=add('button','',buttons);
  submit.type='submit';submit.className='primary';
  let proposal, generation=0;
  function reset(){
    generation++;
    if(proposal) {
      controller.discard(proposal.previewId);
      proposal=null;
      view.previewFollowCables(null);
    }
    status.textContent='';
    submit.disabled=false;
    submit.textContent=removal?t('Löschen','Delete'):t('Vorschau','Preview');
  }
  reset();
  form.oninput=reset;
  dialog.onclose=()=>{reset();dialog.remove();view.clearCable()};
  function request(){
    if(removal)return {action:'remove',id:d.id};
    const values=Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.type==='number'?f.valueAsNumber:f.value]));
    for(const key of ['start','end','direction']){
      values[key]=[0,1,2].map(i=>values[key+i]);
      for(let i=0;i<3;i++)delete values[key+i];
    }
    return {action:'update',id:d.id,...values};
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    const turn=generation;
    submit.disabled=true;
    try {
      const current=()=>revision===controller.revision() && scope===controller.projectScope();
      const changed=t('Modell geändert. Leitung erneut auswählen.','Model changed. Select the cable again.');
      if(!current())throw Error(changed);
      if(!proposal){
        const next=await controller.preview({kind:'followCable',request:request()},{revision,label:title});
        if(turn!==generation || !dialog.open || !current()){
          controller.discard(next.previewId);
          if(!current())throw Error(changed);
          return;
        }
        proposal=next;
        if(!removal){
          view.previewFollowCables(next.project.followCables??[]);
          status.textContent=view.followCableState().find(item=>item.id===d.id)?.summary??next.report.summary;
          submit.textContent=t('Übernehmen','Apply');
          return;
        }
      }
      controller.apply({previewId:proposal.previewId,revision});
      dialog.close();
      toast(t('Leitung '+(removal?'gelöscht':'geändert')+'. Rückgängig mit Strg+Z.','Cable '+(removal?'deleted':'updated')+'. Undo with Ctrl+Z.'));
    } catch(error) {
      if(turn===generation){reset();status.textContent=error.message}
    } finally {if(turn===generation)submit.disabled=false}
  };
  document.body.append(dialog);
  dialog.showModal();
}
