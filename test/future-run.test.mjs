import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHarnessPrediction } from '../src/prediction/harness-runtime.js';
import { taskFeatures } from '../src/prediction/harness-plan.js';
import { createFutureRun } from '../src/prediction/future-run.js';

const root=path.resolve('fixture');
function session(options={}) {
  const config={idlePrepare:true,nextIntentMode:'local',proactiveHints:true,harnessContext:true,
    maxDraftSessions:4,prefetchTimeoutMs:1500,maxPrefetch:2,...options};
  const env={agent:{id:'one',session:{id:'one'},cwd:root}, names:['glob','read','skill','grep','subagent','workflow']};
  const rt=env.rt=createHarnessPrediction({config,learning:()=>true,cwdOf:async a=>a.cwd, getAgent:()=>env.agent,
    tools:{getAll:()=>env.names.map(name=>({name}))},drop(){},schedule(){assert.fail('no speculative tool invocation')}});
  env.start=(text='分析项目的代码架构',turn=1)=>{
    env.turn=turn;
    return rt.begin('one',turn,text)?.bind(env.agent.cwd);
  };
  env.step=async (step=1,entries=[{name:'regression-test',description:'测试回归'}])=>{
    const messages=[{role:'user',source:{kind:'skill-catalog',entries}}];
    return rt.preStep({agent:env.agent,turn:env.turn,step,signal:new AbortController().signal},{kind:'enter',messages});
  };
  env.tool=(name,value,args={},isError=false)=>rt.observe({name,agent:env.agent,toolStep:{},arguments:args},{isError,value});
  env.finish=(reason='completed')=>rt.finish('one',env.turn,reason);
  env.answer=text=>rt.committed(env.agent.session,{type:'assistant/message',data:{turn:env.turn,
    message:{source:{kind:'model'},content:[{type:'reasoning',text:'发现十个问题'},{type:'text',text}]}}});
  env.read=()=>env.tool('read',{path:path.join(root,'test','example.test.js'),offset:1,lines:[
    {number:1,text:"import { value } from '../src/entry.js'"},
    {number:2,text:'export async function never_return_this_source() {'},{number:3,text:'if (x) return 42;'}]});
  env.view=()=>rt.api.trajectory(env.agent);
  return env;
}

test('6.0 the host assembles alternatives from committed messages, real reads and visible skills',async()=>{
  const h=session();
  h.start();await h.step();
  h.read();h.read();
  h.answer('我发现三个问题，需要排查。');
  h.finish();
  const v=await h.view();
  assert.deepEqual(v.candidates.map(c=>c.key),['fix','tests','performance']);
  assert.equal(v.context.issues,3);
  assert.equal(v.context.files,1);
  assert.equal(v.context.reads,2);
  assert.equal(v.context.linked,1);
  assert.equal(v.candidates[1].skill,'regression-test');
  assert.ok(v.candidates[1].checks.includes('cancellation'));
  assert.doesNotMatch(JSON.stringify(v),/never_return|example.test|entry.js|发现十个/);
  v.candidates[1].checks.push('forged');
  assert.ok(!(await h.view()).candidates[1].checks.includes('forged'));
  assert.deepEqual((await h.rt.visual(h.agent,1)).trajectory.candidates,v.candidates.map(c=>({...c,checks:c.checks.filter(s=>s!=='forged')})));
  assert.ok(h.start(v.candidates[1].draft,2));
  const decision=await h.step();
  assert.match(decision.messages.at(-1).content[0].text,/continuation":"tests/);
  assert.doesNotMatch(decision.messages.at(-1).content[0].text,/forged/);
  assert.equal((await h.view()).from,1);
  assert.equal((await h.view()).taken.key,'tests');
  assert.equal((await h.step(2)).messages.length,1);
});

test('6.0 a vanished skill or capability never transfers into the new context',async()=>{
  const h=session();h.start('开始开发 V6.0');await h.step();h.finish();
  const draft=(await h.view()).candidates.find(c=>c.key==='tests').draft;
  h.names=['read'];
  h.start(draft,2);
  const decision=await h.step(1,[]);
  const v=await h.view();
  assert.equal(v.taken.skill,undefined);
  assert.deepEqual(v.taken.tools,['read']);
  assert.doesNotMatch(JSON.stringify(decision),/regression-test/);
});

test('6.0 exact claim, workspace, agent, deadline and permission boundaries are independent',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  for(const cause of ['clarify','changed workspace','new agent','expired','turn','revoke']) {
    const h=session();h.start();h.finish();
    const draft=(await h.view()).candidates[0].draft;
    if(cause==='new agent')h.agent={...h.agent};
    if(cause==='changed workspace')h.agent.cwd=path.resolve('other');
    if(cause==='expired')t.mock.timers.tick(300001);
    if(cause==='revoke')h.rt.invalidateHandoffs('one');
    h.start(draft+(cause==='clarify'?'先别动代码。':''),cause==='turn'?3:2);
    assert.equal((await h.view())?.taken,undefined,cause);
  }
});

test('6.0 no forecast when disabled, private, unscoped or handling a sensitive request',async()=>{
  for(const options of [{proactiveHints:false},{dialogueMode:'private'},{idlePrepare:false}]) {
    const h=session(options);h.start();
    assert.equal(await h.view(),undefined);
  }
  const h=session();h.start('分析项目 api_key=abc');
  assert.equal(await h.view(),undefined);
});

test('6.0 completion claims are checked against confirmed test reports and invalidated by further writes',async()=>{
  const h=session();h.start('开发 V6.0 并补充测试');
  h.tool('write',{path:'module.js'});
  h.answer('已全部完成，所有测试通过。');
  assert.equal((await h.view()).audit.issue,'missing');
  const output={exitCode:0,cwd:root,stdout:{text:'ℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0'}};
  h.tool('bash',{...output,exitCode:1},{command:'pnpm test'});
  assert.equal((await h.view()).audit.issue,'failure');
  h.tool('bash',{...output,stdout:{text:'passed'}},{command:'pnpm test'});
  assert.equal((await h.view()).audit.issue,'incomplete');
  h.tool('bash',output,{command:'pnpm test'});
  assert.equal((await h.view()).audit.test,'observed');
  h.tool('edit',{});
  assert.equal((await h.view()).audit.issue,'stale');
  for(const command of ['echo pnpm test','pnpm test && echo ok','pnpm test --filter unit']){
    h.tool('bash',output,{command});
    assert.notEqual((await h.view()).audit.test,'observed');
  }
});

test('6.0 interruption transfers only a review brief, never success or a command',async()=>{
  const h=session();h.start();h.tool('read',{}, {},true);h.finish('aborted');
  h.start('继续',2);
  const v=await h.view();
  assert.equal(v.previous.interrupted,true);
  assert.equal(v.taken,undefined);
  assert.match((await h.step()).messages.at(-1).content[0].text,/resumeInterrupted/);
});

test('6.0 context pressure contracts local branches and releases the deferred directions on recovery',()=>{
  const text='分析项目代码';
  const f=createFutureRun(text,{features:taskFeatures(text),visualAllowed:true,turn:1});
  const view=mode=>f.build({pressure:{mode}},[],[],3);
  assert.equal(view('normal').candidates.length,3);
  assert.equal(view('prepare').candidates.length,1);
  assert.equal(view('critical').candidates.length,0);
  assert.equal(view('normal').budget.deferred,0);
});

test('6.0 preloads a single matching project skill using the guarded read and releases it at turn end',async()=>{
  const agent={id:'local',cwd:root};
  const jobs=[],drops=[];
  const rt=createHarnessPrediction({
    config:{proactiveHints:true,prefetchEnabled:true,idlePrepare:true,maxDraftSessions:2,
      maxPrefetch:2,prefetchTimeoutMs:500,nextIntentMode:'local'},learning:()=>true,
    getAgent:()=>agent,cwdOf:async()=>root,tools:{getAll:()=>[{name:'skill'},{name:'read'}],get:name=>({name})},
    store:{get:()=>({agentId:agent.id,value:{lines:[{text:'---'},{text:'name: performance'},{text:'---'},{text:'MUST-STAY-PRIVATE'}]}})},
    drop:(...args)=>drops.push(args),schedule:async(snapshot,targets)=>{jobs.push({snapshot,targets});return 'ref';},
    validate:async(exec,ref,file)=>file===path.join(root,'.agents/skills/performance/SKILL.md')
  });
  rt.begin(agent.id,1,'分析项目 performance').bind(root);
  const step=async step=>rt.preStep({agent,turn:1,step,signal:new AbortController().signal},
    {kind:'enter',messages:[{role:'user',source:{kind:'skill-catalog',entries:[{name:'performance',description:'性能分析'}]}}]});
  await step(1);await step(2);
  assert.equal(jobs.length,1);
  assert.deepEqual(jobs[0].targets.map(t=>t.arguments.path),['.agents/skills/performance/SKILL.md']);
  const view=await rt.visual(agent,1);
  assert.deepEqual(view.localSkill,{name:'performance',lines:4});
  assert.doesNotMatch(JSON.stringify(view),/MUST-STAY-PRIVATE|SKILL.md/);
  rt.finish(agent.id,1,'completed');
  assert.ok(jobs[0].snapshot.signal.aborted);
  assert.deepEqual(drops.at(-1),[agent.id,'local-skill']);
});

test('6.0 accepted plans carry calculated test designs and team waves through the scoped context',async()=>{
  const h=session();
  h.start('开发项目代码');h.read();h.finish();
  const tests=(await h.view()).candidates.find(c=>c.key==='tests');
  assert.ok(tests.cases.some(([type,result])=>type==='cancellation'&&result==='no-late-write'));
  h.start(tests.draft,2);
  const message=(await h.step()).messages.at(-1);
  assert.match(message.content[0].text,/no-late-write/);
  h.finish();
  h.start('前端和后端团队并行开发，测试验收',3);h.finish();
  const team=(await h.view()).candidates.find(c=>c.key==='team');
  assert.deepEqual(team.waves,[['frontend','backend'],['validation']]);
  h.start(team.draft,4);
  assert.match((await h.step()).messages.at(-1).content[0].text,/waves/);
});

test('6.0 CI facts need matching local HEAD and are withdrawn on a checkout',async()=>{
  const h=session();
  h.start('核对发布门禁');
  const run=(command,text)=>h.tool('bash',{cwd:root,exitCode:0,stdout:{text}},{command});
  const check=ref=>run('gh run view 42 --json headSha,status,conclusion',JSON.stringify({headSha:ref,status:'completed',conclusion:'success'}));
  check('a'.repeat(40));
  assert.equal((await h.view()).audit.ci,undefined);
  run('git rev-parse HEAD','a'.repeat(40));
  check('b'.repeat(40));
  assert.equal((await h.view()).audit.ci,undefined);
  check('a'.repeat(40));
  assert.equal((await h.view()).audit.ci,'success');
  run('git switch develop','');
  assert.equal((await h.view()).audit.ci,undefined);
  assert.equal((await h.view()).audit.switched,true);
});

test('6.0 a failed command informs the next authorized step once, without publishing raw stderr',async()=>{
  for(const enabled of [true,false]){
    const h=session({harnessContext:enabled});
    h.start('运行回归测试');await h.step();
    h.tool('pwsh',{exitCode:1,cwd:root,stderr:{text:'sensitive stderr'}},{command:'pnpm test'});
    const decision=await h.step(2);
    assert.equal(decision.messages.length,enabled?2:1);
    if(enabled)assert.match(decision.messages.at(-1).content[0].text,/test command failed/);
    assert.doesNotMatch(JSON.stringify(decision),/sensitive stderr/);
    assert.equal((await h.step(3)).messages.length,1);
  }
});

test('6.0 descriptions mentioning a profile or a review do not advertise unrelated branch skills',async()=>{
  const h=session();
  h.start();
  await h.step(1,[{name:'dsh-upgrade-plugin',description:'review plugin profile performance test'},
    {name:'code-review',description:'inspect changes'}]);
  h.finish();
  const v=await h.view();
  assert.equal(v.candidates.find(c=>c.key==='review').skill,'code-review');
  assert.equal(v.candidates.find(c=>c.key==='performance').skill,undefined);
});
