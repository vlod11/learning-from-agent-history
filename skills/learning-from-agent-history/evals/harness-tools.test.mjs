import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { commandHeads,commandCategory } from '../scripts/commands.mjs';
import { skillMap } from '../scripts/skill-map.mjs';
import { review } from '../scripts/permission-review.mjs';
import { checkFacts } from '../scripts/fact-check.mjs';
import { decodedArgs } from '../scripts/read-agent-logs.mjs';
import { ledgerPasses,plan,parseArgs } from '../scripts/run.mjs';
import { startServer } from '../scripts/serve-review.mjs';
const script=name=>fileURLToPath(new URL(`../scripts/${name}`,import.meta.url));
const run=(name,args)=>spawnSync(process.execPath,[script(name),...args],{encoding:'utf8'});
function dir(){return mkdtempSync(join(tmpdir(),'builder-eval-'));}

test('unwrap shell invocations and retain safe heads',()=>{
  assert.deepEqual(commandHeads(['pwsh.exe','-Command','git status --short; npm test']),['git status','npm test']);
  assert.deepEqual(commandHeads('powershell -NoProfile -Command "tailscale ssh root@host status"'),['tailscale ssh']);
  assert.deepEqual(commandHeads(['cmd.exe','/c','git status && npm test']),['git status','npm test']);
  assert.deepEqual(commandHeads(['bash','-lc','cd /tmp && git status; npm test']),['git status','npm test']);
  assert.deepEqual(commandHeads(['pwsh','-Command',"@'\ngit status secret\n'@ | python -X utf8 -"]),['python']);
  assert.equal(commandCategory('tailscale ssh'),'outward');
  assert.equal(commandCategory('tailscale ssh','tailscale ssh root@host systemctl restart app'),'production-or-service');
  assert.ok(!commandHeads('git status --token secret').join().includes('secret'));
});

test('pipes, heredocs, assignments and shell keywords do not inflate the other bucket',()=>{
  assert.deepEqual(commandHeads('git log --oneline | grep fix | head -5'),['git log']);
  assert.deepEqual(commandHeads("cat <<'EOF' > a.mjs\nconst x = 1;\nimport y from 'z';\nEOF\nnode --test"),['cat','node --test']);
  assert.deepEqual(commandHeads('$files = Get-ChildItem C:\\x -Recurse | Select-Object -First 3\nforeach ($f in $files) {\n  Get-Content $f\n}'),['get-childitem','get-content']);
  assert.deepEqual(commandHeads('NODE_ENV=test npm test 2>&1 || echo failed'),['npm test','echo']);
  assert.deepEqual(commandHeads('for f in *.md; do\n  wc -l "$f"\ndone'),['wc']);
  assert.deepEqual(commandHeads('(Get-Content a.json | ConvertFrom-Json).items'),['get-content']);
  assert.deepEqual(commandHeads('& "C:\\Program Files\\nodejs\\node.exe" build.mjs; ./deploy-private.sh'),['node','other']);
  assert.equal(commandCategory('grep'),'read-only');
  assert.equal(commandCategory('sed','sed -i s/a/b/ f'),'local-write');
  assert.equal(commandCategory('tailscale ping'),'unknown');
  assert.equal(commandCategory('remove-item'),'local-write');
});

test('Antigravity command lines stored JSON-encoded are decoded before parsing',()=>{
  assert.deepEqual(decodedArgs({CommandLine:JSON.stringify('git status\nnpm test'),WaitMsBeforeAsync:500}),{CommandLine:'git status\nnpm test',WaitMsBeforeAsync:500});
  assert.deepEqual(decodedArgs({CommandLine:'git status'}),{CommandLine:'git status'});
  assert.deepEqual(decodedArgs({CommandLine:'"unterminated'}),{CommandLine:'"unterminated'});
  assert.deepEqual(commandHeads(decodedArgs({CommandLine:JSON.stringify('git status\nnpm test')}).CommandLine),['git status','npm test']);
});

test('only the person saying no counts as a refusal',()=>{
 const p=dir();try{
  const home=join(p,'claude'),proj=join(home,'projects','C--demo');mkdirSync(proj,{recursive:true});
  const ts=new Date().toISOString(),lines=[];
  const results={a:'The user doesn\'t want to proceed with this tool use. The tool use was rejected.',b:'Permission for this action was denied by the Claude Code auto mode classifier. The user may allow it.',c:'Access is denied. (0x80070005)',d:' ! [remote rejected] HEAD -> main',e:'Permission for this command was denied by a built-in Claude Code safety check'};
  for(const [id,text] of Object.entries(results)){
   lines.push({type:'assistant',sessionId:'s',timestamp:ts,message:{content:[{type:'tool_use',id,name:id==='d'?'Bash':'PowerShell',input:{command:'git push'}}]}});
   lines.push({type:'user',sessionId:'s',timestamp:ts,message:{content:[{type:'tool_result',tool_use_id:id,is_error:true,content:text}]}});
  }
  writeFileSync(join(proj,'s.jsonl'),lines.map(x=>JSON.stringify(x)).join('\n'));
  const r=spawnSync(process.execPath,[script('count-history.mjs'),'--agent','claude','--since','5'],{encoding:'utf8',env:{...process.env,CLAUDE_CONFIG_DIR:home,CODEX_HOME:p}});
  assert.equal(r.status,0,r.stderr);
  const x=JSON.parse(r.stdout);
  assert.deepEqual(x.rejected_tools,{PowerShell:1});
  assert.deepEqual(x.blocked_tools,{PowerShell:2});
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('run plan adds per-date ledger passes only for judgeable entries',()=>{
  const today=new Date('2026-11-30T12:00:00Z');
  const passes=ledgerPasses({entries:[
   {id:'old-a',status:'active',changed:'2026-11-01'},{id:'old-b',status:'accepted',changed:'2026-11-01'},
   {id:'mid',status:'active',changed:'2026-11-16'},{id:'fresh',status:'active',changed:'2026-11-21'},
   {id:'no',status:'rejected',changed:'2026-10-01'},{id:'wait',status:'proposed',changed:'2026-11-29'}]},today);
  assert.deepEqual(passes.since.map(x=>[x.date,x.days,x.entries]),[['2026-11-01',30,['old-a','old-b']],['2026-11-16',15,['mid']]]);
  assert.deepEqual(passes.too_new,['fresh']);assert.deepEqual(passes.not_judged,['no','wait']);assert.equal(passes.recent_days,30);
  const steps=plan(parseArgs(['--history','claude,codex','--project',tmpdir()]),'RUN',passes).map(s=>s.out.replace(/\\/g,'/'));
  for(const f of ['RUN/history-since-2026-11-01-claude.json','RUN/history-since-2026-11-16-codex.json','RUN/history-30d-codex.json']) assert.ok(steps.includes(f),f);
  assert.equal(plan(parseArgs(['--history','claude']),'RUN',ledgerPasses({entries:[]},today)).filter(s=>/since|30d/.test(s.out)).length,0);
});

test('cross-agent inventory hashes copies and reports git',()=>{
 const p=dir();try{
  const a=join(p,'a'),b=join(p,'b'),c=join(p,'c');for(const root of [a,b,c])mkdirSync(root);
  mkdirSync(join(a,'example'));writeFileSync(join(a,'example','SKILL.md'),'same');mkdirSync(join(a,'example','.git'));
  mkdirSync(join(b,'example'));writeFileSync(join(b,'example','SKILL.md'),'same');
  const map=skillMap({codex:[a],claude:[b]}).skills[0];
  assert.equal(map.comparison,'identical');assert.equal(map.agents.codex[0].git,true);
  writeFileSync(join(b,'example','SKILL.md'),'different');assert.equal(skillMap({codex:[a],claude:[b]}).skills[0].comparison,'different');
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('cross-agent inventory identifies junctions',t=>{
 const p=dir();try{
  const a=join(p,'a'),b=join(p,'b');mkdirSync(a);mkdirSync(b);mkdirSync(join(a,'example'));writeFileSync(join(a,'example','SKILL.md'),'same');
  try{symlinkSync(join(a,'example'),join(b,'example'),process.platform==='win32'?'junction':'dir');}catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('Creating junctions unavailable in this sandbox');return;}throw e;}
  assert.equal(skillMap({claude:[b]}).skills[0].agents.claude[0].link,true);
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('artifact render supports empty reviews, languages, ledger and safe copy fallback',()=>{
 const p=dir();try{
  const input=join(p,'in.json'),out=join(p,'out.html'),ledger=join(p,'ledger.json');
  writeFileSync(input,JSON.stringify({generated:'2026-01-01',proposals:[]}));
  let r=run('build-review-page.mjs',['--in',input,'--out',out,'--artifact','--lang','en','--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  let html=readFileSync(out,'utf8');assert.ok(!html.includes('<!doctype'));assert.match(html,/Nothing to decide/);assert.deepEqual(JSON.parse(readFileSync(ledger,'utf8')).entries,[]);
  const prop={id:'x',title:'Task',block:'link',change:'new',level:2,why:'why',evidence:'evidence',next:'next'};
  writeFileSync(input,JSON.stringify({generated:'2026-01-01',target_agents:['codex','antigravity'],history_agents:['codex'],proposals:[prop]}));
  r=run('build-review-page.mjs',['--in',input,'--out',out,'--artifact','--lang','cs','--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  html=readFileSync(out,'utf8');assert.match(html,/Zkopírovat rozhodnutí/);assert.ok(!html.includes('prompt('));assert.match(html,/decisions-text/);
  const entry=JSON.parse(readFileSync(ledger,'utf8')).entries[0];assert.equal(entry.status,'proposed');assert.deepEqual(entry.agents,['codex','antigravity']);
  const decisions=join(p,'decisions.json');writeFileSync(decisions,JSON.stringify({decisions:{x:{decision:'reject',fingerprint:entry.fingerprint}}}));
  r=run('update-ledger.mjs',['--decisions',decisions,'--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  r=run('build-review-page.mjs',['--in',input,'--out',out,'--lang','en','--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  assert.equal(JSON.parse(readFileSync(ledger,'utf8')).entries[0].status,'rejected');
  prop.why='changed';writeFileSync(input,JSON.stringify({generated:'2026-01-02',proposals:[prop]}));
  r=run('build-review-page.mjs',['--in',input,'--out',out,'--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  const entries=JSON.parse(readFileSync(ledger,'utf8')).entries;assert.deepEqual(entries.map(x=>x.status),['rejected','proposed']);
  writeFileSync(decisions,JSON.stringify({decisions:{x:{decision:'accept',fingerprint:'not-a-valid-revision'}}}));
  r=run('update-ledger.mjs',['--decisions',decisions,'--ledger',ledger]);assert.notEqual(r.status,0);
  assert.deepEqual(JSON.parse(readFileSync(ledger,'utf8')).entries.map(x=>x.status),['rejected','proposed']);
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('backticks in prose become code, while the text stays escaped',()=>{
 const p=dir();try{
  const input=join(p,'in.json'),out=join(p,'out.html'),ledger=join(p,'ledger.json');
  writeFileSync(input,JSON.stringify({summary:'Run `npm test`',proposals:[{id:'x',title:'Add `CLAUDE.md` rule',block:'claude-md',change:'new',level:1,why:'Uses `<script>` & `a"b`',evidence:'one ` alone',next:'`x`',files:['a.md'],preview:'keep `raw` here'}]}));
  const r=run('build-review-page.mjs',['--in',input,'--out',out,'--artifact','--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  const html=readFileSync(out,'utf8');
  assert.match(html,/<h2>Add <code>CLAUDE\.md<\/code> rule<\/h2>/);
  assert.match(html,/<p>Run <code>npm test<\/code><\/p>/);
  assert.match(html,/Uses <code>&lt;script&gt;<\/code> &amp; <code>a&quot;b<\/code>/);
  assert.match(html,/one ` alone/);
  assert.match(html,/<pre>keep `raw` here<\/pre>/);
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('permission review groups rules without leaking arguments',()=>{
 const p=dir();try{
  const claude=join(p,'settings.json'),codex=join(p,'default.rules');
  writeFileSync(claude,JSON.stringify({permissions:{allow:['Bash(git status:*)','Bash(Start-Process -Verb RunAs PRIVATE_CANARY)']}}));
  writeFileSync(codex,'prefix_rule(pattern=["git", "status"], decision="allow")\n');
  const x=review({claudeFiles:[claude],codexFiles:[codex],history:{command_usage:{'git status':{calls:4,sessions:2}}}});
  assert.equal(x.rules.length,3);assert.equal(x.rules.filter(x=>x.mode==='prefix').length,2);assert.ok(x.rules.some(x=>x.elevated));assert.equal(x.candidates[0].category,'read-only');assert.ok(!JSON.stringify(x).includes('PRIVATE_CANARY'));
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('artifact clipboard rejection exposes selectable decisions without prompt()',async()=>{
 const p=dir();try{
  const input=join(p,'in.json'),out=join(p,'out.html'),ledger=join(p,'ledger.json');
  writeFileSync(input,JSON.stringify({proposals:[{id:'x',title:'Title',block:'skill',change:'new',level:2,why:'why',evidence:'evidence',next:'next'}]}));
  const r=run('build-review-page.mjs',['--in',input,'--out',out,'--artifact','--ledger',ledger]);assert.equal(r.status,0,r.stderr);
  const html=readFileSync(out,'utf8'),code=html.match(/<script>([\s\S]*?)<\/script>/)[1],handlers={};
  const btn={dataset:{choice:'accept'},setAttribute(){},addEventListener(_,fn){handlers.accept=fn;}};
  const note={value:'',addEventListener(){}},card={dataset:{id:'x',fingerprint:'abc'},querySelectorAll:()=>[btn],querySelector:()=>note};
  const output={value:'',focus(){this.focused=true;},select(){this.selected=true;}},fallback={hidden:true},status={textContent:''},progress={textContent:''};
  const byId={'copy-decisions':{addEventListener(_,fn){handlers.copy=fn;}},'rest-later':{addEventListener(_,fn){handlers.rest=fn;}},'decisions-text':output,'decisions-box':fallback,'lfah-progress':progress,'copy-status':status};
  const document={querySelectorAll:sel=>sel.includes('article')?[card]:[],getElementById:id=>byId[id]};
  const localStorage={getItem:()=>null,setItem(){}};vm.runInNewContext(code,{document,localStorage,navigator:{clipboard:{writeText:async()=>{throw new Error('blocked');}}}});
  assert.equal(progress.textContent,'0 of 1 decided');
  handlers.accept();assert.equal(card.dataset.decision,'accept');assert.equal(progress.textContent,'1 of 1 decided');
  await handlers.copy();assert.equal(fallback.hidden,false);assert.equal(output.selected,true);assert.equal(JSON.parse(output.value).decisions.x.decision,'accept');
  handlers.rest();assert.equal(JSON.parse(output.value).decisions.x.decision,'accept'); // decided cards are left alone
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('fact check identifies version drift and overlapping database mentions as leads',()=>{
 const p=dir();try{
  const a=join(p,'AGENTS.md'),b=join(p,'CLAUDE.md');
  writeFileSync(a,'# Database\nUse users.db for local records.\nNode version v20.19.0\n');writeFileSync(b,'# Database\nUse users.db for other local records.\n');
  const x=checkFacts({files:[a,b],nodeVersion:'v22.1.0'});assert.equal(x.versions[0].claimed_major,20);assert.equal(x.overlaps[0].shared_databases[0],'users.db');
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('copy comparison selects highest version and refuses divergent same-version copies',()=>{
 const p=dir();try{
  const a=join(p,'one'),b=join(p,'two');mkdirSync(a);mkdirSync(b);
  const skill=v=>`---\nname: example\nmetadata:\n  version: "${v}"\ndescription: test\n---\n`;
  writeFileSync(join(a,'SKILL.md'),skill('90.0.0'));writeFileSync(join(b,'SKILL.md'),skill('91.0.0'));
  let x=run('check-copies.mjs',['--path',a,'--path',b]);assert.equal(x.status,0,x.stderr);
  let out=JSON.parse(x.stdout);assert.equal(out.preferred,b);
  const self=out.copies.find(c=>c.running);assert.ok(self,'the running copy is always listed');assert.equal(out.running,self.path);
  assert.match(out.reason,/not the copy that is running/);
  writeFileSync(join(a,'SKILL.md'),skill('91.0.0')+'changed');x=run('check-copies.mjs',['--path',a,'--path',b]);assert.equal(JSON.parse(x.stdout).preferred,null);
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('review server serves only the one page, on 127.0.0.1',async()=>{
 const p=dir();try{
  const page=join(p,'review.html');writeFileSync(page,'<p>v1</p>');writeFileSync(join(p,'secret.json'),'{"x":1}');
  const {server,url}=await startServer(page);
  try{
   assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/review\.html$/);
   let res=await fetch(url);assert.equal(res.status,200);assert.equal(await res.text(),'<p>v1</p>');
   writeFileSync(page,'<p>v2</p>');assert.equal(await (await fetch(url)).text(),'<p>v2</p>');
   for(const other of ['secret.json','..%2Fsecret.json','%2e%2e/secret.json']) assert.equal((await fetch(new URL(other,url))).status,404,other);
  }finally{server.close();}
 }finally{rmSync(p,{recursive:true,force:true});}
});

test('history records counts per session while retaining only safe command heads',()=>{
 const p=dir();try{
  const ts=new Date().toISOString();
  for(const n of [1,2]){
   const event={timestamp:ts,type:'event_msg',payload:{type:'item_completed',item:{type:'CommandExecution',command:['pwsh','-Command','git status --token PRIVATE; npm test']}}};
   writeFileSync(join(p,`rollout-${n}.jsonl`),[{type:'session_meta',payload:{source:'vscode'}},event,event].map(JSON.stringify).join('\n'));
  }
  const r=run('count-history.mjs',['--agent','codex','--root',p,'--since','7']);assert.equal(r.status,0,r.stderr);
  const x=JSON.parse(r.stdout);assert.deepEqual(x.command_usage['git status'],{calls:4,sessions:2,category:'read-only',categories:['read-only']});assert.equal(x.command_usage['npm test'].sessions,2);assert.ok(!r.stdout.includes('PRIVATE'));
 }finally{rmSync(p,{recursive:true,force:true});}
});
