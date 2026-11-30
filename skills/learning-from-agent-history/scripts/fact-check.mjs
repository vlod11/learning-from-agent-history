// Heuristic fact/overlap leads: never execute commands found in instruction files.
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function sections(text){
  const out=[];let section={heading:'(preamble)',body:''};out.push(section);
  for(const line of text.split(/\r?\n/)){const m=line.match(/^#{1,3}\s+(.+)/);if(m){section={heading:m[1],body:''};out.push(section);}else section.body+=line+'\n';}
  return out;
}
function words(s){return new Set((s.toLowerCase().match(/[a-z0-9_]{4,}/g)||[]).filter(x=>!['that','this','with','from','your','must','before','after','when','then','file','path'].includes(x)));}
function similarity(a,b){const x=words(a),y=words(b),common=[...x].filter(w=>y.has(w));return {overlap:common.length,score:common.length/Math.max(1,Math.min(x.size,y.size))};}
function* markdown(dir,depth=0){
 if(!existsSync(dir)||depth>5)return;
 for(const entry of readdirSync(dir,{withFileTypes:true})){
  if(['.git','node_modules','__pycache__'].includes(entry.name))continue;
  const path=join(dir,entry.name);if(entry.isSymbolicLink())continue;
  if(entry.isDirectory())yield* markdown(path,depth+1);else if(entry.isFile() && entry.name.endsWith('.md'))yield path;
 }
}
export function checkFacts({files,nodeVersion,nvmVersion}){
 const docs=[];const versions=[];const errors=[];
 for(const path of [...new Set(files)])try{
  if(!existsSync(path)||!lstatSync(path).isFile())continue;
  const content=readFileSync(path,'utf8');const sec=sections(content);docs.push({path,sections:sec});
  for(let i=0,lines=content.split(/\r?\n/);i<lines.length;i++){
   const line=lines[i];if(!/\bnode(?:\.js)?\b/i.test(line))continue;
   for(const m of line.matchAll(/\bv(\d+)(?:\.\d+){0,2}\b/gi)){
    const current=Number(String(nodeVersion||'').match(/\d+/)?.[0]);const claimed=Number(m[1]);
    if(current && claimed!==current)versions.push({file:path,line:i+1,tool:'node',claimed_major:claimed,current_major:current,assessment:'potential drift; inspect surrounding text for historical or minimum-version context'});
   }
  }
 }catch{errors.push({file:path,reason:'unreadable'});}
 const overlaps=[];
 for(let i=0;i<docs.length;i++)for(let j=i+1;j<docs.length;j++){
  if(!['AGENTS.md','CLAUDE.md'].includes(basename(docs[i].path))||!['AGENTS.md','CLAUDE.md'].includes(basename(docs[j].path))||basename(docs[i].path)===basename(docs[j].path))continue;
  for(const a of docs[i].sections)for(const b of docs[j].sections){
   const match=similarity(a.heading+' '+a.body,b.heading+' '+b.body);
   const aDb=new Set(a.body.match(/\b[a-z0-9_-]+\.(?:db|sqlite3?|sqlite)\b/gi)||[]),bDb=new Set(b.body.match(/\b[a-z0-9_-]+\.(?:db|sqlite3?|sqlite)\b/gi)||[]);
   const sharedDb=[...aDb].filter(x=>[...bDb].some(y=>x.toLowerCase()===y.toLowerCase()));
   if((match.overlap>=5&&match.score>=0.35)||sharedDb.length)overlaps.push({files:[docs[i].path,docs[j].path],sections:[a.heading,b.heading],shared_databases:sharedDb,assessment:'possible overlap or conflict; compare full context manually'});
  }
 }
 return {machine:{node:nodeVersion||null,nvm:nvmVersion||null},versions,overlaps,errors,limitations:['Heuristic candidates only; versions can be examples, minimums, or historical. Text similarity and shared database names do not prove conflict.']};
}
const isMain=()=>{try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));}catch{return false;}};
if(process.argv[1] && isMain()){
 const args=process.argv.slice(2),v=(k,d)=>{const i=args.indexOf(k);return i<0?d:args[i+1]},home=homedir(),project=resolve(v('--project',process.cwd()));
 const codex=process.env.CODEX_HOME||join(home,'.codex'),claude=process.env.CLAUDE_CONFIG_DIR||join(home,'.claude');
 const files=[join(codex,'AGENTS.md'),join(claude,'CLAUDE.md'),join(home,'.gemini','GEMINI.md'),join(project,'AGENTS.md'),join(project,'CLAUDE.md'),...[...markdown(join(codex,'skills'))],...[...markdown(join(claude,'skills'))],...[...markdown(join(home,'.gemini','config','skills'))],...[...markdown(join(home,'.gemini','antigravity','skills'))],...[...markdown(join(project,'.agents','skills'))]];
 const node=spawnSync(process.execPath,['--version'],{encoding:'utf8',timeout:3000,windowsHide:true});
 const nvm=spawnSync('nvm',['version'],{encoding:'utf8',timeout:3000,windowsHide:true});
 console.log(JSON.stringify(checkFacts({files,nodeVersion:node.status===0?node.stdout.trim():null,nvmVersion:nvm.status===0?nvm.stdout.trim():null}),null,2));
}
