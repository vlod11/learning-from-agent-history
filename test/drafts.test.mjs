// From ranked jobs to a draft that has proved itself.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { RULE, SCRIPT, SCRIPT_FILES, newestRun, ready, testRule, trialFiles } from "./drafting.mjs";

// Every test has a home of its own, so they can run side by side.
describe("drafts", { concurrency: 5 }, () => {
  test("of three jobs and two look-alikes, only the three jobs qualify", async (t) => {
    const w = await ready(t);
    const qualified = Object.values(w.jobs).filter((job) => job.qualifies);
    assert.deepEqual(qualified.map((job) => job.id).sort(), ["check-shop-server", "release-notes", "sales-report"]);
    assert.match(w.named, /rename-column: 3 sessions on 1 days.*Too rare to build for: all on one day/);
    assert.match(w.named, /run-tests: 2 sessions.*Too rare to build for: only 2 sessions/);
    assert.match(w.named, /write a draft for every job where one would clearly save time/);
    assert.equal(w.jobs["check-shop-server"].held.length, 1);
  });

  test("a job needs a second look before a draft for it is accepted", async (t) => {
    const w = await ready(t);
    const run = newestRun(w);
    const { jobs } = run.read("jobs.json");
    const doubt = (id, second_look) =>
      run.put("jobs.json", { jobs: jobs.map((job) => (job.id === id ? { ...job, second_look } : job)) });
    doubt("check-shop-server");
    const { out } = await w.run(["jobs"]);
    assert.match(out, /check-shop-server: 4 sessions.*Build a script\n {3}needs a second look before you write/);
    assert.match(out, /release-notes: 3 sessions.*Build a rule\n {3}write from: /);
    w.draft("check-shop-server", SCRIPT, SCRIPT_FILES);
    const early = await w.run(["test", "check-shop-server"]);
    assert.match(early.err, /the job check-shop-server had no second look yet\. Do step 3/);
    doubt("check-shop-server", "Looked for another server, all four are about the shop");
    await w.run(["jobs"]);
    assert.match((await w.run(["test", "check-shop-server"])).out, /passed/);
  });

  test("a held-back session stays closed until the draft is finished, and then freezes it", async (t) => {
    const w = await ready(t);
    const [held] = w.jobs["release-notes"].held;
    const open = () => w.run(["cards", "--id", held, "--for-test", "release-notes"]);
    const plan = () => w.run(["test", "release-notes"]);

    assert.match((await w.run(["cards", "--id", held])).err, /held back for the test/);
    w.draft("release-notes", { ...RULE, from: [held] });
    assert.match((await plan()).err, /held back for the test and may not be used to write the draft/);

    w.draft("release-notes", { ...RULE, title: "" });
    const early = await open();
    assert.match(early.err, /freezes release-notes, so finish the draft first:\n- title is missing/);
    assert.equal(early.out, "", "and nothing of it was shown");

    w.draft("release-notes", RULE, trialFiles([held]));
    assert.match((await open()).out, /person: no, write it for customers/);
    const { out } = await plan();
    assert.match(out, /ready to test: 3 tasks x 3 runs x 2 .* = 18 runs, about \$2\.70 /);
    assert.match(out, /No new run starts once \$3 is reached, but up to 3 [^]*ask the person/);

    w.draft("release-notes", { ...RULE, changes: [{ ...RULE.changes[0], line: "- Peeked." }] });
    assert.match((await plan()).err, /changed after its held-back sessions were opened/);
  });

  test("a script has to pass a check that an empty script fails", async (t) => {
    const w = await ready(t);
    const tried = (files) => {
      w.draft("check-shop-server", SCRIPT, { ...SCRIPT_FILES, ...files });
      return w.run(["test", "check-shop-server"]);
    };
    const broken = await tried({ "files/status.mjs": "process.exit(3)" });
    assert.match(broken.err, /own check fails/);
    assert.equal(broken.code, 2);

    const useless = await tried({ "trial/check.mjs": "" });
    assert.match(useless.out, /is dropped: the check also passes with an empty script/);
    assert.equal(useless.code, 1);

    const { out } = await tried({});
    assert.match(
      out,
      /Before: \d+(?:\.\d)? per session of this job, found in 4 of its 4 sessions \(minutes lost .*\(systemctl\)\)\n/,
      "the number to beat is shown before the review",
    );
    assert.match(out, /\nCounted: ssh: systemctl status \d+\n/);
    assert.match(out, /passed/);
    assert.doesNotMatch(out, /already matches/);
  });

  test("a number that cannot be compared later is refused, and a doubtful one is pointed out", async (t) => {
    const w = await ready(t);
    const tried = async (measure) => {
      const body = { ...SCRIPT, measure: { count: "step", match: "journalctl", want: "less", ...measure } };
      w.draft("check-shop-server", body, SCRIPT_FILES);
      const { out, err } = await w.run(["test", "check-shop-server"]);
      return out + err;
    };
    assert.match(
      await tried({}),
      /measure\.used is missing: a regular expression for status\.mjs or shop-status/,
    );
    assert.match(
      await tried({ used: "stats\\.mjs" }),
      /measure\.used does not match status\.mjs or shop-status, so it would always look unused/,
    );
    assert.match(
      await tried({ used: "status", match: "monthly\\.py" }),
      /finds nothing in the 4 sessions of this job/,
      "the sales report runs it, this job does not",
    );
    assert.match(
      await tried({ used: "status" }),
      /Counted: ssh: journalctl 4\n[^]*measure\.used \(status\) already matches 4 of these sessions[^]*passed/,
      "systemctl status is not the new script",
    );
    assert.match((await w.run(["review", "--text"])).out, /Checked again after 30 days\./);
    assert.equal(w.journal().at(-1).already, 4, "and this is remembered for the day it is measured");
  });

  test("a test that stops early records nothing", async (t) => {
    const w = await ready(t);
    const { err, code } = await testRule(w, "logged-out");
    assert.match(err, /stopped early \(auth_failed\).*No result was recorded/);
    assert.equal(code, 2);
    assert.ok(!existsSync(join(w.home, "state", "journal.jsonl")));
  });

  test("a rule that does nothing is dropped for good", async (t) => {
    const w = await ready(t);
    assert.match((await testRule(w, "useless")).out, /is dropped: no clear difference/);
    assert.match((await testRule(w, "helps")).err, /failed its test in this run/, "rewriting it does not help");
  });

  test("a rule that harms one task is dropped, one that helps passes", async (t) => {
    const [first, second] = await Promise.all([ready(t), ready(t)]);
    assert.match((await testRule(first, "harms")).out, /is dropped: worse with the draft on: two/);
    assert.match((await testRule(second, "helps")).out, /passed: 0% without, 100% with/);
  });

  test("drafts that are too big, unnamed or out of bounds are sent back before any test", async (t) => {
    const w = await ready(t);
    const errors = async (body, files) => {
      w.draft("check-shop-server", { ...SCRIPT, ...body }, { ...SCRIPT_FILES, ...files });
      return (await w.run(["test", "check-shop-server"])).err;
    };
    const about = SCRIPT_FILES["files/SKILL.md"];
    const plus = (change) => ({ changes: [...SCRIPT.changes, change] });

    assert.match(await errors({}, { "files/SKILL.md": about + "word ".repeat(700) }), /words; 600 is the most/);
    assert.match(
      await errors({}, { "files/SKILL.md": about.replace("Run `node status.mjs`", "Good luck") }),
      /nothing tells the agent that status\.mjs exists/,
    );
    assert.match(
      await errors(plus({ put: "~/.claude/.credentials.json", text: "{}" })),
      /nothing tells the agent that \.credentials\.json exists/,
    );
    assert.match(
      await errors(plus({ put: "~/.claude/notes.md", text: "x" })),
      /Refusing to write ~\/\.claude\/notes\.md/,
    );
    assert.match(await errors({ job: "rename-column", from: ["x"] }), /not a job that qualified/);
    assert.match(await errors({ measure: { count: "vibes" } }), /measure\.count must be one of/);
    assert.match(await errors({ measure: { count: "listing", want: "less" } }), /"listing" is for hiding skills/);
  });
});
