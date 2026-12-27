import test from 'node:test';
import assert from 'node:assert/strict';
import { modelPrompts } from '../src/prediction/model-prompt.js';

const opening = '青禾读书会希望采用小组交流的方式。报名表已经汇总，场地已经预留，接下来会说明每组的安排和参与者的阅读准备。';
const suggestion = '请按小组列出阅读任务。';
function fixture(t) {
  const model = { provider:'current', model:'eco', reasoningEffort:'low' };
  const agent = {id:'alpha',model:{current:() => ({ ...model })}};
  const h = {agent, model, requests:[], events:[], cwd:'project-a', learning:true, output:suggestion};
  const p = modelPrompts({
    limit:3, enabled:()=>true, resources:()=>h.policy||{}, sessionMode:()=>true, hostMode:()=>!!h.host, learning:()=>h.learning,
    workspace:async()=>h.cwd, getAgent:()=>agent, record(){},
    getLLM:()=>({async prepareCall(config, signal) {
      h.signal = signal;
      return {config, async *stream(options) {
        h.requests.push(options);
        yield {type:'reasoning-delta',text:'INTERNAL'};
        yield {type:'text-delta',text:h.output};
        if(h.wait) await h.wait;
        if(h.tool) yield {type:'tool-call-delta', text:'{}'};
        yield {type:'block-end',block:{type:'text',text:h.output}};
        yield {type:'usage',usage:{inputTokens:40,outputTokens:9,cacheReadTokens:21}};
        yield {type:'finish',reason:{kind:'stop'}};
      }};
    }}),
  });
  t.after(()=>p.clear());
  h.p = p;
  h.start = async (turn, request='我们来讨论青禾读书会。') => {
    p.observe(agent.id,{type:'turn/start',data:{turn}});
    p.begin(agent,{content:[{type:'text',text:request}]},turn);
    p.stream(agent,{type:'start',turn,attemptId:'attempt-'+turn});
    h.turn=turn;
    await new Promise(resolve=>setImmediate(resolve));
  };
  h.chunk = (text, type='text-delta') => p.stream(agent,{type:'chunk',attemptId:'attempt-'+h.turn,chunk:{type,text}});
  h.end = (answer=opening) => {
    p.observe(agent.id,{type:'assistant/message',data:{turn:h.turn,message:{
      source:{kind:'model',...model},content:[{type:'reasoning',text:'PRIVATE'},{type:'text',text:answer}]}}});
    p.observe(agent.id,{type:'turn/end',data:{turn:h.turn,reason:{kind:'completed'}}});
  };
  h.ask = () => p.predict(agent.id,h.turn,new AbortController().signal,()=>true,o=>h.events.push(o));
  h.payload = () => JSON.parse(h.requests.at(-1).messages[0].content[0].text);
  h.feedback = action => p.feedback(agent.id,h.turn,h.events.at(-1)?.receipt,action);
  return h;
}

test('5.1 inherits bounded public exchanges, settings and tool counts with a stable prefix', async t=>{
  const h=fixture(t);
  await h.start(1);
  h.p.tool({agent:h.agent},{isError:false,value:'DO NOT SEND'});
  h.end();
  assert.equal(await h.ask(),suggestion);
  const original=h.payload().exchanges;
  assert.deepEqual(original[0].toolOutcomes,{ok:1,failed:0});
  assert.equal(h.feedback('accepted'),true);
  assert.equal(h.feedback('dismissed'),false);
  await h.start(2,'请按小组列出两项阅读任务。');
  h.end('好的，已列出两项。');
  await h.ask();
  assert.deepEqual(h.payload().exchanges.slice(0,1),original);
  assert.match(h.payload().preference,/shorter/);
  assert.equal(h.p.stats().edited,1);
  assert.equal(h.p.stats().cacheReadTokens,42);
  assert.equal(h.requests[0].system,h.requests[1].system);
  assert.deepEqual(h.requests[0].tools,[]);
  assert.equal(h.requests[0].reasoningEffort,'low');
  assert.equal(h.requests[0].maxTokens,512);
  assert.doesNotMatch(JSON.stringify(h.requests),/PRIVATE|DO NOT SEND|INTERNAL/);
  for(let n=3;n<=9;n++){await h.start(n,'讨论活动安排'+n);h.end('安排方案'+n);}
  await h.ask();
  assert.equal(h.payload().exchanges.length,5);
  assert.equal(h.payload().exchanges[0].answer,'安排方案5');
});

test('5.1 early stream previews one branch, waits for commit, never resamples',async t=>{
  const h=fixture(t);
  await h.start(1);
  h.chunk(opening,'reasoning-delta');
  assert.equal(await h.ask(),null);
  h.chunk(opening);
  const run=h.ask();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.events,[{preview:suggestion}]);
  assert.ok(h.payload().exchanges[0].unfinished);
  assert.equal(await h.ask(),null);
  h.end(opening+'大家可以提前阅读。');
  assert.equal(await run,suggestion);
  assert.equal(h.events[1].prompt,suggestion);
  assert.equal(await h.ask(),null);
  assert.equal(h.requests.length,1);
  assert.equal(h.p.stats().early,1);
});

for (const reason of ['reversal','new facts','retry','tool','edit','clear','interrupted','different final']) {
  test('5.1 drops stale preview on '+reason,async t=>{
    const h=fixture(t);
    await h.start(1);h.chunk(opening);
    const run=h.ask();
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(h.events[0].preview);
    if(reason==='reversal')h.chunk('更正，活动取消。');
    if(reason==='new facts')h.chunk('实际名额只有12人。');
    if(reason==='retry')h.p.stream(h.agent,{type:'start',attemptId:'other',turn:1});
    if(reason==='tool')h.chunk('','tool-call-delta');
    if(reason==='edit')h.p.edited(h.agent.id);
    if(reason==='clear')h.p.reset();
    if(reason==='interrupted')h.p.observe(h.agent.id,{type:'turn/end',data:{turn:1,reason:{kind:'aborted'}}});
    if(reason==='different final')h.end('实际情况已经变了。');
    assert.ok(h.signal.aborted);
    assert.equal(await run,null);
    assert.equal(h.events.length,1);
  });
}

test('5.1 rejects tools and generic output, cools down after two dismissals, resumes next turn',async t=>{
  const h=fixture(t);
  for(let turn=1;turn<=2;turn++){
    h.output=turn===1?'请整理会议时间表。':suggestion;
    await h.start(turn);h.end();await h.ask();
    assert.equal(h.feedback('dismissed'),true);
  }
  await h.start(3);h.end();assert.equal(await h.ask(),null);
  assert.equal(h.requests.length,2);
  await h.start(4);h.end();assert.equal(await h.ask(),suggestion);
  h.output='请继续下一步。';
  await h.start(5);h.end();assert.equal(await h.ask(),null);
  h.output=suggestion;h.tool=true;
  await h.start(6);h.end();assert.equal(await h.ask(),null);
});

test('5.1 rechecks workspace, route and privacy scope, suppresses learning when disabled',async t=>{
  const h=fixture(t);h.learning=false;
  await h.start(1);h.end();await h.ask();
  assert.equal(h.feedback('accepted'),false);
  h.cwd='other';
  await h.start(2);h.end();await h.ask();
  assert.equal(h.payload().exchanges.length,1);
  h.model.provider='another';
  await h.start(3);h.end();await h.ask();
  assert.equal(h.payload().exchanges.length,1);
  await h.start(4,'密钥：abc');h.end();assert.equal(await h.ask(),null);
  await h.start(5);h.end();await h.ask();
  assert.equal(h.payload().exchanges.length,1);
  await h.start(6);h.end();h.cwd='switched';
  assert.equal(await h.ask(),null);
  assert.equal(h.p.stats().accepted,0);
  assert.equal(h.p.stats().calls,4);
});

test('5.1 an unfinished prefix cannot produce a stale request to finish a completed reply',async t=>{
  const h=fixture(t);
  await h.start(1);
  h.output='请把欢迎语补完，字数控制在约一百二十字。';
  h.chunk(opening);
  const run=h.ask();
  await new Promise(resolve=>setImmediate(resolve));
  h.end(opening+'期待大家参加。');
  assert.equal(await run,null);
  assert.deepEqual(h.events,[]);
  assert.equal(h.requests.length,1);
});

test('5.1 before insertion recheck the model, current workspace and exact receipt',async t=>{
  const h=fixture(t);
  await h.start(1);h.end();await h.ask();
  const receipt=h.events.at(-1).receipt;
  const check=()=>h.p.check('alpha',1,receipt,()=>true);
  assert.equal(await check(),true);
  h.cwd='b';assert.equal(await check(),false);
  h.cwd='project-a';h.model.model='other';assert.equal(await check(),false);
  h.model.model='eco';h.p.clear('alpha');assert.equal(await check(),false);
});

test('5.1 suppresses reworded dismissals before preview without sending the rejected text',async t=>{
  const h=fixture(t);
  h.output='再写一段邀请函正文，结尾留报名方式待补。';
  await h.start(1);h.end();await h.ask();
  assert.ok(h.feedback('dismissed'));
  h.events.length=0;
  await h.start(2,'现在改成25人，其他条件不变。');h.end('调整后每人36元。');
  h.output='现在请写一段邀请函正文，说明人均36元。';
  assert.equal(await h.ask(),null);
  assert.deepEqual(h.events,[]);
  assert.match(h.payload().preference,/invitation/);
  assert.doesNotMatch(JSON.stringify(h.payload()),/结尾留报名方式待补/);
  await h.start(3,'把邀请函改短一些');h.end('欢迎来南湖书屋。');
  assert.equal(await h.ask(),h.output);
});

function parentRequest(h, extra={}) {
  return {sessionId:h.agent.id, ...h.model, system:'You help with reading clubs.',
    tools:[{name:'read',description:'Read a file',parameters:{type:'object',properties:{}}, run:'not part of schema'}],
    messages:[
      {role:'system',content:[{type:'text',text:' Keep responses concise. '},{type:'text',text:' '},{type:'text',text:'Chinese.'}]},
      {role:'assistant',content:[{type:'reasoning',text:'hidden'}]},
      {role:'tool',content:[{type:'text',text:'raw result'}]},
      {role:'user',source:{kind:'user'},content:[{type:'text',text:'我们来讨论青禾读书会。'}]},
      {role:'user',source:{kind:'agent-instructions'},content:[{type:'text',text:'workspace-private'}]},
      {role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'runtime-private'}]},
      {role:'user',source:{kind:'skill-catalog'},content:[{type:'text',text:'catalog-private'}]},
    ],...extra};
}

test('5.1 host prefix keeps only detached instructions, public exchanges and inert declarations',async t=>{
  const h=fixture(t);
  h.host=true;
  await h.start(1);
  const opts=parentRequest(h);
  h.p.capture(opts);
  opts.tools[0].parameters.properties.changed=true;
  h.end();
  assert.equal(await h.ask(),suggestion);
  const request=h.requests[0];
  assert.equal(request.purpose,'speculative-prompt');
  assert.equal(request.system,'You help with reading clubs.\n\nKeep responses concise.\n\nChinese.');
  assert.match(JSON.stringify(request),/Keep responses concise/);
  assert.deepEqual(request.tools,[{name:'read',description:'Read a file',parameters:{type:'object',properties:{}}}]);
  assert.doesNotMatch(JSON.stringify(request),/hidden|raw result|PRIVATE|not part of schema|workspace-private|runtime-private|catalog-private/);
  assert.deepEqual(request.messages.slice(-3).map(m=>m.role),['user','assistant','user']);
  assert.equal(h.events.length,1);
  assert.equal(h.p.stats().hostCacheReadTokens,21);
  assert.equal(h.p.stats().hostRequests,1);
});

test('5.1 no tool-capable preview or execution when a prediction attempts a tool call',async t=>{
  const h=fixture(t);
  h.host=h.tool=true;
  await h.start(1);
  h.p.capture(parentRequest(h));
  h.end();
  assert.equal(await h.ask(),null);
  assert.equal(h.requests.length,1);
  assert.deepEqual(h.events,[]);
});

test('5.1 prefix reuse is independently opt-in and fails closed to one compact sample',async t=>{
  for(const override of [null, {purpose:'title'}, {sessionId:'other'}, {model:'other'}, {provider:'other'},
    {system:'API_KEY=do-not-copy'}, {system:'a'.repeat(24001)}, {messages:[]},
    {messages:[{role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'我们来讨论青禾读书会。'}]}]},
    {tools:[{name:'read',description:'Read',parameters:{type:'object', callback(){}}}]},
    {tools:[{name:'read',description:'token: private',parameters:{type:'object'}}]}]) {
    const h=fixture(t);
    h.host=!!override;
    await h.start(1);
    h.p.capture(parentRequest(h,override));
    h.end();
    assert.equal(await h.ask(),suggestion);
    assert.equal(h.requests.length,1);
    assert.equal(h.payload().exchanges.length,1);
    assert.deepEqual(h.requests[0].tools,[]);
    assert.equal(h.p.stats().hostFallbacks,override?1:0);
    assert.equal(h.p.stats().hostCacheReadTokens,null);
  }
});

test('5.1 suppresses invented scheduling and superseded headcounts even in previews',async t=>{
  for (const output of ['现在请写邀请函，活动时间定在周六下午两点。','把邀请函的时间设成14:30。','请按18人准备活动。','请注明12月31日举行。','Schedule for Tuesday.']) {
    const h=fixture(t);
    await h.start(1,'请安排18人的活动。');
    h.end('我们计划在桂花书院举行。');
    await h.start(2,'人数从18人改为26人，地点不变。');
    h.end('26位书友可以分成四个小组。');
    h.output=output;
    assert.equal(await h.ask(),null,output);
    assert.deepEqual(h.events,[]);
  }
});

test('5.1 preserves a supported time and updated attendance in a specific draft',async t=>{
  const h=fixture(t);
  await h.start(1,'活动安排在周六下午两点。');
  h.end('旧书交换会地点为桂花书院。');
  await h.start(2,'人数改为26人。');
  h.end('26位书友可以分成四个小组。');
  h.output='请为星期六下午两点的26人活动写一封邀请函。';
  assert.equal(await h.ask(),h.output);
});

test('6.0 pressure and remaining budget are checked before opening a paid stream',async t=>{
  for(const policy of [{slots:0},{remainingTokens:128},{pressure:'critical'},{paused:true}]) {
    const h=fixture(t);
    h.policy=policy;
    await h.start(1);h.end();
    assert.equal(await h.ask(),null);
    assert.equal(h.requests.length,0);
    assert.equal(h.p.stats().throttled,1);
  }
});

test('6.0 pressure retains the latest prior exchange and switches to compact sampling',async t=>{
  const h=fixture(t);h.host=true;
  await h.start(1,'first');h.end();
  await h.start(2,'last');h.end();
  await h.start(3);h.p.capture(parentRequest(h));h.end();
  h.policy={pressure:'prepare'};
  assert.equal(await h.ask(),suggestion);
  assert.equal(h.p.stats().compacted,1);
  assert.equal(h.p.stats().hostFallbacks,1);
  assert.deepEqual(h.payload().exchanges.map(p=>p.request),['last','我们来讨论青禾读书会。']);
});
