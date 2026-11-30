// Lines up the copy of this skill that is running against other installed or downloaded copies, by declared version
// and content hash. It never overwrites anything; it only reports what it found.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from './skill-map.mjs';

const NAME='learning-from-agent-history';
const running=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2), paths=[running];
for(let i=0;i<args.length;i++) if(args[i]==='--path' && args[i+1]) paths.push(resolve(args[++i]));
if(paths.length===1){
  const home=homedir();
  paths.push(join(process.env.CODEX_HOME||join(home,'.codex'),'skills',NAME));
  paths.push(join(process.env.CLAUDE_CONFIG_DIR||join(home,'.claude'),'skills',NAME));
  paths.push(join(home,'.gemini','antigravity','skills',NAME));
  const downloads=join(home,'Downloads');
  if(existsSync(downloads)) for(const name of readdirSync(downloads)){
    if(!new RegExp(`^${NAME}(?: \\(\\d+\\))?$`,'i').test(name))continue;
    const dir=join(downloads,name);paths.push(existsSync(join(dir,'SKILL.md'))?dir:join(dir,NAME));
  }
}
const real=p=>{try{return realpathSync(p);}catch{return p;}};
const copies=[],seen=new Set();
for(const path of paths){
  if(!existsSync(join(path,'SKILL.md')))continue;
  const canonical=real(path);if(seen.has(canonical))continue;seen.add(canonical);
  const txt=readFileSync(join(path,'SKILL.md'),'utf8');
  const front=txt.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  const metadata=front?.[1].match(/^metadata:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m)?.[1]||'';
  const version=metadata.match(/^\s+version:\s*["']?(\d+\.\d+\.\d+)["']?\s*$/m)?.[1] || null;
  copies.push({path,...(canonical!==path?{canonical}:{}),running:canonical===real(running),version,...digest(path)});
}
const parsed=v=>v.split('.').map(Number),cmp=(a,b)=>{const x=parsed(a),y=parsed(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};
const ranked=copies.filter(x=>x.version&&!x.partial).sort((a,b)=>cmp(b.version,a.version));
let preferred=null,reason='No complete versioned copy';
if(ranked.length){
  const top=ranked.filter(x=>cmp(x.version,ranked[0].version)===0);
  if(new Set(top.map(x=>x.hash)).size===1){preferred=top[0].path;reason=copies.some(x=>!x.version)?'Highest declared version; unversioned copies cannot be ordered by age.':'Highest declared version';}
  else reason='Highest version has divergent contents; manual review required';
}
const self=copies.find(x=>x.running);
if(preferred && self && real(preferred)!==real(self.path)) reason+='. This is not the copy that is running: tell the person, and keep using the running copy unless they choose otherwise (copies from different sources number their versions independently).';
console.log(JSON.stringify({running:self?.path??running,copies,preferred,reason,warning:'Versions are self-declared, not proof of trust or modification time. Never overwrite without inspecting divergent copies.'},null,2));
