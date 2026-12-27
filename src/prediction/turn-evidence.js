// One bounded book per live turn. Source strings, paths, prompts and IDs never
// leave the observer. Numbers refer only to events in this book.
import path from 'node:path';
import { sha256Text } from '../hash.js';
const code=/\.(?:[cm]?[jt]sx?|py|go|java|rs|txt|md|json)$/i;
function relative(root,file){
  if(!root || typeof file!=='string' || file.length>512 || file.includes('\0'))return;
  const name=path.relative(root,path.resolve(root,file)).split(path.sep).join('/');
  return /^[\w./-]{1,180}$/.test(name)&&code.test(name)&&!/(?:^|\/)\.|secret|private|credential|password|token|node_modules/i.test(name)?name:null;
}
const max=32;
export class TurnEvidence{
  #events=[];
  #serial=0;
  #files=new Map();
  #outputs=new Map();
  #candidates=new Set();
  #failure;
  #add(kind,details={}){
    const event={n:++this.#serial,kind,...details};
    this.#events.push(event);
    if(this.#events.length>max)this.#events.shift();
    return event.n;
  }
  #key(file){
    const digest=sha256Text(file);
    if(!this.#files.has(digest)){
      if(this.#files.size===max)return;
      this.#files.set(digest,{id:this.#files.size+1});
    }
    return this.#files.get(digest);
  }
  tool(root,step,name,result,args,changed){
    if(!Number.isSafeInteger(step)||step<1||!root)return;
    if(result?.isError===true){
      this.#failure=this.#add('failed',{step});
      return;
    }
    if(result?.isError!==false)return;
    const value=result.value;
    if(this.#failure){
      this.#add('subsequent',{step,from:this.#failure});
      this.#failure=undefined;
    }
    if(Array.isArray(changed)){
      for(const raw of changed.slice(0,8)){
        const file=relative(root,raw), item=file&&this.#key(file);
        if(!item)continue;
        const from=item.read;
        item.invalid=this.#add(from?'invalidate':'change',{step,file:item.id,from});
        item.read=undefined;
        this.#candidates.delete(item.id);
      }
      return;
    }
    if(name==='glob' && !value?.truncated && !value?.incomplete && Array.isArray(value?.paths)){
      const ids=value.paths.slice(0,16).map(s=>relative(root,s)).filter(Boolean).map(s=>this.#key(s)?.id).filter(Boolean);
      const next=new Set(ids);
      const retained=[...next].filter(k=>this.#candidates.has(k)).length;
      this.#candidates=next;
      this.#add('search',{step,ids:[...next],retained});
    }
    if(name!=='read')return;
    const file=relative(root,value?.path??args?.file_path);
    const item=file&&this.#key(file);
    if(!item)return;
    const lines=Array.isArray(value?.lines)?value.lines.slice(0,128):[];
    const refs=new Set();
    let chars=0;
    for(const line of lines){
      const text=line?.text;
      if(typeof text!=='string')continue;
      chars+=text.length;
      if(!code.test(file)||text.length>480||refs.size>=6)continue;
      for(const match of text.matchAll(/(?:\bfrom\s*|\brequire\(\s*|\bimport\s*)['"](\.{1,2}\/[-./\w]+)['"]/g)){
        const target=relative(root,path.resolve(root,path.dirname(file),match[1]));
        const ref=target&&this.#key(target);
        if(ref && ref.id!==item.id)refs.add(ref.id);
        if(refs.size===6)break;
      }
    }
    const from=item.invalid||item.read;
    item.read=this.#add(item.invalid?'refresh':item.read?'reread':'read',
      {step,file:item.id,from,matched:this.#candidates.has(item.id),lines:lines.length,chars,refs:[...refs],
       test:/(^|\/)(tests?|__tests__)\/|[._-](spec|test)\./i.test(file)});
    item.invalid=undefined;
  }
  // Only an exact unique copy of a completed output in a later child
  // request is an observed transfer. No ordering heuristics.
  delegated(prompt){
    if(typeof prompt!=='string'||prompt.length>4096)return [];
    const hashes=new Set(prompt.split('\n').slice(0,48).map(t=>t.trim()).filter(t=>t.length>=10).map(sha256Text));
    const ids=[];
    for(const [id,hash] of this.#outputs)
      if(hashes.has(hash)&&[...this.#outputs.values()].filter(h=>h===hash).length===1)ids.push(id);
    return ids;
  }
  branch(id,sources){
    this.#add('branch',{branch:id,refs:[...new Set((sources||[]).filter(n=>this.#outputs.has(n)&&n<id))]});
  }
  end(id,status,hash){
    if(hash && status==='done')this.#outputs.set(id,hash);
    this.#add(status==='done'?'finished':status==='failed'?'failedBranch':'stopped',{branch:id});
  }
  quote(branch,line){this.#add('quoted',{branch,line});}
  context(step,actual,full,hits){
    const fields=Object.keys(actual);
    const omitted=Object.keys(full).filter(k=>!fields.includes(k));
    const chars=JSON.stringify(actual).length;
    const before=JSON.stringify(full).length;
    this.#add('compose',{step,chars,before,fields,omitted,hits,
      counts:fields.map(k=>JSON.stringify(actual[k]).length)});
  }
  action(kind){
    if(['cancel','hit','shared','discard','expired','range','fallback'].includes(kind))this.#add(kind);
  }
  snapshot(){
    return structuredClone(this.#events);
  }
}
