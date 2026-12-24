// Does a draft help? Only a draft that passes here reaches the review.
import { join } from "node:path";
import { tasks } from "../draft.mjs";
import { inspect } from "../ideas.mjs";
import { Journal } from "../journal.mjs";
import { describe } from "../measure.mjs";
import { Run } from "../run.mjs";
import { shorten } from "../text.mjs";
import { AT_ONCE, RUN_USD, tryInstructions, tryScript } from "../trial.mjs";
import { listed, number, one, say } from "./input.mjs";

/** The number an idea has to beat, and what was counted for it, so a wrong pattern is seen before the review. */
function toBeat({ measure }, { value, hit, of, parts, already }) {
  const counted = parts.map(([name, amount]) => `${name} ${amount}`);
  return [
    `Before: ${value} per session of this job, found in ${hit} of its ${of} sessions (${describe(measure)})`,
    counted.length > 0 && `Counted: ${shorten(counted, 5)}`,
    hit < of / 2 &&
      "That is less than half of the sessions, so check whether measure.match is what this job really repeats.",
    already > 0 &&
      `measure.used (${measure.used}) already matches ${already} of these sessions, so later the number above ` +
        "decides, not how often it is used. For something new, choose a pattern that only fits the new thing.",
  ];
}

/** Rules, skills and notes are tested once, on sessions their author had not seen. */
function spoiled(draft, earlier, openedAt) {
  const wrong = [];
  if (draft.form !== "script" && earlier && !earlier.passed) {
    wrong.push(
      `it failed its test in this run (${earlier.why}). ` +
        "Rewriting it until the same tasks pass would prove nothing, so leave it",
    );
  }
  if (openedAt && openedAt !== draft.rev) {
    wrong.push(
      "it was changed after its held-back sessions were opened, so they cannot test it any more. " +
        "Drop it, or start again under a new id in a later run",
    );
  }
  return wrong;
}

function askFirst(id, count, { runs, maxUsd }) {
  const total = count * runs * 2;
  say(
    `${id} is ready to test: ${count} tasks x ${runs} runs x 2 (with and without) = ${total} runs, ` +
      `about $${(total * RUN_USD).toFixed(2)} of usage, more if the tasks are long. ` +
      `No new run starts once $${maxUsd} is reached, but up to ${AT_ONCE} that are already going still finish.`,
    process.env.ANTHROPIC_API_KEY && "ANTHROPIC_API_KEY is set, so this would be billed to that key.",
    "Next: ask the person, then run it again with --go",
  );
}

export function test({ words, options }) {
  const run = Run.open(options.run);
  const id = one(words, "draft");
  const { folder, draft, job, wrong, result: earlier, number: before } = inspect(run, id);
  if (draft.form === "hide") {
    say("Hiding is not tested: it only changes what is listed, and undo brings it back. Next: review");
    return;
  }
  const limits = { runs: number(options.runs, 3, "runs"), maxUsd: number(options["max-usd"], 3, "max-usd") };
  const isScript = draft.form === "script";
  const plan = isScript ? null : tasks(folder, { job });
  const openedAt = run.readIf("opened.json", {})[draft.id];
  const blocking = [...wrong, ...(plan?.wrong ?? []), ...spoiled(draft, earlier, openedAt)];
  if (blocking.length) throw new Error(listed(`${id} is not ready`, blocking));

  if (before) say(toBeat(draft, before));
  if (!isScript && !options.go) {
    askFirst(id, plan.names.length, limits);
    return;
  }
  const result = isScript ? tryScript(folder, draft) : tryInstructions(draft, plan, limits);
  run.write(join("drafts", id, "result.json"), { ...result, rev: draft.rev, at: new Date().toISOString() });
  if (result.passed) {
    say(`${id} passed: ${result.why}. Next: review`);
    return;
  }
  const { title, form, rev } = draft;
  new Journal().add("dropped", draft.id, { title, form, rev, note: result.why });
  say(`${id} is dropped: ${result.why}. The reason is saved.`);
  process.exitCode = 1;
}
