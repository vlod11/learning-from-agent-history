// What is kept between runs: the journal, the installed files, and the judgement after 30 days.
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { source, world } from "./world.mjs";

const { due } = await source("ideas.mjs");
const { judge, share } = await source("measure.mjs");
const { gaps } = await source("run.mjs");
const { Journal } = await source("journal.mjs");
const { apply, undo } = await source("change.mjs");
const { rank } = await source("jobs.mjs");
const { repository } = await source("places.mjs");

/** The modules ask the environment where home is, so each test moves it. */
function at(t) {
  const w = world(t);
  const moved = {
    HOME: w.home,
    USERPROFILE: w.home,
    LFAH_HOME: join(w.home, "state"),
    CLAUDE_CONFIG_DIR: "",
    CODEX_HOME: "",
  };
  const before = Object.fromEntries(Object.keys(moved).map((key) => [key, process.env[key]]));
  Object.assign(process.env, moved);
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { ...w, box: join(w.home, "box") };
}
const SKILL_TEXT = "---\nname: shipping\ndescription: Ships the shop.\n---\nDo it.\n";

// ---- the journal ----

test("the journal gives each idea one state and refuses impossible steps", (t) => {
  const w = at(t);
  const journal = new Journal();
  journal.add("proposed", "ship-check", { title: "Ship check", rev: "a" });
  assert.throws(() => journal.add("installed", "ship-check"), /is proposed, so it cannot be installed/);
  journal.add("accepted", "ship-check");
  journal.add("installed", "ship-check", { undo: "x" });
  w.put("state/journal.jsonl", `${w.read("state/journal.jsonl")}not json\n`);

  const again = new Journal();
  assert.equal(again.get("ship-check").state, "installed");
  assert.equal(again.get("ship-check").history.length, 3);
  assert.equal(again.damaged, 1);
});

test("a declined idea stays away for 90 days", (t) => {
  at(t);
  const journal = new Journal();
  journal.add("proposed", "nag", { title: "Nag" }, "2026-01-01T00:00:00Z");
  journal.add("declined", "nag", {}, "2026-01-02T00:00:00Z");
  const reason = journal.quiet("nag", Date.parse("2026-02-01"));
  assert.match(reason, /turned it down on 2026-01-02; it may come back in 60 days/);
  assert.equal(journal.quiet("nag", Date.parse("2026-05-01")), null);
});

// ---- installing and taking back ----

test("install and undo restore the exact old bytes and keep hard links", (t) => {
  const w = at(t);
  const rules = "# Rules\r\n\r\n## Shell\r\n- use utf8\r\n\r\n## Other\r\n- x\r\n";
  const settings = '{\n    "model": "x",\n    "hooks": {}\n}\n';
  const claude = w.put(".claude/CLAUDE.md", rules);
  mkdirSync(join(w.home, ".codex"));
  linkSync(claude, join(w.home, ".codex", "AGENTS.md"));
  w.put(".claude/settings.json", settings);

  const changes = [
    { add: "~/.claude/CLAUDE.md", under: "## Shell", line: "- quote paths" },
    { put: "~/.claude/skills/shipping/SKILL.md", text: SKILL_TEXT },
    { set: "~/.claude/settings.json", key: ["skillOverrides", "seo-ads"], to: "name-only" },
  ];
  apply(changes, w.box);
  assert.equal(w.read(".claude/CLAUDE.md"), rules.replace("- use utf8\r\n", "- use utf8\r\n- quote paths\r\n"));
  assert.equal(w.read(".codex/AGENTS.md"), w.read(".claude/CLAUDE.md"), "the shared copy changed too");
  assert.equal(statSync(claude).nlink, 2);
  assert.equal(JSON.parse(w.read(".claude/settings.json")).skillOverrides["seo-ads"], "name-only");
  assert.match(w.read(".claude/settings.json"), /^ {4}"model"/m);

  undo(w.box);
  assert.equal(w.read(".claude/CLAUDE.md"), rules);
  assert.equal(w.read(".claude/settings.json"), settings);
  assert.ok(!existsSync(join(w.home, ".claude", "skills", "shipping")));
});

test("undo keeps edits that somebody made later", (t) => {
  const w = at(t);
  w.put(".claude/settings.json", '{\n  "model": "x"\n}\n');
  w.put(".claude/CLAUDE.md", "- a\n");
  const changes = [
    { set: "~/.claude/settings.json", key: ["skillOverrides", "seo"], to: "name-only" },
    { add: "~/.claude/CLAUDE.md", line: "- mine" },
  ];
  apply(changes, w.box);
  w.put(".claude/settings.json", { ...JSON.parse(w.read(".claude/settings.json")), theme: "dark" });
  w.put(".claude/CLAUDE.md", `${w.read(".claude/CLAUDE.md")}- theirs\n`);
  undo(w.box);
  const left = JSON.parse(w.read(".claude/settings.json"));
  assert.deepEqual(left, { model: "x", skillOverrides: {}, theme: "dark" });
  assert.equal(w.read(".claude/CLAUDE.md"), "- a\n- theirs\n");
});

test("undo refuses to throw away edits in a file that it installed", (t) => {
  const w = at(t);
  apply([{ put: "~/.claude/skills/s/SKILL.md", text: SKILL_TEXT }], w.box);
  w.put(".claude/skills/s/SKILL.md", `${SKILL_TEXT}more`);
  assert.throws(() => undo(w.box), /was edited after it was installed/);
  assert.equal(w.read(".claude/skills/s/SKILL.md"), `${SKILL_TEXT}more`);
});

test("a value taken out of a shared list comes back", (t) => {
  const w = at(t);
  const list = `${JSON.stringify({ entries: [{ include_only: ["a", "b"] }] }, null, 2)}\n`;
  const path = ".gemini/config/skills.json";
  w.put(path, list);
  apply([{ drop: `~/${path}`, value: "b" }], w.box);
  assert.deepEqual(JSON.parse(w.read(path)).entries[0].include_only, ["a"]);
  w.put(path, { entries: [{ include_only: ["a", "c"] }] });
  undo(w.box);
  assert.deepEqual(JSON.parse(w.read(path)).entries[0].include_only, ["a", "c", "b"]);
});

test("a failed install changes nothing", (t) => {
  const w = at(t);
  w.put(".claude/CLAUDE.md", "- a\n");
  const changes = [
    { add: "~/.claude/CLAUDE.md", line: "- b" },
    { put: "~/.claude/skills/bad/SKILL.md", text: "no front matter" },
  ];
  assert.throws(() => apply(changes, w.box), /Nothing was changed/);
  assert.equal(w.read(".claude/CLAUDE.md"), "- a\n");
  assert.ok(!existsSync(join(w.home, ".claude", "skills", "bad")));
});

test("credentials, permissions, hooks and unrelated files are out of reach", (t) => {
  const w = at(t);
  const refuse = (change, why) => assert.throws(() => apply([change], w.box, join(w.home, "work")), why);
  w.put(".claude/settings.json", "{}");
  refuse({ put: "~/.claude/.credentials.json", text: "x" }, /off limits/);
  refuse({ put: "~/work/.env.local", text: "x" }, /off limits/);
  refuse({ put: "~/.bashrc", text: "x" }, /not a skill/);
  refuse({ put: "~/.claude/skills/../../.ssh/config", text: "x" }, /off limits|not a skill/);
  refuse({ put: "~/.claude/settings.json", text: "{}", replace: true }, /key by key/);
  for (const key of [["permissions", "allow"], ["hooks", "Stop"], ["env", "X"], ["apiKeyHelper"]]) {
    refuse({ set: "~/.claude/settings.json", key, to: "x" }, /may not set/);
  }
  assert.equal(w.read(".claude/settings.json"), "{}");
});

test("a home folder kept in Git is not a project", (t) => {
  const w = at(t);
  w.put(".git/HEAD", "x");
  w.put("notes/a.md", "x");
  w.put("work/shop/.git/HEAD", "x");
  w.put("work/shop/src/a.js", "x");
  assert.equal(repository(join(w.home, "notes")), null);
  assert.equal(repository(join(w.home, "work", "shop", "src")), join(w.home, "work", "shop"));
});

// ---- judging after 30 days ----

test("an idea is judged by its share of the job, not by how much the person worked", () => {
  const spec = { count: "step", match: "^ssh: git pull$", want: "less", used: "ship\\.mjs" };
  const card = (id, step, trouble = []) => ({ id, steps: [[step, 1]], skills: [], trouble });
  const many = (count, step, head) => Array.from({ length: count }, (_, i) => card(`${head}${i}`, step));
  const month = (used, byHand, days = 31) => {
    const cards = [...many(used, "node ship.mjs", "u"), ...many(byHand, "ssh: git pull", "h")];
    return judge(spec, { ...share(spec, cards, cards), days });
  };
  // By count alone, a quiet month (113 runs down to 5) would look like a success and a busy one like a failure.
  assert.deepEqual(month(1, 5), { advice: "fix", why: "it did the work in 1 of 6 sessions of this job (17%)" });
  assert.deepEqual(month(30, 20), { advice: "keep", why: "it did the work in 30 of 50 sessions of this job (60%)" });
  assert.equal(month(0, 5).advice, "remove");
  assert.equal(month(1, 1), null, "two sessions say nothing yet");
  assert.match(month(0, 0, 91).why, /did not come up in this run, 91 days after the install/);
});

test("work of other jobs does not count, a use that nobody named does, a failure is not a success", () => {
  const spec = { count: "step", match: "^ssh: git pull$", want: "less", used: "ship\\.mjs" };
  const card = (id, step, trouble = []) => ({ id, steps: [[step, 1]], skills: [], trouble });
  const other = card("x", "ssh: git pull");
  const unnamed = card("n", "node ship.mjs");
  const broken = card("b", "node ship.mjs", [{ step: "node ship.mjs", fails: 2, solved: false }]);
  assert.deepEqual(share(spec, [broken], [broken, unnamed, other]), {
    done: 1,
    failed: 1,
    of: 2,
    approved: 0,
    corrected: 0,
  });
  const { why } = judge(spec, { done: 0, failed: 4, of: 4, days: 31 });
  assert.match(why, /none of the 4 sessions of this job; it was tried and failed in 4 more/);
});

test("a thing whose result is mostly corrected is not good enough, however often it is used", () => {
  const spec = { count: "step", match: "^ssh: git pull$", want: "less", used: "ship\\.mjs" };
  const reply = (about) => [{ text: "x", did: [about] }];
  const card = (id, answer) => ({ id, steps: [["node ship.mjs", 1]], skills: [], trouble: [], ...answer });
  const judged = (...answers) => {
    const cards = answers.map((answer, i) => card(`c${i}`, answer));
    return judge(spec, { ...share(spec, cards, cards), days: 31 });
  };
  const liked = { praise: reply("node ship.mjs") };
  const disliked = { fixes: reply("node ship.mjs") };
  const unrelated = { fixes: reply("npm test") };
  assert.deepEqual(judged(disliked, disliked, liked, {}), {
    advice: "fix",
    why: "it did the work in 4 of 4 sessions of this job (100%); you approved the result in 1 and corrected it in 2",
  });
  assert.equal(judged(disliked, liked, {}, {}).advice, "keep");
  assert.equal(judged(disliked, {}, {}, {}).advice, "keep", "one correction in four sessions is no verdict");
  assert.deepEqual(judged(unrelated, unrelated, unrelated), {
    advice: "keep",
    why: "it did the work in 3 of 3 sessions of this job (100%)",
  });
});

test("an idea that was kept is due again after 90 days, and a quiet month does not count against it", (t) => {
  at(t);
  const journal = new Journal();
  const install = (id, measure) => {
    journal.add("proposed", id, { title: id, rev: "a", measure }, "2026-01-01T00:00:00Z");
    journal.add("accepted", id, {}, "2026-01-01T00:00:00Z");
    journal.add("installed", id, { undo: "x" }, "2026-01-01T00:00:00Z");
    journal.add("measured", id, { value: 1, advice: "keep", why: "x" }, "2026-02-01T00:00:00Z");
    journal.add("kept", id, {}, "2026-02-02T00:00:00Z");
  };
  const spec = { count: "step", match: "x", want: "less", used: "ship\\.mjs" };
  install("ship-check", spec);
  install("hide-seo-skills", { count: "listing", want: "less" });
  const on = (day) => due(Date.parse(day)).map(({ id, again, ready }) => ({ id, again, ready }));
  assert.deepEqual(on("2026-05-02"), [{ id: "ship-check", again: true, ready: false }]);
  assert.deepEqual(on("2026-05-04"), [{ id: "ship-check", again: true, ready: true }], "the skill list is not");

  const quiet = { done: 0, of: 0, again: true };
  assert.equal(judge(spec, { ...quiet, days: 100 }), null);
  assert.match(judge(spec, { ...quiet, days: 151 }).why, /did not come up in this run, 151 days after you kept it/);

  journal.add("undone", "ship-check", {}, "2026-06-01T00:00:00Z");
  journal.add("proposed", "ship-check", {}, "2026-09-10T00:00:00Z");
  journal.add("accepted", "ship-check", {}, "2026-09-10T00:00:00Z");
  journal.add("installed", "ship-check", { undo: "y" }, "2026-09-10T00:00:00Z");
  assert.deepEqual(on("2026-10-11"), [{ id: "ship-check", again: false, ready: true }], "a new install starts over");
});

test("a better version of something already in use has to improve the number", () => {
  const spec = { count: "trouble", match: "docker", want: "less", used: "tidy-disk" };
  const facts = { done: 9, of: 10, days: 31, before: 6 };
  assert.equal(judge(spec, { ...facts, after: 6 }).advice, "keep", "new, and used in 9 of 10 sessions");
  assert.deepEqual(judge(spec, { ...facts, after: 6, already: 8 }), {
    advice: "fix",
    why: "6 before, 6 now: no clear change",
  });
  assert.equal(judge(spec, { ...facts, after: 2, already: 8 }).advice, "keep");
});

test("a rule is judged by the corrections that are left", () => {
  const spec = { count: "correction", match: "customers", want: "less" };
  const advice = (after) => judge(spec, { before: 1, after, of: 5, days: 31 }).advice;
  assert.equal(advice(0.2), "keep");
  assert.equal(advice(1), "fix");
  assert.equal(advice(2), "remove");
});

// ---- counting ----

test("a changed transcript format is told apart from a quiet month", () => {
  const seen = (cards, extra = {}) => ({
    codex: { cards, ran: cards, personal: 0, empty: 0, automatic: 0, blank: 0, ...extra },
  });
  const last = { at: "2026-01-16T10:00:00Z", days: 30, counts: seen(40) };
  assert.deepEqual(gaps(seen(25), 30, last), []);
  assert.deepEqual(gaps(seen(12), 10, last), [], "ten days are compared with ten days");
  assert.match(gaps(seen(15), 30, last)[0], /codex: 15 sessions, against about 40 for as many days on 2026-01-16/);
  assert.match(gaps(seen(0), 30, last)[0], /codex: 0 sessions/);
  assert.match(
    gaps(seen(0, { blank: 30 }), 30)[0],
    /30 recent files gave nothing.*format has probably changed/,
    "seen on the very first run too",
  );
  assert.match(
    gaps(seen(38, { ran: 3 }), 30, last)[0],
    /commands were found in 3 of 38 sessions, against 40 of 40/,
  );
  const few = { ...last, counts: seen(8) };
  assert.deepEqual(gaps(seen(3), 30, few), [], "small numbers rise and fall by themselves");
});

test("jobs are counted by the script, ranked by time and split for the test", () => {
  const card = (id, day, corrections = 0) => {
    const fixes = Array.from({ length: corrections }, () => ({ text: "no" }));
    return { id, day: `2026-01-0${day}`, minutes: 10, trouble: [], fixes, praise: [], steps: [], stops: 0 };
  };
  const cards = [
    ...[card("a1", 1), card("a2", 2), card("a3", 3)],
    ...[card("b1", 1, 9), card("b2", 2), card("b3", 4)],
    ...[card("c1", 1), card("c2", 1), card("c3", 1)],
  ];
  const job = (id, ids) => ({ id, does: "x", cards: ids, repeats: "steps" });
  const named = [
    job("alpha", ["a1", "a2", "a3"]),
    job("beta", ["b3", "b1", "b2"]),
    job("one-day", ["c1", "c2", "c3"]),
  ];
  const ranked = rank({ jobs: named }, cards);
  assert.deepEqual(
    ranked.map((entry) => [entry.id, entry.qualifies]),
    [
      ["beta", true],
      ["alpha", true],
      ["one-day", false],
    ],
  );
  assert.equal(ranked[0].lost, 18, "every correction counts, however many there are");
  assert.deepEqual([ranked[0].learn, ranked[0].held], [["b1", "b2"], ["b3"]]);
  const wrong = [job("alpha", ["zz"]), job("beta", ["a1"]), job("gamma", ["a1"])];
  assert.throws(() => rank({ jobs: wrong }, cards), /no such card: zz[^]*a1 is in both beta and gamma/);
});

test("the sessions that fit a job worst are named, and those the person approved", () => {
  const card = (id, steps, answers = {}) => ({
    ...{ id, day: `2026-01-0${id.at(-1)}`, minutes: 10, trouble: [], fixes: [], praise: [], stops: 0 },
    ...{ steps: steps.map((step) => [step, 1]), ...answers },
  });
  const cards = [
    card("a1", ["git status", "npm run deploy"], { praise: [{ text: "perfect" }] }),
    card("a2", ["git status", "npm run deploy"], { fixes: [{ text: "no" }] }),
    card("a3", ["git status", "node draw.mjs"]),
    card("a4", ["npm run deploy"], { praise: [{ text: "perfect" }] }),
  ];
  const named = (more) => ({ id: "ship", does: "x", cards: ["a1", "a2", "a3", "a4"], repeats: "commands", ...more });
  const [first] = rank({ jobs: [named()] }, cards);
  assert.deepEqual([first.looked, first.misfits], [false, ["a3"]], "git status only looks around");
  assert.deepEqual([first.learn, first.approved], [["a1", "a2", "a3"], ["a1"]], "a held-back session is not named");
  assert.deepEqual(rank({ jobs: [named({ repeats: "correction" })] }, cards)[0].misfits, ["a1", "a3", "a4"]);
  const [second] = rank({ jobs: [named({ second_look: "Looked for another system, found none" })] }, cards);
  assert.equal(second.looked, true);
  assert.throws(() => rank({ jobs: [named({ second_look: "ok" })] }, cards), /"second_look" must say what/);
});
