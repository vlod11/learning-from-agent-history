import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readAgentLogs } from '../scripts/read-agent-logs.mjs';

test('Codex and Antigravity transcripts yield prompts and tools without crossing projects', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-fixture-'));
  try {
    const ts = new Date().toISOString();
    const codex = join(root, 'codex'); mkdirSync(codex);
    const rows = [
      {type:'session_meta', payload:{cwd:'C:/Projects/demo'}},
      {timestamp:ts, type:'event_msg', payload:{type:'item_completed', item:{type:'UserMessage',content:[{type:'text',text:'Fix the tests'}]}}},
      {timestamp:ts, type:'response_item', payload:{type:'message', role:'user', content:[{type:'input_text',text:'injected context'}]}},
      {timestamp:ts, type:'event_msg', payload:{type:'item_completed', item:{type:'CommandExecution',command:['cat','C:/skills/demo/SKILL.md']}}},
    ];
    writeFileSync(join(codex, 'rollout-fixture.jsonl'), rows.map(x => JSON.stringify(x)).join('\n'));
    const prompts = [], tools = [];
    const callbacks = {windowStart:Date.now()-86400000, onPrompt:x=>prompts.push(x), onToolUse:x=>tools.push(x)};
    const a = readAgentLogs({...callbacks, agent:'codex', root:codex, folderFilter:'demo'});
    assert.equal(a.sessions.size, 1); assert.deepEqual(prompts, ['Fix the tests']);
    assert.equal(tools.find(x=>x.name === 'Skill').input.skill, 'demo');
    assert.equal(readAgentLogs({...callbacks, agent:'codex', root:codex, folderFilter:'other'}).sessions.size, 0);
    const ag = join(root, 'brain', 'one', '.system_generated', 'logs'); mkdirSync(ag, {recursive:true});
    writeFileSync(join(ag, 'transcript.jsonl'), JSON.stringify({type:'USER_INPUT',created_at:ts,content:'<USER_REQUEST>Oprav testy</USER_REQUEST>'}));
    prompts.length = 0;
    const b = readAgentLogs({...callbacks, agent:'antigravity', root:join(root,'brain'), folderFilter:''});
    assert.equal(b.sessions.size, 1); assert.deepEqual(prompts, ['Oprav testy']);
    assert.equal(readAgentLogs({...callbacks, agent:'antigravity', root:join(root,'brain'), folderFilter:'demo'}).sessions.size, 0);
    assert.throws(()=>readAgentLogs({...callbacks, agent:'codex', root:join(root,'missing'), folderFilter:''}), /No codex history root/);
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('subagent prompts are excluded while user instructions are filtered per block', () => {
  const root=mkdtempSync(join(tmpdir(),'harness-source-fixture-'));
  try {
    const ts=new Date().toISOString();
    const write=(name,source,blocks)=>writeFileSync(join(root,`rollout-${name}.jsonl`),[
      {type:'session_meta',payload:{source,cwd:'C:/test'}},
      {timestamp:ts,type:'event_msg',payload:{type:'item_completed',item:{type:'UserMessage',content:blocks.map(text=>({type:'text',text}))}}}
    ].map(JSON.stringify).join('\n'));
    write('user','vscode',['Fix the test','<environment_context>private</environment_context>']);
    write('sub',{subagent:{thread_spawn:{}}},['injected task']);
    const prompts=[];const result=readAgentLogs({agent:'codex',root,windowStart:Date.now()-86400000,folderFilter:'',onPrompt:x=>prompts.push(x),onToolUse:()=>{}});
    assert.deepEqual(prompts,['Fix the test']);assert.equal(result.coverage.subagent_user_events_excluded,1);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('database-only Antigravity session is decoded and scoped by workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-db-fixture-'));
  try {
    const py = `import sqlite3,sys,json,time,pathlib
p=pathlib.Path(sys.argv[1]);(p/'conversations').mkdir();(p/'brain').mkdir()
d=sqlite3.connect(p/'conversation_summaries.db');d.execute('create table conversation_summaries(conversation_id text,workspace_uris text)');d.execute('insert into conversation_summaries values (?,?)',('fixture',json.dumps(['file:///C:/Projects/demo'])));d.commit();d.close()
def v(n):
 b=[]
 while n>127:b.append((n&127)|128);n>>=7
 return bytes(b+[n])
def f(n,b):return v(n*8+2)+v(len(b))+b
t=v(8)+v(int(time.time())); meta=f(1,t); user=f(2,b'Fix the synthetic test');blob=f(5,meta)+f(19,user)
d=sqlite3.connect(p/'conversations'/'fixture.db');d.execute('create table steps(idx integer,step_type integer,step_payload blob)');d.execute('insert into steps values(0,14,?)',(blob,));d.commit();d.close()`;
    const setup = spawnSync('python', ['-X','utf8','-c',py,root], {encoding:'utf8'});
    assert.equal(setup.status, 0, setup.stderr);
    const prompts=[]; const opts={agent:'antigravity',root:join(root,'brain'),windowStart:Date.now()-86400000,folderFilter:'c:/projects/demo',onPrompt:x=>prompts.push(x),onToolUse:()=>{}};
    const result=readAgentLogs(opts);
    assert.deepEqual(prompts,['Fix the synthetic test']); assert.equal(result.coverage.db_only_sessions,1);
    const logs=join(root,'brain','fixture','.system_generated','logs');mkdirSync(logs,{recursive:true});
    writeFileSync(join(logs,'transcript.jsonl'),JSON.stringify({type:'USER_INPUT',created_at:new Date().toISOString(),step_index:0,content:'<USER_REQUEST>Fix the synthetic test</USER_REQUEST>'}));
    prompts.length=0;const paired=readAgentLogs(opts);
    assert.deepEqual(prompts,['Fix the synthetic test']);assert.equal(paired.coverage.db_matched_steps,1);assert.equal(paired.sessions.size,1);
    assert.equal(readAgentLogs({...opts,folderFilter:'unrelated'}).sessions.size,0);
  } finally { rmSync(root, {recursive:true,force:true}); }
});

test('saved history omits prompt text, words, and excerpts', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-privacy-fixture-'));
  try {
    const ts = new Date().toISOString(), marker = 'PRIVATE_CANARY_SecretWord';
    const rows = [{type:'session_meta',payload:{cwd:'C:/Projects/demo'}}, {timestamp:ts,type:'event_msg',payload:{type:'item_completed',item:{type:'UserMessage',content:[{type:'text',text:`Please fix ${marker} again`}]}}}];
    writeFileSync(join(root,'rollout-fixture.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n'));
    const run=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/count-history.mjs',import.meta.url)),'--agent','codex','--root',root,'--since','7'],{encoding:'utf8'});
    assert.equal(run.status,0,run.stderr); assert.ok(!run.stdout.includes(marker));
    assert.equal(JSON.parse(run.stdout).prompts,1);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

function workflowFixture(root, text) {
  const ts=new Date().toISOString();
  for (const n of [1,2]) {
    const event={timestamp:ts,type:'event_msg',payload:{type:'item_completed',item:{type:'UserMessage',content:[{type:'text',text}]}}};
    writeFileSync(join(root,`rollout-${n}.jsonl`),[{type:'session_meta',payload:{source:'vscode'}},event,event].map(JSON.stringify).join('\n'));
  }
}
function mineFixture(root, extra=[]) {
  return spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/count-history.mjs',import.meta.url)),'--agent','codex','--root',root,'--since','7',...extra],{encoding:'utf8',env:{...process.env,CODEX_HOME:root}});
}

test('workflow candidates count distinct sessions without exposing prompt text', () => {
  const root=mkdtempSync(join(tmpdir(),'harness-workflow-fixture-'));
  try {
    workflowFixture(root,'Please fix the crash on the login page PRIVATE_CANARY');
    const run=mineFixture(root);
    assert.equal(run.status,0,run.stderr);const result=JSON.parse(run.stdout);
    assert.equal(result.workflow_candidates.bug_fixing,2);assert.ok(!run.stdout.includes('PRIVATE_CANARY'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('personal workflow labels come from a workflows.json file', () => {
  const root=mkdtempSync(join(tmpdir(),'harness-workflow-custom-'));
  try {
    workflowFixture(root,'Update the garden planner spreadsheet PRIVATE_CANARY');
    const file=join(root,'workflows.json');
    writeFileSync(file,JSON.stringify([{name:'garden_planner',topic:'garden',action:'update|plan'},{name:'Bad Name',topic:'x',action:'y'}]));
    const run=mineFixture(root,['--workflows',file]);
    assert.equal(run.status,0,run.stderr);const result=JSON.parse(run.stdout);
    assert.equal(result.workflow_candidates.garden_planner,2);
    assert.match(run.stderr,/Ignoring a workflow entry/);
    assert.ok(!run.stdout.includes('PRIVATE_CANARY'));
  } finally {rmSync(root,{recursive:true,force:true});}
});
