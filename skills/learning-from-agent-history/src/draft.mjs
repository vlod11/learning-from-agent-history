// A draft is a folder: draft.json, the files it would install, and its test. This file loads one and says what is
// wrong with it before anybody spends time on testing it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { kindOf, preview, targetOf } from "./change.mjs";
import { isId } from "./journal.mjs";
import { checkMeasure } from "./measure.mjs";
import { namesIn } from "./places.mjs";

export const FORMS = ["script", "rule", "skill", "note", "hide"];
/** The size of one draft. Skills help most when they are small, so a long one is refused rather than trimmed later. */
const MOST = { files: 3, words: 600, description: 500, line: 400 };
/** Fewer test tasks than this would mostly show luck. */
const TASKS = 3;

/** A rule is a pair: what must hold, and what to say when it does not. */
const broken = (rules) => rules.filter(([holds]) => !holds).map(([, text]) => text);

const isSkillFile = (change) => basename(targetOf(change)) === "SKILL.md";
const isText = (change) => /\.md$/i.test(targetOf(change));

/** A change that names a file from the draft's folder gets the text of that file. */
function withText(change, folder) {
  if (typeof change.put !== "string" || change.text !== undefined) return change;
  const file = normalize(String(change.file ?? ""));
  if (!change.file || isAbsolute(file) || file.startsWith("..")) {
    throw new Error(`"file" must be a path inside the draft's files folder: ${change.file}`);
  }
  const from = join(folder, "files", file);
  if (!existsSync(from)) throw new Error(`Missing ${from}`);
  return { ...change, text: readFileSync(from, "utf8") };
}

export function load(folder) {
  const path = join(folder, "draft.json");
  if (!existsSync(path)) throw new Error(`No draft.json in ${folder}`);
  let draft;
  try {
    draft = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`draft.json is not valid JSON: ${error.message}`);
  }
  draft.changes = (draft.changes ?? []).map((change) => withText(change, folder));
  // A fingerprint of what would be installed and how it will be judged. A result only counts for the same one.
  const judged = JSON.stringify([draft.id, draft.form, draft.changes, draft.measure]);
  draft.rev = createHash("sha256").update(judged).digest("hex").slice(0, 12);
  return draft;
}

const filled = (value) => typeof value === "string" && value.trim() !== "";

const basics = (draft) =>
  broken([
    [isId(draft.id), "id must be lower-case words joined by dashes"],
    [FORMS.includes(draft.form), `form must be one of ${FORMS.join(", ")}`],
    [filled(draft.title), "title is missing"],
    [filled(draft.why), "why is missing"],
    [draft.changes.length > 0, "changes is empty"],
  ]);

/** How the installed thing will show up on a card: a script as a step, a skill by its folder. Rules leave no trace. */
function traces(draft, puts) {
  if (!["script", "skill"].includes(draft.form)) return [];
  return puts
    .filter((change) => isSkillFile(change) || !isText(change))
    .map((change) => basename(isSkillFile(change) ? dirname(targetOf(change)) : targetOf(change)));
}

/** Everything except hiding is built for a job of this run, from sessions that are not needed for its test. */
function origin(draft, job, puts) {
  const from = draft.from ?? [];
  const peeked = from.filter((id) => job?.held.includes(id));
  return broken([
    [
      draft.measure?.count !== "listing",
      'measure.count "listing" is for hiding skills. Count something that this job repeats',
    ],
    [job?.qualifies, `"${draft.job ?? draft.id}" is not a job that qualified in this run`],
    [
      !job?.qualifies || job.looked,
      `the job ${job?.id} had no second look yet. Do step 3, write it down as "second_look" and run jobs again`,
    ],
    [from.length > 0, "from must list the cards the draft was written from"],
    [
      !peeked.length,
      "these sessions are held back for the test and may not be used to write the draft: " + peeked.join(", "),
    ],
    [puts.length <= MOST.files, `at most ${MOST.files} files`],
  ]);
}

const isOneLine = ({ line }) => typeof line === "string" && line.length <= MOST.line && !/[\r\n]/.test(line);

/** An agent has to learn that a script exists, and the script has to come with a check. */
function scriptRules(draft, puts, adds) {
  const scripts = puts.filter((change) => !isText(change)).map((change) => basename(targetOf(change)));
  const told = [...adds.map((change) => change.line), ...puts.filter(isText).map((change) => change.text)].join("\n");
  const { run, subject } = draft.check ?? {};
  return broken([
    [scripts.length > 0, "a script draft needs a script file"],
    ...scripts.map((name) => [
      told.includes(name),
      `nothing tells the agent that ${name} exists: add a line or a SKILL.md that names it`,
    ]),
    [
      Array.isArray(run) && run.length > 0 && subject,
      'check must be { "run": [command, ...], "subject": "script in files/" }',
    ],
  ]);
}

function skillFileRules(change, draft, crowded) {
  const words = change.text.split(/\s+/).length;
  const about = /^description:\s*(.*)$/m.exec(change.text)?.[1] ?? "";
  const hidesOne = draft.changes.some((other) => kindOf(other) === "set" && other.key?.[0] === "skillOverrides");
  return broken([
    [words <= MOST.words, `SKILL.md has ${words} words; ${MOST.words} is the most`],
    [
      about.length > 20 && about.length <= MOST.description,
      `the description must be one line of 20 to ${MOST.description} characters`,
    ],
    [
      !crowded || change.replace || hidesOne,
      "skill descriptions already fill their space, so a new skill must also hide one " +
        "(a set change on skillOverrides)",
    ],
  ]);
}

/** What is wrong with a draft, in words. `crowded` is true when skill descriptions already fill their room. */
export function problems(draft, { job = null, project = null, crowded = false } = {}) {
  const puts = draft.changes.filter((change) => kindOf(change) === "put");
  const adds = draft.changes.filter((change) => kindOf(change) === "add");
  const wrong = [
    ...basics(draft),
    ...checkMeasure(draft.measure, traces(draft, puts)),
    ...(draft.form === "hide" ? [] : origin(draft, job, puts)),
    ...broken([
      [
        draft.form !== "rule" || (draft.changes.length === 1 && adds.length === 1),
        "a rule is exactly one added line",
      ],
      ...adds.map((change) => [
        isOneLine(change),
        `an added line must be one line of at most ${MOST.line} characters`,
      ]),
      [draft.form !== "skill" || puts.some(isSkillFile), "a skill needs a SKILL.md"],
    ]),
    ...(draft.form === "script" ? scriptRules(draft, puts, adds) : []),
    ...puts.filter(isSkillFile).flatMap((change) => skillFileRules(change, draft, crowded)),
  ];
  if (wrong.length) return wrong;
  try {
    preview(draft.changes, project);
    return [];
  } catch (error) {
    return [error.message];
  }
}

const isFolder = (path) => statSync(path).isDirectory();

function readGraders(folder) {
  return namesIn(folder)
    .filter((file) => file.endsWith(".md"))
    .map((file) => readFileSync(join(folder, file), "utf8"));
}

function taskProblems(folder, { sources, held, windows }) {
  const prompt = join(folder, "prompt.md");
  if (!existsSync(prompt)) return ["no prompt.md"];
  const graders = readGraders(join(folder, "graders"));
  const checksLoading = (text) => /^type:\s*tool_used/m.test(text) && /\bSkill\b/.test(text);
  const tools = /^allowed_tools:(.*(?:\r?\n\s*-.*)*)/m.exec(readFileSync(prompt, "utf8"))?.[1] ?? "";
  return broken([
    [graders.length > 0, "no graders"],
    [
      !graders.some(checksLoading),
      "a grader that checks whether the skill was loaded can only pass with the draft, so it proves nothing",
    ],
    [
      !windows || !/\b(?:Bash|PowerShell)\b/.test(tools),
      "shell tools cannot be tested on Windows (no sandbox); " +
        'test the script with "check" and the instructions without a shell',
    ],
    [
      sources.length > 0 && sources.every((id) => held.includes(id)),
      `sources.json must name held-back cards of this job (${held.join(", ") || "none"})`,
    ],
  ]);
}

/** The test tasks of a rule, skill or note, in the layout that `claude plugin eval` reads. */
export function tasks(folder, { job, windows = process.platform === "win32" } = {}) {
  const root = join(folder, "trial");
  const names = namesIn(root).filter((name) => isFolder(join(root, name)));
  const wrong = [];
  let sources = {};
  try {
    sources = JSON.parse(readFileSync(join(root, "sources.json"), "utf8"));
  } catch {
    wrong.push("trial/sources.json must say which held-back card each task comes from");
  }
  if (names.length < TASKS) wrong.push(`${names.length} test tasks; ${TASKS} are needed`);
  for (const name of names) {
    const about = { sources: [sources[name] ?? []].flat(), held: job?.held ?? [], windows };
    wrong.push(...taskProblems(join(root, name), about).map((text) => `${name}: ${text}`));
  }
  return { names, root, wrong };
}
