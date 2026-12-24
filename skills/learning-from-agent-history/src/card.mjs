// A card is what is worth knowing about one session: what was asked, what was corrected, what was run, what went
// wrong and how long it took. Text is redacted and short. Cards live in the run folder and are deleted with it.
import { createHash } from "node:crypto";
import { isPersonal, line } from "./redact.mjs";
import { ANSWERS_WITH_ONE, LOOKING, steps } from "./shell.mjs";
import { shorten } from "./text.mjs";
import { MINUTE, dayOf } from "./time.mjs";

/** A longer silence means the person went away; only this much of it counts as working time. */
const IDLE = 5 * MINUTE;
/** Nobody fixes one error for an hour without doing something else in between, so it counts this many minutes. */
const LONGEST_FIX = 15;
/** What a correction or an interruption costs, in minutes. */
const CORRECTION_COST = 2;
/** Pasted logs and documents are not the person's own words, so they are not searched for corrections. */
const PASTE = 2000;

// How a correction starts. Czech "no" means "well", so English "no" needs what usually follows it.
const OPENINGS = {
  english: [
    ["no[,.!]", "no,? (?:not|don'?t|that|this|it|you|i|wait|stop)", "nope", "not (?:that|like|what)", "don'?t"],
    ["do not", "stop", "wrong", "actually", "instead", "never", "undo", "revert", "that'?s (?:not|wrong)"],
    ["this is (?:not|wrong)", "why (?:did|do|are) you", "i (?:said|told you|asked|meant)"],
    ["you (?:forgot|missed|didn'?t|ignored)", "still (?:not|broken|wrong|doesn'?t)", "wtf"],
  ],
  czech: [
    ["ne", "nene", "nechci", "nedělej", "nefunguje", "nerozumíš", "špatně", "to není", "to je špatně"],
    ["místo toho", "znovu", "zase", "vrať", "přestaň", "už zase", "proč jsi", "říkal jsem", "zapomněl"],
    ["pořád (?:ne|to)", "nemáš", "nemělo"],
  ],
  russian: [
    ["нет", "не (?:так|то|надо|нужно|делай|работает)", "неправильно", "неверно", "стоп", "хватит", "опять", "снова"],
    ["почему ты", "я (?:же )?(?:говорил|просил|сказал)", "ты (?:забыл|не)", "верни", "вместо"],
  ],
  ukrainian: [
    ["ні", "не (?:так|те|треба|потрібно|роби|працює)", "неправильно", "невірно", "досить", "знову", "чому ти"],
    ["я (?:ж )?(?:казав|просив|сказав)", "ти (?:забув|не)", "поверни", "замість"],
  ],
};
const CORRECTION = new RegExp(`^(?:${Object.values(OPENINGS).flat(2).join("|")})(?![\\p{L}\\p{N}])`, "iu");

export const isCorrection = (text) => text.length <= PASTE && CORRECTION.test(text.replace(/^[\s"'>*-]+/, ""));

// How a person accepts finished work. "Yes", "ok" and "thanks" are missing on purpose: they mostly answer an offer.
const PRAISE = [
  ["perfect", "great", "excellent", "awesome", "amazing", "brilliant", "nice", "good", "cool", "commit", "merge"],
  ["perfektní", "perfektně", "výborn[ěé]", "skvěl[eé]", "super", "paráda", "parádní", "bezva", "krása"],
  ["отлично", "супер", "идеально", "прекрасно", "круто", "классно?", "здорово"],
  ["чудово", "ідеально", "клас", "відмінно"],
];
const ACCEPTANCE = [
  ["(?:good|great|nice) (?:job|work|one)", "well done", "(?:it |this )?looks (?:good|great|perfect)", "lgtm"],
  ["i (?:like|love) (?:it|this)", "(?:it|now it|everything) works", "works (?:now|great|well|perfectly)"],
  ["(?:commit|merge|ship|push) (?:it|this|them|and)", "(?:už |teď )?(?:to )?funguje", "líbí se mi", "to je ono"],
  ["dobrá práce", "commitni", "mergni", "pushni", "(?:вс[её] |теперь |уже )?работает", "мне нравится"],
  ["(?:за)?коммить", "(?:все |тепер |вже )?працює", "мені подобається", "(?:за)?коміть"],
];
/** A word of praise has to stand alone or lead to the next step: "great, commit it", not "great ideas are rare". */
const ALONE = "(?=\\s*(?:$|[\\n,.!;:)]|(?:and|now|a|teď|и|і|commit|merge|push|ship)(?![\\p{L}\\p{N}])))";
const APPROVAL = new RegExp(
  `^(?:(?:${PRAISE.flat().join("|")})${ALONE}|(?:${ACCEPTANCE.flat().join("|")})(?![\\p{L}\\p{N}]))`,
  "iu",
);
/** "Great, but ..." asks for a change. */
const CONTRAST = /(?<!\p{L})(?:but|however|except|still|only|ale|jen|jenže|však|но|только|але|тільки|лише)(?!\p{L})/iu;
/** The praise is at the start of a message. What follows later is the next request. */
const HEAD = 120;

export function isApproval(text) {
  const said = text.replace(/^[\s"'>*-]+/, "");
  const [first] = /^[^.!?\n]*[.!?]?/.exec(said);
  if (said.length > PASTE || first.endsWith("?") || CONTRAST.test(said.slice(0, HEAD))) return false;
  return APPROVAL.test(said) && !isCorrection(said);
}

export const cardId = ({ agent, profile, id }) =>
  createHash("sha256").update(`${agent}/${profile}/${id}`).digest("hex").slice(0, 8);

const bump = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);
const byCount = (counts) => [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const inOrder = (session) => [...session.events].sort((a, b) => a.at - b.at);

/** Working time so far, at each event. Trouble is measured on the same clock. */
function workingClock(events) {
  let worked = 0;
  return events.map((event, i) => {
    if (i > 0) worked += Math.min(event.at - events[i - 1].at, IDLE);
    return worked;
  });
}

/** Follows each step from its first failure to the moment it works again. */
class Trouble {
  #steps = new Map(); // step -> { fails, minutes, solved }
  #since = new Map(); // step -> when it broke

  failed(step, now) {
    const known = this.#steps.get(step) ?? { fails: 0, minutes: 0, solved: false };
    this.#steps.set(step, { ...known, fails: known.fails + 1, solved: false });
    if (!this.#since.has(step)) this.#since.set(step, now);
  }

  worked(step, now) {
    if (!this.#since.has(step)) return;
    const known = this.#steps.get(step);
    known.minutes += Math.min(LONGEST_FIX, (now - this.#since.get(step)) / MINUTE);
    known.solved = true;
    this.#since.delete(step);
  }

  list() {
    return [...this.#steps]
      .map(([step, known]) => ({ step, ...known, minutes: Math.round(known.minutes) }))
      .sort((a, b) => b.minutes - a.minutes || b.fails - a.fails);
  }
}

/** The step a command stands for: the last one that did more than look around. */
function mainStep(ran) {
  const main = ran.filter((step) => !LOOKING.test(step)).at(-1);
  // Two inline programs are two different programs: the second one working says nothing about the first.
  return main?.endsWith("(inline)") ? undefined : main;
}

/** Goes through a session once and collects everything a card counts. */
function tally(events, clock) {
  const ran = new Map();
  const skills = new Map();
  const refused = { person: 0, rule: 0 };
  const trouble = new Trouble();
  const fixes = [];
  const praise = [];
  const calls = new Map(); // ref -> the steps of a command
  const opening = events.find((event) => event.is === "say");
  let stops = 0;
  let lastSkill = null;
  let did = new Set(); // steps and skills since the person last spoke: what a reply is about

  const on = {
    stop() {
      stops += 1;
    },
    say(event) {
      if (event !== opening) {
        const reply = { text: line(event.text), ...(lastSkill ? { after: lastSkill } : {}), did: [...did] };
        if (isCorrection(event.text)) fixes.push(reply);
        else if (isApproval(event.text)) praise.push(reply);
      }
      lastSkill = null;
      did = new Set();
    },
    act(event) {
      if (event.skill) {
        bump(skills, event.skill);
        lastSkill = event.skill;
        did.add(event.skill);
      }
      if (event.command === undefined) return;
      const took = steps(event.command);
      for (const step of took) {
        bump(ran, step);
        did.add(step);
      }
      calls.set(event.ref, took);
    },
    end(event, now) {
      if (event.refused) {
        refused[event.refused] += 1;
        return;
      }
      const main = mainStep(calls.get(event.ref) ?? []);
      if (!main) return;
      if (event.ok) trouble.worked(main, now);
      else if (event.code !== 1 || !ANSWERS_WITH_ONE.test(main)) trouble.failed(main, now);
    },
  };
  events.forEach((event, i) => on[event.is](event, clock[i]));
  return { fixes, praise, stops, refused, skills: byCount(skills), steps: byCount(ran), trouble: trouble.list() };
}

/** Returns a card, or a reason why the session has none: "empty" or "personal". */
export function toCard(session) {
  const { said } = session;
  if (!said.length) return { skip: "empty" };
  if (isPersonal(said)) return { skip: "personal" };

  const events = inOrder(session);
  const clock = workingClock(events);
  return {
    id: cardId(session),
    agent: session.agent,
    profile: session.profile,
    kind: session.kind,
    day: dayOf(session.start),
    project: line(session.project, 40),
    minutes: Math.round(clock.at(-1) / MINUTE),
    turns: said.length,
    ask: line(said.find((text) => text.trim().length > 12) ?? said[0]),
    ...tally(events, clock),
  };
}

/** Minutes a session lost: from failures to the same step working again, and on corrections and interruptions. */
export const lost = (card) =>
  card.trouble.reduce((sum, item) => sum + item.minutes, 0) + CORRECTION_COST * (card.fixes.length + card.stops);

const times = ([step, count]) => (count > 1 ? `${step} x${count}` : step);
const reply = (kind, { after, text }) => `  ${kind}${after ? ` after ${after}` : ""}: ${text}`;
const outcome = (item) => (item.solved ? `${item.minutes} min to fix` : "never fixed");

/** A card as the agent reads it. Empty fields are left out to save room. */
export function show(card) {
  const work = card.steps.filter(([step]) => !LOOKING.test(step)).map(times);
  const bad = card.trouble
    .filter((item) => item.minutes || item.fails > 1)
    .map((item) => `${item.step} failed x${item.fails}, ${outcome(item)}`);
  const skills = card.skills.map(([name]) => name);
  const wasted = lost(card);
  const place = card.project ? ` in ${card.project}` : "";
  return [
    `${card.id} ${card.day} ${card.agent}${place}, ${card.minutes} min, ${card.turns} turns` +
      (wasted ? `, ${wasted} min lost` : ""),
    `  asked: ${card.ask}`,
    ...card.fixes.map((fix) => reply("corrected", fix)),
    ...card.praise.map((fine) => reply("approved", fine)),
    skills.length ? `  skills: ${shorten(skills, 5)}` : "",
    work.length ? `  ran: ${shorten(work, 7)}` : "",
    bad.length ? `  trouble: ${shorten(bad, 3, "; ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const commandText = (command) => (Array.isArray(command) ? command.at(-1) : command);
const failure = (event) => (event.refused ? `refused by ${event.refused}` : `failed: ${line(event.text, 200)}`);

/** One session in order, for writing or testing a draft. Longer than a card, and redacted the same way. */
export function timeline(session, limit = 160) {
  const out = [];
  const calls = new Map(); // ref -> where its line is
  for (const event of inOrder(session)) {
    if (event.is === "say") out.push(`person: ${line(event.text, 400)}`);
    else if (event.is === "stop") out.push("person interrupted");
    else if (event.is === "end") {
      if (!event.ok && calls.has(event.ref)) out[calls.get(event.ref)] += `\n    ${failure(event)}`;
    } else if (event.command !== undefined) {
      calls.set(event.ref, out.length);
      out.push(`ran: ${line(commandText(event.command), 300)}`);
    } else if (event.skill) out.push(`skill: ${event.skill}`);
    else if (event.tool && !out.at(-1)?.startsWith(`tool: ${event.tool}`)) out.push(`tool: ${line(event.tool, 60)}`);
  }
  if (out.length <= limit) return out;
  const tail = 40;
  return [...out.slice(0, limit - tail), `... ${out.length - limit} more ...`, ...out.slice(-tail)];
}
