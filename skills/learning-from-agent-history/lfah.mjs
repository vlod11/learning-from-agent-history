#!/usr/bin/env node
// The one command of this skill. Each subcommand does one step and says what the next one is.
import { apply, decline, keep, review, undo } from "./src/commands/deciding.mjs";
import { check } from "./src/commands/health.mjs";
import { parse } from "./src/commands/input.mjs";
import { cards, collect, jobs } from "./src/commands/reading.mjs";
import { test } from "./src/commands/testing.mjs";

const USAGE = `lfah <command>
  collect [--days 30] [--agents claude,codex,antigravity] [--project <dir>]   read the history into a new run
  cards [--page 1]                 read the session cards
  cards --id <card>                one session in order (--for-test <draft> for one that is held back)
  jobs [file.json]                 check, count and rank the jobs you named (jobs.json in the run folder)
  test <draft> [--go] [--runs 3] [--max-usd 3]   does the draft help? Without --go it only checks and shows the plan
  review [--text] [--minutes 120]  let the person decide
  apply <id> [--skip a,b]          install what the person said yes to in the chat
  decline <id> [--later] [--note <why>]
  keep <id>                        after measuring: it stays
  undo <id>                        put the old files back
  check                            health, what is due, and before/after numbers
Every command takes --run <name>; the newest run is used otherwise.`;

const COMMANDS = { collect, cards, jobs, test, review, apply, decline, keep, undo, check };

try {
  const input = parse(process.argv.slice(2));
  if (!input.command || input.options.help || input.command === "help") console.log(USAGE);
  else if (Object.hasOwn(COMMANDS, input.command)) await COMMANDS[input.command](input);
  else throw new Error(`Unknown command "${input.command}"\n${USAGE}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
