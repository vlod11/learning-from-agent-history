// Antigravity: brain/<id>/.system_generated/logs/transcript.jsonl. A planner step lists its calls; the steps that
// follow it hold the results in the same order. Project folders come from a small SQLite index, opened read-only.
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { geminiHome } from "../places.mjs";
import {
  Session,
  entriesOf,
  filesUnder,
  filled,
  folderName,
  millis,
  skillFiles,
  skillsReadBy,
  typed,
} from "./session.mjs";

const isTranscript = (name, path) =>
  name === "transcript.jsonl" && /[\\/]\.system_generated[\\/]logs[\\/]/.test(path);

export async function* readAntigravity({ since, onSkip, onBlank }) {
  for (const home of [join(geminiHome(), "antigravity"), join(geminiHome(), "antigravity-ide")]) {
    if (!existsSync(join(home, "brain"))) continue;
    const projects = await projectsOf(home, onSkip);
    for (const file of filesUnder(join(home, "brain"), isTranscript, 4)) {
      if (statSync(file).mtimeMs < since) continue;
      const id = basename(dirname(dirname(dirname(file))));
      const session = new Session({ agent: "antigravity", profile: basename(home), id, file });
      session.project = projects.get(id) ?? "";
      yield* filled(session, (one) => fill(one, since), { onSkip, onBlank });
    }
  }
}

function fill(session, since) {
  let waiting = []; // calls whose result has not come yet
  for (const step of entriesOf(session.file)) {
    const at = millis(step.created_at);
    if (at < since) session.explained = true;
    if (!(at >= since)) continue;
    if (step.type === "USER_INPUT") {
      const said = typed(step.content);
      if (said) session.say(at, said);
      waiting = [];
    } else if (step.type === "GENERIC" && waiting.length) ended(session, at, waiting.shift(), step);
    else {
      for (const [i, call] of (step.tool_calls ?? []).entries()) {
        const ref = `${step.step_index}.${i}`;
        called(session, at, ref, call);
        waiting.push(ref);
      }
    }
  }
}

/** String arguments are JSON-encoded a second time. */
function plain(value) {
  if (typeof value !== "string" || !/^"[^]*"$/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function called(session, at, ref, { name, args: raw }) {
  const args = Object.fromEntries(Object.entries(raw ?? {}).map(([key, value]) => [key, plain(value)]));
  if (name === "run_command") {
    const command = args.CommandLine ?? args.command ?? "";
    for (const skill of skillsReadBy(command)) session.act(at, null, { skill });
    session.act(at, ref, { command });
    return;
  }
  if (/^(?:read|view)_file$/.test(name)) {
    for (const skill of skillFiles(args.Path ?? args.AbsolutePath)) session.act(at, null, { skill });
  }
  session.act(at, ref, { tool: name });
}

function ended(session, at, ref, { exit_code: exit, status, content }) {
  const code = Number.isInteger(exit) ? exit : null;
  const ok = !code && status !== "ERROR" && status !== "INVALID";
  session.end(at, ref, { ok, code, text: code ? String(content ?? "").slice(-1000) : "" });
}

async function projectsOf(home, onSkip) {
  const projects = new Map();
  const path = join(home, "conversation_summaries.db");
  if (!existsSync(path)) return projects;
  try {
    const { DatabaseSync } = await import("node:sqlite"); // before Node 22.13 only behind a flag
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const query = "SELECT conversation_id AS id, workspace_uris AS uris FROM conversation_summaries";
      for (const { id, uris } of db.prepare(query).all()) {
        const [first] = JSON.parse(uris || "[]");
        if (first) projects.set(id, folderName(decodeURIComponent(first)));
      }
    } finally {
      db.close();
    }
  } catch (error) {
    onSkip?.(path, error);
  }
  return projects;
}
