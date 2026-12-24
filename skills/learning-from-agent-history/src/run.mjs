// A run folder holds one pass over the history: cards, skills, named jobs and drafts. The cards are its only private
// part, and they are deleted when the review opens or after a day, whichever comes first.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cardId, toCard } from "./card.mjs";
import { AGENTS, claudeProfiles, namesIn, stateHome } from "./places.mjs";
import { olderSlashCommands } from "./read/claude.mjs";
import { sessions } from "./read/index.mjs";
import { mentioned, shelf, used } from "./shelf.mjs";
import { DAY, dayOf, folderStamp } from "./time.mjs";

/** Skill use is counted over at least this many days, because rare is not unused. */
export const SHELF_DAYS = 90;
/** Claude Code keeps transcripts for this long unless it is told otherwise. */
export const HISTORY_DAYS = 30;
/** A longer text is a pasted document, and the skills it names were not asked for. */
const PASTE = 2000;

const runsHome = () => join(stateHome(), "runs");

export class Run {
  constructor(folder) {
    this.folder = folder;
  }

  static create(now = new Date()) {
    const run = new Run(join(runsHome(), folderStamp(now)));
    mkdirSync(run.path("drafts"), { recursive: true });
    return run;
  }

  /** Every finished run, oldest first. */
  static all() {
    return namesIn(runsHome())
      .sort()
      .map((name) => new Run(join(runsHome(), name)))
      .filter((run) => run.has("run.json"));
  }

  /** The run with this name or folder, or the newest one. */
  static open(name) {
    if (!name) {
      const newest = Run.all().at(-1);
      if (!newest) throw new Error('No run yet. Start with "collect".');
      return newest;
    }
    const run = new Run(existsSync(resolve(name)) ? resolve(name) : join(runsHome(), name));
    if (!run.has("run.json")) throw new Error(`No such run: ${name}`);
    return run;
  }

  /** The run to compare a new one with: the newest that is at least a day old, or else the one before it. */
  static before(folder) {
    const older = Run.all().filter((run) => run.folder < folder);
    return older.findLast((run) => Date.now() - Date.parse(run.info.at) > DAY) ?? older.at(-1) ?? null;
  }

  path(...parts) {
    return join(this.folder, ...parts);
  }

  has(name) {
    return existsSync(this.path(name));
  }

  read(name) {
    return JSON.parse(readFileSync(this.path(name), "utf8"));
  }

  /** The content of a file that may not be there yet. */
  readIf(name, otherwise = null) {
    return this.has(name) ? this.read(name) : otherwise;
  }

  write(name, data) {
    writeFileSync(this.path(name), JSON.stringify(data, null, 1));
  }

  get info() {
    return this.read("run.json");
  }

  get cards() {
    if (!this.has("cards.json")) throw new Error('The cards of this run have been deleted. Run "collect" again.');
    return this.read("cards.json");
  }

  drafts() {
    return namesIn(this.path("drafts")).filter((id) => this.has(join("drafts", id, "draft.json")));
  }
}

/** Deletes card files that outlived their run, or all of them. Returns how many. */
export function sweep({ all = false, now = Date.now() } = {}) {
  const old = namesIn(runsHome())
    .map((name) => join(runsHome(), name, "cards.json"))
    .filter((file) => existsSync(file) && (all || now - statSync(file).mtimeMs > DAY));
  for (const file of old) rmSync(file);
  return old.length;
}

const noCounts = () => ({ cards: 0, ran: 0, personal: 0, empty: 0, automatic: 0, blank: 0 });

/** Skill use before the oldest transcript. The prompt log goes back further, but only has skills started by hand. */
function countOlderUse(skills, { since, until }) {
  for (const profile of claudeProfiles()) {
    for (const { name, at } of olderSlashCommands(profile, since)) {
      if (at < until) used(skills, name, "claude", at);
    }
  }
}

/** One pass over the history. Cards cover `days`; skill use covers at least 90. */
export async function gather({ agents = AGENTS, days = 30, now = Date.now() } = {}) {
  const span = Math.max(days, SHELF_DAYS);
  const recent = now - days * DAY;
  const skills = shelf();
  const cards = [];
  const skipped = [];
  const blank = [];
  const others = {}; // other Claude profile -> its number of sessions
  const counts = Object.fromEntries(agents.map((agent) => [agent, noCounts()]));

  for await (const session of sessions({ agents, days: span, now, otherProfiles: true, skipped, blank })) {
    for (const event of session.events) {
      if (event.is === "act" && event.skill) used(skills, event.skill, session.agent, event.at);
    }
    if (session.active === false) {
      others[session.profile] = (others[session.profile] ?? 0) + 1;
      continue;
    }
    for (const text of session.said) if (text.length <= PASTE) mentioned(skills, text);
    if (session.events.at(-1).at < recent) continue;

    const tally = counts[session.agent];
    if (session.kind !== "person") {
      tally.automatic += 1;
      continue;
    }
    const card = toCard(session);
    if (card.skip) {
      tally[card.skip] += 1;
      continue;
    }
    tally.cards += 1;
    if (card.steps.length) tally.ran += 1;
    cards.push(card);
  }

  for (const { agent, file } of blank) if (statSync(file).mtimeMs >= recent) counts[agent].blank += 1;
  if (agents.includes("claude")) {
    countOlderUse(skills, { since: now - span * DAY, until: cards.length ? now - HISTORY_DAYS * DAY : now });
  }
  cards.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  return { cards, skills, counts, others, skipped };
}

/** Fewer sessions than this rise and fall by themselves. */
const STEADY = 10;
const allOf = (tally) => tally.cards + tally.personal + tally.empty + tally.automatic;

function gap(agent, now, before, { scale, day }) {
  const seen = allOf(now);
  if (now.blank >= 3 && now.blank > seen / 4) {
    return (
      `${agent}: ${now.blank} recent files gave nothing, next to ${seen} that did. ` +
      "Its transcript format has probably changed, so do not trust its numbers"
    );
  }
  if (!before) return null;
  const expected = allOf(before) * scale;
  if (expected >= STEADY && seen < expected / 2) {
    return (
      `${agent}: ${seen} sessions, against about ${Math.round(expected)} for as many days on ${day}. ` +
      "Either it was used less, or its transcript format has changed"
    );
  }
  const enough = before.ran && before.cards >= STEADY && now.cards >= STEADY;
  if (enough && now.ran / now.cards < before.ran / before.cards / 2) {
    return (
      `${agent}: commands were found in ${now.ran} of ${now.cards} sessions, ` +
      `against ${before.ran} of ${before.cards} on ${day}. The way it records commands has probably changed`
    );
  }
  return null;
}

/** What looks like a changed transcript format rather than a quiet month. `last` is the run.json of an earlier run. */
export function gaps(counts, days, last = null) {
  const compared = last ? { scale: days / (last.days ?? days), day: dayOf(last.at) } : {};
  return Object.entries(counts)
    .map(([agent, now]) => gap(agent, now, last?.counts?.[agent], compared))
    .filter(Boolean);
}

export async function findSession(id, days) {
  for await (const session of sessions({ agents: AGENTS, days })) if (cardId(session) === id) return session;
  throw new Error(`The session behind card ${id} is no longer in the history`);
}
