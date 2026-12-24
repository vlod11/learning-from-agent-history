// Does the draft help? Scripts run their own check, once as written and once emptied. Instructions are tried on real
// tasks with the draft and without it (or with the version they replace), through `claude plugin eval`.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { kindOf, targetOf } from "./change.mjs";
import { expand } from "./places.mjs";
import { MINUTE } from "./time.mjs";

/** Average score a draft has to add. One lucky run out of nine is worth 0.11. */
export const MARGIN = 0.15;
/** Runs going at the same time. The limit is only checked before a run starts, so this many can still end above it. */
export const AT_ONCE = 3;
/** What to expect for one run. The first real test took $2.41 for 18 runs. */
export const RUN_USD = 0.15;

const mean = (list) => list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);
const cents = (value) => Math.round(value * 100) / 100;
const percent = (value) => `${Math.round(value * 100)}%`;
/** The end of what a program printed, where the reason for a failure usually is. */
const lastWords = (run) => `${run.stdout}\n${run.stderr}`.trim().slice(-600);

/** Scores run from 0 to 1, by task. A draft passes when it is better overall and worse on no task. */
export function verdict(withDraft, without) {
  const names = Object.keys(withDraft);
  const on = (name) => mean(withDraft[name]);
  const off = (name) => mean(without[name] ?? []);
  const better = mean(names.map(on));
  const base = mean(names.map(off));
  const answer = (passed, why) => ({ passed, with: cents(better), without: cents(base), why });

  const worse = names.filter((name) => on(name) < off(name) - 1e-9);
  if (worse.length) return answer(false, `worse with the draft on: ${worse.join(", ")}`);
  if (base > 1 - MARGIN) return answer(false, "the agent already does this well without it");
  if (better - base < MARGIN) return answer(false, "no clear difference");
  return answer(true, `${percent(base)} without, ${percent(better)} with`);
}

function inTemp(work) {
  const dir = mkdtempSync(join(tmpdir(), "lfah-"));
  try {
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCheck(folder, { run: [command, ...args], subject }, { emptied }) {
  return inTemp((dir) => {
    for (const part of ["files", "trial"]) {
      if (existsSync(join(folder, part))) cpSync(join(folder, part), join(dir, part), { recursive: true });
    }
    const script = join(dir, "files", subject);
    if (!existsSync(script)) throw new Error(`check.subject is not in files/: ${subject}`);
    if (emptied) writeFileSync(script, "");
    const run = spawnSync(command === "node" ? process.execPath : command, args, {
      cwd: dir,
      encoding: "utf8",
      timeout: 2 * MINUTE,
      windowsHide: true,
    });
    return { ok: !run.error && run.status === 0, text: run.error?.message ?? lastWords(run) };
  });
}

export function tryScript(folder, draft) {
  const real = runCheck(folder, draft.check, { emptied: false });
  if (!real.ok) throw new Error(`Its own check fails, so there is nothing to judge yet:\n${real.text}`);
  if (runCheck(folder, draft.check, { emptied: true }).ok) {
    const why = "the check also passes with an empty script, so it proves nothing";
    return { passed: false, with: 1, without: 1, why };
  }
  return { passed: true, with: 1, without: 0, why: "its check passes, and fails when the script is emptied" };
}

function put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A task as the test runs it: it may always load a skill, and starts with the text to try, if there is any. */
function taskText(text, preface) {
  const [, front = "", body = text] = /^---\r?\n([^]*?)\r?\n---\r?\n([^]*)$/.exec(text) ?? [];
  const withSkill = (all, list) =>
    /\bSkill\b/.test(list) ? all : `allowed_tools: [${[list.trim(), "Skill"].filter(Boolean).join(", ")}]`;
  const header = /^allowed_tools:/m.test(front)
    ? front.replace(/^allowed_tools:\s*\[(.*)\]/m, withSkill)
    : `${front}\nallowed_tools: [Read, Glob, Grep, Skill]`;
  return `---\n${header.trim()}\n---\n${preface ? `${preface}\n\n` : ""}${body.trimStart()}`;
}

/** Builds one arm: a small plugin with the tasks and, if there is one, the skill text to try. */
function buildArm(dir, { root, names, skill = {}, preface }) {
  const plugin = { name: "draft-trial", version: "0.0.0", description: "Temporary" };
  put(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify(plugin));
  for (const [path, text] of Object.entries(skill)) put(join(dir, "skills", path), text);
  for (const name of names) {
    const task = join(dir, "evals", name);
    cpSync(join(root, name), task, { recursive: true });
    const prompt = join(task, "prompt.md");
    writeFileSync(prompt, taskText(readFileSync(prompt, "utf8"), preface));
  }
}

/** The two arms of a draft. Rules and notes are always in the agent's context, so they go in front of the task. */
export function arms(draft) {
  const puts = draft.changes.filter((change) => kindOf(change) === "put");
  const skill = puts.find((change) => basename(targetOf(change)) === "SKILL.md");
  if (!skill) {
    const lines = draft.changes.filter((change) => kindOf(change) === "add").map((change) => change.line);
    const text = [...lines, ...puts.map((change) => change.text)].join("\n");
    return { with: { preface: `Standing instructions:\n${text}` }, without: {} };
  }
  const home = dirname(expand(targetOf(skill)));
  const files = {};
  const old = {};
  for (const change of puts) {
    const path = expand(targetOf(change));
    if (!path.startsWith(home)) continue;
    const inside = `${basename(home)}/${path.slice(home.length + 1).replaceAll("\\", "/")}`;
    files[inside] = change.text;
    if (change.replace && existsSync(path)) old[inside] = readFileSync(path, "utf8");
  }
  return { with: { skill: files }, without: { skill: old } };
}

function claude(args, cwd) {
  // An agent that starts another one hands down its own session variables, which confuse the child.
  const own = /^(?:CLAUDECODE|CLAUDE_CODE_.*|AI_AGENT)$/;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !own.test(key)));
  const options = { cwd, env, encoding: "utf8", windowsHide: true, timeout: 60 * MINUTE };
  const standIn = process.env.LFAH_CLAUDE; // only the tests set this
  return standIn ? spawnSync(process.execPath, [standIn, ...args], options) : spawnSync("claude", args, options);
}

/** Runs the tasks of one arm. Returns { cost, scores } with the scores by task. */
function runArm(dir, side, { runs, maxUsd, ...content }) {
  const place = join(dir, side);
  const out = join(dir, `${side}.json`);
  buildArm(place, content);
  const args = ["plugin", "eval", place, "--ablation", "none", "--no-publish", "--trust-plugin"];
  args.push("--runs", String(runs), "--concurrency", String(AT_ONCE), "--max-cost-usd", String(maxUsd));
  args.push("--output-dir", join(dir, `${side}-results`), "--json", out);
  const run = claude(args, place);
  if (run.error) throw new Error(`Could not start Claude Code: ${run.error.message}`);
  if (!existsSync(out)) throw new Error(`The test did not run: ${lastWords(run)}`);

  const { cases = [], partial, partialReason = "error", costUsd = 0 } = JSON.parse(readFileSync(out, "utf8"));
  const failed = cases.flatMap((item) => item.arms?.with ?? []).find((one) => one.error);
  if (partial || failed) {
    const detail = failed ? `: ${failed.error}` : "";
    throw new Error(`The test stopped early (${partialReason})${detail}. No result was recorded.`);
  }
  const scores = Object.fromEntries(cases.map((item) => [item.name, item.arms.with.map((one) => one.score)]));
  return { cost: costUsd, scores };
}

export function tryInstructions(draft, { root, names }, { runs = 3, maxUsd = 3 } = {}) {
  return inTemp((dir) => {
    const sides = arms(draft);
    const go = (side) => runArm(dir, side, { root, names, runs, maxUsd: maxUsd / 2, ...sides[side] });
    const on = go("with");
    const off = go("without");
    return {
      ...verdict(on.scores, off.scores),
      runs,
      cost_usd: cents(on.cost + off.cost),
      scores: { with: on.scores, without: off.scores },
    };
  });
}
