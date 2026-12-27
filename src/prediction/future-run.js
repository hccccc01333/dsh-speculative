import path from 'node:path';
import { localCode, testReferences } from '../planning/test-references.js';
import { validName } from './harness-plan.js';

// An alternative is a local, detached work product. Only a new, matching
// inbox claim can consume it. Plans never contain executable tool arguments.
const routes = {
  tests: [/回归|测试|用例|\btests?\b/i, '补充回归测试并核对影响范围。', 'Add regression tests and check the affected scope.', ['reproduce','boundary','regression'], ['test','regression','测试','回归']],
  fix: [/修复|修正|排查|诊断|\b(?:fix|debug)\b/i, '定位问题根因，给出最小修复并验证。', 'Find the root cause, make a minimal fix and verify it.', ['reproduce','isolate','verify-fix'], ['debug','fix','调试','排查']],
  performance: [/性能|耗时|瓶颈|profil|performance|latency/i, '定位性能瓶颈，比较优化前后的耗时。', 'Locate bottlenecks and compare timings before and after optimization.', ['baseline','hot-path','compare'], ['performance','profile','性能']],
  structure: [/架构|重构|refactor|architecture/i, '梳理模块依赖，提出分步重构方案。', 'Map dependencies and propose an incremental refactor.', ['imports','interfaces','migration'], ['refactor','architecture','重构']],
  review: [/审查|检查|审计|\breview\b/i, '审查这次变更，列出潜在风险和遗漏。', 'Review the changes for risks and omissions.', ['interfaces','failure-path','boundary'], ['review','audit','审查']],
  gate: [/发布|上线|验收|release|acceptance/i, '核对发布前缺少的验证，只列检查清单。', 'List missing release checks without publishing.', ['changes','regression','acceptance','ci'], ['release','发布','验收']],
  team: [/团队|分工|并行|team|parallel/i, '按依赖拆分团队任务，先给出分工草案。', 'Draft a team plan with dependencies before assigning tasks.', ['partition','dependencies','review-outputs'], ['team','团队']],
  workflow: [/流程|工作流|workflow/i, '把已验证的步骤整理成可复用的工作流草案。', 'Draft a reusable workflow from the verified steps.', ['inputs','steps','validation'], ['workflow','流程']],
};
const direction = text => Object.keys(routes).find(key=>routes[key][0].test(text));
const shell = new Set(['bash','pwsh','terminal']);
const testCommand = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|(?:python(?:3)? -m )?pytest|cargo test|go test \.\/\.\.\.)$/;
const work = /项目|模块|代码|仓库|接口|bug|project|source code|repository|codebase/i;
const problem = /(?:发现|存在|有)\s*([一二三四五六七八九十\d]{1,2})\s*(?:个|处|项)?(?:问题|故障|缺陷)|\b(\d{1,2}) (?:bugs|issues|problems)\b/i;
const taskMap = { implementation:'tests',tests:'tests',review:'review',release:'gate',team:'team',workflow:'workflow','propose-fix':'fix' };
const changed = new Set(['edit','write','apply_patch','str_replace_editor']);
const safeText = text => typeof text==='string' && !/https?:|password|bearer |token\s*[:=]|密钥|密码|口令|-----BEGIN|api[_-]?key/i.test(text);
const empty = () => ({ files:0, exports:0, imports:0, async:0, branches:0, linked:0 });
const actions = {
  failure:'inspect-failure', missing:'verify-change', stale:'repeat-tests', incomplete:'review-evidence',
};

// Count features, never retain a source line, path, shell output or skill body.
function summarize(root, name, value) {
  const file = root && localCode(root,value?.path);
  if (!file || !Array.isArray(value.lines) || value.offset!==1) return;
  const facts = empty();
  facts.files=1;
  facts.linked=testReferences(root,name,value).length;
  for (const row of value.lines.slice(0,128)) {
    const s = row?.text;
    if(typeof s!=='string' || s.length>2048) continue;
    if(/^\s*(?:export\b|(?:async )?def )/.test(s))facts.exports++;
    if(/^\s*(?:import |from \S+ import |(?:const|let) .*?=\s*require\()/.test(s))facts.imports++;
    if(/\b(?:async|await)\b/.test(s))facts.async++;
    if(/^\s*(?:if|case|catch|except|elif)\b/.test(s))facts.branches++;
  }
  return {file,facts};
}

function auditCommand(exec, result, root) {
  const command = exec.arguments?.command?.trim?.();
  if (!testCommand.test(command) || !root || exec.arguments?.workdir && path.resolve(root,exec.arguments.workdir)!==root) return;
  const v = result?.value;
  if (result?.isError || v?.aborted || v?.timedOut || v?.signal || Number.isInteger(v?.exitCode) && v.exitCode!==0) return 'failure';
  if (result?.isError!==false || v?.exitCode!==0 || !path.isAbsolute(v.cwd??'') || path.resolve(v.cwd)!==root ||
      v.stdout?.truncated || v.stderr?.truncated || exec.arguments?.background) return 'incomplete';
  // A zero exit code alone is not a test report. Require explicit counts.
  const log = [v.stdout?.text,v.stderr?.text].filter(t=>typeof t==='string').join('\n').slice(-4096).replace(/\x1b\[[\d;]*m/g,'');
  if (/\b(?:fail(?:ed)?\s+[1-9]\d*|[1-9]\d* (?:failed|errors?))\b/i.test(log)) return 'failure';
  const counts = ['tests','pass','fail','skipped','cancelled','todo'].map(key=>{
    const hits = [...log.matchAll(new RegExp('^(?:ℹ\\s*|#\\s*)?'+key+'\\s+(\\d+)\\s*$','gm'))];
    return hits.length===1 ? Number(hits[0][1]) : undefined;
  });
  const [total,pass,...other]=counts;
  return total>0 && total===pass && other.every(n=>n===0) ? 'observed' : 'incomplete';
}

function selectSkill(key, catalog) {
  // A general-purpose description may mention unrelated activities (e.g.
  // "profile" in an installer). Only a named capability belongs on a branch.
  return catalog.find(s=>validName(s?.name) &&
    s.name.toLowerCase().split(/[_.:-]+/).some(word=>routes[key][4].includes(word)))?.name;
}

function prepare(key, facts, plan, catalog, names, issues, zh) {
  const [,cn,en,steps] = routes[key];
  const checks = [...steps];
  if (facts.async && ['fix','tests','performance'].includes(key)) checks.push('cancellation');
  if (facts.branches && ['fix','tests'].includes(key)) checks.push('failure-path');
  if (plan.workspace?.dependents && ['tests','gate','structure'].includes(key)) checks.push('dependents');
  const skill = names.has('skill') ? selectSkill(key,catalog) : undefined;
  const tools = (key==='team' ? ['team_task_create','subagent'] : key==='workflow' ? ['workflow'] :
    key==='performance' ? ['grep','read'] : ['glob','read','grep']).filter(t=>names.has(t));
  const prefix = issues && key==='fix' ? (zh?'针对这 '+issues+' 个问题，':'For these '+issues+' issues, ') : '';
  const draft = prefix+(zh?cn:en);
  // Derive a test design from source structure, not a claimed test outcome.
  // Keep only test intentions and acceptance criteria in the transferable plan.
  const cases=[];
  if(['tests','fix'].includes(key)){
    if(issues)cases.push(['reproduce','verify-fix',issues]);
    if(facts.exports)cases.push(['interfaces','contract',facts.exports]);
    if(facts.branches)cases.push(['failure-path','no-partial',facts.branches]);
    if(facts.async)cases.push(['cancellation','no-late-write',facts.async]);
    if(facts.linked)cases.push(['regression','linked-tests',facts.linked]);
  }
  const result={key,draft,checks,tools,skill};
  if(cases.length)result.cases=cases;
  if(key==='workflow' && plan.routine)result.steps=plan.routine.tools.filter(t=>names.has(t));
  if(key==='team' && plan.team){
    const {parallel,after}=plan.team;
    result.waves=[parallel,after].filter(group=>group.length).map(group=>group.slice());
  }
  if(key==='gate')result.gates=['changes','regression','acceptance','ci'];
  return result;
}

export function createFutureRun(text, state, now=Date.now) {
  if (!state.visualAllowed || state.features.blocked || !safeText(text)) return;
  const zh = /[\u3400-\u9fff]/.test(text);
  const project = work.test(text) || state.features.topics.some(t=>taskMap[t]);
  const initial = direction(text);
  const files = new Map();
  let issues=0, revision=0, failed=false, claim=false, test, dirty=false, reads=0, switched=false;
  let packet, taken, previous, ended, expires, source, failedTask, summary, head, ci, receipt;
  const stale = ()=> expires && expires<=now();
  const running = ()=> !ended && !stale();
  const allowed = key => ![state.avoid,state.exclude].some(task=>task && (taskMap[task]??task)===key);
  function observe(exec,result,root) {
    if(!running() || !root) return;
    const name=exec.name, ok=result?.isError===false;
    // Observe only user-initiated, unfiltered Git/GitHub output. Never poll
    // the network or associate a CI conclusion with an unobserved checkout.
    const cmd=exec.arguments?.command?.trim?.();
    const v=result?.value;
    const stdout=v?.stdout?.text;
    const direct=shell.has(name) && ok && v?.exitCode===0 && !v?.aborted && !v?.timedOut && !v?.signal &&
      !v?.stdout?.truncated && typeof stdout==='string' && stdout.length<=48000 && v.cwd===root;
    const inspectHead=direct && cmd==='git rev-parse HEAD';
    const inspectRun=direct && /^gh run view \d+ --json (?:headSha,status,conclusion|status,conclusion,headSha)$/.test(cmd);
    if(inspectHead){
      const sha=stdout.trim();
      head=/^[a-f0-9]{40}$/.test(sha)?sha:undefined;
      ci=undefined;
    } else if(inspectRun){
      ci=undefined;
      try{
        const record=JSON.parse(stdout);
        if(head && record?.headSha===head)ci=record.status==='completed' ?
          (record.conclusion==='success'?'success':record.conclusion==='failure'?'failure':'incomplete'):
          ['in_progress','queued'].includes(record.status)?'pending':undefined;
      }catch{/* Missing evidence stays unknown. */}
    } else if(changed.has(name) || shell.has(name)) {
      head=ci=undefined;
      const status=shell.has(name) && auditCommand(exec,result,root);
      if(ok && shell.has(name) && result?.value?.exitCode===0 &&
          /^git (?:switch|checkout) (?:-c |-b )?[\w./-]+$/.test(exec.arguments?.command?.trim?.())) {
        switched=true;dirty=false;issues=0;reads=0;previous=undefined;
      }
      if(!status) {
        if(test) test='stale';
        files.clear();
        if(changed.has(name) && ok) dirty=true;
      } else test=status;
      if(taken){
        // A checklist remains useful after an edit. Derived source evidence
        // is withdrawn before any further consumer can use it.
        delete taken.cases;
        if(switched)taken=undefined;
      }
    }
    if(taken) {
      receipt??={matched:[],failed:0};
      if(taken.tools.includes(name) || taken.steps?.includes(name) || (name==='skill' && exec.arguments?.name===taken.skill)){
        if(!ok)receipt.failed++;
        else if(!receipt.matched.includes(name))receipt.matched.push(name);
      }
    }
    if(!ok) {failed=true;failedTask=name;}
    else if(failedTask===name) {failed=false;failedTask=undefined;}
    if(ok && name==='read') {
      const sample=summarize(root,name,result.value);
      if(sample && (files.has(sample.file) || files.size<12)) files.set(sample.file,sample.facts);
      reads++;
    }
    revision++;
    packet=undefined;
  }
  function answer(message) {
    if(!running() || message?.source?.kind!=='model' || !Array.isArray(message.content))return;
    issues=0;claim=false;
    if(message.content.some(b=>!['text','reasoning'].includes(b?.type)))return;
    const prose=message.content.filter(b=>b.type==='text').slice(0,8).map(b=>b.text?.slice(0,2400)).join(' ');
    if(!safeText(prose))return;
    const count=problem.exec(prose);
    if(count && project) {
      const value=count[1]||count[2];
      const n=Number(value)||'零一二三四五六七八九十'.indexOf(value);
      if(n>0 && n<=32) issues=n;
    }
    claim=/(?:已(?:经)?全部完成|全部(?:开发)?完成|所有测试(?:均已|全部)?通过|测试全部通过|all tests pass(?:ed)?|everything is complete)/i.test(prose)
      && !/尚未|并未|没有|未能|并非|not all/i.test(prose);
    revision++;
    packet=undefined;
  }
  function build(plan,available,catalog,limit) {
    if(!plan || stale())return;
    const names = new Set(available.map(t=>t?.name).filter(validName));
    for(const pref of plan.preferences??[]) if(pref.choice==='avoid')names.delete(pref.tool);
    const facts = summary ?? empty();
    for(const item of files.values()) for(const key of Object.keys(facts))facts[key]+=item[key];
    const issue = test==='failure'||failed ? 'failure' : test==='stale' ? 'stale' :
      test==='incomplete' ? 'incomplete' : (dirty || claim && project) && test!=='observed' ? 'missing' : undefined;
    const keys=[];
    const add = key=>{ if(key && routes[key] && allowed(key) && !keys.includes(key))keys.push(key); };
    if(issue) add(issue==='failure'?'fix':'tests');
    if(ci==='failure')add('fix');
    if(ci)add('gate');
    if(issues) add('fix');
    if(dirty && test!=='observed')add('tests');
    const habit=state.preferenceUntil>now() ? state.habit : undefined;
    if(project && habit && !initial)add(habit.route);
    if(plan.team)add('team');
    if(plan.routine)add('workflow');
    if(plan.next?.reason && plan.next.reason!=='task')add(taskMap[plan.next.task]);
    if(project || facts.files || dirty) {
      if(initial==='gate'||state.features.task==='release')add('gate');
      if(state.features.task==='implementation'||facts.linked||facts.exports||facts.branches)add('tests');
      if(initial==='performance'||facts.async)add('performance');
      add('review');add('performance');add('structure');
    }
    if(switched)add('review');
    if(!keys.length && !taken && !previous){ packet=undefined; return; }
    const mode = plan.pressure?.mode;
    const cap=mode==='critical'?0:mode==='prepare'?1:Math.min(3,Math.max(0,limit??3));
    const candidates=keys.slice(0,cap).map(key=>prepare(key,facts,plan,catalog,names,issues,zh));
    for(const c of candidates)if(c.key===habit?.route)c.observations=habit.count;
    const filtered = taken && {...taken,tools:taken.tools.filter(t=>names.has(t)),
      skill:names.has('skill') && catalog.some(c=>c.name===taken.skill)?taken.skill:undefined};
    const audit={test,issue,claim,dirty,switched,ci,checks:issue?[actions[issue]]:[]};
    const context = {reads,issues, ...facts};
    if(filtered?.steps && !filtered.steps.every(t=>names.has(t))) delete filtered.steps;
    if(filtered?.waves && !filtered.tools.length)delete filtered.waves;
    const budget={cap,mode:mode||'normal',deferred:keys.length-candidates.length};
    packet={turn:state.turn,revision,context,budget,candidates,audit,receipt,taken:filtered,from:source,previous};
    return structuredClone(packet);
  }
  function finish(reason) {
    if(ended)return;
    ended=reason;
    expires=now()+300000;
    summary=empty();
    for(const item of files.values()) for(const key of Object.keys(summary)) summary[key]+=item[key];
    files.clear();
  }
  function handover(nextText,nextTurn) {
    if(stale() || !ended || nextTurn!==state.turn+1 || !packet || !safeText(nextText))return;
    if(ended!=='completed')return /^(?:继续|恢复上次任务|继续上次任务|resume|continue)[。.!！]?$/i.test(nextText.trim()) ?
      {from:state.turn,previous:{interrupted:true,checks:packet.audit.checks}}:undefined;
    const candidate=packet.candidates.find(c=>c.draft===nextText.trim());
    if(!candidate)return;
    return {from:state.turn,candidate:structuredClone(candidate),previous:{checks:packet.audit.checks,issues:packet.context.issues}};
  }
  function inherit(receipt) {
    if(!receipt)return;
    source=receipt.from;
    taken=receipt.candidate;
    previous=receipt.previous;
  }
  function checkpoint() {
    return {dirty,switched,test,failed,choice:taken?.key};
  }
  return {observe,answer,build,finish,handover,inherit,checkpoint};
}
