// Read local Codex rollouts or Antigravity text transcripts; never open binary databases.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

function* files(root, predicate) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* files(path, predicate);
    else if (entry.isFile() && predicate(path, entry.name)) yield path;
  }
}
function text(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(x => x && ['input_text', 'text'].includes(x.type) && typeof x.text === 'string').map(x => x.text).join('\n') : '';
}
function realPrompt(value) {
  let t = (Array.isArray(value) ? value.filter(x => x && ['input_text', 'text'].includes(x.type) && typeof x.text === 'string').map(x => x.text.trim()).filter(x => !/^(<|#\s*(?:AGENTS\.md instructions|environment_context)|\[Request interrupted)/i.test(x)).join('\n') : text(value)).trim();
  const request = t.match(/^<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (request) t = request[1].trim();
  return t && !/^(<|# (?:AGENTS\.md instructions|environment_context)|\[Request interrupted)/i.test(t) ? t : '';
}
// Codex and Antigravity have no Skill tool: a skill is used by reading its SKILL.md. Writes and edits are authoring,
// not use, so only read-type calls count. Only the skill folder name is kept.
const READ_COMMAND = /\b(?:Get-Content|cat|read_file|sed|type|gc|head|less|more)\b/i;
export function skillReads(text) {
  if (typeof text !== 'string' || !text) return [];
  return [...text.matchAll(/(?:^|[\\/])([\w.-]+)[\\/]+SKILL\.md\b/gi)].map(m => m[1]).filter(name => name !== 'main' && /^[\w.-]{1,80}$/.test(name));
}
export function skillsUsedBy(name, args = {}) {
  if (/^(?:read_file|view_file|read|Read)$/.test(name)) return skillReads(String(args.Path ?? args.AbsolutePath ?? args.path ?? args.file_path ?? ''));
  if (/^(?:run_command|Bash|PowerShell|shell)$/.test(name)) { const c = args.CommandLine ?? args.command ?? ''; const t = Array.isArray(c) ? c.join(' ') : String(c); return READ_COMMAND.test(t) ? skillReads(t) : []; }
  return [];
}
// Antigravity stores string arguments JSON-encoded a second time ("\"git status\\nnpm test\""), so a command's
// newlines and quotes would otherwise arrive as literal backslash sequences.
export function decodedArgs(args) {
  if (!args || typeof args !== 'object') return {};
  return Object.fromEntries(Object.entries(args).map(([key, value]) => {
    if (typeof value !== 'string' || !/^"[\s\S]*"$/.test(value)) return [key, value];
    try { const inner = JSON.parse(value); return [key, typeof inner === 'string' ? inner : value]; } catch { return [key, value]; }
  }));
}
export function readAgentLogs({ agent, root, windowStart, folderFilter, onPrompt, onToolUse }) {
  const defaults = agent === 'codex' ? [join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')] : [join(homedir(), '.gemini', 'antigravity', 'brain'), join(homedir(), '.gemini', 'antigravity-ide', 'brain')];
  const roots = root ? [root] : defaults;
  const coverage = { roots_found: roots.filter(existsSync).length, files_seen: 0, files_skipped: 0, malformed_lines: 0, untimed_records: 0, project_unknown_skipped: 0, limitations: [] };
  if (!coverage.roots_found) throw new Error(`No ${agent} history root found. Use --root to select a history directory.`);
  if (agent === 'antigravity') coverage.limitations.push('Database decoding is restricted to known protobuf user-input fields; unknown fields are counted, not guessed.', 'Database-only sessions do not provide tool-call details.');
  else coverage.limitations.push('Only session rollouts are scanned; archived sessions outside the selected root may be absent.', 'UserMessage events are used; older rollout formats without them may be incomplete.');
  const sessions = new Set();
  const transcriptSteps = new Map();
  const database = new Map();
  if (agent === 'antigravity') for (const brain of roots.filter(existsSync)) {
    const base = basename(brain).toLowerCase() === 'brain' ? dirname(brain) : brain;
    const helper = join(dirname(fileURLToPath(import.meta.url)), 'antigravity-db.py');
    let result;
    for (const python of [process.env.PYTHON, 'python', 'python3'].filter(Boolean)) {
      const run = spawnSync(python, ['-X', 'utf8', helper, base], {encoding:'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide:true});
      if (!run.error && run.status === 0) { try { result = JSON.parse(run.stdout); } catch {} break; }
    }
    if (!result) { coverage.limitations.push('SQLite helper unavailable or failed: database and project coverage incomplete.'); coverage.db_errors = (coverage.db_errors || 0) + 1; continue; }
    database.set(brain, result);
    coverage.db_errors = (coverage.db_errors || 0) + result.errors;
    coverage.db_unsupported_steps = (coverage.db_unsupported_steps || 0) + result.unsupported_steps;
  }
  function matchesProject(workspaces) {
    if (!folderFilter) return true;
    if (!Array.isArray(workspaces) || !workspaces.length) { coverage.project_unknown_skipped++; return false; }
    return workspaces.some(uri => {
      if (typeof uri !== 'string') return false;
      let path = uri; try { path = decodeURIComponent(uri); } catch {}
      return path.replaceAll('\\', '/').toLowerCase().includes(folderFilter);
    });
  }
  for (const base of roots) for (const path of files(base, (p, n) => agent === 'codex' ? /^rollout-.*\.jsonl$/.test(n) : n === 'transcript.jsonl' && /[\\/]\.system_generated[\\/]logs[\\/]transcript\.jsonl$/.test(p))) {
    coverage.files_seen++;
    const recordTool = block => onToolUse(block, path);
    let lines;
    try { if (statSync(path).mtimeMs < windowStart) continue; lines = readFileSync(path, 'utf8').split('\n'); }
    catch { coverage.files_skipped++; continue; }
    let cwd = '', active = false, isSubagent = false, knownSource = false;
    if (agent === 'codex') {
      try { const first = JSON.parse(lines[0]); cwd = String(first?.payload?.cwd || '').replaceAll('\\', '/').toLowerCase(); const source = first?.payload?.source; knownSource = typeof source === 'string' || (!!source && typeof source === 'object'); isSubagent = !!source && typeof source === 'object' && Object.hasOwn(source, 'subagent'); } catch {}
      if (folderFilter && !cwd) { coverage.project_unknown_skipped++; continue; }
      if (folderFilter && !cwd.includes(folderFilter)) continue;
    } else {
      const id = basename(dirname(dirname(dirname(path))));
      if (!matchesProject(database.get(base)?.workspaces?.[id])) continue;
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      let r; try { r = JSON.parse(line); } catch { coverage.malformed_lines++; continue; }
      const stamp = agent === 'codex' ? r.timestamp : r.created_at;
      const ms = Date.parse(stamp);
      if (!Number.isFinite(ms)) { coverage.untimed_records++; continue; }
      if (ms < windowStart) continue;
      if (agent === 'codex') {
        const p = r.payload || {};
        if (r.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type)) {
          const name = typeof p.name === 'string' && /^[\w.-]{1,100}$/.test(p.name) ? p.name : 'unknown';
          recordTool({name:`codex_call:${name}`, input:{}});
          active = true;
        }
        if (r.type === 'event_msg' && p.type === 'item_completed') {
          const item = p.item || {};
          if (item.type === 'UserMessage') {
            if (isSubagent) { coverage.subagent_user_events_excluded = (coverage.subagent_user_events_excluded || 0) + 1; continue; }
            if (!knownSource && Array.isArray(item.content) && item.content.filter(x => x?.type === 'text').length > 4) { coverage.ambiguous_user_events = (coverage.ambiguous_user_events || 0) + 1; continue; }
            const prompt = realPrompt(item.content); if (prompt) { onPrompt(prompt, stamp, path); active = true; }
          }
          else if (item.type === 'CommandExecution') {
            const command = Array.isArray(item.command) ? item.command : String(item.command || '');
            const commandText = Array.isArray(command) ? command.join(' ') : command;
            recordTool({name:'Bash', input:{command}});
            if (READ_COMMAND.test(commandText)) for (const skill of skillReads(commandText)) recordTool({name:'Skill', input:{skill}});
            active = true;
          }
          else if (item.type === 'McpToolCall') { recordTool({name:`mcp__${item.server}__${item.tool}`, input:{}}); active = true; }
          else if (item.type === 'DynamicToolCall') { recordTool({name:`dynamic:${String(item.namespace || 'unknown')}:${String(item.tool || 'unknown')}`, input:{}}); active = true; }
          else if (item.type === 'FileChange') { recordTool({name:'FileChange', input:{}}); active = true; }
        }
      } else {
        if (r.type === 'USER_INPUT') {
          const id = basename(dirname(dirname(dirname(path))));
          if (!transcriptSteps.has(id)) transcriptSteps.set(id, new Set());
          if (Number.isInteger(r.step_index)) transcriptSteps.get(id).add(r.step_index);
          const prompt = realPrompt(r.content); if (prompt) { onPrompt(prompt, stamp, `${base}:${id}`); active = true; }
        }
        if (Array.isArray(r.tool_calls)) for (const tool of r.tool_calls) if (tool && typeof tool.name === 'string') {
          const args = decodedArgs(tool.args);
          recordTool({name:tool.name, input:args});
          for (const skill of skillsUsedBy(tool.name, args)) recordTool({name:'Skill', input:{skill}});
          active = true;
        }
      }
    }
    if (active) sessions.add(path);
  }
  if (agent === 'antigravity') for (const [base, result] of database) for (const [id, entries] of Object.entries(result.database_sessions)) {
    if (!matchesProject(result.workspaces[id])) continue;
    let active = false;
    for (const entry of entries) {
      if (transcriptSteps.get(id)?.has(entry.index)) { coverage.db_matched_steps = (coverage.db_matched_steps || 0) + 1; continue; }
      if (entry.unsupported) { coverage.db_uncovered_steps = (coverage.db_uncovered_steps || 0) + 1; continue; }
      if (entry.time * 1000 < windowStart) continue;
      const prompt = realPrompt(entry.text); if (prompt) { onPrompt(prompt, new Date(entry.time * 1000).toISOString(), `${base}:${id}`); active = true; coverage.db_recovered_steps = (coverage.db_recovered_steps || 0) + 1; }
    }
    if (active && !sessions.has(join(base, id, '.system_generated', 'logs', 'transcript.jsonl'))) { sessions.add(`database:${id}`); coverage.db_only_sessions = (coverage.db_only_sessions || 0) + 1; }
  }
  return { sessions, coverage };
}
