#!/usr/bin/env node
// Reads one agent's local history (or a single export from another assistant) and writes aggregate counts only:
// sessions, active days, tool, skill and command names, fixed topic categories and workflow labels.
// Prompt text never leaves this process; nothing derived from free text is written except fixed labels.
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename, dirname, extname } from "node:path";
import { homedir } from "node:os";
import { pathUnder, checkImportFile } from "./safe-paths.mjs";
import { readAgentLogs } from "./read-agent-logs.mjs";
import { commandCategory, commandHeads } from "./commands.mjs";
import { workflowLabels } from "./workflows.mjs";
import { checkAgent, readOptions } from "./cli.mjs";

const USAGE = `count-history.mjs [--agent claude|codex|antigravity] [--root <path>] [--since <days>] [--project <text>]
                [--import <file>] [--workflows <file>] [--out <file>]
  --agent      whose history to read (default claude)
  --root       history folder for codex or antigravity, if not the usual one
  --since      how many days back to read (default 90)
  --project    keep a session only if its folder path includes this text
  --import     count an export instead of local history: conversations.json (ChatGPT, claude.ai) or a memory list in .md/.txt
  --workflows  personal workflow labels (default: \${CODEX_HOME:-~/.codex}/harness/workflows.json, if present)
  --out        write the JSON to this file instead of printing it`;

const defaultWorkflows = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "harness", "workflows.json");
const opts = readOptions(process.argv.slice(2), USAGE, { agent: "claude", root: null, since: "90", project: "", import: null, workflows: defaultWorkflows, out: null });
const agent = checkAgent(opts.agent);
const windowDays = Number(opts.since);
if (!(windowDays > 0) || !Number.isFinite(windowDays)) {
  console.error("--since must be a positive number of days");
  process.exit(2);
}
const windowStart = Date.now() - windowDays * 24 * 60 * 60 * 1000;
const folderFilter = opts.project.toLowerCase().replaceAll("\\", "/");
const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const labels = workflowLabels(opts.workflows);

// Above this length a prompt is almost certainly pasted material (a log, a diff, a document): it is counted and skipped.
const PASTED_OVER = 2000;
const KEEP_TOP = 30;
const KEEP_TOP_TERMS = 60;
const KEEP_TOP_COMMANDS = 100;

// A prompt opening with one of these words is usually the person correcting the agent.
const CORRECTION_OPENERS = [
  // English, alphabetical
  "actually", "always", "do not", "don'?t", "instead", "never", "no", "nope", "not that", "please don'?t", "stop", "wrong",
  // German, alphabetical
  "bitte nicht", "falsch", "immer", "nein", "nicht", "niemals", "stattdessen",
  // Czech, alphabetical
  "místo toho", "ne", "nechci", "nedělej", "nefunguje", "nerozumíš", "špatně", "to není", "znovu",
];
const CORRECTION_START = new RegExp(`^(${CORRECTION_OPENERS.join("|")})\\b`, "i");

// Fixed topic categories. Only the category name is counted.
const TOPIC_WORDS = {
  testing: ["test", "tests", "testing", "lint", "build", "testy", "testovat"],
  review: ["review", "audit", "check", "zkontroluj", "kontrola"],
  skills: ["skill", "skills", "harness", "agent"],
  research: ["search", "research", "find", "hledej", "vyhledej", "najdi"],
  writing: ["write", "draft", "document", "napiš", "dokument"],
  development: ["fix", "code", "implement", "bug", "oprav", "upravit"],
};
const TOPICS = Object.entries(TOPIC_WORDS).map(([topic, words]) => [topic, new RegExp(`\\b(${words.join("|")})\\b`, "iu")]);

const SHELL_TOOLS = new Set(["Bash", "PowerShell", "run_command"]);
const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

// ---- counters ----
// Keys come from tool and command names, so tallies have no prototype ("constructor" is just another key).
const tally = () => Object.create(null);
function add(counts, key) {
  if (key) counts[key] = (counts[key] ?? 0) + 1;
}
function addTo(index, key, value) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(value);
}
function largest(counts, limit = KEEP_TOP) {
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, limit));
}

const count = {
  prompts: 0, pasted: 0, promptLog: 0, corrections: 0, statements: 0,
  projects: tally(), tools: tally(), mcpServers: tally(), mcpTools: tally(), skills: tally(), slash: tally(),
  shell: tally(), rejected: tally(), blocked: tally(), subagents: tally(), topics: tally(),
};
const sessionIds = new Set();
const activeDays = new Set();
const range = { first: null, last: null };
const workflowSeen = new Map(); // label -> session ids
const shellSeen = new Map(); // command head -> session ids
const shellKinds = new Map(); // command head -> categories seen

// True when a timestamp falls in the window; records its day. Unreadable timestamps are let through uncounted.
function inWindow(stamp) {
  const ms = typeof stamp === "number" ? (stamp < 1e12 ? stamp * 1000 : stamp) : Date.parse(stamp);
  if (Number.isNaN(ms)) return true;
  if (ms < windowStart) return false;
  const day = new Date(ms).toISOString().slice(0, 10);
  activeDays.add(day);
  if (range.first === null || day < range.first) range.first = day;
  if (range.last === null || day > range.last) range.last = day;
  return true;
}

// Slash command names are kept like skill names; anything that does not look like a name becomes "other".
function slashName(raw) {
  const name = String(raw ?? "").trim().replace(/^\//, "").toLowerCase();
  return /^[a-z0-9][\w:.-]{0,63}$/.test(name) ? name : "other";
}

function onPrompt(text, stamp, sessionId) {
  if (!text || !inWindow(stamp)) return;
  count.prompts += 1;
  const tagged = /<command-name>\/?([^<]+)<\/command-name>/.exec(text);
  if (tagged) return add(count.slash, slashName(tagged[1]));
  if (text.startsWith("<")) return; // system or tool wrapper, not something the person typed
  if (text.length > PASTED_OVER) {
    count.pasted += 1;
    return;
  }
  if (sessionId) for (const [label, topic, action] of labels) if (topic.test(text) && action.test(text)) addTo(workflowSeen, label, sessionId);
  if (CORRECTION_START.test(text.trim())) count.corrections += 1;
  for (const [topic, pattern] of TOPICS) if (pattern.test(text)) add(count.topics, topic);
}

function onToolUse(call, sessionId) {
  const name = call.name ?? "";
  const viaMcp = name.startsWith("mcp__");
  add(count.tools, viaMcp ? "mcp" : name);
  if (viaMcp) {
    // A server's name may be a meaningless id, so tool names are counted as well: they show what it is for.
    const [, server, ...tool] = name.split("__");
    add(count.mcpServers, server);
    add(count.mcpTools, [server, ...tool].join(":"));
  }
  const input = call.input ?? {};
  if (name === "Skill") add(count.skills, input.skill);
  if (SHELL_TOOLS.has(name)) {
    const line = input.command ?? input.CommandLine ?? "";
    for (const head of commandHeads(line)) {
      add(count.shell, head);
      addTo(shellKinds, head, commandCategory(head, line));
      if (sessionId) addTo(shellSeen, head, sessionId);
    }
  }
  if (SUBAGENT_TOOLS.has(name)) add(count.subagents, input.subagent_type ?? "general-purpose");
}

// The typed text of a user message; messages that carry tool results are not prompts.
function typedText(content) {
  if (Array.isArray(content)) {
    return content.some((part) => part.type === "tool_result") ? "" : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  }
  return typeof content === "string" ? content : "";
}

// Parsed JSONL records; blank, partial or corrupt lines are dropped.
function jsonLines(path) {
  const records = [];
  for (const raw of readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "")) {
    try { records.push(JSON.parse(raw)); } catch { /* skipped */ }
  }
  return records;
}

const isFolder = (path) => statSync(path).isDirectory();

const outsideFilter = (folder) => folderFilter && !folder.toLowerCase().includes(folderFilter);
// Only the person saying no in a permission prompt counts as a refusal. Blocks by permission rules, auto mode, safety
// checks or hooks are counted apart; OS and network errors ("Access is denied", "[remote rejected]") are not counted.
const RULE_BLOCK = /denied by (?:the )?(?:Claude Code )?(?:auto mode classifier|a built-in Claude Code safety check|(?:your )?permission (?:rules|settings)|a (?:\w+ )?hook)|Permission to use \S+ (?:has been|was) denied/i;
const USER_REFUSAL = /doesn't want to (?:proceed|take this action)|tool use was rejected|rejected by the user|user (?:rejected|declined|denied)/i;
function refusalKind(result) {
  if (RULE_BLOCK.test(result)) return "blocked";
  return USER_REFUSAL.test(result) ? "refused" : null;
}

// ---- Claude Code transcripts: <config>/projects/<encoded folder>/<session>.jsonl ----
function readClaudeTranscripts() {
  const projects = pathUnder(claudeHome, "projects");
  if (!existsSync(projects)) return;
  const folders = readdirSync(projects).filter((name) => isFolder(pathUnder(projects, name)));
  for (const folder of folders) {
    const dir = pathUnder(projects, folder);
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".jsonl"))) {
      const path = pathUnder(dir, file);
      if (statSync(path).mtimeMs < windowStart) continue;
      const toolById = tally(); // tool_use id -> tool or "mcp:<server>", for rejected results
      for (const event of jsonLines(path)) {
        if (event.isSidechain) continue;
        const cwd = String(event.cwd ?? "").replaceAll("\\", "/");
        if (cwd && outsideFilter(cwd)) continue;
        const session = event.sessionId ?? path;
        const content = event.message?.content;
        if (event.type === "assistant" && Array.isArray(content)) {
          if (!inWindow(event.timestamp)) continue;
          for (const part of content) {
            if (part.type !== "tool_use") continue;
            onToolUse(part, session);
            toolById[part.id] = part.name?.startsWith("mcp__") ? `mcp:${part.name.split("__")[1]}` : part.name;
          }
        }
        if (event.type !== "user") continue;
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part.type !== "tool_result" || !part.is_error) continue;
            const result = typeof part.content === "string" ? part.content : JSON.stringify(part.content ?? "");
            const kind = refusalKind(result);
            if (kind) add(kind === "refused" ? count.rejected : count.blocked, toolById[part.tool_use_id] ?? "unknown");
          }
        }
        if (event.isMeta) continue;
        const text = typedText(content);
        if (!text) continue;
        sessionIds.add(session);
        add(count.projects, basename(cwd) || folder);
        onPrompt(text, event.timestamp, session);
      }
    }
  }
}

// ---- Claude Code prompt log: history.jsonl outlives transcripts, so it covers the time before the oldest one ----
function readClaudePromptLog() {
  const path = pathUnder(claudeHome, "history.jsonl");
  if (!existsSync(path)) return;
  const transcriptsStart = range.first ? Date.parse(range.first) : Infinity;
  for (const entry of jsonLines(path)) {
    if (!entry.display || entry.timestamp >= transcriptsStart) continue;
    const folder = String(entry.project ?? "").replaceAll("\\", "/");
    if (outsideFilter(folder) || entry.timestamp < windowStart) continue;
    const session = entry.sessionId ?? `${folder}:${new Date(entry.timestamp).toISOString().slice(0, 10)}`;
    sessionIds.add(session);
    add(count.projects, basename(folder));
    count.promptLog += 1;
    const slash = /^\/([\w:-]+)/.exec(entry.display);
    if (!slash) {
      onPrompt(entry.display, entry.timestamp, session);
      continue;
    }
    inWindow(entry.timestamp);
    count.prompts += 1;
    add(count.slash, slashName(slash[1]));
  }
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

// ---- exports from other assistants ----
function readImport(file) {
  let path;
  try { path = checkImportFile(file); } catch (error) { fail(error.message); }
  const raw = readFileSync(path, "utf8");
  if (!/\.json$/i.test(file)) {
    // A memory list holds a fact on each line or list item. Only how many there are is kept.
    count.statements = raw.split(/\r?\n/).filter((line) => line.replace(/^\s*([-*+]|\d+[.)])\s*/, "").trim().length >= 4).length;
    count.prompts = count.statements;
    return;
  }
  let data;
  try { data = JSON.parse(raw); } catch { fail("This .json file could not be parsed. Use the conversations.json inside the export zip, or save the memory list as .md or .txt."); }
  // Two conversation formats are understood: ChatGPT (a `mapping` tree of nodes) and claude.ai (a `chat_messages` list).
  const conversations = Array.isArray(data) ? data.filter((item) => item?.mapping || Array.isArray(item?.chat_messages)) : [];
  if (conversations.length === 0) fail("No ChatGPT or claude.ai conversations found in this JSON. Use conversations.json from one of those exports, or a .md/.txt memory list.");
  for (const conversation of conversations) {
    const session = conversation.id ?? conversation.uuid ?? sessionIds.size;
    sessionIds.add(session);
    const turns = conversation.mapping ? chatgptTurns(conversation) : claudeAiTurns(conversation);
    for (const turn of turns) onPrompt(turn.text, turn.at, session);
  }
}

// The person's turns in a ChatGPT conversation: nodes whose message author has the "user" role.
function chatgptTurns(conversation) {
  return Object.values(conversation.mapping)
    .map((node) => node?.message)
    .filter((msg) => msg?.author?.role === "user")
    .map((msg) => ({ text: (msg.content?.parts ?? []).flatMap((piece) => (typeof piece === "string" ? [piece] : [])).join("\n"), at: msg.create_time ?? conversation.create_time }));
}

// The person's turns in a claude.ai conversation: messages sent by "human".
function claudeAiTurns(conversation) {
  return conversation.chat_messages
    .filter((msg) => msg.sender === "human")
    .map((msg) => ({ text: msg.text ?? typedText(msg.content), at: msg.created_at }));
}

// ---- run ----
let coverage;
let transcriptFirst = null;
if (opts.import) readImport(opts.import);
else if (agent === "claude") {
  readClaudeTranscripts();
  transcriptFirst = range.first;
  readClaudePromptLog();
} else {
  const found = readAgentLogs({ agent, root: opts.root, windowStart, folderFilter: folderFilter, onPrompt: onPrompt, onToolUse: onToolUse });
  for (const id of found.sessions) sessionIds.add(id);
  coverage = found.coverage;
  transcriptFirst = range.first;
}

const commandUsage = Object.entries(count.shell)
  .sort((a, b) => b[1] - a[1])
  .slice(0, KEEP_TOP_COMMANDS)
  .map(([head, calls]) => [head, { calls, sessions: shellSeen.get(head)?.size ?? 0, category: commandCategory(head), categories: [...(shellKinds.get(head) ?? [])] }]);
const workflows = [...workflowSeen].map(([label, ids]) => [label, ids.size]).filter(([, sessions]) => sessions >= 2).sort((a, b) => b[1] - a[1]);

const result = {
  source: opts.import ? `import:${extname(opts.import).slice(1) || "text"}` : agent,
  window_days: windowDays,
  sessions: sessionIds.size,
  prompts: count.prompts,
  pasted_prompts: count.pasted,
  prompt_log_prompts: count.promptLog,
  transcript_first: transcriptFirst,
  first: range.first,
  last: range.last,
  active_days: activeDays.size,
  projects: largest(count.projects),
  tools: largest(count.tools),
  mcp_servers: largest(count.mcpServers),
  mcp_tools: largest(count.mcpTools),
  skills: largest(count.skills),
  slash_commands: largest(count.slash),
  bash_commands: largest(count.shell),
  rejected_tools: largest(count.rejected),
  blocked_tools: largest(count.blocked),
  subagent_types: largest(count.subagents),
  corrections: { count: count.corrections },
  terms: largest(count.topics, KEEP_TOP_TERMS),
  ...(coverage === undefined ? {} : { coverage }),
  command_usage: Object.fromEntries(commandUsage),
  workflow_candidates: Object.fromEntries(workflows),
  imported_statement_count: count.statements,
};

const json = JSON.stringify(result, null, 2);
if (opts.out) {
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, json);
  console.log(`Wrote ${opts.out}: ${result.sessions} sessions, ${result.prompts} prompts, ${result.active_days} active days (${result.first ?? "-"} to ${result.last ?? "-"}).`);
} else console.log(json);
