import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import { instrument } from '../src/compose-host.mjs';
import { TurnEvidence } from '../src/prediction/turn-evidence.js';

const cwd=path.resolve('demo');
const ok=value=>({value,isError:false});
const read=(path,text='')=>ok({path,lines:[{number:1,text}]});

test('native composition refuses unknown, missing and ambiguous host code',()=>{
  for(const name of ['chat','plugin-manager','plugin-market','skill','conversation','schedule','unknown'])
    assert.throws(()=>instrument(name,'export default {}'));
  assert.throws(()=>instrument('plugin-market','children:value.entries.map(entry=>'.repeat(2)));
});

test('market renders the native list when prediction is unavailable, and does not mutate it',()=>{
  const source=instrument('plugin-market','({children:value.entries.map(entry=>entry.name)})');
  const value={entries:Object.freeze([{name:'one'},{name:'two'}])};
  const env=vm.createContext({value});
  assert.equal(vm.runInContext(source,env).children.join(),'one,two');
  env[Symbol.for('dsh.predict.v5')]={rank:(kind,items)=>kind==='plugins'?items.slice().reverse():items};
  assert.equal(vm.runInContext(source,env).children.join(),'two,one');
  assert.equal(value.entries[0].name,'one');
});

test('the native schedule bridge passes a callback but never starts work on mount',()=>{
  const source=instrument('schedule','({className:TaskManagerPage_module_css_default.pageContent,children:[123]})');
  let started=false;
  const env={TaskManagerPage_module_css_default:{pageContent:1},onUseRecommendation(){started=true;}};
  env[Symbol.for('dsh.predict.v5')]={mount:(name,props)=>({name,props})};
  const row=vm.runInNewContext(source,env);
  assert.equal(row.children[0].name,'schedule');
  assert.equal(row.children[1],123);
  assert.equal(started,false);
  row.children[0].props.start('plan');
  assert.ok(started);
});

test('the evidence trail matches imports and tests without sending paths or bodies to the browser',()=>{
  const book=new TurnEvidence();
  book.tool(cwd,1,'glob',ok({paths:['src/cart.js','test/cart.test.js','../external.py','.env','private.js']}));
  book.tool(cwd,2,'glob',ok({paths:['src/cart.js']}));
  book.tool(cwd,3,'read',read('src/cart.js','const sensitiveValue=1;'));
  book.tool(cwd,4,'read',read('test/cart.test.js',"import {cart} from '../src/cart.js';"));
  const rows=book.snapshot();
  assert.deepEqual(rows[0].ids,[1,2]);
  assert.equal(rows[1].retained,1);
  assert.ok(rows[2].matched && rows[3].test);
  assert.deepEqual(rows[3].refs,[1]);
  assert.doesNotMatch(JSON.stringify(rows),/cart|private|sensitive|external|\.env/);
});

test('a failed mutation never claims invalidation, and refresh points to the actual write',()=>{
  const book=new TurnEvidence();
  book.tool(cwd,1,'read',read('input.md'));
  book.tool(cwd,2,'edit',{isError:true},null,['input.md']);
  book.tool(cwd,3,'edit',ok({}),null,['input.md']);
  book.tool(cwd,4,'read',read('input.md'));
  const rows=book.snapshot();
  assert.deepEqual(rows.map(e=>e.kind),['read','failed','subsequent','invalidate','refresh']);
  assert.equal(rows.at(-1).from,4);
  assert.equal(rows[3].from,1);
});

test('only unique completed branch lines establish a later delegation edge',()=>{
  const book=new TurnEvidence();
  const quote='Verified layout constraints.';
  const hash=createHash('sha256').update(quote).digest('hex');
  book.branch(1,[]);book.end(1,'failed',hash);
  assert.deepEqual(book.delegated(quote),[]);
  book.branch(2,[]);book.end(2,'done',hash);
  assert.deepEqual(book.delegated('Check\n'+quote),[2]);
  assert.deepEqual(book.delegated(quote+' extra'),[]);
  book.branch(3,[2,2,7]);
  assert.deepEqual(book.snapshot().at(-1).refs,[2]);
  book.end(3,'done',hash);
  assert.deepEqual(book.delegated(quote),[]);
  assert.doesNotMatch(JSON.stringify(book.snapshot()),/layout|constraints/);
});

test('context geometry reflects serialized content, with separate recall and omission counts',()=>{
  const book=new TurnEvidence(),a={task:'test'},b={...a,skills:['unit-check']};
  book.context(2,a,b,3);
  const [record]=book.snapshot();
  assert.equal(record.before,JSON.stringify(b).length);
  assert.equal(record.chars,JSON.stringify(a).length);
  assert.deepEqual(record.omitted,['skills']);
  assert.equal(record.hits,3);
  assert.doesNotMatch(JSON.stringify(record),/unit-check/);
});

test('evidence is detached and bounded even on long turns',()=>{
  const book=new TurnEvidence();
  for(let i=1;i<=500;i++)book.action('hit');
  const events=book.snapshot();
  events[0].kind='mutated';
  assert.equal(events.length,32);
  assert.equal(book.snapshot()[0].kind,'hit');
  assert.equal(events.at(-1).n,500);
});
