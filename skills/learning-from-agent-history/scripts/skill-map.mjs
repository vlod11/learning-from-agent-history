// User-level cross-agent skill inventory. Hash only non-secret skill files; do not follow nested links.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const excluded = /^(?:\.git|node_modules|__pycache__|\.env(?:\..*)?|auth\.json|\.sandbox-secrets)$/i;
export function digest(root) {
  const hash=createHash('sha256');let partial=false;
  function walk(dir) {
    for (const name of readdirSync(dir).sort()) {
      if(excluded.test(name)) continue;
      const path=join(dir,name), st=lstatSync(path);
      if(st.isSymbolicLink()) {partial=true;continue;}
      if(st.isDirectory())walk(path);
      else if(st.isFile()){hash.update(relative(root,path).replaceAll('\\','/')+'\0');hash.update(readFileSync(path));hash.update('\0');}
    }
  }
  walk(root);return {hash:hash.digest('hex'),partial};
}
export function skillMap(roots) {
  const found=new Map(), errors=[];
  for(const [agent,dirs] of Object.entries(roots)) for(const dir of dirs) {
    if(!existsSync(dir))continue;
    for(const entry of readdirSync(dir,{withFileTypes:true})) {
      const path=join(dir,entry.name);
      try {
        if(!existsSync(join(path,'SKILL.md')))continue;
        const resolved=realpathSync(path), item={path,realpath:resolved,link:lstatSync(path).isSymbolicLink(),git:existsSync(join(resolved,'.git')),...digest(resolved)};
        if(!found.has(entry.name))found.set(entry.name,{});
        (found.get(entry.name)[agent]??=[]).push(item);
      } catch {errors.push({agent,skill:entry.name});}
    }
  }
  return {skills:[...found].sort(([a],[b])=>a.localeCompare(b)).map(([name,agents])=>{
    const copies=Object.values(agents).flat(), hashes=new Set(copies.map(x=>x.hash));
    return {name,agents,comparison:copies.length<2?'single':copies.some(x=>x.partial)?'incomplete':hashes.size===1?'identical':'different'};
  }),errors,limitations:['User skill roots only; plugin caches and project-local skills are not included. Hashes exclude credentials, .git, dependency folders and nested links.']};
}
const isMain=()=>{try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));}catch{return false;}};
if(process.argv[1] && isMain()){
  const args=process.argv.slice(2), option=(key,def)=>{const i=args.indexOf(key);return i<0?def:args[i+1];};
  const home=homedir(),codex=process.env.CODEX_HOME||join(home,'.codex'),claude=process.env.CLAUDE_CONFIG_DIR||join(home,'.claude');
  const roots={codex:[option('--codex-root',join(codex,'skills'))],claude:[option('--claude-root',join(claude,'skills'))],antigravity:[option('--antigravity-root',join(home,'.gemini','config','skills')), ...(args.includes('--antigravity-root')?[]:[join(home,'.gemini','antigravity','skills')])]};
  const result=skillMap(roots),format=option('--format','json');
  if(format==='json') console.log(JSON.stringify(result,null,2));
  else if(format==='md'){
    const cell=items=>items?.length?items.map(x=>`${x.link?'link':'copy'}${x.git?', git':''}${x.partial?', partial':''}`).join('; '):'—';
    const safe=value=>String(value).replace(/\|/g,'\\|').replace(/[\r\n]/g,' ');
    console.log(['| Skill | Claude | Codex | Antigravity | Hash comparison |','|---|---|---|---|---|',...result.skills.map(x=>`| ${safe(x.name)} | ${cell(x.agents.claude)} | ${cell(x.agents.codex)} | ${cell(x.agents.antigravity)} | ${x.comparison} |`),'',...result.limitations.map(x=>`- ${x}`),`- Unreadable skills: ${result.errors.length}`].join('\n'));
  }else {console.error('--format must be json or md');process.exit(2);}
}
