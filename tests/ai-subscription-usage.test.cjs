const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {createAIUsageLedger}=require('../backend/ai-usage-ledger.cjs'),{subscriptionUsage}=require('../backend/ai-subscription-usage.cjs'),{createMistralVibe}=require('../backend/mistral-vibe.cjs');
test('Subscription view counts local account-provider usage without claiming an account balance or charging API equivalents',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-sub-')),ledger=createAIUsageLedger({file:path.join(directory,'usage.json')}),config={authMode:'mistral-vibe',model:'fixture'};
 try{ledger.record({config,provider:'mistral-vibe',usage:{inputTokens:100,outputTokens:20,estimatedCostUSD:{min:9,max:9}}});ledger.record({config,provider:'mistral-vibe',usage:{outputTokens:5}});ledger.record({config:{...config,authMode:'api-key'},provider:'https://api.mistral.ai',usage:{inputTokens:999,outputTokens:999}});
  const value=subscriptionUsage({config,statistics:ledger.statistics({provider:'mistral-vibe'})});assert.equal(value.local.requests,2);assert.equal(value.local.inputTokens,100);assert.equal(value.local.inputMissing,1);assert.equal(value.local.outputTokens,25);assert.deepEqual(value.quota,{status:'not-reported'});assert.deepEqual(value.local.estimatedAPICostUSD,{min:9,max:9});assert.equal(value.local.unpricedRequests,1);assert.equal(subscriptionUsage({config:{authMode:'api-key'}}).subscription,false);
  const missing=subscriptionUsage({config,statistics:{available:false,rows:[],warning:'Unreadable'}});assert.equal(missing.local.inputTokens,null);assert.equal(missing.local.requests,null);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
test('Claude Code usage survives reload as a subscription with an API-equivalent estimate for the resolved model',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-claude-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const file=path.join(directory,'usage.json'),config={authMode:'claude-code',model:'sonnet',protocol:'messages',baseUrl:'https://api.anthropic.com/v1'};
 const usage=require('../backend/ai-usage.cjs').aiUsage({model:'claude-sonnet-4-6',usage:{input_tokens:100,output_tokens:20}},config,500);
 assert.equal(usage.estimatedCostUSD.basis,'api-equivalent');
 assert.equal(usage.model,'claude-sonnet-4-6');
 assert.equal(createAIUsageLedger({file}).record({config,provider:'claude-code',usage}),true);
 const statistics=createAIUsageLedger({file}).statistics({provider:'claude-code'});
 const result=subscriptionUsage({config,statistics});
 assert.equal(result.label,'Claude Code');
 assert.equal(result.local.requests,1);
 assert.equal(result.local.inputTokens,100);
 assert.equal(result.local.estimatedAPICostUSD.max,usage.estimatedCostUSD.max);
 assert.equal(result.quota.status,'not-reported');
 assert.ok(statistics.rows.every(row=>row.api.requests===0));
});

test('Mistral plan reads are explicit, contain no key preview or action URL and never prompt a model or attach CAD tools',async t=>{
 t.mock.method(Date.prototype,'toISOString',()=> '2026-12-10T08:14:15.999Z');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-sub-plan-')),calls=[];let bad=false;
 class Client extends EventEmitter{async initialize(){}async call(method,args){calls.push({method,args});if(method==='_auth/status')return {authenticated:true};if(method==='session/new')return {sessionId:'s'};if(method==='_account/read'){if(bad)throw Error('Bearer private-response');return {status:'ready',plan:{name:'INDIVIDUAL',kind:'chat',title:'[Subscription] Pro'},api_key:{preview:'secret-preview'},plan_offer:{url:'https://untrusted.example/'},quota:{remaining:999}};}return {};}close(){this.emit('closed');}}
 const m=createMistralVibe({directory,connectionFile:'unused',command:()=>'/fixture/vibe',Client});
 try{assert.deepEqual(await m.accountInfo(),{status:'not-reported'});assert.equal(calls.length,0);const result=await m.accountInfo({refresh:true});assert.equal(result.plan.title,'[Subscription] Pro');assert.equal(result.status,'ready');assert.deepEqual(Object.keys(result).sort(),['checkedAt','plan','status']);assert.deepEqual(result.plan,{kind:'chat',name:'INDIVIDUAL',title:'[Subscription] Pro'});assert(!/secret-preview|untrusted\.example/.test(JSON.stringify(result)));assert.equal(Number.isNaN(Date.parse(result.checkedAt)),false);assert.deepEqual(calls.find(c=>c.method==='session/new').args.mcpServers,[]);assert(!calls.some(c=>c.method==='session/prompt'));await m.accountInfo();assert.equal(calls.filter(c=>c.method==='_account/read').length,1);bad=true;assert.deepEqual(await m.accountInfo({refresh:true}),{status:'unavailable'});await m.logout();assert.deepEqual(await m.accountInfo(),{status:'signed-out'});
 }finally{m.dispose();fs.rmSync(directory,{recursive:true,force:true});}
});
