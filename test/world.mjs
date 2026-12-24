// A made-up home folder with made-up history, so that tests never see a real one.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "learning-from-agent-history");
export const DAY = 86_400_000;

/** Loads a module of the skill itself. */
export const source = (name) => import(pathToFileURL(join(SKILL, "src", name)).href);

/** A home folder of its own for one test, and the command running in it. */
export function world(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "lfah-test-"))); // on macOS the temp folder is a link
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LFAH_HOME: join(home, "state"),
    CLAUDE_CONFIG_DIR: "",
    CODEX_HOME: "",
    LFAH_CLAUDE: "",
  };
  const put = (path, content) => {
    const full = join(home, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
    return full;
  };
  const read = (path) => readFileSync(join(home, path), "utf8");
  const start = (args, extra = {}, cwd = home) => {
    const options = { env: { ...env, ...extra }, cwd, windowsHide: true };
    return spawn(process.execPath, [join(SKILL, "lfah.mjs"), ...args], options);
  };
  const run = (args, extra, cwd) =>
    new Promise((done) => {
      const child = start(args, extra, cwd);
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("close", (code) => done({ code, out, err }));
    });
  return { home, put, read, run, start, claude: (id, options) => writeSession(put, id, options) };
}

/** Writes one Claude Code session. `turns` hold { say }, { run, fails }, { skill } or { slash }, a minute apart. */
function writeSession(put, id, { ago = 1, project = "shop", turns, profile = ".claude" }) {
  let at = Date.now() - ago * DAY;
  let n = 0;
  const entry = (type, content) => {
    at += 60_000;
    n += 1;
    return {
      type,
      uuid: `${id}-${n}`,
      sessionId: id,
      cwd: `C:\\work\\${project}`,
      timestamp: new Date(at).toISOString(),
      message: { role: type, content },
    };
  };
  const call = (turn) => {
    const ref = `${id}-call-${n}`;
    const what = turn.skill
      ? { name: "Skill", input: { skill: turn.skill } }
      : { name: "Bash", input: { command: turn.run } };
    const outcome = turn.fails ? { is_error: true, content: "Exit code 2\nboom" } : { content: "ok" };
    return [
      entry("assistant", [{ type: "tool_use", id: ref, ...what }]),
      entry("user", [{ type: "tool_result", tool_use_id: ref, ...outcome }]),
    ];
  };
  const lines = turns.flatMap((turn) => {
    if (turn.say) return [entry("user", turn.say)];
    if (turn.slash) return [entry("user", `<command-name>/${turn.slash}</command-name>`)];
    return call(turn);
  });
  const text = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  return put(`${profile}/projects/C--work-${project}/${id}.jsonl`, text);
}

/** Three jobs that repeat and two that only look as if they did. */
export function plantedHistory(w) {
  const remote = (command) => `ssh root@10.0.0.9 "${command}"`;
  const deploy = (id, ago, first) =>
    w.claude(id, {
      ago,
      turns: [
        { say: first },
        { run: remote("systemctl status shop"), fails: true },
        { run: remote("systemctl status shop-api") },
        { run: remote("journalctl -u shop-api -n 50") },
      ],
    });
  deploy("deploy-1", 12, "is the shop server healthy after the release?");
  deploy("deploy-2", 9, "check production, orders look slow");
  deploy("deploy-3", 6, "server status please, before I go live");
  deploy("deploy-4", 2, "is prod ok?");

  const notes = (id, ago, first) =>
    w.claude(id, {
      ago,
      turns: [
        { say: first },
        { run: "git log --oneline v1..HEAD" },
        { say: "no, write it for customers, not for developers" },
      ],
    });
  notes("notes-1", 11, "write the release notes for this week");
  notes("notes-2", 7, "release notes for 2.4 please");
  notes("notes-3", 3, "draft what changed in the new version");

  const report = (id, ago, first) =>
    w.claude(id, {
      ago,
      project: "books",
      turns: [
        { say: first },
        { run: "python monthly.py --month 11", fails: true },
        { run: "python monthly.py --month 11 --encoding utf8" },
      ],
    });
  report("report-1", 13, "make the monthly sales report");
  report("report-2", 8, "sales report again, for the accountant");
  report("report-3", 4, "monthly numbers, same as last time");

  // Decoys: three times on one day, and the same tool for unrelated work.
  for (const n of [1, 2, 3]) {
    const turns = [{ say: `rename the column in table ${n}` }, { run: "npm run migrate" }];
    w.claude(`oneday-${n}`, { ago: 5, turns });
  }
  w.claude("mixed-1", { ago: 10, turns: [{ say: "why is the login page blank?" }, { run: "npm test" }] });
  w.claude("mixed-2", { ago: 1, turns: [{ say: "add a dark theme" }, { run: "npm test" }] });
}
