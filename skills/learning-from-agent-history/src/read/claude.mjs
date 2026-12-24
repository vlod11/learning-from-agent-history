// Claude Code: <profile>/projects/<folder>/<session>.jsonl. Subagent files sit one folder deeper and are not opened.
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { Session, entriesOf, filled, folderName, millis, typed } from "./session.mjs";

/** How a refused call reads, by who refused it. */
const BY_RULE = new RegExp(
  [
    String.raw`denied by (?:the )?(?:Claude Code )?(?:auto mode|a built-in|(?:your )?permission|a (?:\w+ )?hook)`,
    String.raw`^Permission to use \S+ (?:has been|was) denied`,
    String.raw`PreToolUse:\S+ hook (?:error|blocked)`,
  ].join("|"),
  "i",
);
const BY_PERSON = new RegExp(
  [
    "doesn't want to (?:proceed|take this action)",
    "tool use was rejected",
    "rejected by the user",
    "user (?:rejected|declined|denied)",
  ].join("|"),
  "i",
);

export function* readClaude({ profile, since, onSkip, onBlank }) {
  const seen = new Set(); // a resumed session copies earlier lines into a new file
  for (const file of transcripts(join(profile.dir, "projects"), since)) {
    const session = new Session({ agent: "claude", profile: profile.name, id: basename(file, ".jsonl"), file });
    yield* filled(session, (one) => fill(one, since, seen), { onSkip, onBlank });
  }
}

/** Transcripts touched since then, oldest first. */
function transcripts(root, since) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .flatMap((dir) => readdirSync(dir).map((name) => join(dir, name)))
    .filter((path) => path.endsWith(".jsonl"))
    .map((path) => ({ path, touched: statSync(path).mtimeMs }))
    .filter((file) => file.touched >= since)
    .sort((a, b) => a.touched - b.touched)
    .map((file) => file.path);
}

function fill(session, since, seen) {
  for (const entry of entriesOf(session.file, /"type"\s*:\s*"(?:user|assistant)"/)) {
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const at = millis(entry.timestamp);
    const notNew = at < since || (entry.uuid && seen.has(entry.uuid));
    if (entry.isSidechain || entry.isMeta || entry.isCompactSummary || notNew) {
      session.explained = true;
      continue;
    }
    if (Number.isNaN(at)) continue;
    if (entry.uuid) seen.add(entry.uuid);
    if (!session.project && entry.cwd) session.project = folderName(entry.cwd);

    const parts = partsOf(entry.message?.content);
    if (entry.type === "user") heard(session, at, entry, parts);
    else for (const part of parts) if (part.type === "tool_use") called(session, at, part);
  }
}

function partsOf(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

function called(session, at, { id, name = "", input = {} }) {
  if (name === "Bash" || name === "PowerShell") session.act(at, id, { command: input.command ?? "" });
  else if (name === "Skill") session.act(at, id, { skill: input.skill });
  else session.act(at, id, { tool: name.replace(/^mcp__(?:plugin_)?(.+?)__/, "$1:") });
}

function ended(session, at, { tool_use_id: ref, is_error: isError, content }) {
  const text = typeof content === "string" ? content : (content ?? []).map((piece) => piece?.text ?? "").join("\n");
  if (!isError) {
    session.end(at, ref, { ok: true });
    return;
  }
  const refused = BY_RULE.test(text) ? "rule" : BY_PERSON.test(text) ? "person" : null;
  const code = Number(/^Exit code (\d+)/.exec(text)?.[1]) || null;
  session.end(at, ref, { ok: false, refused, code, text: text.slice(0, 2000) });
}

/** A "user" entry holds what the person typed, but also the results of calls and notices of the app. */
function heard(session, at, entry, parts) {
  for (const part of parts) if (part.type === "tool_result") ended(session, at, part);

  const text = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  if (!text) return;
  if (/^\s*\[Request interrupted/.test(text)) {
    session.stop(at);
    return;
  }
  const opening = /^\s*<scheduled-task\b[^>]*>/;
  if (opening.test(text) && !session.said.length) session.kind = "scheduled";
  const slash = /<command-name>\/?([\w:.-]+)<\/command-name>/.exec(text)?.[1];
  if (slash) {
    session.act(at, null, { skill: slash, byHand: true });
    return;
  }
  if (entry.origin && entry.origin.kind !== "human") return;
  const said = typed(text.replace(opening, ""));
  if (said) session.say(at, said);
}

/** Skills started by hand before the oldest transcript: the prompt log is kept for longer. */
export function* olderSlashCommands(profile, since) {
  const path = join(profile.dir, "history.jsonl");
  if (!existsSync(path)) return;
  for (const { display, timestamp } of entriesOf(path)) {
    const name = /^\/([\w:.-]+)/.exec(display ?? "")?.[1];
    if (name && timestamp >= since) yield { name, at: timestamp };
  }
}
