// Is everything still in place, and is there something to do?
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decisions, due, hasText, weigh } from "../ideas.mjs";
import { IN_USE, Journal, STATES } from "../journal.mjs";
import { claudeHome, expand, namesIn, short, skillRoots } from "../places.mjs";
import { HISTORY_DAYS, SHELF_DAYS, sweep } from "../run.mjs";
import { plural } from "../text.mjs";
import { dayOf } from "../time.mjs";
import { say } from "./input.mjs";

const names = (ideas) => ideas.map((idea) => idea.id).join(", ");

function countLine(journal) {
  const counts = STATES.map((state) => [state, journal.all(state).length]).filter(([, count]) => count);
  return `Ideas: ${counts.map(([state, count]) => `${count} ${state}`).join(", ") || "none yet"}`;
}

/** Habits that come up once a month need more history than Claude Code keeps on its own. */
function retentionLine() {
  if (!existsSync(claudeHome())) return null;
  let days = HISTORY_DAYS;
  try {
    days = JSON.parse(readFileSync(join(claudeHome(), "settings.json"), "utf8")).cleanupPeriodDays ?? days;
  } catch {
    // No settings file, so nothing was changed.
  }
  if (days >= SHELF_DAYS) return `Claude Code keeps its history for ${days} days`;
  return (
    `Claude Code deletes its history after ${days} days. Set cleanupPeriodDays to 180 in ` +
    `${short(claudeHome())}/settings.json, or slow habits can never show up`
  );
}

function brokenLinks() {
  return Object.values(skillRoots())
    .flat()
    .flatMap((root) => namesIn(root).map((name) => join(root, name)))
    .filter((path) => !existsSync(path))
    .map((path) => `Broken link: ${short(path)}`);
}

/** Installed files that somebody deleted or moved. */
function missingFiles(journal) {
  return journal
    .all(...IN_USE)
    .filter((idea) => idea.undo)
    .flatMap((idea) => (idea.paths ?? []).map((path) => ({ id: idea.id, path })))
    .filter(({ path }) => !existsSync(expand(path)))
    .map(({ id, path }) => `${id}: ${short(path)} is gone`);
}

/** What can be measured without reading sessions is measured right here. */
function dueLines(ideas) {
  return ideas
    .filter((idea) => !idea.ready || !idea.byJob)
    .map((idea) => {
      if (idea.ready) return weigh(idea);
      return `${idea.id}: will be measured ${idea.again ? "again " : ""}on ${dayOf(idea.on)}`;
    });
}

export function check() {
  const gone = sweep();
  const journal = new Journal();
  const open = due().filter((idea) => idea.state !== "measured");
  const toRead = open.filter((idea) => idea.ready && idea.byJob);
  const textless = journal.undecided().filter((idea) => !hasText(idea));
  say(
    journal.damaged > 0 && `${journal.damaged} lines of ${journal.path} do not fit and were ignored`,
    countLine(journal),
    gone > 0 && `Deleted the cards of ${plural(gone, "older run")}`,
    retentionLine(),
    brokenLinks(),
    missingFiles(journal),
    dueLines(open),
    toRead.length > 0 &&
      `Time to measure: ${names(toRead)}. That needs the sessions of their jobs: collect, cards, then jobs`,
    textless.length > 0 && `Undecided, but the text to install is gone: ${names(textless)}`,
  );
  const waiting = decisions().length; // after measuring, because a measured idea needs a decision
  if (toRead.length) say("Next: collect");
  else say(waiting ? `Next: review (${waiting} to decide)` : "Next: collect, when you want to look for new jobs");
}
