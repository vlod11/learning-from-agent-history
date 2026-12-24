// From raw transcripts to cards: what is read, what is left out and what is counted.
import assert from "node:assert/strict";
import test from "node:test";
import { source, world } from "./world.mjs";

const { steps } = await source("shell.mjs");
const { redact, line, isPersonal } = await source("redact.mjs");
const { toCard, isApproval, isCorrection, show, lost } = await source("card.mjs");
const { Session } = await source("read/session.mjs");

// ---- commands ----

test("a command becomes the steps it performs", () => {
  const cases = [
    [
      "cd /x && git status --short | head; npm run verify -- --stt 2>&1 | tail -5",
      ["git status", "npm run verify"],
    ],
    [
      'tailscale ssh root@host "systemctl status shop --no-pager; journalctl -u shop | tail"',
      ["ssh: systemctl status", "ssh: journalctl"],
    ],
    [
      "ssh -i key.pem root@h 'cd /srv && git pull --ff-only && npm run build'",
      ["ssh: git pull", "ssh: npm run build"],
    ],
    ["python -X utf8 - <<'E'\nimport os; x = 1\nE\ngit commit -m \"a && b\"", ["python (inline)", "git commit"]],
    ["@'\nimport json; y = 2\n'@ | python -X utf8 -", ["python (inline)"]],
    [
      '$x = Get-Content foo | ConvertFrom-Json; & "C:\\Program Files\\nodejs\\node.exe" scripts/verify.cjs',
      ["get-content", "node verify.cjs"],
    ],
    [["C:\\PowerShell\\7\\pwsh.exe", "-Command", 'git -C "C:\\x" log -3; rg foo'], ["git log", "rg"]],
    ["FOO=bar node --test a.test.cjs & sleep 2; gh pr view 12", ["node --test", "gh pr view"]],
    ["git commit -m \"$(cat <<'EOF'\nfeat: x; y\nEOF\n)\"", ["git commit"]],
  ];
  for (const [command, expected] of cases) assert.deepEqual(steps(command), expected, String(command));
});

test("two different remote commands are different steps", () => {
  assert.notDeepEqual(steps('ssh h "df -h"'), steps('ssh h "systemctl restart x"'));
});

// ---- what may not be read or kept ----

test("secrets and identifiers never survive", () => {
  const password = "hunter2-pass";
  const leaks = {
    key: `sk-${"a1B2".repeat(8)}`,
    bot: `123456789:${"A".repeat(35)}`,
    mail: "anna@example.com",
    ip: "10.1.2.3",
    github: `ghp_${"x".repeat(30)}`,
    account: "CZ6508000000192000145399",
    phone: "+420 777 123 456",
  };
  const text = [
    ...Object.entries(leaks).map(([name, value]) => `${name} ${value}`),
    `password: "${password}"`,
    `--token ${password}`,
    `OPENAI_API_KEY=${password}`,
    `https://u:${password}@x.y/?token=${password}`,
  ].join(" ");
  const out = redact(text);
  for (const leak of [password, ...Object.values(leaks)]) assert.ok(!out.includes(leak), `${leak} in ${out}`);

  const harmless = "v22.23.5 at 12:30:45 on 2026-12-23, 3 of 14 files";
  assert.equal(redact(harmless), harmless);
  assert.ok(line("x".repeat(900)).length <= 160);
});

test("private topics are recognised in four languages, code talk is not", () => {
  const personal = [
    "help me write to my therapist",
    "mám úzkost z práce",
    "I went on a date with this girl",
    "jak napsat holce po rande",
    "как сказать девушке",
    "порадь щодо депресії",
  ];
  for (const text of personal) assert.ok(isPersonal([text]), text);
  const work = [
    ["fix the test, then diagnose the crash in the auth module", "run it again"],
    ["update the date column", "sort by date", "release date for the first version"],
    ["fix the parser", "the doctor command prints a debt warning"], // one stray word later on is not enough
  ];
  for (const said of work) assert.ok(!isPersonal(said), said.join(" / "));
});

test("corrections are heard in English, Czech, Russian and Ukrainian", () => {
  const corrections = [
    "no, use the other file",
    "don't push yet",
    "špatně, to má být česky",
    "to není ono",
    "ne, jinak",
    "нет, не так",
    "неправильно",
    "ні, не те",
    "wtf is this",
  ];
  const others = [
    "no jo, díky",
    "nová verze je super",
    "note that it works",
    "нормально",
    "yes, go on",
    "nejlepší varianta?",
    "stopwatch feature",
  ];
  for (const text of corrections) assert.ok(isCorrection(text), text);
  for (const text of others) assert.ok(!isCorrection(text), text);
});

test("approvals are heard in the same languages, and a yes, a thank you or a condition is not one", () => {
  const approvals = [
    "perfect, commit it",
    "Great! Now do the same for the other page?",
    "nice",
    "good job",
    "looks good, merge it",
    "commit and push",
    "super, commitni to",
    "výborně",
    "už to funguje",
    "отлично, теперь дальше",
    "всё работает",
    "чудово",
  ];
  const others = [
    "yes",
    "ok, do it",
    "thanks",
    "good idea to rename the file",
    "great, but the colour is wrong",
    "super, jen ještě změň barvu",
    "nice. But why is it slow",
    "perfect?",
    "funguje to i na mobilu?",
    "commit message is wrong",
    "no, that is not good",
    "супермаркет",
    "nicely formatted table please",
  ];
  for (const text of approvals) assert.ok(isApproval(text), text);
  for (const text of others) assert.ok(!isApproval(text), text);
});

// ---- cards ----

/** A session from a list of events, each with the minutes that passed since the one before. */
function session(events) {
  const one = new Session({ agent: "claude", profile: "claude", id: "x", file: "x" });
  let at = Date.parse("2026-01-05T10:00:00Z");
  for (const [minutes, name, ...args] of events) {
    at += minutes * 60_000;
    one[name](at, ...args);
  }
  return one;
}
/** A command that runs for a minute. */
const ran = (ref, command, result) => [
  [1, "act", ref, { command }],
  [1, "end", ref, result],
];
const OK = { ok: true };
const FAILED = { ok: false, code: 1 };

test("a card shows what was lost between a failure and the same step working", () => {
  const card = toCard(
    session([
      [0, "say", "deploy the shop to production"],
      ...ran("a", "npm run deploy", FAILED),
      [2, "say", "try it again please"],
      ...ran("b", "npm run deploy", OK),
      [1, "act", null, { skill: "shipping" }],
      [1, "say", "no, not to staging"],
      [90, "say", "thanks"],
    ]),
  );
  assert.deepEqual(card.trouble, [{ step: "npm run deploy", fails: 1, minutes: 4, solved: true }]);
  assert.equal(card.fixes[0].after, "shipping");
  assert.equal(card.minutes, 13, "a 90 minute break counts as five");
  assert.equal(lost(card), 6);
  assert.match(
    show(card),
    /asked: deploy the shop[^]*corrected after shipping: no, not to staging[^]*failed x1, 4 min to fix/,
  );
});

test("a card shows what was approved and what the reply was about", () => {
  const card = toCard(
    session([
      [0, "say", "great, let us draw the new logo"],
      ...ran("a", "node draw.mjs", OK),
      [1, "act", null, { skill: "logo" }],
      [1, "say", "perfect, commit it"],
      ...ran("b", "git commit -m x", OK),
      [1, "say", "no, not to main"],
    ]),
  );
  assert.deepEqual(card.praise, [{ text: "perfect, commit it", after: "logo", did: ["node draw.mjs", "logo"] }]);
  assert.deepEqual(card.fixes[0].did, ["git commit"]);
  assert.equal(lost(card), 2, "praise costs nothing");
  assert.match(show(card), /corrected: no, not to main\n {2}approved after logo: perfect, commit it/);
});

test("a card shows every correction", () => {
  const corrections = Array.from({ length: 6 }, (_, i) => `no, not version ${i + 1}`);
  const card = toCard(session([[0, "say", "draw the new logo"], ...corrections.map((text) => [1, "say", text])]));
  assert.equal(lost(card), 12);
  for (const text of corrections) assert.ok(show(card).includes(`corrected: ${text}`), text);
});

test("a card says how much it left out of a long list", () => {
  const commands = Array.from({ length: 9 }, (_, i) => ran(`c${i}`, `npm run part${i}`, OK)).flat();
  const card = toCard(session([[0, "say", "build every part"], ...commands]));
  assert.match(show(card), /ran: .*npm run part6 and 2 more$/m);
});

test("one error counts for fifteen minutes at most", () => {
  const talk = Array.from({ length: 6 }, () => [5, "say", "and what about the other thing"]);
  const card = toCard(
    session([
      [0, "say", "run the nightly export"],
      ...ran("a", "npm run export", FAILED),
      ...talk,
      ...ran("b", "npm run export", OK),
    ]),
  );
  assert.equal(card.trouble[0].minutes, 15);
});

test("two inline programs, an empty answer and a refused call are not failures", () => {
  const troubleOf = (...calls) => toCard(session([[0, "say", "count the rows in the file"], ...calls.flat()])).trouble;
  const inline = (body) => `python - <<'E'\n${body}\nE`;
  assert.deepEqual(troubleOf(ran("a", inline("x"), FAILED), ran("b", inline("y"), OK)), []);
  assert.deepEqual(troubleOf(ran("a", "Get-NetTCPConnection -LocalPort 80", FAILED)), []);
  assert.deepEqual(troubleOf(ran("a", "rg parse src", FAILED)), []);

  const refused = ran("a", "npm publish", { ok: false, refused: "person" });
  assert.deepEqual(troubleOf(refused), []);
  assert.equal(toCard(session([[0, "say", "publish the package"], ...refused])).refused.person, 1);
});

// ---- the three agents ----

const jsonl = (...entries) => entries.map((entry) => JSON.stringify(entry)).join("\n");
const anHourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

test("files that give nothing are counted, unless there is a reason for it", async (t) => {
  const w = world(t);
  const now = anHourAgo();
  const codex = (name, ...entries) => w.put(`.codex/sessions/2026/01/05/rollout-${name}.jsonl`, jsonl(...entries));
  const meta = (source) => ({ timestamp: now, type: "session_meta", payload: { source } });

  // Reasons: a subagent's own file, lines from before the period, and a resumed session that only repeats its past.
  codex("sub", meta({ subagent: "x" }), { timestamp: now, type: "event_msg", payload: { type: "task_started" } });
  const oldItem = { type: "item_completed", item: { type: "UserMessage" } };
  codex("old", { timestamp: "2020-01-01T00:00:00Z", type: "event_msg", payload: oldItem });
  const same = { type: "user", uuid: "u1", timestamp: now, message: { content: "check the shop orders" } };
  w.put(".claude/projects/p/a.jsonl", jsonl(same));
  w.put(".claude/projects/p/b.jsonl", jsonl(same));
  assert.doesNotMatch((await w.run(["collect"])).out, /gave nothing|WARNING/);

  // No reason: the person's messages have moved to a kind of line that the reader does not know.
  const unknown = { timestamp: now, type: "turn", payload: { input: "is it broken?" } };
  for (const n of [1, 2, 3]) codex(`new${n}`, meta("cli"), unknown);
  w.put(".claude/projects/p/c.jsonl", jsonl({ kind: "human", time: now, text: "is it broken?" }));
  const { out } = await w.run(["collect"]);
  assert.match(out, /claude: 1 cards .* 1 files gave nothing\ncodex: 0 cards .* 3 files gave nothing/);
  assert.match(out, /WARNING codex: 3 recent files gave nothing/);
});

function writeClaude(w) {
  const reminder = "<system-reminder>secret plumbing</system-reminder>";
  const scheduled = '<scheduled-task name="nightly">do the nightly thing</scheduled-task>';
  w.claude("c1", {
    turns: [{ say: `${reminder}check the shop orders` }, { run: "npm run check", fails: true }, { slash: "tidy" }],
  });
  w.claude("c2", { turns: [{ say: scheduled }, { run: "npm run nightly" }] });
  w.claude("private", { turns: [{ say: "help me write to my therapist" }, { run: "npm run check" }] });
  w.claude("other", { profile: ".claude-work", turns: [{ say: "employer business" }] });
}

function writeCodex(w) {
  const timestamp = anHourAgo();
  const item = (what) => ({ timestamp, type: "event_msg", payload: { type: "item_completed", item: what } });
  const content = [
    { type: "text", text: "<environment_context>x</environment_context>" },
    { type: "text", text: "is the invoice export broken?" },
  ];
  const command = ["pwsh", "-Command", "Get-Content C:\\s\\invoices\\SKILL.md; python export.py"];
  const text = jsonl(
    { timestamp, type: "session_meta", payload: { cwd: "C:\\work\\shop", source: "vscode" } },
    item({ type: "UserMessage", content }),
    item({ type: "CommandExecution", id: "1", command, exit_code: 3, status: "failed" }),
  );
  w.put(".codex/sessions/2026/01/05/rollout-1.jsonl", text);
}

function writeAntigravity(w) {
  const step = (type, index, extra) => ({
    type,
    step_index: index,
    status: "DONE",
    created_at: anHourAgo(),
    ...extra,
  });
  const request = "<USER_REQUEST>\nshow the latest shop stats\n</USER_REQUEST>";
  const calls = [
    { name: "run_command", args: { CommandLine: '"node stats.js"' } },
    { name: "read_file", args: { Path: '"C:\\\\s\\\\stats\\\\SKILL.md"' } },
  ];
  const text = jsonl(
    step("USER_INPUT", 0, { content: `${request}\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>` }),
    step("PLANNER_RESPONSE", 1, { tool_calls: calls }),
    step("GENERIC", 2, { exit_code: 1, content: "boom" }),
    step("GENERIC", 3, { content: "text" }),
  );
  w.put(".gemini/antigravity/brain/abc/.system_generated/logs/transcript.jsonl", text);
}

test("all three agents are read into the same kind of card", async (t) => {
  const w = world(t);
  writeClaude(w);
  writeCodex(w);
  writeAntigravity(w);
  const { code, out, err } = await w.run(["collect"]);
  assert.equal(code, 0, err);
  assert.match(out, /claude: 1 cards .* 1 on private topics, 1 automatic/);
  assert.match(out, /claude-work: 1 sessions .* not read/);

  const cards = (await w.run(["cards"])).out;
  assert.match(cards, /claude in shop[^]*asked: check the shop orders\n {2}skills: tidy\n {2}ran: npm run check/);
  assert.match(
    cards,
    /codex in shop[^]*asked: is the invoice export broken\?\n {2}skills: invoices\n {2}ran: python export\.py/,
  );
  assert.match(cards, /antigravity,[^]*asked: show the latest shop stats\n {2}skills: stats\n {2}ran: node stats\.js/);
  assert.doesNotMatch(cards, /plumbing|employer|therapist|environment_context|nightly/);
});
