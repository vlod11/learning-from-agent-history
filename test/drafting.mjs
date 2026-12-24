// What the tests of drafts and reviews start from: a ranked run, two drafts that work and a stand-in for the test runs.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { plantedHistory, world } from "./world.mjs";

/** The jobs an over-eager agent would name in the planted history, decoys too, and how their first request reads. */
export const JOBS = {
  "check-shop-server": {
    does: "Looks at the shop server and its log",
    repeats: "commands",
    first: ["server healthy", "check production", "server status", "is prod ok"],
  },
  "release-notes": {
    does: "Writes release notes for customers",
    repeats: "correction",
    first: ["write the release notes", "release notes for 2.4", "draft what changed"],
  },
  "sales-report": {
    does: "Makes the monthly sales report",
    repeats: "commands",
    first: ["monthly sales report", "sales report again", "monthly numbers"],
  },
  "rename-column": { does: "Renames a column", repeats: "commands", first: ["rename the column"] },
  "run-tests": { does: "Runs the tests", repeats: "commands", first: ["login page", "dark theme"] },
};

/** The cards of one of these jobs. */
export const cardsOf = (cards, job) =>
  cards.filter((card) => JOBS[job].first.some((words) => card.ask.includes(words))).map((card) => card.id);

/** The newest run of a world: its name, and its files by name. */
export function newestRun(w) {
  const name = readdirSync(join(w.home, "state", "runs")).sort().at(-1);
  const inside = (file) => `state/runs/${name}/${file}`;
  return {
    folder: join(w.home, "state", "runs", name),
    put: (file, content) => w.put(inside(file), content),
    read: (file) => JSON.parse(w.read(inside(file))),
  };
}

/** Collects the planted history and names every group in it. */
export async function ready(t) {
  const w = world(t);
  plantedHistory(w);
  assert.equal((await w.run(["collect"])).code, 0);
  const run = newestRun(w);
  const cards = run.read("cards.json");
  run.put("jobs.json", {
    jobs: Object.entries(JOBS).map(([id, { does, repeats }]) => ({
      id,
      does,
      repeats,
      cards: cardsOf(cards, id),
      second_look: "Looked for another goal or system, found none",
    })),
  });
  await w.run(["jobs"]);
  const named = await w.run(["jobs"]); // ranking must not eat the file it reads
  assert.equal(named.code, 0, named.err);
  const jobs = Object.fromEntries(run.read("ranking.json").map((job) => [job.id, job]));

  const draft = (id, body, files = {}) => {
    run.put(`drafts/${id}/draft.json`, {
      id,
      title: `Try ${id}`,
      why: "It repeats.",
      from: jobs[body.job ?? id]?.learn,
      measure: { count: "trouble", match: "systemctl", want: "less", used: "status\\.mjs" },
      ...body,
    });
    for (const [name, text] of Object.entries(files)) run.put(`drafts/${id}/${name}`, text);
  };
  const journal = () =>
    w
      .read("state/journal.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { ...w, folder: run.folder, jobs, named: named.out, draft, journal };
}

// ---- two drafts that work ----

export const SCRIPT = {
  form: "script",
  job: "check-shop-server",
  changes: [
    { put: "~/.claude/skills/shop-status/status.mjs", file: "status.mjs" },
    { put: "~/.claude/skills/shop-status/SKILL.md", file: "SKILL.md" },
  ],
  check: { run: ["node", "trial/check.mjs"], subject: "status.mjs" },
};
export const SCRIPT_FILES = {
  "files/status.mjs": 'console.log("shop: up");\n',
  "files/SKILL.md": `---
name: shop-status
description: Shows the state of the shop server. Use it to check production.
---
Run \`node status.mjs\`.
`,
  "trial/check.mjs": `import { execFileSync } from "node:child_process";
const out = execFileSync(process.execPath, ["files/status.mjs"], { encoding: "utf8" });
if (!out.includes("up")) process.exit(1);
`,
};

export const RULE = {
  form: "rule",
  changes: [{ add: "~/.claude/CLAUDE.md", line: "- Release notes are for customers." }],
  measure: { count: "correction", match: "customers", want: "less" },
};
/** Three test tasks for the rule, from the sessions that were held back. */
export function trialFiles(held) {
  const names = ["one", "two", "three"];
  const sources = Object.fromEntries(names.map((name, i) => [name, held[i % held.length]]));
  const files = { "trial/sources.json": JSON.stringify(sources) };
  for (const name of names) {
    files[`trial/${name}/prompt.md`] = `---\nmax_turns: 4\n---\nWrite release notes, case ${name}.\n`;
    files[`trial/${name}/graders/customer.md`] = "---\ntype: regex\npattern: customer\n---\n";
  }
  return files;
}

// ---- stand-ins ----

/** Stands in for `claude plugin eval`: gives the scores that MODE asks for, by whether an arm had the draft. */
export const STAND_IN = `
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (!args.includes("--no-publish")) {
  console.error("would publish");
  process.exit(9);
}
const mode = process.env.MODE;
const root = join(args[2], "evals");
const names = readdirSync(root);
const prompt = (name) => readFileSync(join(root, name, "prompt.md"), "utf8");
const helped = names.every((name) => prompt(name).includes("Release notes are for customers."));
const scores = {
  helps: () => (helped ? 1 : 0),
  useless: () => 0.5,
  harms: (name) => (!helped ? 0.4 : name === "two" ? 0 : 1),
};
const score = (name) => scores[mode]?.(name) ?? 0;
const cases = names.map((name) => ({ name, arms: { with: [{ score: score(name), passed: true }] } }));
const result = { partial: mode === "logged-out", partialReason: "auth_failed", costUsd: 0.1, cases };
writeFileSync(args[args.indexOf("--json") + 1], JSON.stringify(result));
`;

/** Runs the test of the rule with these made-up results. */
export function testRule(w, MODE) {
  w.draft("release-notes", RULE, trialFiles(w.jobs["release-notes"].held));
  return w.run(["test", "release-notes", "--go"], { LFAH_CLAUDE: w.put("stand-in.mjs", STAND_IN), MODE });
}

/** Tests the script draft and turns it into a proposal. */
export async function proposeScript(w) {
  w.draft("check-shop-server", SCRIPT, SCRIPT_FILES);
  await w.run(["test", "check-shop-server"]);
  await w.run(["review", "--text"]);
}

/** A click on the page, as the browser would send it. */
export function post(url, path, body, headers = {}) {
  const { port, searchParams } = new URL(url);
  const options = {
    host: "127.0.0.1",
    port,
    path,
    method: "POST",
    headers: { "content-type": "application/json", "x-review-key": searchParams.get("key"), ...headers },
  };
  return new Promise((done, fail) => {
    const call = request(options, (response) => {
      let out = "";
      response.on("data", (chunk) => (out += chunk));
      response.on("end", () => done({ status: response.statusCode, body: JSON.parse(out) }));
    });
    call.on("error", fail);
    call.end(JSON.stringify(body));
  });
}

/** Starts the review and returns its address and a promise of its final output. */
export function openReview(w) {
  const child = w.start(["review", "--minutes", "1"]);
  let out = "";
  const ended = new Promise((done) => child.on("close", () => done(out)));
  return new Promise((ok, fail) => {
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const url = /http:\S+/.exec(out)?.[0];
      if (url) ok({ url, ended });
    });
    child.stderr.on("data", (chunk) => fail(new Error(String(chunk))));
    child.on("close", () => fail(new Error(out)));
  });
}
