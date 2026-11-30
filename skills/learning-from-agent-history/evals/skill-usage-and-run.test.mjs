import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readAgentLogs, skillsUsedBy } from '../scripts/read-agent-logs.mjs';
import { parseArgs, plan } from '../scripts/run.mjs';

const script = name => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

test('skill reads are detected from read tools and read commands, not from writes', () => {
  assert.deepEqual(skillsUsedBy('read_file', {Path:'C:\\Users\\x\\.codex\\skills\\email-triage\\SKILL.md'}), ['email-triage']);
  assert.deepEqual(skillsUsedBy('view_file', {AbsolutePath:'/home/x/skills/pdf/SKILL.md'}), ['pdf']);
  assert.deepEqual(skillsUsedBy('run_command', {CommandLine:'Get-Content C:\\skills\\release-notes\\SKILL.md'}), ['release-notes']);
  assert.deepEqual(skillsUsedBy('run_command', {CommandLine:'node C:\\skills\\demo\\SKILL.md'}), []);
  assert.deepEqual(skillsUsedBy('write_file', {Path:'C:\\skills\\demo\\SKILL.md'}), []);
  assert.deepEqual(skillsUsedBy('edit_file', {Path:'C:\\skills\\demo\\SKILL.md'}), []);
  assert.deepEqual(skillsUsedBy('read_file', {Path:'C:\\skills\\demo\\references\\a.md'}), []);
});

test('Antigravity read_file of a SKILL.md counts as skill use', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-skilluse-'));
  try {
    const ts = new Date().toISOString();
    const logs = join(root, 'brain', 'one', '.system_generated', 'logs'); mkdirSync(logs, {recursive:true});
    const rows = [
      {type:'USER_INPUT', created_at:ts, content:'<USER_REQUEST>Help</USER_REQUEST>'},
      {type:'PLANNER_RESPONSE', created_at:ts, tool_calls:[{name:'read_file', args:{Path:'C:\\Users\\x\\.codex\\skills\\weekly-report\\SKILL.md'}}, {name:'write_file', args:{Path:'C:\\skills\\other\\SKILL.md'}}]},
    ];
    writeFileSync(join(logs, 'transcript.jsonl'), rows.map(x => JSON.stringify(x)).join('\n'));
    const tools = [];
    readAgentLogs({agent:'antigravity', root:join(root, 'brain'), windowStart:Date.now() - 86400000, folderFilter:'', onPrompt:()=>{}, onToolUse:x=>tools.push(x)});
    assert.deepEqual(tools.filter(x => x.name === 'Skill').map(x => x.input.skill), ['weekly-report']);
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('Claude slash commands keep a safe name and fold anything else into other', () => {
  const config = mkdtempSync(join(tmpdir(), 'harness-slash-'));
  try {
    const ts = new Date().toISOString();
    const project = join(config, 'projects', 'demo'); mkdirSync(project, {recursive:true});
    const user = text => ({type:'user', sessionId:'s1', cwd:'C:/demo', timestamp:ts, message:{role:'user', content:text}});
    const rows = [user('<command-name>/learning-from-agent-history</command-name>'), user('<command-name>/weird name with spaces</command-name>'), user('<command-name>/learning-from-agent-history</command-name>'),
      {type:'assistant', sessionId:'s1', cwd:'C:/demo', timestamp:ts, message:{content:[{type:'tool_use', id:'t1', name:'Skill', input:{skill:'email-triage'}}]}}];
    writeFileSync(join(project, 's1.jsonl'), rows.map(x => JSON.stringify(x)).join('\n'));
    const out = join(config, 'h.json');
    const r = spawnSync(process.execPath, [script('count-history.mjs'), '--agent', 'claude', '--since', '5', '--out', out], {encoding:'utf8', env:{...process.env, CLAUDE_CONFIG_DIR:config}});
    assert.equal(r.status, 0, r.stderr);
    const h = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(h.slash_commands, {'learning-from-agent-history':2, other:1});
    assert.deepEqual(h.skills, {'email-triage':1});
    assert.doesNotMatch(JSON.stringify(h), /weird name/);
  } finally { rmSync(config, {recursive:true, force:true}); }
});

test('run.mjs validates agents and plans one file per agent and step', () => {
  assert.throws(() => parseArgs(['--history', 'bogus']), /must list agents/);
  assert.throws(() => parseArgs(['--targets', 'codex']), /--history is required/);
  assert.throws(() => parseArgs(['--history', 'codex', '--since', '0']), /positive/);
  const opts = parseArgs(['--history', 'claude,codex', '--targets', 'antigravity', '--filter', 'webshop', '--project', '.']);
  const steps = plan(opts, 'RUN');
  const outs = steps.map(s => s.out.replace(/^RUN[\\/]/, ''));
  assert.deepEqual(outs, ['inventory-antigravity.json', 'inventory-claude.json', 'inventory-codex.json', 'skill-map.json', 'facts.json', 'history-claude.json', 'permission-review-claude.json', 'history-codex.json', 'permission-review-codex.json']);
  const mine = steps.find(s => s.script === 'count-history.mjs');
  assert.deepEqual(mine.args.slice(4, 6), ['--project', 'webshop']);
  assert.deepEqual(parseArgs(['--history', 'codex']).targets, ['codex']);
});
