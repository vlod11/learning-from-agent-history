// Read-only permission analysis. Never writes policy or emits arbitrary command arguments.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { commandHead, commandCategory } from './commands.mjs';
import { fileURLToPath } from 'node:url';

export function describeRule(raw,{source,decision,kind}={}) {
  const text=typeof raw==='string'?raw:JSON.stringify(raw);
  const shell=text.match(/^(?:Bash|PowerShell)\((.*)\)$/i)?.[1]||text;
  const elevated=/(?:\bRunAs\b|-Verb\s+RunAs|require_escalated|\bsudo\b)/i.test(text);
  const wildcard=/(?:\*|:\*)\)?$/.test(text.trim());
  const mode=kind || (wildcard?'prefix':'exact');
  return {source,decision:decision||'unknown',mode,elevated,head:commandHead(shell),fingerprint:createHash('sha256').update(text).digest('hex').slice(0,12)};
}
export function review({claudeFiles=[],codexFiles=[],history=null}) {
  const rules=[],issues=[];
  for(const file of claudeFiles)if(existsSync(file))try{
    const settings=JSON.parse(readFileSync(file,'utf8'));
    for(const [decision,items] of Object.entries(settings.permissions||{}))if(['allow','ask','deny'].includes(decision)&&Array.isArray(items))for(const item of items)if(typeof item==='string')rules.push(describeRule(item,{source:'claude',decision}));
  }catch{issues.push('Unreadable Claude settings');}
  for(const file of codexFiles)if(existsSync(file))try{
    const lines=readFileSync(file,'utf8').split(/\r?\n/);
    for(const line of lines){
      if(!/^\s*prefix_rule\s*\(/.test(line))continue;
      const pattern=line.match(/\bpattern\s*=\s*\[([^\]]*)\]/), decision=line.match(/\bdecision\s*=\s*["'](allow|prompt|forbidden|deny)["']/)?.[1]||'unknown';
      if(!pattern){issues.push('Unsupported Codex rule syntax');continue;}
      const tokens=[...pattern[1].matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(m=>m[2]??m[1].replace(/\\"/g,'"').replace(/\\\\/g,'\\'));
      if(!tokens.length){issues.push('Unsupported Codex pattern');continue;}
      rules.push(describeRule(tokens,{source:'codex',decision,kind:'prefix'}));
      rules[rules.length-1].head=commandHead(tokens);
    }
  }catch{issues.push('Unreadable Codex rules');}
  rules.sort((a,b)=>a.source.localeCompare(b.source)||a.mode.localeCompare(b.mode)||a.head.localeCompare(b.head));
  const candidates=Object.entries(history?.command_usage||{}).filter(([head,v])=>head!=='other' && v.sessions>=2).map(([head,v])=>({
    head,calls:v.calls,sessions:v.sessions,category:commandCategory(head),categories:v.categories||[commandCategory(head)],
    // Examples are generated from allowlisted command heads only; shell, paths, targets,
    // existing denies and actual wrapper behavior must be reviewed before making a rule.
    example_claude_exact:`Bash(${head})`, example_claude_prefix:`Bash(${head} *)`,
    example_codex_prefix:{pattern:head.split(' '),decision:'allow'},
    action:'review examples only; do not apply automatically; narrow arguments and targets first'
  }));
  return {rules,candidates,issues,limitations:['One-off exact/prefix classification is syntactic, not a judgement of necessity. Candidates may already be allowed or denied; examples can be broad and must never be applied without reviewing arguments, side effects, applicable denies and target environment. Managed and Antigravity permissions are not inventoried.']};
}
const isMain=()=>{try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));}catch{return false;}};
if(process.argv[1] && isMain()){
 const args=process.argv.slice(2),value=(k,d)=>{const i=args.indexOf(k);return i<0?d:args[i+1];}, home=homedir();
 const claude=process.env.CLAUDE_CONFIG_DIR||join(home,'.claude'),codex=process.env.CODEX_HOME||join(home,'.codex');
 const f=value('--history');let history=null;if(f)history=JSON.parse(readFileSync(f,'utf8'));
 const project=value('--project',process.cwd()),ruleDir=join(codex,'rules');
 const ruleFiles=existsSync(ruleDir)?readdirSync(ruleDir).filter(x=>x.endsWith('.rules')).map(x=>join(ruleDir,x)):[];
 const explicitCodex=value('--codex-rules');
 console.log(JSON.stringify(review({claudeFiles:[value('--claude-settings',join(claude,'settings.json')),join(project,'.claude','settings.json'),join(project,'.claude','settings.local.json')],codexFiles:explicitCodex?[explicitCodex]:ruleFiles,history}),null,2));
}
