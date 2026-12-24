// The person decides: the review, and the commands that carry out what was said in the chat.
import { openDesk } from "../desk.mjs";
import * as ideas from "../ideas.mjs";
import { asText } from "../page.mjs";
import { short } from "../places.mjs";
import { Run, sweep } from "../run.mjs";
import { number, one, say } from "./input.mjs";

const HOW_TO_ANSWER =
  "Ask about each one. On a yes: apply <id>. Otherwise: decline <id> [--later]. " +
  'After "measured": keep <id> or undo <id>.';

/** What each button does. */
const ANSWERS = {
  yes: (id, { skip, note, rev }) => ideas.install(id, { skip, note, rev }),
  later: (id, { note }) => ideas.decline(id, { later: true, note }),
  no: (id, { note }) => ideas.decline(id, { note }),
  keep: (id, { note }) => ideas.keep(id, note),
  remove: (id, { note }) => ideas.takeBack(id, note),
};

/** Turns drafts that passed into proposals. A review also works without a run, for what is still open. */
function proposeFrom(name) {
  if (!name && !Run.all().length) return [];
  return ideas.propose(Run.open(name));
}

/** Carries out the clicks of one review and remembers them for the report at the end. */
class Decisions {
  made = [];

  constructor(items) {
    this.shown = new Set(items.map((item) => item.id));
  }

  /** Ideas that were not on the page when it opened stay out of it. */
  open() {
    return ideas.decisions().filter((item) => this.shown.has(item.id));
  }

  answer({ id, rev, answer, skip = [], note = "" }) {
    if (!this.shown.has(id)) throw new Error("This idea is not part of the review");
    if (!Object.hasOwn(ANSWERS, answer)) throw new Error("Unknown answer");
    const without = skip.length ? ` without ${skip.join(", ")}` : "";
    const line = `${id}: ${answer}${without}${note ? ` (${note})` : ""}`;
    try {
      const result = ANSWERS[answer](id, { skip, note, rev });
      this.made.push(line);
      return result;
    } catch (error) {
      this.made.push(`${line} FAILED: ${error.message}`);
      throw error;
    }
  }

  undo(id) {
    const files = ideas.takeBack(id);
    this.made.push(`${id}: undone`);
    return files;
  }
}

export async function review({ options }) {
  const notes = proposeFrom(options.run);
  sweep({ all: true });
  const items = ideas.decisions();
  say(
    notes.map((note) => `Not in the review: ${note}`),
    `${items.length} to decide.`,
  );
  if (!items.length) return;
  if (options.text) {
    say("", asText(items), "", HOW_TO_ANSWER);
    return;
  }
  const decisions = new Decisions(items);
  const desk = await openDesk({
    items: () => decisions.open(),
    answer: (data) => decisions.answer(data),
    undo: (id) => decisions.undo(id),
    minutes: number(options.minutes, 120, "minutes"),
    port: options.port ? Number(options.port) : 0,
  });
  say(`Open ${desk.url}`, "It works on this computer only. This command ends when the person presses Finish.");
  say(`The review ${await desk.done}.`, decisions.made.length ? decisions.made : "No decisions were made.");
}

export function apply({ words, options }) {
  const id = one(words, "idea");
  const paths = ideas.install(id, { skip: options.skip?.split(","), note: options.note });
  say(`Installed: ${paths.map(short).join(", ")}`, `To take it back: undo ${id}`);
}

export function decline({ words, options }) {
  const id = one(words, "idea");
  say(`${id} is now ${ideas.decline(id, { later: options.later, note: options.note })}`);
}

export function keep({ words, options }) {
  const id = one(words, "idea");
  say(`${id} is now ${ideas.keep(id, options.note)}`);
}

export function undo({ words, options }) {
  say(ideas.takeBack(one(words, "idea"), options.note).map((file) => `${short(file.path)}: ${file.how}`));
}
