// One shape for a session, whichever agent recorded it. Readers fill it in; everything after them sees only this.
import { closeSync, existsSync, openSync, readSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { StringDecoder } from "node:string_decoder";

export class Session {
  /** kind: "person", or "scheduled" / "subagent" when no person was typing. */
  constructor({ agent, profile, id, file }) {
    Object.assign(this, { agent, profile, id, file, project: "", kind: "person", events: [], explained: false });
  }

  /** The person said something. */
  say(at, text) {
    this.events.push({ is: "say", at, text });
  }

  /** The agent did something: a command, a skill it loaded, or another tool. */
  act(at, ref, what) {
    this.events.push({ is: "act", at, ref, ...what });
  }

  /** How it ended. `refused` is "person" or "rule" when it never ran. */
  end(at, ref, { ok, code = null, refused = null, text = "" }) {
    this.events.push({ is: "end", at, ref, ok, code, refused, text });
  }

  /** The person interrupted. */
  stop(at) {
    this.events.push({ is: "stop", at });
  }

  /** True when a file held nothing that could be read and nothing says why: not old, not copied, not a subagent's. */
  get blank() {
    return !this.events.length && !this.explained && this.kind !== "subagent";
  }

  get said() {
    return this.events.filter((event) => event.is === "say").map((event) => event.text);
  }

  get start() {
    return this.events[0]?.at ?? 0;
  }
}

/** Yields the session once `fill` has read its file. A file that fails or gives nothing is reported instead. */
export function* filled(session, fill, { onSkip, onBlank }) {
  try {
    fill(session);
  } catch (error) {
    onSkip?.(session.file, error);
    return;
  }
  if (session.events.length) yield session;
  else if (session.blank) onBlank?.(session);
}

/** A moment in milliseconds, from milliseconds, seconds or a date in text. */
export function millis(stamp) {
  if (typeof stamp !== "number") return Date.parse(stamp);
  return stamp < 1e12 ? stamp * 1000 : stamp;
}

/** The last folder of a path or file address, whichever slashes it uses. */
export function folderName(path) {
  const plain = String(path ?? "").replace(/^file:\/\/\/?/, "").replaceAll("\\", "/");
  return basename(plain.replace(/\/+$/, ""));
}

/** The lines of a file of any size, without holding all of it as one string. */
function* linesOf(path) {
  const handle = openSync(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024);
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for (let size; (size = readSync(handle, chunk, 0, chunk.length, null)) > 0; ) {
      const parts = (rest + decoder.write(chunk.subarray(0, size))).split("\n");
      rest = parts.pop();
      yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    closeSync(handle);
  }
}

/** The entries of a JSONL file. `worth` is a quick look at the raw line, because parsing all of them is slow. */
export function* entriesOf(path, worth = null) {
  for (const raw of linesOf(path)) {
    if (worth && !worth.test(raw)) continue;
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue; // an empty line, or one that was cut off while it was written
    }
    if (entry && typeof entry === "object") yield entry;
  }
}

export function* filesUnder(dir, matches, depth = 8) {
  if (depth < 0 || !existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* filesUnder(path, matches, depth - 1);
    else if (entry.isFile() && matches(entry.name, path)) yield path;
  }
}

/** Tags that hold text the apps put into the person's turn on their own. */
const ADDED_BY_APPS = [
  "system-reminder",
  "environment_context",
  "user_instructions",
  "INSTRUCTIONS",
  "ADDITIONAL_METADATA",
  "permissions instructions",
  "task-notification",
  "local-command-(?:caveat|stdout|stderr)",
  "command-(?:message|args)",
  String.raw`artifact-[\w-]+`,
  String.raw`ide_[\w-]+`,
].join("|");
const WRAPPED = new RegExp(String.raw`<(${ADDED_BY_APPS})\b[^>]*>[^]*?<\/\1>`, "g");
const NOTICE = new RegExp(
  String.raw`^\s*\[(?:Image|Request interrupted|Usage limit|Earlier usage|Your previous response|work photo)` +
    String.raw`[^\]]*\]\s*`,
  "gim",
);
const FILE_DUMP = /^(?:<(?!pasted_content)|# (?:AGENTS\.md instructions|Context from my IDE)|Caveat:)/i;

/** What the person really typed: no reminders, notices or file dumps the app added around it. */
export function typed(raw) {
  const all = String(raw ?? "");
  const request = /<USER_REQUEST>\s*([^]*?)\s*<\/USER_REQUEST>/i.exec(all)?.[1];
  const text = (request ?? all).replace(WRAPPED, "").replace(NOTICE, "").trim();
  return FILE_DUMP.test(text) ? "" : text;
}

/** Names of the skills whose SKILL.md a piece of text points at. */
export const skillFiles = (text) =>
  [...String(text ?? "").matchAll(/([\w.-]{1,80})[\\/]+SKILL\.md\b/gi)].map((match) => match[1]);

const READS = /\b(?:Get-Content|gc|cat|sed|type|head|tail|less|more|bat)\b/i;

/** Codex and Antigravity load a skill by reading its file, so that is what a use of one looks like there. */
export function skillsReadBy(command) {
  const text = Array.isArray(command) ? command.join(" ") : String(command ?? "");
  return READS.test(text) ? [...new Set(skillFiles(text))] : [];
}
