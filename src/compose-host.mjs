// Build a private copy. The desktop installation and the ordinary profile are never modified.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, cpSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, join, dirname, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const hashes = {
  chat:'53c73560432b4f0ba854239e4ce0056199e5d73d7484e1cc9a6d5c4358951273',
  schedule:'6dbf8def0b985f33d585e10411bbc32024e8319b9669dd137acf7bfb075a38b7',
  'plugin-market':'5f561b19342e7688cf412120b523aac45c0cffe623df0c3ca8a575d3f7d03a3e',
  skill:'5ec857f0536e36c07ce16c212e0ce41ce3afce0a13f8ba113893d1681ebb1965',
  'plugin-manager':'b4a3d1f97ec1fc0b7a13ed8ab77d896388617bd885acf3ce89d08c754713bc8e',
  conversation:'b9f0b3b49df7eb75bb6a9a8bf0a210b64e6e1c6081876a7c6ef203c75dd19711',
};
const api = 'globalThis[Symbol.for("dsh.predict.v5")]';
const rank = (kind, rows, id='null') =>
  '(' + api + '?.rank("' + kind + '",' + rows + ',' + id + ')??' + rows + ')';
const mount = (kind, args) => api + '?.mount("' + kind + '",{' + args + '}),';

// Each insertion targets a host-owned React render or catalog query, never a DOM selector.
export function instrument(name, source) {
  if (!Object.hasOwn(hashes, name)) throw Error('Unsupported DSH module');
  const at = (anchor, replacement) => {
    if (source.split(anchor).length !== 2) throw Error('Unexpected anchor in ' + name);
    source = source.replace(anchor, () => replacement);
  };
  const append = (a, b) => at(a, a+b);
  if (name === 'chat') {
    append('function AssistantMarkdown({blocks,','sessionId,predictionTurn,');
    append('(AssistantMarkdown,{blocks:data.blocks,','sessionId,predictionTurn:turn?.turn,');
    append('AssistantMarkdown_module_css_default.body,children:[rendered,',
      'groupPart!=="reasoning"&&streaming&&' + mount('answer','sessionId,turn:predictionTurn'));
  } else if (name === 'skill') {
    const search='new TextSearchIndex(skills,skill=>({fuzzy:[skill.name]})).search(query)';
    at('return '+search+'.map(skill=>({name:skill.name,description:', 'const candidates='+search+';return '+rank('skills','candidates','session.sessionId')+
      '.map(skill=>({name:skill.name,description:('+api+'?.hint?.(session.sessionId,skill.name)??"")+(');
    at(':`${t(`menu.userOnly`)} · ${skill.description}`}))', ':`${t(`menu.userOnly`)} · ${skill.description}`)}))');
  } else if (name === 'conversation') {
    append('function HeroShell({t,','sessionId,');
    append('(HeroShell,{t,','sessionId,');
    append('HeroShell_module_css_default.stack,children:[',mount('home','sessionId'));
  } else if (name === 'schedule') {
    append('TaskManagerPage_module_css_default.pageContent,children:[',mount('schedule','start:onUseRecommendation'));
  } else if (name === 'plugin-manager') {
    at('const mine=listed.filter(', 'const mine='+rank('plugins','listed')+'.filter(');
    at('const ordered=orderOptionalBundles(official);',
      'const nativeOrder=orderOptionalBundles(official);const ordered='+rank('plugins','nativeOrder')+';');
    append('"data-plugin-body":true,children:[','loaded&&showsMainList&&'+mount('plugins','packages:listed'));
  } else if (name === 'plugin-market') {
    at('children:value.entries.map(entry=>','children:'+rank('plugins','value.entries')+'.map(entry=>');
  }
  return source;
}

export function compose(source, destination) {
  const root=realpathSync(source), target=resolve(destination);
  const outside=relative(root,realpathSync(dirname(target)));
  if(!isAbsolute(outside) && outside!=='..' && !outside.startsWith('..'+sep))throw Error('Choose a destination outside the DSH runtime');
  const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  if (meta.name!=='@deepseek-ai/dsh-desktop-runtime'||meta.version!=='0.3.0-rc.5')
    throw Error('Requires the DSH 0.3.0-rc.5 Desktop runtime');
  const changes = new Map();
  for (const [name,digest] of Object.entries(hashes)) {
    const file=join('node_modules','@deepseek-ai','dsh-client-ui-'+name,'lib','client.js');
    const input=readFileSync(join(root,file));
    if(createHash('sha256').update(input).digest('hex')!==digest) throw Error('Unsupported host build: '+name);
    changes.set(file, instrument(name,input.toString()));
  }
  mkdirSync(target);
  for (const dir of ['node_modules','package.json','desktop-runtime.json']) {
    cpSync(join(root,dir),join(target,dir),{recursive:true,force:false,errorOnExist:true,
      filter:path=>{if(lstatSync(path).isSymbolicLink())throw Error('Expected self-contained runtime');return true;}});
  }
  for(const [file,body] of changes) writeFileSync(join(target,file),body);
  writeFileSync(join(target,'prediction-host.json'),JSON.stringify({version:6,bridge:5,source:meta.version,hashes},null,2),{flag:'wx'});
  return join(target,'node_modules/@deepseek-ai/dsh/lib/bin.js');
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  if(process.argv.length!==4) throw Error('Usage: node src/compose-host.mjs DSH_RUNTIME NEW_DIRECTORY');
  console.log(compose(...process.argv.slice(2)));
}
