const test=require('node:test');
const assert=require('node:assert/strict');
const {checkAccount,checkEnvironment,message,models}=require('../backend/claude-code.cjs');
const {testConnection,validateConfig,DEFAULT_CONFIG}=require('../backend/ai-provider.cjs');
const config={...DEFAULT_CONFIG,authMode:'claude-code',model:'claude-sonnet-5-6',protocol:'messages',baseUrl:'https://api.anthropic.com/v1',rememberKey:false};
const pro={loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',subscriptionType:'pro'};
test('Only direct Claude Pro sign-in is accepted',()=>{
 checkAccount(pro);
 for(const change of [{loggedIn:false},{authMethod:'api_key'},{apiProvider:'bedrock'},{subscriptionType:null},{apiKeySource:'env'}])
  assert.throws(()=>checkAccount({...pro,...change}),/Pro-Konto/);
});
test('Reject conflicting credentials and endpoint overrides before launch',()=>{
 checkEnvironment({PATH:'local'});
 for(const key of ['ANTHROPIC_API_KEY','anthropic_auth_token','ANTHROPIC_BASE_URL','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_OAUTH_TOKEN','CLAUDE_CONFIG_DIR'])
  assert.throws(()=>checkEnvironment({[key]:'fixture'}),/gestoppt/);
});
test('Claude Pro offers 13 distinct versioned models with matching labels and no Fable',()=>{
 assert.equal(models.length,13);
 assert.equal(new Set(models.map(m=>m.id)).size,models.length);
 assert.equal(new Set(models.map(m=>m.name)).size,models.length);
 for(const {id,name} of models){
  assert.match(id,/^claude-(sonnet|opus|haiku)-\d+(?:-\d+)?$/);
  assert.match(name,/^Claude (Sonnet|Opus|Haiku) \d+(?:\.\d+)?$/);
  assert.equal(name.toLowerCase().replaceAll(' ','-').replace('.','-'),id);
  assert.equal(validateConfig({...config,model:id}).model,id);
 }
});
test('Claude Pro accepts explicit model IDs and resolves the legacy Sonnet alias',()=>{
 assert.equal(validateConfig({...config,model:'sonnet'}).model,'claude-sonnet-5-6');
 for(const model of ['claude-sonnet-5-6','claude-opus-5-6','claude-sonnet-5-5','claude-opus-5-5','claude-haiku-5-5'])
  assert.equal(validateConfig({...config,model}).model,model);
 for(const model of ['opus','fable','claude-fable-5-6','claude-haiku-5-6','gpt-5','claude-opus-5-6-extra'])
  assert.throws(()=>validateConfig({...config,model}),/Claude Code/,model);
});
test('No direct HTTP model lookup for Pro, even with a supplied key',async()=>{
 await assert.rejects(testConnection({...config,model:'claude-opus-5-6'},'fixture'),/Keine API-Anfragen/);
});
test('Single JSON input preserves context, history and image order',()=>{
 const line=message({system:'contract',user:'test\n"abc"',input:{history:[{role:'assistant',text:'last'}],images:['data:image/png;base64,QQ==']}});
 assert.equal(line.trim().split('\n').length,1);
 const parts=JSON.parse(line).message.content;
 assert.deepEqual(parts.map(p=>p.text||p.source.data),['contract','assistant: last','user: test\n"abc"','QQ==']);
});
test('Claude Pro usage is identified even without a tariff',async()=>{
 const usage=require('../backend/ai-usage.cjs').aiUsage({model:'claude-sonnet-5-6',usage:{input_tokens:5,output_tokens:2}},{authMode:'claude-code',baseUrl:'https://api.anthropic.com/v1',protocol:'messages',model:'sonnet'},10);
 const {formatAIUsage}=await import('../src/cad-ai-usage.js');
 assert.match(formatAIUsage([usage]),/Claude Pro/);
 assert.doesNotMatch(formatAIUsage([usage]),/API-Anfrage|Preis nicht/);
});
