// The person's side: the review, installing, taking back and measuring after 30 days.
import assert from "node:assert/strict";
import { existsSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  RULE,
  SCRIPT,
  SCRIPT_FILES,
  cardsOf,
  newestRun,
  openReview,
  post,
  proposeScript,
  ready,
  testRule,
} from "./drafting.mjs";
import { DAY, world } from "./world.mjs";

/** Puts skills on the shelf that are old enough to count as unused. */
function shelve(w, names) {
  const old = new Date(Date.now() - 60 * DAY);
  for (const name of names) {
    const about = "About it. ".repeat(20);
    const file = w.put(`.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${about}\n---\nx\n`);
    utimesSync(file, old, old);
  }
}

/** Two proposals, one of each kind, and the page they are on. */
async function openPage(t) {
  const w = await ready(t);
  w.put(".claude/CLAUDE.md", "# Mine\r\n- a\r\n");
  w.draft("check-shop-server", SCRIPT, SCRIPT_FILES);
  await w.run(["test", "check-shop-server"]);
  await testRule(w, "helps");
  w.draft("release-notes", { ...RULE, why: "<script>alert(1)</script>" });
  return { ...w, ...(await openReview(w)) };
}

// Every test has a home of its own, so they can run side by side.
describe("decisions", { concurrency: 5 }, () => {
  test("the page shows the full text and the test, and opening it installs nothing", async (t) => {
    const w = await openPage(t);
    assert.ok(!existsSync(join(w.folder, "cards.json")), "the private cards are gone once the review opens");
    assert.equal(w.read(".claude/CLAUDE.md"), "# Mine\r\n- a\r\n");

    const answer = await fetch(w.url);
    const html = await answer.text();
    assert.equal(html.match(/<article/g).length, 2);
    assert.ok(html.includes("Release notes are for customers.") && html.includes("shop: up"));
    assert.match(html, /Its check passes, and fails when the script is emptied\.[^]*100%[^]*0%/);
    assert.match(html, /Now: 1 corrections of this per session of this job\. Checked again after 30 days\./);
    assert.match(html, /per session of this job\. After 30 days: how much of this job it has taken over\./);
    assert.ok(html.includes("&#60;script&#62;alert(1)") && !html.includes("<script>alert"), "drafts are escaped");
    assert.match(answer.headers.get("content-security-policy"), /default-src 'none'/);
    await post(w.url, "/finish", {});
    assert.match(await w.ended, /The review finished\.\nNo decisions were made\./);
  });

  test("only the person with this page can press its buttons", async (t) => {
    const w = await openPage(t);
    const yes = { id: "release-notes", answer: "yes" };
    const click = (body, headers) => post(w.url, "/answer", body, headers);
    assert.equal((await fetch(w.url.replace(/key=.*/, "key=wrong"))).status, 403);
    assert.equal((await click(yes, { "x-review-key": "wrong" })).status, 403);
    assert.equal((await click(yes, { origin: "http://evil.example" })).status, 403);
    assert.equal((await click(yes, { host: "evil.example" })).status, 403);
    assert.match((await click({ ...yes, rev: "stale" })).body.error, /changed since the page was opened/);
    assert.match((await click({ ...yes, id: "something-else" })).body.error, /not part of the review/);
    assert.equal(w.read(".claude/CLAUDE.md"), "# Mine\r\n- a\r\n");
    await post(w.url, "/finish", {});
  });

  test("yes installs, undo brings back the exact old files, and no is remembered", async (t) => {
    const w = await openPage(t);
    assert.equal((await post(w.url, "/answer", { id: "release-notes", answer: "yes" })).status, 200);
    assert.equal(w.read(".claude/CLAUDE.md"), "# Mine\r\n- a\r\n- Release notes are for customers.\r\n");
    assert.equal((await post(w.url, "/undo", { id: "release-notes" })).status, 200);
    assert.equal(w.read(".claude/CLAUDE.md"), "# Mine\r\n- a\r\n");
    const no = { id: "check-shop-server", answer: "no", note: "I have a dashboard" };
    assert.equal((await post(w.url, "/answer", no)).status, 200);
    await post(w.url, "/finish", {});
    const out = await w.ended;
    assert.match(out, /finished[^]*release-notes: yes[^]*release-notes: undone/);
    assert.match(out, /check-shop-server: no \(I have a dashboard\)/);
    assert.deepEqual(
      w.journal().map((event) => `${event.idea} ${event.event}`),
      [
        "check-shop-server proposed",
        "release-notes proposed",
        "release-notes accepted",
        "release-notes installed",
        "release-notes undone",
        "check-shop-server declined",
      ],
    );
    assert.match((await w.run(["review"])).out, /^0 to decide\.$/m, "neither comes back");
  });

  test("there is no limit to the number of ideas in one review", async (t) => {
    const w = world(t);
    const families = Array.from({ length: 12 }, (_, i) => `family${String.fromCharCode(97 + i)}`);
    shelve(w, families.flatMap((family) => ["one", "two", "three", "four"].map((name) => `${family}-${name}`)));
    await w.run(["collect"]);
    const { out } = await w.run(["review", "--text"]);
    assert.match(out, /^12 to decide\.$/m);
    for (const family of families) assert.ok(out.includes(`hide-${family}-skills`), family);
    assert.match((await w.run(["check"])).out, /Next: review \(12 to decide\)/);

    const { url, ended } = await openReview(w);
    const html = await (await fetch(url)).text();
    assert.equal(html.match(/<article/g).length, 12);
    assert.match(html, /<p>12 decisions\. Nothing is installed until/);
    const last = `hide-${families.at(-1)}-skills`;
    assert.equal((await post(url, "/answer", { id: last, answer: "yes" })).status, 200);
    await post(url, "/finish", {});
    assert.match(await ended, new RegExp(`${last}: yes`));
  });

  test("an installed idea is measured after 30 days by its share of the job", async (t) => {
    const w = await ready(t);
    await proposeScript(w);
    const { out } = await w.run(["apply", "check-shop-server"]);
    assert.match(out, /Installed: ~\/\.claude\/skills\/shop-status\/status\.mjs/);
    assert.match((await w.run(["check"])).out, /check-shop-server: will be measured on/);

    const past = new Date(Date.now() - 31 * DAY).toISOString();
    const rewrite = (change) =>
      w.put("state/journal.jsonl", w.journal().map((event) => `${JSON.stringify(change(event))}\n`).join(""));
    rewrite((event) => ({ ...event, at: past }));
    assert.match(
      (await w.run(["check"])).out,
      /Time to measure: check-shop-server\. That needs the sessions of their jobs[^]*Next: collect/,
    );

    // The same four sessions by hand, plus one where the script did it, worded so that nobody would name it.
    const byScript = [
      { say: "carry on with yesterday's plan" },
      { run: "node ~/.claude/skills/shop-status/status.mjs" },
    ];
    w.claude("deploy-5", { ago: 1, turns: byScript });
    await w.run(["collect"]);
    assert.match(
      (await w.run(["cards"])).out,
      /Time to measure: check-shop-server\. Put each in the jobs file under this id/,
    );
    const run = newestRun(w);
    const name = async (list) => {
      run.put("jobs.json", { jobs: list });
      return (await w.run(["jobs"])).out;
    };
    const mine = { id: "check-shop-server", does: "Looks at the server", repeats: "commands" };
    const other = { id: "release-notes", does: "Writes release notes", repeats: "correction", cards: [] };
    const byHand = cardsOf(run.read("cards.json"), "check-shop-server");
    assert.match(await name([other]), /check-shop-server is not measured: add the job check-shop-server to the file/);
    assert.match(
      await name([{ ...mine, cards: [] }]),
      /check-shop-server: only 1 session of this job since it was installed, too few to judge/,
    );

    // Had the job used it before, those uses would prove nothing and the lost minutes would decide.
    const untouched = w.read("state/journal.jsonl");
    rewrite((event) => (event.event === "proposed" ? { ...event, already: 4 } : event));
    assert.match(
      await name([{ ...mine, cards: byHand }]),
      /check-shop-server: minutes lost while a step was failing \(systemctl\): [\d.]+ before, [\d.]+ now/,
    );
    w.put("state/journal.jsonl", untouched);
    const judged = await name([{ ...mine, cards: byHand }]);
    assert.match(judged, /check-shop-server is in place for this since/);
    assert.match(judged, /it did the work in 1 of 5 sessions of this job \(20%\)\. Suggestion: fix/);

    const text = (await w.run(["review", "--text"])).out;
    assert.match(text, /check-shop-server \(measured\)[^]*in 1 of 5 sessions[^]*keep it for now and improve it/);
    await w.run(["keep", "check-shop-server"]);
    assert.match((await w.run(["check"])).out, /check-shop-server: will be measured again on/);
    assert.match((await w.run(["undo", "check-shop-server"])).out, /restored/);
    assert.ok(!existsSync(join(w.home, ".claude", "skills", "shop-status")));
  });

  test("a better version replaces the old idea when it is installed, and undo brings the old one back", async (t) => {
    const w = await ready(t);
    await proposeScript(w);
    await w.run(["apply", "check-shop-server"]);
    await w.run(["collect"]);
    const run = newestRun(w);
    const job = w.jobs["check-shop-server"];
    run.put("ranking.json", [job]);
    run.put("drafts/shop-status-2/draft.json", {
      ...SCRIPT,
      id: "shop-status-2",
      title: "Better",
      why: "x",
      from: job.learn,
      measure: { count: "trouble", match: "systemctl", want: "less", used: "status" },
      supersedes: ["check-shop-server"],
      changes: SCRIPT.changes.map((change) => ({ ...change, replace: true })),
    });
    const files = { ...SCRIPT_FILES, "files/status.mjs": 'console.log("shop: up and well");\n' };
    for (const [name, text] of Object.entries(files)) run.put(`drafts/shop-status-2/${name}`, text);
    assert.match((await w.run(["test", "shop-status-2"])).out, /passed/);

    const states = async () => /Ideas: (.*)/.exec((await w.run(["check"])).out)[1];
    await w.run(["review", "--text"]);
    assert.equal(await states(), "1 proposed, 1 installed");
    await w.run(["apply", "shop-status-2"]);
    assert.equal(await states(), "1 installed, 1 removed");
    await w.run(["undo", "shop-status-2"]);
    assert.equal(await states(), "1 installed, 1 undone");
    assert.equal(w.read(".claude/skills/shop-status/status.mjs"), SCRIPT_FILES["files/status.mjs"]);
  });

  test("unused skills are hidden by family, never deleted, and any of them can be left out", async (t) => {
    const w = world(t);
    const settings = '{\n  "model": "x"\n}\n';
    shelve(w, ["seo-a", "seo-b", "seo-c", "seo-d", "seo-used", "named-in-rules", "lonely"]);
    w.put(".claude/settings.json", settings);
    w.put(".claude/CLAUDE.md", "Use named-in-rules for that.\n");
    w.claude("s1", { ago: 50, turns: [{ say: "do the audit of the page" }, { skill: "seo-used" }] });
    w.claude("s2", { ago: 1, turns: [{ say: "something else entirely" }] });
    assert.match((await w.run(["collect"])).out, /hide-seo-skills \(4\), hide-unused-skills \(1\)/);
    assert.match(
      (await w.run(["review", "--text"])).out,
      /Show only the names of 4 seo skills[^]*seo-a, seo-b, seo-c, seo-d/,
    );
    assert.equal((await w.run(["apply", "hide-seo-skills", "--skip", "seo-b"])).code, 0);
    assert.deepEqual(JSON.parse(w.read(".claude/settings.json")), {
      model: "x",
      skillOverrides: { "seo-a": "name-only", "seo-c": "name-only", "seo-d": "name-only" },
    });
    assert.ok(existsSync(join(w.home, ".claude/skills/seo-a/SKILL.md")));
    await w.run(["undo", "hide-seo-skills"]);
    assert.equal(w.read(".claude/settings.json"), settings);
  });
});
