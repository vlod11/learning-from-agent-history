import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { personalWorkflows, workflowLabels, BUILT_IN_WORKFLOWS } from '../scripts/workflows.mjs';

const script = name => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
const node = (name, args, env = {}) => spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const scratch = prefix => mkdtempSync(join(tmpdir(), prefix));
const CANARY = 'PRIVATE_CANARY_7731';

test('Claude transcripts count workflow labels per session', () => {
  const home = scratch('lfah-claude-');
  try {
    const dir = join(home, 'projects', 'C--demo');
    mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString();
    for (const id of ['s1', 's2']) {
      const prompt = { type: 'user', sessionId: id, cwd: 'C:/demo', timestamp: ts, message: { content: `Please fix the crash in checkout ${CANARY}` } };
      writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(prompt) + '\n');
    }
    const run = node('count-history.mjs', ['--agent', 'claude', '--since', '5'], { CLAUDE_CONFIG_DIR: home, CODEX_HOME: home });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.sessions, 2);
    assert.equal(out.workflow_candidates.bug_fixing, 2);
    assert.ok(!run.stdout.includes(CANARY));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a memory list import keeps only the number of facts', () => {
  const home = scratch('lfah-import-');
  try {
    const file = join(home, 'memory.md');
    writeFileSync(file, `- Prefers short answers ${CANARY}\n- Works in Python\n* ok\n1. Lives in a city\n`);
    const run = node('count-history.mjs', ['--import', file], { CODEX_HOME: home });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.source, 'import:md');
    assert.equal(out.imported_statement_count, 3);
    assert.ok(!run.stdout.includes(CANARY) && !run.stdout.includes('Python'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a ChatGPT export counts conversations as sessions and refuses other JSON', () => {
  const home = scratch('lfah-chatgpt-');
  try {
    const now = Date.now() / 1000;
    const convo = id => ({ id, create_time: now, mapping: { a: { message: { author: { role: 'user' }, create_time: now, content: { parts: [`Review this pull request ${CANARY}`] } } } } });
    const file = join(home, 'conversations.json');
    writeFileSync(file, JSON.stringify([convo('c1'), convo('c2')]));
    const run = node('count-history.mjs', ['--import', file], { CODEX_HOME: home });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.sessions, 2);
    assert.equal(out.prompts, 2);
    assert.equal(out.workflow_candidates.code_review, 2);
    assert.ok(!run.stdout.includes(CANARY));
    const other = join(home, 'other.json');
    writeFileSync(other, JSON.stringify({ hello: 'world' }));
    assert.equal(node('count-history.mjs', ['--import', other], { CODEX_HOME: home }).status, 2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('personal workflow labels replace built-ins of the same name and skip bad entries', () => {
  const home = scratch('lfah-wf-');
  try {
    const file = join(home, 'workflows.json');
    writeFileSync(file, JSON.stringify({ workflows: [{ name: 'testing', topic: 'garden', action: 'plan' }, { name: 'bad', topic: '(', action: 'x' }] }));
    const warnings = [];
    assert.equal(personalWorkflows(file, m => warnings.push(m)).length, 1);
    assert.match(warnings[0], /Ignoring workflow bad/);
    const all = workflowLabels(file, () => {});
    assert.equal(all.length, BUILT_IN_WORKFLOWS.length);
    assert.equal(all.filter(([name]) => name === 'testing').length, 1);
    assert.ok(all[0][1].test('garden'));
    assert.deepEqual(personalWorkflows(join(home, 'missing.json')), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Claude inventory lists names and counts but no descriptions, headings or hook commands', () => {
  const home = scratch('lfah-inv-');
  try {
    const config = join(home, '.claude'), project = join(home, 'proj');
    mkdirSync(join(config, 'skills', 'demo'), { recursive: true });
    mkdirSync(join(config, 'agents'), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(config, 'skills', 'demo', 'SKILL.md'), `---\nname: "demo-skill"\ndescription: ${CANARY}\n---\nbody`);
    writeFileSync(join(config, 'agents', 'helper.md'), `---\nname: helper\n---\n# ${CANARY}`);
    writeFileSync(join(config, 'CLAUDE.md'), `# Rules ${CANARY}\nline two`);
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ env: { TOKEN: CANARY }, permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: `echo ${CANARY}` }] }] } }));
    const run = node('list-setup.mjs', ['--agent', 'claude', '--project', project], { CLAUDE_CONFIG_DIR: config, HOME: home, USERPROFILE: home });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.user.skills, [{ dir: 'demo', name: 'demo-skill' }]);
    assert.deepEqual(out.user.agents, [{ file: 'helper.md', name: 'helper' }]);
    assert.deepEqual(out.user.claude_md, { lines: 2 });
    assert.deepEqual(out.user.settings.keys, ['permissions', 'hooks']);
    assert.deepEqual(out.user.settings.hooks, [{ event: 'Stop', matcher: '*', type: 'command' }]);
    assert.equal(out.user.settings.env_vars, 1);
    assert.ok(!run.stdout.includes(CANARY));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('both scripts reject an unknown agent and a flag without a value', () => {
  for (const name of ['count-history.mjs', 'list-setup.mjs']) {
    assert.equal(node(name, ['--agent', 'cursor']).status, 2);
    assert.equal(node(name, ['--out']).status, 2);
  }
});

test('review page is dark-only and shows no placeholders for missing history fields', () => {
  const home = scratch('lfah-page-');
  try {
    const input = join(home, 'proposals.json'), out = join(home, 'page.html');
    writeFileSync(input, JSON.stringify({ proposals: [{ id: 'a', title: 'T', block: 'skill', change: 'new', level: 2, why: 'w', evidence: 'e', next: 'n' }] }));
    const run = node('build-review-page.mjs', ['--in', input, '--out', out, '--ledger', join(home, 'ledger.json')]);
    assert.equal(run.status, 0, run.stderr);
    const page = readFileSync(out, 'utf8');
    const visible = page.split('<script>')[0].replace(/<[^>]*>/g, ' ');
    assert.ok(!visible.includes('?'), 'no question-mark placeholders');
    assert.ok(!page.includes('class="lfah-meta"'), 'no empty facts line');
    assert.ok(!page.includes('prefers-color-scheme'), 'no light/dark switching');
    assert.ok(page.includes('color-scheme: dark'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
