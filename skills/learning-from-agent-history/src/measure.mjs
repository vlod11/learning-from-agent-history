// Did an idea help? Everything is counted inside the sessions of its own job, which the agent names. A plain count per
// month would mostly show how much the person worked, and other jobs run the same commands.
import { listingSize } from "./shelf.mjs";

const COUNTS = {
  step: "how often a step ran",
  skill: "how often a skill was used",
  correction: "how often the person corrected this",
  trouble: "minutes lost while a step was failing",
  listing: "characters of skill descriptions",
};
/** Anything smaller than this is noise at one person's scale. */
const CLEAR = 0.2;
/** A script or skill has taken the job over when at least this much of it goes through it. */
const TAKEN_OVER = 0.5;
/** Fewer sessions than this say nothing yet ... */
const ENOUGH = 3;
/** ... unless the idea has waited this many days longer than it had to. */
const PATIENCE = 60;
export const DUE_DAYS = 30;
/** Habits change, so an idea that the person kept has to prove itself again after this many days. */
export const AGAIN_DAYS = 90;

const regex = (match) => new RegExp(match, "iu");
const oneDecimal = (value) => Math.round(value * 10) / 10;

function compiled(match) {
  try {
    return match ? regex(match) : null;
  } catch {
    return null;
  }
}

/** `names` are the scripts and skills that a draft installs, as they will show up on the cards. */
export function checkMeasure(spec, names = []) {
  if (!spec || typeof spec !== "object") return ['measure is missing: { "count", "match", "want" }'];
  const wrong = [];
  if (!(spec.count in COUNTS)) wrong.push(`measure.count must be one of ${Object.keys(COUNTS).join(", ")}`);
  if (!["less", "more"].includes(spec.want)) wrong.push('measure.want must be "less" or "more"');
  if (spec.count === "listing") return wrong;

  if (!compiled(spec.match)) wrong.push("measure.match must be a regular expression");
  const thing = names.join(" or ");
  if (spec.used === undefined) {
    if (names.length) {
      wrong.push(
        `measure.used is missing: a regular expression for ${thing}, or nobody can tell later whether it was used`,
      );
    }
    return wrong;
  }
  const used = compiled(spec.used);
  if (!used) wrong.push("measure.used must be a regular expression");
  else if (names.length && !names.some((name) => used.test(name))) {
    wrong.push(`measure.used does not match ${thing}, so it would always look unused`);
  }
  return wrong;
}

export const describe = (spec) =>
  spec.count === "listing" ? "characters taken by skill descriptions" : `${COUNTS[spec.count]} (${spec.match})`;

/** What one card holds of the thing that is counted: [name, amount]. */
const PARTS = {
  step: (card, wanted) => card.steps.filter(([name]) => wanted.test(name)),
  skill: (card, wanted) => card.skills.filter(([name]) => wanted.test(name)),
  trouble: (card, wanted) =>
    card.trouble.filter((item) => wanted.test(item.step)).map((item) => [item.step, item.minutes]),
  correction: (card, wanted) =>
    card.fixes
      .filter((fix) => wanted.test(fix.text) || wanted.test(fix.after ?? ""))
      .map(() => ["corrections", 1]),
};

/** The number for one job: an average over its sessions, how many of them have any, and what was counted. */
export function measure(spec, { cards = [], skills }) {
  if (spec.count === "listing") return { value: listingSize(skills) };
  const wanted = regex(spec.match);
  const sums = new Map();
  let hit = 0;
  for (const card of cards) {
    const found = PARTS[spec.count](card, wanted).filter(([, amount]) => amount);
    if (found.length) hit += 1;
    for (const [name, amount] of found) sums.set(name, (sums.get(name) ?? 0) + amount);
  }
  const parts = [...sums].sort((a, b) => b[1] - a[1]);
  const total = parts.reduce((sum, [, amount]) => sum + amount, 0);
  return { value: oneDecimal(total / Math.max(1, cards.length)), hit, of: cards.length, parts };
}

/**
 * How much of a job went through the installed thing. A session that used it belongs to the job even if the agent did
 * not name it. One where it failed and never worked again was done by hand after all.
 */
export function share(spec, named, all) {
  const it = regex(spec.used);
  const used = (card) => [...card.steps, ...card.skills].some(([name]) => it.test(name));
  const gaveUp = (card) => card.trouble.some((item) => it.test(item.step) && !item.solved);
  const mine = [...new Map([...named, ...all.filter(used)].map((card) => [card.id, card])).values()];
  const tried = mine.filter(used);
  const failed = tried.filter(gaveUp).length;
  const about = (replies = []) => replies.some((reply) => reply.did?.some((name) => it.test(name)));
  return {
    done: tried.length - failed,
    failed,
    of: mine.length,
    approved: tried.filter((card) => about(card.praise)).length,
    corrected: tried.filter((card) => about(card.fixes)).length,
  };
}

/** Use only proves something about a new thing. A better version of what the job already used needs a better number. */
export const byShare = (spec, already = 0) => !!spec.used && !already;

/** How much better the number got, as a part of what it was. Negative is worse. */
function gain(spec, before, after) {
  const change = before === 0 ? Number(after !== 0) : (after - before) / before;
  return spec.want === "less" ? -change : change;
}

function compare(spec, before, after) {
  if (typeof before !== "number") return { advice: "fix", why: "there is no earlier number to compare with" };
  const better = gain(spec, before, after);
  const text = `${before} before, ${after} now`;
  if (better >= CLEAR || (spec.count === "listing" && better > 0)) return { advice: "keep", why: text };
  if (better <= -CLEAR) return { advice: "remove", why: `${text}: it got worse` };
  return { advice: "fix", why: `${text}: no clear change` };
}

/**
 * Advice for the person, or null while there is too little to go by. `days` have passed since the install, or since
 * the person kept the idea when it is looked at `again`.
 */
export function judge(spec, facts) {
  const { before, after, already, done, failed = 0, of, days, again, approved = 0, corrected = 0 } = facts;
  if (spec.count === "listing") return compare(spec, before, after);
  if (of < ENOUGH && days < (again ? AGAIN_DAYS : DUE_DAYS) + PATIENCE) return null;
  if (!of) {
    const since = again ? "you kept it" : "the install";
    return { advice: "remove", why: `the job did not come up in this run, ${Math.floor(days)} days after ${since}` };
  }
  if (!byShare(spec, already)) return compare(spec, before, after);

  const broke = failed ? `; it was tried and failed in ${failed} more` : "";
  if (!done) {
    const why = `it did the work in none of the ${of} sessions of this job${broke}`;
    return { advice: failed ? "fix" : "remove", why };
  }
  const part = done / of;
  const replies = [approved && `approved the result in ${approved}`, corrected && `corrected it in ${corrected}`];
  const said = approved || corrected ? `; you ${replies.filter(Boolean).join(" and ")}` : "";
  const why = `it did the work in ${done} of ${of} sessions of this job (${Math.round(part * 100)}%)${broke}${said}`;
  const disliked = corrected > approved && corrected >= done / 2;
  return { advice: part >= TAKEN_OVER && !disliked ? "keep" : "fix", why };
}
