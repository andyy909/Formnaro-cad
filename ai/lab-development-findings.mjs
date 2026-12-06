import {developmentOutcome} from './lab-development-sequence.mjs';

export const developmentReasonLabels={
 'needs-input':'Rückfrage des Agenten',
 'checker-error':'Prüferfehler',
 interrupted:'unterbrochen',
 'model-identity':'Modellkennung abweichend',
 'not-started':'nicht gestartet',
};

export function feedbackRounds(record){
 return (record?.events??[])
  .filter(event=>event.type==='practice-ui-feedback'&&event.phase==='native-verification'&&event.verification?.passed===false)
  .map(event=>event.round);
}

export function developmentCases(report){
 const caseIds=report?.phases?.[0]?.caseIds??[];
 return caseIds.map(caseId=>{
  const outcomes=(report?.phases??[]).flatMap(phase=>(phase.outcomes??[]).filter(outcome=>outcome.caseId===caseId));
  return {caseId,outcomes,decisive:outcomes.find(outcome=>outcome.status==='passed')??outcomes.at(-1)??null};
 });
}

export function developmentSummaryText(report){
 const cases=developmentCases(report);
 const passed=cases.filter(entry=>entry.decisive?.status==='passed');
 const first=passed.filter(entry=>entry.decisive.firstTry===true).length;
 const after=passed.filter(entry=>entry.decisive.firstTry===false).length;
 const unknown=passed.filter(entry=>typeof entry.decisive.firstTry!=='boolean').length;
 const failed=cases.filter(entry=>entry.decisive?.status==='failed').length;
 const open=cases.length-passed.length-failed;
 return 'Bestanden: '+first+' im ersten Versuch, '+after+' nach Prüferhinweis, '+(failed?failed+' durchgefallen, ':'')+open+' offen'+(unknown?' · '+unknown+' ohne Angabe':'');
}

export function runFacts(record){
 const events=record?.events??[];
 const tokens={input:null,output:null};
 for(const event of events){
  if(event.type!=='usage'||(event.role??'modeler')!=='modeler')continue;
  const usage=event.usage??{};
  if(typeof usage.input_tokens==='number')tokens.input=(tokens.input??0)+usage.input_tokens;
  if(typeof usage.output_tokens==='number')tokens.output=(tokens.output??0)+usage.output_tokens;
 }
 return {
  caseId:record?.spec?.caseId??null,
  runId:record?.id??null,
  effort:record?.spec?.effort??null,
  status:record?.status??null,
  seconds:Number.isFinite(record?.elapsedMs)?Math.round(record.elapsedMs/100)/10:null,
  requests:events.filter(event=>event.type==='request').length,
  tokens,
  failedChecks:(record?.verification?.checks??[]).filter(check=>!check.passed).map(check=>check.name),
 };
}

export function formatFeedback(record){
 return (record?.events??[])
  .filter(event=>event.type==='format-feedback')
  .map(event=>String(event.error??'').slice(0,200));
}

export function firstAction(record){
 const proposal=(record?.events??[]).find(event=>event.type==='proposal');
 const actions=proposal?.plan?.actions;
 return {
  reasoningMs:Number.isFinite(record?.firstReasoningMs)?record.firstReasoningMs:null,
  firstProposalMs:Number.isFinite(proposal?.ms)?proposal.ms:null,
  firstStepKinds:Array.isArray(actions)?actions.slice(0,5).map(action=>action.kind??null):[],
 };
}

export function contextGaps(record){
 const gaps=[];
 if(record?.status==='needs-input')gaps.push({kind:'rueckfrage',text:String(record.finalMessage??'').slice(0,600)});
 for(const event of record?.events??[]){
  if(event.type==='format-feedback')gaps.push({kind:'formatregel',text:String(event.error??'').slice(0,600)});
  if(event.type==='tool-call'&&/tool_info/.test(String(event.tool??'')))gaps.push({kind:'werkzeugauskunft',text:String(event.arguments??'').slice(0,200)});
 }
 return gaps;
}

const CONTEXT_FLAGS=[
 ['szene-leer',text=>/objects:\s*\[\s*\]/i.test(text)||(/scene|szene/i.test(text)&&/empty|leer/i.test(text))],
 ['widerspruch',text=>/ambigu|contradict|widerspr|inconsistent/i.test(text)],
 ['unklar',text=>/unclear|unklar|not sure|missing|fehlt/i.test(text)],
];

export function firstContextReaction(record){
 const reasoning=(record?.events??[]).find(event=>event.type==='reasoning');
 const text=typeof reasoning?.text==='string'?reasoning.text:'';
 if(!text)return {excerpt:null,flags:[],untrusted:true};
 const excerpt=text.slice(0,800);
 return {excerpt,flags:CONTEXT_FLAGS.filter(([,matches])=>matches(text)).map(([flag])=>flag),untrusted:true};
}

export function runFinding(record,outcome){
 const facts=runFacts(record);
 return {
  caseId:facts.caseId,
  runId:facts.runId,
  effort:facts.effort,
  status:facts.status,
  seconds:facts.seconds,
  requests:facts.requests,
  tokens:facts.tokens,
  failedChecks:facts.failedChecks,
  formatFeedback:formatFeedback(record),
  firstAction:firstAction(record),
  contextGaps:contextGaps(record),
  firstContextReaction:firstContextReaction(record),
  outcome:outcome??null,
  firstTry:typeof outcome?.firstTry==='boolean'?outcome.firstTry:null,
  feedbackRounds:feedbackRounds(record),
 };
}

const TOLERANCE=1e-5;
const sameNumbers=(left,right)=>Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((value,index)=>Math.abs(value-right[index])<=TOLERANCE);
const sameBody=(body,reference)=>sameNumbers(body?.size,reference?.size)&&sameNumbers(body?.center,reference?.center);
const round3=value=>Math.round(value*1000)/1000;

export function symptomKey(check){
 const name=String(check?.name??'');
 const actual=check?.actual;
 if(typeof actual?.actual?.count==='number'&&typeof actual?.expected?.count==='number'){
  const bodies=actual.actual.bodies;
  const identical=Array.isArray(bodies)&&bodies.length>1&&bodies.every(body=>sameBody(body,bodies[0]));
  return name+': '+actual.actual.count+' statt '+actual.expected.count+(identical?', deckungsgleich':'');
 }
 if(typeof actual?.actual==='number'&&typeof actual?.expected==='number')return name+': '+round3(actual.actual)+' statt '+round3(actual.expected);
 return name;
}

export function runSymptoms(record){
 const checks=[];
 for(const event of record?.events??[])if(event.type==='practice-ui-feedback')for(const check of event.verification?.checks??[])if(!check.passed)checks.push(check);
 for(const check of record?.verification?.checks??[])if(!check.passed)checks.push(check);
 return [...new Set(checks.map(symptomKey))];
}

export function findPatterns(findings){
 const byKey=new Map();
 for(const finding of findings??[]){
  for(const key of finding?.symptoms??[]){
   const entry=byKey.get(key)??{caseIds:new Set(),runIds:new Set()};
   entry.caseIds.add(finding.caseId);
   entry.runIds.add(finding.runId);
   byKey.set(key,entry);
  }
 }
 return [...byKey]
  .filter(([,entry])=>entry.caseIds.size>=2)
  .map(([key,entry])=>({key,caseIds:[...entry.caseIds],runIds:[...entry.runIds],hint:'Gleiches Symptom in mehreren Aufgaben: mögliche Programmursache'}));
}

export function contextReactionPatterns(findings){
 const list=findings??[];
 const total=list.length;
 if(!total)return [];
 const counts=new Map();
 for(const finding of list)for(const flag of finding?.firstContextReaction?.flags??[])counts.set(flag,(counts.get(flag)??0)+1);
 return [...counts]
  .filter(([,count])=>count/total>=1/3)
  .map(([flag,count])=>({flag,count,total,hint:'Startkontext prüfen',untrusted:true}));
}

export function developmentFindings(report,records){
 // Every recorded attempt stays in the findings, so symptoms from an earlier
 // stage survive a later success. Only the summary counts one decisive
 // attempt per task: the first passed one, otherwise the last one.
 const caseIds=report?.phases?.[0]?.caseIds??[...new Set((records??[]).map(record=>record?.spec?.caseId).filter(Boolean))];
 const levels=report?.setup?.levels??(report?.phases??[]).map(phase=>phase.effort);
 const stage=record=>{const index=levels.indexOf(record?.spec?.effort);return index<0?levels.length:index;};
 const ordered=(records??[])
  .filter(record=>caseIds.includes(record?.spec?.caseId))
  .sort((a,b)=>stage(a)-stage(b)||caseIds.indexOf(a.spec.caseId)-caseIds.indexOf(b.spec.caseId)||String(a.startedAt??'').localeCompare(String(b.startedAt??'')));
 const chosen=new Map();
 for(const caseId of caseIds){
  const candidates=ordered.filter(record=>record.spec.caseId===caseId);
  if(!candidates.length)continue;
  chosen.set(caseId,candidates.find(record=>developmentOutcome(record).status==='passed')??candidates.at(-1));
 }
 const decisive=new Set([...chosen.values()]);
 const runs=ordered.map(record=>({...runFinding(record,developmentOutcome(record)),symptoms:runSymptoms(record),decisive:decisive.has(record)}));
 const outcomes=caseIds.map(caseId=>chosen.has(caseId)?developmentOutcome(chosen.get(caseId)):null);
 const passed=outcomes.filter(outcome=>outcome?.status==='passed');
 const byReason={};
 for(const outcome of outcomes){
  if(outcome?.status==='passed')continue;
  const reason=outcome?.reason??(outcome?.status==='failed'?'native-mismatch':'not-started');
  byReason[reason]=(byReason[reason]??0)+1;
 }
 return {
  format:'FormnaroDevelopmentFindings',
  version:1,
  check:{id:report?.id??null,model:report?.model??null,levels:report?.setup?.levels??[],sourceHash:report?.sourceHash??null},
  summary:{
   passedFirstTry:passed.filter(outcome=>outcome.firstTry===true).length,
   passedAfterFeedback:passed.filter(outcome=>outcome.firstTry===false).length,
   failed:outcomes.filter(outcome=>outcome?.status==='failed').length,
   open:outcomes.filter(outcome=>!outcome||!['passed','failed'].includes(outcome.status)).length,
   byReason,
  },
  runs,
  patterns:findPatterns(runs),
  contextReactions:contextReactionPatterns(runs),
  contextGaps:runs.flatMap(run=>run.contextGaps.map(gap=>({...gap,runId:run.runId,caseId:run.caseId}))),
 };
}

const cell=value=>{
 const text=String(value??'').replace(/\\/g,'\\\\').replace(/\|/g,'\\|').replace(/\r?\n/g,' ').trim();
 return text||'–';
};
const runResult=run=>{
 const outcome=run?.outcome??{};
 if(outcome.status==='passed')return outcome.firstTry===true?'Bestanden (1. Versuch)':outcome.firstTry===false?'Bestanden nach Prüferhinweis':'Bestanden';
 if(outcome.status==='failed')return 'Durchgefallen';
 return outcome.reason?(developmentReasonLabels[outcome.reason]??String(outcome.reason)):'Offen';
};
const runFirstTry=run=>{
 const outcome=run?.outcome??{};
 if(outcome.status!=='passed')return '–';
 return outcome.firstTry===true?'ja':outcome.firstTry===false?'nein':'–';
};
const runTokens=run=>{
 const input=run?.tokens?.input;
 const output=run?.tokens?.output;
 if(typeof input!=='number'&&typeof output!=='number')return '–';
 return (typeof input==='number'?input:'–')+' / '+(typeof output==='number'?output:'–');
};

export function findingsMarkdown(findings){
 const check=findings?.check??{};
 const runs=findings?.runs??[];
 const lines=[
  '# Entwicklungsbefund',
  '',
  'Modell: '+cell(check.model)+' · Stufen: '+cell((check.levels??[]).join(' / '))+' · Quellstand: '+cell(String(check.sourceHash??'').slice(0,8)),
  '',
  '| Aufgabe | Ergebnis | 1. Versuch | Grund | Sekunden | Tokens |',
  '| --- | --- | --- | --- | --- | --- |',
 ];
 const decisiveRuns=runs.filter(run=>run?.decisive!==false);
 const earlierRuns=runs.filter(run=>run?.decisive===false);
 for(const run of decisiveRuns)lines.push('| '+[cell(run.caseId),cell(runResult(run)),cell(runFirstTry(run)),cell(run?.outcome?.reason),cell(run?.seconds),cell(runTokens(run))].join(' | ')+' |');
 if(earlierRuns.length){
  lines.push('', '## Frühere Stufen', '');
  for(const run of earlierRuns)lines.push('- '+cell(run.caseId)+' · '+cell(run.effort)+': '+cell(runResult(run))+((run.symptoms??[]).length?' · Symptome: '+cell(run.symptoms.join('; ')):''));
 }
 lines.push('', '## Kontextlücken', '');
 if((findings?.contextGaps??[]).length)for(const gap of findings.contextGaps)lines.push('- '+cell(gap.caseId)+' · '+cell(gap.kind)+': '+cell(gap.text));
 else lines.push('- keine');
 lines.push('', '## Muster über Aufgaben', '');
 if((findings?.patterns??[]).length)for(const pattern of findings.patterns)lines.push('- '+cell(pattern.key)+' ('+cell((pattern.caseIds??[]).join(', '))+'): '+cell(pattern.hint));
 else lines.push('- keine');
 lines.push('', '## Erstreaktion auf den Kontext', '');
 if((findings?.contextReactions??[]).length)for(const reaction of findings.contextReactions)lines.push('- '+cell(reaction.flag)+': '+cell(reaction.count)+' von '+cell(reaction.total)+' ('+cell(reaction.hint)+')');
 else lines.push('- keine');
 lines.push('', 'Denktexte sind Hinweise, keine Belege. Bewertungen stammen aus den CAD-Prüfungen.');
 return lines.join('\n')+'\n';
}

export function developmentHintsText(findings){
 const gaps=(findings?.contextGaps??[]).length;
 const patterns=(findings?.patterns??[]).length;
 const reactions=findings?.contextReactions??[];
 if(!gaps&&!patterns&&!reactions.length)return 'Keine Hinweise aus den Befunden.';
 let text='Kontextlücken: '+gaps+' · Muster: '+patterns;
 if(reactions.length)text+=' · Erstreaktion: '+reactions[0].flag+' in '+reactions[0].count+' von '+reactions[0].total+' Läufen';
 return text;
}
