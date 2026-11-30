#!/usr/bin/env node
// Takes stock of what an agent already has installed, for one user and one project folder. The output holds names,
// counts and redacted locations only: no descriptions, instruction headings, hook commands, config values,
// credentials, memory contents or ledger contents.
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { pathUnder } from "./safe-paths.mjs";
import { scrub } from "./scrub.mjs";
import { checkAgent, readOptions } from "./cli.mjs";

const USAGE = `list-setup.mjs --agent claude|codex|antigravity [--project <dir>] [--out <file>]
  --project  project folder to inspect (default: the working directory)
  --out      write the JSON to this file instead of printing it`;
const opts = readOptions(process.argv.slice(2), USAGE, { agent: "claude", project: process.cwd(), out: null });
const agent = checkAgent(opts.agent);
const project = resolve(opts.project);
const home = homedir();

// ---- guarded readers: every path is built from a known root plus checked name segments ----

function guarded(base, ...parts) {
  try { return pathUnder(base, ...parts); } catch { return null; }
}

function textAt(base, ...parts) {
  const path = guarded(base, ...parts);
  return path && existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null;
}

// Parsed JSON, null when the file is missing, or { unreadable: true } when it does not parse.
function jsonAt(base, ...parts) {
  const raw = textAt(base, ...parts);
  if (raw !== null) {
    try { return JSON.parse(raw); } catch { return { unreadable: true }; }
  }
  return null;
}

function isDir(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

// The `name:` value from a Markdown file's front matter, with one pair of surrounding quotes removed.
function declaredName(base, ...parts) {
  const text = (textAt(base, ...parts) ?? "").replaceAll("\r\n", "\n");
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  const line = front && /^name:\s*(.*)$/m.exec(front);
  if (!line) return undefined;
  let value = line[1];
  if (/^['"]/.test(value)) value = value.slice(1);
  if (/['"]$/.test(value)) value = value.slice(0, -1);
  return value.trim();
}

/** Subfolders of `base/sub` that hold a SKILL.md, as { dir, name }. */
function skillFolders(base, sub) {
  const dir = guarded(base, sub);
  if (!dir || !existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir)) {
    const folder = guarded(dir, entry);
    if (folder && isDir(folder) && existsSync(join(folder, "SKILL.md"))) found.push({ dir: entry, name: declaredName(folder, "SKILL.md") });
  }
  return found;
}

/** Markdown files directly inside `base/sub`, as { file, name }. */
function markdownFiles(base, sub) {
  const dir = guarded(base, sub);
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir).filter((entry) => entry.endsWith(".md") && guarded(dir, entry)).map((entry) => ({ file: entry, name: declaredName(dir, entry) }));
}

// ---- Claude Code ----

const SECRET_SETTING_KEYS = new Set(["env", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport"]);

// Every configured hook as { event, matcher, type }; the command it runs is left out.
const hookList = (hooksByEvent) =>
  Object.entries(hooksByEvent ?? {}).flatMap(([event, groups]) =>
    (groups ?? []).flatMap((group) => (group.hooks ?? []).map((hook) => ({ event, matcher: group.matcher ?? "*", type: hook.type }))),
  );

const ruleCount = (list) => list?.length ?? 0;

function describeSettings(base, ...parts) {
  const file = jsonAt(base, ...parts);
  if (!file) return null; // missing file (or JSON that is just null/false)
  if (file.unreadable) return { unreadable: true };
  const access = file.permissions ?? {};
  const plugins = file.enabledPlugins ?? {};
  return {
    keys: Object.keys(file).filter((name) => !SECRET_SETTING_KEYS.has(name)),
    hooks: hookList(file.hooks),
    permissions: { allow: ruleCount(access.allow), ask: ruleCount(access.ask), deny: ruleCount(access.deny), defaultMode: access.defaultMode },
    enabled_plugins: Object.keys(plugins).filter((plugin) => plugins[plugin]),
    env_vars: Object.keys(file.env ?? {}).length,
  };
}

// Server name and transport only: arguments, env and headers often carry tokens.
const transportOf = (config) => config.type ?? (config.url ? "http" : "stdio");
const serverList = (servers) => Object.entries(servers ?? {}).map(([name, config]) => ({ name, type: transportOf(config) }));

function lineCount(base, ...parts) {
  const text = textAt(base, ...parts);
  return text === null ? null : { lines: text.split(/\r?\n/).length };
}

function claudeInventory() {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  const state = jsonAt(home, ".claude.json");
  const projectState = Object.entries(state?.projects ?? {}).find(([path]) => resolve(path) === project)?.[1];
  // Claude Code keeps per-project data in a folder named after the project path, every non-alphanumeric as "-".
  const memoryDir = `projects/${project.replace(/[^a-zA-Z0-9]/g, "-")}/memory`;
  return {
    project: scrub(project),
    user: {
      claude_md: lineCount(config, "CLAUDE.md"),
      settings: describeSettings(config, "settings.json"),
      skills: skillFolders(config, "skills"),
      agents: markdownFiles(config, "agents"),
      commands: markdownFiles(config, "commands"),
      output_styles: markdownFiles(config, "output-styles"),
      scheduled_tasks: skillFolders(config, "scheduled-tasks"),
      mcp_servers: serverList(state?.mcpServers),
    },
    project_level: {
      claude_md: lineCount(project, "CLAUDE.md") ?? lineCount(project, ".claude", "CLAUDE.md"),
      settings: describeSettings(project, ".claude", "settings.json"),
      settings_local: describeSettings(project, ".claude", "settings.local.json"),
      skills: skillFolders(project, ".claude/skills"),
      agents: markdownFiles(project, ".claude/agents"),
      commands: markdownFiles(project, ".claude/commands"),
      mcp_servers: [...serverList(jsonAt(project, ".mcp.json")?.mcpServers), ...serverList(projectState?.mcpServers)],
    },
    memory: markdownFiles(config, memoryDir).filter((entry) => entry.file !== "MEMORY.md"),
  };
}

// ---- Codex and Antigravity ----

const LAYOUTS = {
  codex: (root) => ({
    userSkills: [join(root, "skills"), join(home, ".agents", "skills")],
    instructionFiles: [join(root, "AGENTS.md"), join(project, "AGENTS.md")],
    ruleDirs: [join(root, "rules"), join(project, ".agents", "rules")],
    plugins: join(root, "plugins", "cache"),
    ledgerRoot: root,
  }),
  antigravity: (root) => ({
    userSkills: [join(root, "config", "skills"), join(root, "antigravity", "skills")],
    instructionFiles: ["AGENTS.md", "GEMINI.md", "config/AGENTS.md", "config/GEMINI.md"].map((name) => join(root, name)).concat([join(project, "AGENTS.md"), join(project, "GEMINI.md")]),
    ruleDirs: [join(root, "config", "rules"), join(project, ".agents", "rules")],
    plugins: join(root, "config", "plugins"),
    ledgerRoot: join(root, "antigravity"),
  }),
};

const skillsIn = (dirs) => dirs.flatMap((dir) => skillFolders(dir, ".").map((skill) => ({ name: skill.name || skill.dir, location: scrub(dir) })));

// Any folder called "skills" below the plugin directory, at most ten levels down.
function pluginSkills(dir, depth = 0) {
  if (depth > 9 || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
    .flatMap((entry) => (entry.name === "skills" ? skillsIn([join(dir, entry.name)]) : pluginSkills(join(dir, entry.name), depth + 1)));
}

// AGENTS.md or GEMINI.md in the project folder and every folder above it.
function inheritedInstructions() {
  const found = [];
  for (let dir = project; ; dir = dirname(dir)) {
    for (const name of ["AGENTS.md", "GEMINI.md"]) if (existsSync(join(dir, name))) found.push(scrub(join(dir, name)));
    if (dirname(dir) === dir) return found;
  }
}

function mcpNames(root) {
  if (agent === "codex") {
    const config = join(root, "config.toml");
    if (!existsSync(config)) return [];
    return [...readFileSync(config, "utf8").matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]\s*$/gm)].map((match) => ({ name: match[1] }));
  }
  const names = [];
  for (const config of [join(root, "antigravity", "mcp_config.json"), join(root, "config", "mcp_config.json"), join(project, ".mcp.json")]) {
    if (!existsSync(config)) continue;
    try { names.push(...Object.keys(JSON.parse(readFileSync(config, "utf8")).mcpServers || {}).map((name) => ({ name, source: scrub(config) }))); } catch { /* unreadable config: skipped */ }
  }
  return names;
}

function otherInventory() {
  const root = agent === "codex" ? process.env.CODEX_HOME || join(home, ".codex") : join(home, ".gemini");
  const layout = LAYOUTS[agent](root);
  const ruleFiles = layout.ruleDirs.flatMap((dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => scrub(join(dir, entry.name))) : []));
  return {
    ledger_present: !!jsonAt(layout.ledgerRoot, "harness", "ledger.json"),
    agent,
    project: scrub(project),
    user: { skills: skillsIn(layout.userSkills) },
    project_level: { skills: skillsIn([join(project, ".agents", "skills"), join(project, ".codex", "skills")]) },
    plugin_skills: pluginSkills(layout.plugins),
    mcp_servers: mcpNames(root),
    inherited_instruction_files: inheritedInstructions(),
    rule_files: ruleFiles,
    rules: layout.instructionFiles.filter((path) => existsSync(path)).map((path) => ({ path: scrub(path) })),
    limitations: ["Installed plugin cache can include inactive versions; system configuration and dynamically supplied tools may be missing."],
  };
}

const json = JSON.stringify(agent === "claude" ? claudeInventory() : otherInventory(), null, 2);
if (opts.out) {
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, json);
  console.log(`Wrote ${opts.out}: ${agent} inventory (partial).`);
} else console.log(json);
