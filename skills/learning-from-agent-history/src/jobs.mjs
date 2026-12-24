// The agent reads the cards and names the jobs it sees. This file does the part an agent should not be trusted
// with: checking that the sessions exist, counting them, ranking by time and holding some back for the test.
import { lost } from "./card.mjs";
import { isId } from "./journal.mjs";
import { LOOKING } from "./shell.mjs";
import { plural } from "./text.mjs";

/** What comes back each time, and what to build for it. */
export const REPEATS = { commands: "a script", correction: "a rule", steps: "a short skill", facts: "a note" };
/** Less than this is not a habit yet, and leaves nothing to test a draft on. */
const ENOUGH = { sessions: 3, days: 2 };

/** The newest third of a job's sessions, one to three of them, is kept for the test and not shown while drafting. */
const heldBack = (count) => Math.min(3, Math.max(1, Math.floor(count / 3)));

const total = (cards, amount) => cards.reduce((sum, card) => sum + amount(card), 0);
const cardsOf = (job) => [...new Set(job.cards ?? [])];
const nameOf = (job) => job.id ?? "(no id)";
const looked = (job) => typeof job.second_look === "string" && job.second_look.trim().length > 20;

function mistakes(job, byId) {
  const missing = cardsOf(job).filter((id) => !byId.has(id));
  return [
    !isId(job.id) && "the id must be lower-case words joined by dashes",
    !job.does && "say in one sentence what it does",
    !(job.repeats in REPEATS) && `"repeats" must be one of ${Object.keys(REPEATS).join(", ")}`,
    missing.length > 0 && `no such card: ${missing.join(", ")}`,
    job.second_look !== undefined && !looked(job) && '"second_look" must say what you looked for and what you found',
  ]
    .filter(Boolean)
    .map((text) => `${nameOf(job)}: ${text}`);
}

function claimedTwice(jobs) {
  const owner = new Map();
  const out = [];
  for (const job of jobs) {
    for (const id of cardsOf(job)) {
      if (owner.has(id) && owner.get(id) !== nameOf(job)) {
        out.push(`${id} is in both ${owner.get(id)} and ${nameOf(job)}; a session belongs to its main job`);
      }
      owner.set(id, nameOf(job));
    }
  }
  return out;
}

/** The sessions that lack what is said to repeat. Only a hint: the agent decides whether they belong to the job. */
function misfits(job, cards) {
  if (job.repeats === "correction") return cards.filter((card) => !card.fixes.length);
  if (job.repeats !== "commands") return [];
  const work = new Map(cards.map((card) => [card, card.steps.map(([step]) => step).filter((s) => !LOOKING.test(s))]));
  const runs = [...work.values()].flat(); // a card names each step once
  return cards.filter((card) => !work.get(card).some((step) => runs.filter((other) => other === step).length > 1));
}

function count(job, byId) {
  const mine = cardsOf(job)
    .map((id) => byId.get(id))
    .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  const days = new Set(mine.map((card) => card.day)).size;
  let tooRare = null;
  if (mine.length < ENOUGH.sessions) tooRare = `only ${plural(mine.length, "session")}`;
  else if (days < ENOUGH.days) tooRare = "all on one day";

  const ids = mine.map((card) => card.id);
  const split = ids.length - heldBack(ids.length);
  const learn = mine.slice(0, split);
  return {
    id: job.id,
    does: job.does,
    repeats: job.repeats,
    build: REPEATS[job.repeats],
    covered_by: job.covered_by ?? null,
    sessions: mine.length,
    days,
    minutes: total(mine, (card) => card.minutes),
    lost: total(mine, lost),
    qualifies: !tooRare,
    why_not: tooRare,
    looked: looked(job),
    misfits: misfits(job, mine).map((card) => card.id),
    approved: learn.filter((card) => card.praise.length).map((card) => card.id),
    learn: learn.map((card) => card.id),
    held: tooRare ? [] : ids.slice(split),
  };
}

/** Time lost to failures and corrections counts in full. A tenth of the rest is a guess at what a tool saves. */
const weight = (job) => job.lost + job.minutes / 10;

export function rank(named, cards) {
  const jobs = named?.jobs;
  if (!Array.isArray(jobs)) throw new Error('Expected { "jobs": [ { "id", "does", "cards", "repeats" } ] }');
  const byId = new Map(cards.map((card) => [card.id, card]));
  const wrong = [...jobs.flatMap((job) => mistakes(job, byId)), ...claimedTwice(jobs)];
  if (wrong.length) throw new Error(`Fix the jobs file:\n- ${wrong.join("\n- ")}`);
  return jobs
    .map((job) => count(job, byId))
    .sort((a, b) => b.qualifies - a.qualifies || weight(b) - weight(a));
}
