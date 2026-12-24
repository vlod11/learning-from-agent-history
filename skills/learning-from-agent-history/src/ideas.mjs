// The life of an idea: a tested draft is proposed, the person decides, it is installed, measured and maybe taken
// back. Each step is an event in the journal; the text to install is kept beside it, so a run can be deleted.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apply, preview, undo } from "./change.mjs";
import { load, problems } from "./draft.mjs";
import { IN_USE, Journal } from "./journal.mjs";
import { AGAIN_DAYS, DUE_DAYS, byShare, describe, judge, measure, share } from "./measure.mjs";
import { stateHome } from "./places.mjs";
import { SHELF_DAYS } from "./run.mjs";
import { ROOM, shelf } from "./shelf.mjs";
import { plural } from "./text.mjs";
import { DAY, dayOf, folderStamp } from "./time.mjs";

// ---- the saved text of an idea ----

const savedPath = (id, rev) => join(stateHome(), "drafts", id, `${rev}.json`);
export const hasText = (idea) => !!idea.rev && existsSync(savedPath(idea.id, idea.rev));
const savedText = (idea) => JSON.parse(readFileSync(savedPath(idea.id, idea.rev), "utf8"));

function saveText(draft, about) {
  mkdirSync(join(stateHome(), "drafts", draft.id), { recursive: true });
  writeFileSync(savedPath(draft.id, draft.rev), JSON.stringify({ draft, ...about }, null, 1));
}

// ---- from a draft to a proposal ----

/** The cards of a ranked job, as long as the run still has them. */
function cardsOf(run, job) {
  if (!run.has("cards.json")) return null;
  const ids = new Set([...(job?.learn ?? []), ...(job?.held ?? [])]);
  return run.cards.filter((card) => ids.has(card.id));
}

/** What the journal has against a draft. */
function conflicts(folderName, draft, journal) {
  const wrong = [];
  const quiet = journal.quiet(draft.id);
  if (draft.id !== folderName) wrong.push(`the folder is called ${folderName} but the id is ${draft.id}`);
  if (quiet) wrong.push(quiet);
  if (IN_USE.includes(journal.get(draft.id)?.state)) {
    const how = `Give the new version its own id and "supersedes": ["${draft.id}"]`;
    wrong.push(`${draft.id} is installed already. ${how}`);
  }
  for (const old of draft.supersedes ?? []) {
    if (!journal.get(old)) wrong.push(`supersedes names an unknown idea: ${old}`);
  }
  return wrong;
}

/** A draft with everything known about it: what is wrong with it, how its test went and the number it has to beat. */
export function inspect(run, id) {
  const { info } = run;
  const folder = run.path("drafts", id);
  const draft = load(folder);
  const ranked = run.readIf("ranking.json", []);
  const job = ranked.find((entry) => entry.id === (draft.job ?? draft.id)) ?? null;
  const wrong = [
    ...problems(draft, { job, project: info.project, crowded: info.listing > ROOM["200k"] }),
    ...conflicts(id, draft, new Journal()),
  ];
  const result = run.readIf(join("drafts", id, "result.json"));

  const mine = cardsOf(run, job);
  let number = null;
  if (draft.form !== "hide" && mine && !wrong.length) {
    number = measure(draft.measure, { cards: mine });
    if (!number.hit && draft.measure.want === "less") {
      const where = `the ${number.of} sessions of this job`;
      wrong.push(`measure.match (${draft.measure.match}) finds nothing in ${where}, so there is nothing to beat`);
    }
    if (draft.measure.used) {
      const { done, failed } = share(draft.measure, mine, mine);
      number.already = done + failed;
    }
  }
  return { folder, draft, job, wrong, result, number };
}

/** Why a draft cannot be proposed, or null when it can. */
function reasonToWait({ draft, result, wrong, number }) {
  if (result && !result.passed) return `dropped, ${result.why}`;
  if (draft.form !== "hide") {
    if (!result) return "not tested yet";
    if (result.rev !== draft.rev) return "changed since its test";
  }
  if (wrong.length) return wrong.join("; ");
  if (draft.form !== "hide" && !number) {
    return "the cards are gone, so there is no number to compare with later. Run collect again";
  }
  return null;
}

/** True when the person already has this very version in front of them, or has decided about it. */
function isSettled(draft, journal) {
  const known = journal.get(draft.id);
  if (known?.rev !== draft.rev) return false;
  return !!journal.quiet(draft.id) || ["proposed", "accepted", ...IN_USE].includes(known.state);
}

/** The size of the skill list when the run was made. */
function listingThen(run, spec) {
  const skills = new Map(run.read("shelf.json").map((skill) => [skill.name, skill]));
  return measure(spec, { skills });
}

/** Drafts of a run that passed become proposals. Returns why the others did not. */
export function propose(run) {
  const journal = new Journal();
  const notes = [];
  for (const id of run.drafts()) {
    const seen = inspect(run, id);
    const { draft, job } = seen;
    if (isSettled(draft, journal)) continue;
    const reason = reasonToWait(seen);
    if (reason) {
      notes.push(`${id}: ${reason}`);
      continue;
    }
    const { learn, held, ...about } = job ?? {};
    saveText(draft, { job: job ? about : null, trial: seen.result, project: run.info.project });
    // The number to beat is written down here, because the cards are about to be deleted.
    const before = seen.number ?? listingThen(run, draft.measure);
    journal.add("proposed", draft.id, {
      title: draft.title,
      form: draft.form,
      rev: draft.rev,
      ...(job ? { job: job.id } : {}),
      measure: draft.measure,
      before: before.value,
      ...(before.already ? { already: before.already } : {}),
    });
  }
  return notes;
}

// ---- what the person has to decide ----

function hiding(draft) {
  if (draft.form !== "hide") return null;
  const family = /^hide-(.+)-skills(?:-\d+)?$/.exec(draft.id)?.[1] ?? "";
  return {
    family: family === "unused" ? "" : family,
    count: draft.changes.length,
    size: draft.changes.reduce((sum, change) => sum + (change.size ?? 0), 0),
    days: SHELF_DAYS,
  };
}

/** The day the person last decided to keep the idea as it is installed now, or null. */
function keptOn(idea) {
  const at = idea.history.findLast((event) => event.event === "kept")?.at;
  return at && Date.parse(at) > Date.parse(idea.installed_on) ? at : null;
}

function measuredItem(idea) {
  const kept = keptOn(idea);
  const { advice, why } = idea.history.findLast((event) => event.event === "measured");
  return {
    kind: "measured",
    id: idea.id,
    rev: idea.rev,
    form: idea.form,
    title: idea.title,
    measured: {
      on: dayOf(idea.installed_on),
      kept: kept && dayOf(kept),
      advice,
      why,
      spec: idea.measure,
      already: idea.already,
    },
  };
}

function newItem(idea, today) {
  const saved = savedText(idea);
  return {
    kind: "new",
    id: idea.id,
    ...saved,
    hide: hiding(saved.draft),
    before: idea.before,
    already: idea.already,
    waiting: dayOf(idea.since) < today || !!idea.snoozed,
  };
}

/** What waited since last time comes first, then new ideas by time lost, then tidying up by size. */
function byTurn(a, b) {
  const turn = (item) => (item.waiting ? 0 : item.hide ? 2 : 1);
  const size = (item) => item.hide?.size ?? 0;
  const lost = (item) => item.job?.lost ?? 0;
  return turn(a) - turn(b) || size(b) - size(a) || lost(b) - lost(a);
}

/** Everything that needs the person: measured ideas first, then all that are not decided yet. */
export function decisions(today = dayOf(Date.now())) {
  const journal = new Journal();
  const open = journal.undecided().filter(hasText).map((idea) => newItem(idea, today));
  return [...journal.all("measured").map(measuredItem), ...open.sort(byTurn)];
}

// ---- carrying out a decision ----

function find(journal, id, states, why) {
  const idea = journal.get(id);
  if (!idea) throw new Error(`No such idea: ${id}`);
  if (!states.includes(idea.state)) throw new Error(`${id} is ${idea.state}, ${why}`);
  return idea;
}

const noteIn = (note) => (note ? { note } : {});

/** Only ever called for a yes that the person gave. `skip` leaves out changes by their label. */
export function install(id, { skip = [], note, rev } = {}) {
  const journal = new Journal();
  const idea = find(journal, id, ["proposed", "accepted"], "so there is nothing to install");
  if (!hasText(idea)) {
    throw new Error(`The text to install for ${id} is gone. Write a new draft for it, or decline it.`);
  }
  if (rev && rev !== idea.rev) throw new Error("This idea has changed since the page was opened. Reload the page.");
  const { draft, project } = savedText(idea);
  const changes = draft.changes.filter((change) => !skip.includes(change.label));
  if (!changes.length) throw new Error("Nothing is left to install");

  preview(changes, project); // whatever would fail, fails before the yes is written down
  journal.add("accepted", id, { ...noteIn(note), ...(skip.length ? { skip } : {}) });
  const folder = join(stateHome(), "undo", `${folderStamp()}-${id}`);
  const paths = apply(changes, folder, project).files.map((file) => file.path);
  journal.add("installed", id, { undo: folder, paths });
  for (const old of draft.supersedes ?? []) {
    const was = journal.get(old).state;
    if (was !== "removed") journal.add("replaced", old, { by: id, was });
  }
  return paths;
}

export function decline(id, { later = false, note } = {}) {
  const journal = new Journal();
  find(journal, id, ["proposed", "accepted"], "so there is nothing to turn down");
  return journal.add(later ? "later" : "declined", id, noteIn(note)).state;
}

export function keep(id, note) {
  const journal = new Journal();
  find(journal, id, IN_USE, "so there is nothing to keep");
  return journal.add("kept", id, noteIn(note)).state;
}

export function takeBack(id, note) {
  const journal = new Journal();
  const idea = find(journal, id, IN_USE, "so there is nothing to undo");
  if (!idea.undo) throw new Error(`There is no copy of the old files for ${id}, so it has to be removed by hand`);
  const files = undo(idea.undo);
  journal.add(idea.state === "installed" ? "undone" : "removed", id, noteIn(note));
  // What this idea had replaced is back in place, so its record comes back too.
  for (const old of journal.all("removed")) {
    const last = old.history.at(-1);
    if (last.event === "replaced" && last.by === id) journal.add("returned", old.id, { state: last.was });
  }
  return files;
}

// ---- 30 days later, and 90 days after every "keep" ----

/**
 * Ideas in use with a number to check, and when. `byJob` ones need the agent to name the sessions of their job. The
 * size of the skill list is checked only once: months later it says more about new skills than about this idea.
 */
export function due(now = Date.now()) {
  return new Journal()
    .all(...IN_USE)
    .filter((idea) => idea.undo && idea.measure)
    .map((idea) => {
      const kept = keptOn(idea);
      const from = kept ?? idea.installed_on;
      const on = Date.parse(from) + (kept ? AGAIN_DAYS : DUE_DAYS) * DAY;
      const byJob = idea.measure.count !== "listing";
      return { ...idea, job: idea.job ?? idea.id, from, again: !!kept, on, ready: on <= now, byJob };
    })
    .filter((idea) => idea.byJob || !idea.again);
}

/** Compares an idea with the time before it. `named` are the cards of its job, `all` every card of the run. */
export function weigh(idea, { named = [], all = [] } = {}, now = Date.now()) {
  const spec = idea.measure;
  const later = (cards) => cards.filter((card) => card.day > dayOf(idea.from));
  const mine = later(named);
  const shared = byShare(spec, idea.already);
  const facts = {
    before: idea.before,
    already: idea.already,
    days: (now - Date.parse(idea.from)) / DAY,
    again: idea.again,
    of: mine.length,
    after: measure(spec, { cards: mine, skills: idea.byJob ? null : shelf() }).value,
    ...(shared ? share(spec, mine, later(all)) : {}),
  };
  const result = judge(spec, facts);
  if (!result) {
    const seen = plural(facts.of, "session");
    return (
      `${idea.id}: only ${seen} of this job since it was ${idea.again ? "kept" : "installed"}, too few to judge. ` +
      "It stays, and is looked at again next time"
    );
  }
  new Journal().add("measured", idea.id, {
    value: facts.after,
    ...(shared ? { done: facts.done, failed: facts.failed, approved: facts.approved, corrected: facts.corrected } : {}),
    ...(idea.byJob ? { of: facts.of } : {}),
    ...result,
  });
  return `${idea.id}: ${shared ? "" : `${describe(spec)}: `}${result.why}. Suggestion: ${result.advice}`;
}
