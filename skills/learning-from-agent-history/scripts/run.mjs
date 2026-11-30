#!/usr/bin/env node
// Runs every setup script for one harness review into a single run folder: inventory per agent, skill map, fact
// check, then history and permission review per history agent. One failed step is recorded and the rest still run.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: run.mjs --history <agents> [--targets <agents>] [--since <days>] [--project <dir>] [--filter <text>] [--out <dir>] [--ledger <file>]
  --history  comma-separated agents whose history to read: claude, codex, antigravity
  --targets  comma-separated agents that may be changed (default: same as --history)
  --since    days of history to read (default 90)
  --project  project directory for inventory, fact check and permission review (default: current directory)
  --filter   only mine sessions whose project path contains this text (default: all projects)
  --out      run folder (default: \${CODEX_HOME:-~/.codex}/harness/runs/<timestamp>)
  --ledger   ledger to review (default: \${CODEX_HOME:-~/.codex}/harness/ledger.json). When it exists, history is also
             mined since each date on which judgeable entries last changed, and for the last 30 days.`;

const DAY = 86_400_000;
const JUDGED = new Set(["active", "accepted"]);

const AGENTS = ["claude", "codex", "antigravity"];
const here = dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv) {
  const opts = { since: "90", project: process.cwd(), filter: null, out: null, history: null, targets: null, ledger: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--help") return { help: true };
    const name = key.replace(/^--/, "");
    if (!key.startsWith("--") || !(name in opts)) throw new Error(`Unknown option ${key}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`${key} needs a value`);
    opts[name] = value;
  }
  const list = (value, label) => {
    const items = [...new Set(String(value).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean))];
    const bad = items.filter((x) => !AGENTS.includes(x));
    if (!items.length || bad.length) throw new Error(`${label} must list agents from: ${AGENTS.join(", ")}`);
    return items;
  };
  if (!opts.history) throw new Error("--history is required");
  opts.history = list(opts.history, "--history");
  opts.targets = opts.targets ? list(opts.targets, "--targets") : [...opts.history];
  if (!(Number(opts.since) > 0)) throw new Error("--since must be a positive number");
  opts.project = resolve(opts.project);
  if (opts.ledger) opts.ledger = resolve(opts.ledger);
  return opts;
}

// Which extra history passes the ledger review needs (see references/automation-levels.md, "Reviewing an entry").
// Only active or accepted entries changed 14 or more days ago are judged on usage; each is judged from its own
// `changed` date, so entries are grouped by that date. Rejected, deferred and proposed entries need no history.
export function ledgerPasses(ledger, today = new Date()) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const now = Date.parse(today.toISOString().slice(0, 10));
  const dates = new Map(), tooNew = [], notJudged = [];
  for (const entry of entries) {
    const changed = Date.parse(entry?.changed);
    if (!JUDGED.has(entry?.status)) { notJudged.push(entry?.id); continue; }
    if (!Number.isFinite(changed) || now - changed < 14 * DAY) { tooNew.push(entry?.id); continue; }
    const date = new Date(changed).toISOString().slice(0, 10);
    if (!dates.has(date)) dates.set(date, { date, days: Math.max(1, Math.ceil((now - changed) / DAY) + 1), entries: [] });
    dates.get(date).entries.push(entry.id);
  }
  return { entries: entries.length, since: [...dates.values()].sort((a, b) => a.date.localeCompare(b.date)), too_new: tooNew, not_judged: notJudged, recent_days: dates.size ? 30 : null };
}

export function plan(opts, run, passes = null) {
  const steps = [];
  const node = (script, args, out, stdout = false) => steps.push({ script, args, out, stdout });
  for (const agent of [...new Set([...opts.targets, ...opts.history])])
    node("list-setup.mjs", ["--agent", agent, "--project", opts.project, "--out", join(run, `inventory-${agent}.json`)], join(run, `inventory-${agent}.json`));
  node("skill-map.mjs", [], join(run, "skill-map.json"), true);
  node("fact-check.mjs", ["--project", opts.project], join(run, "facts.json"), true);
  for (const agent of opts.history) {
    const history = join(run, `history-${agent}.json`);
    node("count-history.mjs", ["--agent", agent, "--since", opts.since, ...(opts.filter ? ["--project", opts.filter] : []), "--out", history], history);
    node("permission-review.mjs", ["--history", history, "--project", opts.project], join(run, `permission-review-${agent}.json`), true);
  }
  const filter = opts.filter ? ["--project", opts.filter] : [];
  for (const { date, days } of passes?.since ?? [])
    for (const agent of opts.history) {
      const out = join(run, `history-since-${date}-${agent}.json`);
      node("count-history.mjs", ["--agent", agent, "--since", String(days), ...filter, "--out", out], out);
    }
  if (passes?.recent_days)
    for (const agent of opts.history) {
      const out = join(run, `history-30d-${agent}.json`);
      node("count-history.mjs", ["--agent", agent, "--since", String(passes.recent_days), ...filter, "--out", out], out);
    }
  return steps;
}

function loadJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (error) { console.error(`${error.message}\n${USAGE}`); process.exit(2); }
  if (opts.help) { console.log(USAGE); return; }
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const state = process.env.CODEX_HOME || join(homedir(), ".codex");
  const run = resolve(opts.out ?? join(state, "harness", "runs", stamp));
  mkdirSync(run, { recursive: true });
  const ledgerPath = opts.ledger ?? join(state, "harness", "ledger.json");
  const ledgerFile = existsSync(ledgerPath) ? loadJson(ledgerPath) : null;
  if (existsSync(ledgerPath) && !Array.isArray(ledgerFile?.entries)) console.error(`Ledger ${ledgerPath} could not be read; skipping the per-date history passes.`);
  const passes = Array.isArray(ledgerFile?.entries) ? ledgerPasses(ledgerFile) : null;

  const results = [];
  for (const step of plan(opts, run, passes)) {
    const started = Date.now();
    const child = spawnSync(process.execPath, [join(here, step.script), ...step.args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 600_000, windowsHide: true, cwd: opts.project });
    let ok = !child.error && child.status === 0;
    if (ok && step.stdout) {
      try { JSON.parse(child.stdout); writeFileSync(step.out, child.stdout); } catch { ok = false; }
    }
    if (ok && !existsSync(step.out)) ok = false;
    const error = ok ? null : (child.error?.message || String(child.stderr || "").trim().split(/\r?\n/)[0] || `exit ${child.status}`).slice(0, 300);
    results.push({ script: step.script, args: step.args.filter((x) => !x.includes(run)), out: step.out, ok, error, ms: Date.now() - started });
  }

  const history = Object.fromEntries(opts.history.map((agent) => {
    const h = loadJson(join(run, `history-${agent}.json`));
    if (!h) return [agent, null];
    return [agent, { sessions: h.sessions, prompts: h.prompts, active_days: h.active_days, first: h.first, last: h.last, sparse: h.sessions < 20 || h.active_days < 14, top_skills: Object.keys(h.skills || {}).slice(0, 5) }];
  }));
  const ledger_present = !!passes || opts.targets.some((agent) => loadJson(join(run, `inventory-${agent}.json`))?.ledger_present);
  const ledger_review = passes && { path: ledgerPath, ...passes };
  const summary = { run, created: new Date().toISOString(), history_agents: opts.history, target_agents: opts.targets, since_days: Number(opts.since), project: opts.project, filter: opts.filter, ledger_present, ledger_review, history, steps: results };
  writeFileSync(join(run, "run.json"), JSON.stringify(summary, null, 2));

  console.log(`Run folder: ${run}`);
  for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.script.padEnd(22)} ${r.ok ? r.out.slice(run.length + 1) : r.error}`);
  for (const [agent, h] of Object.entries(history))
    console.log(h ? `${agent}: ${h.sessions} sessions, ${h.prompts} prompts, ${h.active_days} active days${h.sparse ? " (sparse: consider Step 4 import)" : ""}` : `${agent}: no history file`);
  console.log(`Ledger present: ${ledger_present ? "yes (follow-up run: apply promotion rules first)" : "no (first run)"}`);
  if (ledger_review) {
    const dates = ledger_review.since.map((x) => `${x.date} (${x.entries.length})`).join(", ") || "none";
    console.log(`Ledger review: ${ledger_review.entries} entries; judged since ${dates}; ${ledger_review.too_new.length} too new; ${ledger_review.not_judged.length} not judged on usage (proposed, deferred, rejected or retired)`);
  }
  console.log(`Summary: ${join(run, "run.json")}`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main();
