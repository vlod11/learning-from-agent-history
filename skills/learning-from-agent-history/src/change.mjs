// Makes a set of changes as one step: all of them or none, with the old bytes kept so that undo can put them back.
// Four kinds of change exist: put a file, add a line, set one key of a JSON file, take a value out of a JSON list.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkTarget, expand, namesIn, short } from "./places.mjs";

const KINDS = ["put", "add", "set", "drop"];
/** The only settings a draft may touch. Permissions, hooks, environment and credentials are never among them. */
const SETTINGS = {
  "settings.json": /^(?:skillOverrides\.[\w:.@-]+|skillListingBudgetFraction|cleanupPeriodDays)$/,
};
/** Files that hold more than one draft's business, so they are never replaced as a whole. */
const KEY_BY_KEY = /settings\.json$|skills\.json$/;

export const kindOf = (change) => KINDS.find((kind) => typeof change[kind] === "string");
export const targetOf = (change) => change.put ?? change.add ?? change.set ?? change.drop;

const hash = (bytes) => (bytes === null ? null : createHash("sha256").update(bytes).digest("hex"));
const read = (path) => (existsSync(path) ? readFileSync(path) : null);
const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");
const linesOf = (text) => text.split(/\r?\n/);
const withoutMark = (text) => text.replace(/^\uFEFF/, "");

function parsed(text, path) {
  try {
    return JSON.parse(withoutMark(text));
  } catch {
    throw new Error(`${short(path)} is not valid JSON, so it was left alone`);
  }
}

/** JSON in the style of the old text: its indent, its line ends and its last newline. */
function restyled(old, data) {
  const indent = /^[ \t]+(?=")/m.exec(old)?.[0] ?? "  ";
  const eol = eolOf(old);
  return JSON.stringify(data, null, indent).replaceAll("\n", eol) + (/\n$/.test(old) ? eol : "");
}

/** Where the section under a heading ends: before the next heading of its level, without the blank lines there. */
function endOfSection(lines, at, heading) {
  const level = /^#+/.exec(heading)?.[0].length ?? 6;
  const next = new RegExp(`^#{1,${level}}\\s`);
  let end = lines.findIndex((line, i) => i > at && next.test(line));
  if (end < 0) end = lines.length;
  while (end > at + 1 && lines[end - 1].trim() === "") end -= 1;
  return end;
}

function addLine({ line, under }, text, path) {
  const eol = eolOf(text);
  const lines = linesOf(text);
  if (lines.includes(line)) throw new Error(`${short(path)} already has this line`);
  if (!under) return `${text}${text && !text.endsWith("\n") ? eol : ""}${line}${eol}`;

  const heading = under.trim();
  const at = lines.findIndex((entry) => entry.trim() === heading);
  if (at < 0) throw new Error(`${short(path)} has no heading "${under}"`);
  lines.splice(endOfSection(lines, at, heading), 0, line);
  return lines.join(eol);
}

function setKey({ key, to }, old, path) {
  const name = basename(path);
  if (!SETTINGS[name]?.test(key.join("."))) throw new Error(`A draft may not set "${key.join(".")}" in ${name}`);
  const data = old === null ? {} : parsed(old, path);
  const last = key.at(-1);
  let at = data;
  for (const step of key.slice(0, -1)) at = at[step] ??= {};
  if (to === undefined) delete at[last];
  else at[last] = to;
  return restyled(old ?? "{}\n", data);
}

function dropValue({ value }, old, path) {
  if (basename(path) !== "skills.json") throw new Error("Only a skills.json list can have values taken out");
  const data = parsed(old ?? "", path);
  const lists = (data.entries ?? []).map((entry) => entry.include_only).filter((list) => list?.includes(value));
  if (!lists.length) throw new Error(`${short(path)} does not list ${value}`);
  for (const list of lists) list.splice(list.indexOf(value), 1);
  return restyled(old, data);
}

/** The new content of a file after one change. `old` is null when the file does not exist. */
const EDIT = {
  put: (change) => change.text,
  add: (change, old, path) => addLine(change, old ?? "", path),
  set: setKey,
  drop: dropValue,
};

/** Works out every new file content without writing anything. Several changes to one file are combined. */
export function preview(changes, project = null) {
  const files = new Map();
  for (const change of changes) {
    const kind = kindOf(change);
    if (!kind) throw new Error(`A change needs one of: ${KINDS.join(", ")}`);
    const path = checkTarget(expand(targetOf(change)), project);
    const file = files.get(path) ?? { path, before: read(path), text: null, changes: [] };
    const old = file.text ?? file.before?.toString("utf8") ?? null;
    if (kind === "put") {
      if (KEY_BY_KEY.test(path)) throw new Error(`${short(path)} may only be changed key by key`);
      if (old !== null && !change.replace) {
        throw new Error(`${short(path)} already exists; set "replace": true to improve it`);
      }
    }
    file.text = EDIT[kind](change, old, path);
    file.changes.push(change);
    files.set(path, file);
  }
  return [...files.values()];
}

// Existing files are overwritten in place: instruction files are often hard links shared by several agents, and
// replacing the file would quietly break the link.
function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/** Reads a file back the way an agent would, and throws when it would not work. */
function mustWork(path) {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) JSON.parse(withoutMark(text));
  const header = /^---\r?\n(?=[^]*?^name:\s*\S)(?=[^]*?^description:\s*\S)[^]*?\r?\n---/m;
  if (path.endsWith("SKILL.md") && !header.test(text)) throw new Error(`${short(path)} has no name and description`);
}

function restore(path, bytes) {
  if (bytes !== null) {
    write(path, bytes);
    return;
  }
  if (existsSync(path)) unlinkSync(path);
  // Folders made for the new file go too, as long as nothing else has moved in.
  let dir = dirname(path);
  while (/[\\/]skills[\\/]/.test(dir) && existsSync(dir) && statSync(dir).isDirectory() && !namesIn(dir).length) {
    rmdirSync(dir);
    dir = dirname(dir);
  }
}

/** What a setting was before, so that undo can put back that one key. Null when it was not there. */
function oldValue(change, before) {
  if (kindOf(change) !== "set" || before === null) return null;
  let at = parsed(before.toString("utf8"), change.set);
  for (const step of change.key) at = at?.[step];
  return at === undefined ? null : { was: at };
}

const copyName = (i) => `${i}.bin`;

/** Applies the changes and returns the record that undo() needs. Any failure puts everything back first. */
export function apply(changes, folder, project = null) {
  const files = preview(changes, project);
  const record = {
    at: new Date().toISOString(),
    files: files.map((file, i) => ({
      path: file.path,
      copy: file.before === null ? null : copyName(i),
      before: hash(file.before),
      after: hash(Buffer.from(file.text)),
      changes: file.changes.map(({ text, ...rest }) => rest),
      values: file.changes.map((change) => oldValue(change, file.before)),
    })),
  };
  mkdirSync(folder, { recursive: true });
  files.forEach((file, i) => {
    if (file.before !== null) writeFileSync(join(folder, copyName(i)), file.before);
  });
  writeFileSync(join(folder, "undo.json"), JSON.stringify(record, null, 2));

  const touched = [];
  try {
    for (const file of files) {
      touched.push(file);
      write(file.path, file.text);
      mustWork(file.path);
    }
  } catch (error) {
    for (const file of touched.reverse()) restore(file.path, file.before);
    throw new Error(`${error.message}. Nothing was changed.`);
  }
  return record;
}

/** Takes one change out of a text that has other edits by now. `value` is what oldValue() saw. */
const REVERSE = {
  put(change, text, path) {
    throw new Error(
      `${short(path)} was edited after it was installed. ` +
        "Move those edits away first, or remove it by hand; nothing was undone.",
    );
  },
  add({ line }, text) {
    const lines = linesOf(text);
    const at = lines.indexOf(line);
    if (at >= 0) lines.splice(at, 1);
    return lines.join(eolOf(text));
  },
  set: (change, text, path, value) => setKey({ ...change, to: value?.was }, text, path),
  drop({ value }, text, path) {
    const data = parsed(text, path);
    const list = data.entries?.find((entry) => entry.include_only)?.include_only;
    if (list && !list.includes(value)) list.push(value);
    return restyled(text, data);
  },
};

/** How to undo one file: { bytes } to write (null removes the file), or only `how` when there is nothing to do. */
function planUndo(file, folder) {
  const now = read(file.path);
  if (hash(now) === file.after) {
    return { bytes: file.copy ? readFileSync(join(folder, file.copy)) : null, how: "restored" };
  }
  if (hash(now) === file.before) return { how: "already undone" };
  if (now === null) return { how: "already gone" };
  let text = now.toString("utf8");
  for (const [i, change] of [...file.changes.entries()].reverse()) {
    text = REVERSE[kindOf(change)](change, text, file.path, file.values[i]);
  }
  return { bytes: Buffer.from(text), how: "reversed (the file had other edits, which stay)" };
}

/**
 * Puts the old bytes back. When a file was edited since, only our own change is reversed; a file whose text we
 * replaced as a whole is then left alone and reported, because somebody's later work is in it.
 */
export function undo(folder) {
  const { files } = JSON.parse(readFileSync(join(folder, "undo.json"), "utf8"));
  const plan = files.map((file) => ({ path: file.path, ...planUndo(file, folder) })); // may throw before any write
  for (const { path, bytes } of plan) if (bytes !== undefined) restore(path, bytes);
  return plan.map(({ path, how }) => ({ path, how }));
}
