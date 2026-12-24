// The memory between runs: one append-only file of events. What an idea is now is worked out from its events, so an
// idea has exactly one row and cannot be active, retired and accepted at the same time.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateHome } from "./places.mjs";
import { DAY, dayOf } from "./time.mjs";

export const journalPath = () => join(stateHome(), "journal.jsonl");

/** Ideas, jobs and drafts share one kind of name: lower-case words joined by dashes. */
export const isId = (id) => /^[a-z0-9][a-z0-9-]{1,63}$/.test(id ?? "");

const UNDECIDED = ["proposed", "accepted"];
export const IN_USE = ["installed", "measured", "kept"];
const GONE = ["undone", "removed"];
export const STATES = [...UNDECIDED, "dropped", "declined", ...IN_USE, ...GONE];

/** event -> the states it may follow (null is a new idea), and the state it leads to. */
const RULES = {
  proposed: { from: [null, ...UNDECIDED, "declined", "dropped", ...GONE], to: "proposed" },
  dropped: { from: [null, "proposed", "declined", "dropped", ...GONE], to: "dropped" }, // failed its test
  later: { from: UNDECIDED, to: "proposed" },
  declined: { from: UNDECIDED, to: "declined" },
  accepted: { from: UNDECIDED, to: "accepted" },
  installed: { from: ["accepted"], to: "installed" },
  measured: { from: IN_USE, to: "measured" },
  kept: { from: IN_USE, to: "kept" },
  removed: { from: IN_USE, to: "removed" },
  undone: { from: IN_USE, to: "undone" },
  replaced: { from: [...UNDECIDED, "declined", ...IN_USE], to: "removed" }, // by a better version
  returned: { from: ["removed"], to: (event) => event.state }, // the better version was undone
};
/** What an idea remembers from the event that proposed it. */
const PROPOSAL = ["title", "form", "rev", "job", "measure", "before", "already", "note"];
/** An idea the person turned down stays away for this long. */
export const QUIET_DAYS = 90;

const pick = (from, keys) =>
  Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));

export class Journal {
  constructor(path = journalPath()) {
    this.path = path;
    this.ideas = new Map();
    this.damaged = 0;
    if (!existsSync(path)) return;
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      if (!raw.trim()) continue;
      try {
        this.#apply(JSON.parse(raw));
      } catch {
        this.damaged += 1;
      }
    }
  }

  #apply(event) {
    const idea = this.ideas.get(event.idea);
    const rule = RULES[event.event];
    if (!rule) throw new Error(`Unknown event "${event.event}"`);
    if (!isId(event.idea)) throw new Error(`Not a usable idea id: ${event.idea}`);
    if (!rule.from.includes(idea?.state ?? null)) {
      throw new Error(`"${event.idea}" is ${idea?.state ?? "unknown"}, so it cannot be ${event.event}`);
    }
    const state = typeof rule.to === "function" ? rule.to(event) : rule.to;
    if (!STATES.includes(state)) throw new Error(`Unknown state "${state}"`);

    const next = idea ?? { id: event.idea, history: [] };
    next.state = state;
    next.since = event.at;
    if (event.event === "proposed") Object.assign(next, pick(event, PROPOSAL));
    if (event.event === "installed") Object.assign(next, pick(event, ["undo", "paths"]), { installed_on: event.at });
    if (event.event === "measured") next.after = event.value;
    if (event.event === "later") next.snoozed = event.at;
    if (event.note) next.note = event.note;
    next.history.push(event);
    this.ideas.set(event.idea, next);
  }

  /** Checks the event against the idea's present state, then writes it. Nothing is written when it does not fit. */
  add(event, idea, data = {}, at = new Date().toISOString()) {
    const entry = { at, idea, event, ...data };
    this.#apply(entry);
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    return this.get(idea);
  }

  get(id) {
    return this.ideas.get(id);
  }

  all(...states) {
    return [...this.ideas.values()].filter((idea) => !states.length || states.includes(idea.state));
  }

  undecided() {
    return this.all(...UNDECIDED);
  }

  /** Why an idea may not be raised now, or null. Saying no and taking it back both count as a no. */
  quiet(id, now = Date.now()) {
    const idea = this.get(id);
    if (!["declined", ...GONE].includes(idea?.state) || idea.history.at(-1).event === "replaced") return null;
    const left = QUIET_DAYS - Math.floor((now - Date.parse(idea.since)) / DAY);
    if (left <= 0) return null;
    const said = idea.state === "declined" ? "turned it down" : "took it back";
    return `the person ${said} on ${dayOf(idea.since)}; it may come back in ${left} days`;
  }
}
