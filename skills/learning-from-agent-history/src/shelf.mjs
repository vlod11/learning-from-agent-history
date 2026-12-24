// The skills on the shelf: which exist, how much room their descriptions take, and which nobody has used.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { claudeHome, codexHome, geminiHome, namesIn, skillRoots } from "./places.mjs";
import { thousands } from "./text.mjs";
import { DAY } from "./time.mjs";

/** Claude Code cuts one description at this length ... */
const LONGEST = 1536;
/** ... and gives all of them together 1% of the context window, here in characters. */
export const ROOM = { "200k": 8_000, "1M": 40_000 };
/** A skill younger than this has not had its chance yet. */
const NEW = 30 * DAY;
/** This many unused skills with the same first word are offered as one family. */
const FAMILY = 4;

function frontMatter(text) {
  const front = /^\uFEFF?---\r?\n([^]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (key) => {
    const match = new RegExp(`^${key}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, "m").exec(front);
    if (!match) return "";
    return match[1]
      .replace(/^[>|][+-]?\s*/, "")
      .replace(/\s*\r?\n\s*/g, " ")
      .trim()
      .replace(/^(["'])([^]*)\1$/, "$2");
  };
  return { name: field("name"), description: [field("description"), field("when_to_use")].filter(Boolean).join(" ") };
}

function settings(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/** Text of the person's instruction files and everything they import. A skill named there is in use. */
function instructions() {
  const seen = new Set();
  const texts = [];
  const open = (path, depth = 0) => {
    const full = resolve(path);
    if (depth > 4 || seen.has(full) || !existsSync(full) || !statSync(full).isFile()) return;
    seen.add(full);
    const text = readFileSync(full, "utf8");
    texts.push(text);
    for (const [, target] of text.matchAll(/^@(\S+\.md)\s*$/gm)) {
      open(target.startsWith("~") ? join(homedir(), target.slice(1)) : resolve(dirname(full), target), depth + 1);
    }
  };
  open(join(claudeHome(), "CLAUDE.md"));
  open(join(codexHome(), "AGENTS.md"));
  open(join(geminiHome(), "GEMINI.md"));
  return texts.join("\n");
}

const newSkill = (name) => ({ name, agents: [], size: 0, added: Infinity, uses: {}, total: 0, last: null });
const isNamedIn = (text, name) => new RegExp(`(?<![\\w-])${name.replace(/[.]/g, "\\.")}(?![\\w-])`).test(text);

export function shelf() {
  const skills = new Map();
  const overrides = settings(join(claudeHome(), "settings.json")).skillOverrides ?? {};
  const rules = instructions();
  const add = (agent, name, file) => {
    const skill = skills.get(name) ?? newSkill(name);
    const { description } = frontMatter(readFileSync(file, "utf8"));
    const stat = statSync(realpathSync(file));
    skill.agents.push(agent);
    if (agent === "claude") {
      skill.size = name.length + Math.min(description.length, LONGEST);
      skill.shown = overrides[name] ?? "on";
    }
    // Copying a file keeps its modified time and moving it keeps its created time, so the older of the two is used.
    skill.added = Math.min(skill.added, stat.birthtimeMs || Infinity, stat.mtimeMs);
    skill.in_rules = isNamedIn(rules, name);
    skills.set(name, skill);
  };
  for (const [agent, roots] of Object.entries(skillRoots())) {
    for (const root of roots) {
      for (const name of namesIn(root)) {
        const file = join(root, name, "SKILL.md");
        if (existsSync(file)) add(agent, name, file);
      }
    }
  }
  const shared = settings(join(geminiHome(), "config", "skills.json")).entries ?? [];
  for (const name of shared.flatMap((entry) => entry.include_only ?? [])) {
    const skill = skills.get(name);
    if (skill && !skill.agents.includes("antigravity")) skill.agents.push("antigravity");
  }
  return skills;
}

/** Counts a use. A plugin skill ("plugin:name") is looked up by its last part. */
export function used(skills, name, agent, at) {
  const skill = skills.get(name) ?? skills.get(String(name).split(":").pop());
  if (!skill) return;
  skill.uses[agent] = (skill.uses[agent] ?? 0) + 1;
  skill.total += 1;
  if (!skill.last || at > skill.last) skill.last = at;
}

/** Counts skills that a text calls by name, such as "use the seo-audit skill". One-word names are too common. */
export function mentioned(skills, text) {
  for (const word of new Set(text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) ?? [])) {
    const skill = skills.get(word);
    if (skill) skill.named = (skill.named ?? 0) + 1;
  }
}

const listed = (skill) => (skill.shown === "on" ? skill.size : skill.shown === "name-only" ? skill.name.length : 0);

/** How many characters the skill list takes in Claude Code. */
export const listingSize = (skills) => [...skills.values()].reduce((sum, skill) => sum + listed(skill), 0);

const isIdle = (skill, now) =>
  skill.shown === "on" && !skill.total && !skill.named && !skill.in_rules && now - skill.added > NEW;

/** Unused skills by family (seo-*, windsor-*), and the rest under an empty name. */
function idleGroups(skills, now) {
  const idle = [...skills.values()].filter((skill) => isIdle(skill, now));
  const head = (skill) => skill.name.split("-")[0];
  const families = Map.groupBy(idle, head);
  const big = [...families].filter(([, members]) => members.length >= FAMILY);
  const rest = idle.filter((skill) => families.get(head(skill)).length < FAMILY);
  return rest.length ? [...big, ["", rest]] : big;
}

/** One "hide" draft per group of unused skills. */
export function trims(skills, { days, now = Date.now() }) {
  const path = `${claudeHome()}/settings.json`;
  const saved = (skill) => skill.size - skill.name.length;
  return idleGroups(skills, now).map(([family, members]) => {
    const size = members.reduce((sum, skill) => sum + saved(skill), 0);
    return {
      id: `hide-${family || "unused"}-skills`,
      form: "hide",
      job: null,
      title: `Show only the names of ${members.length} ${family || "other"} skills`,
      why:
        `No recorded use in ${days} days in any agent. Their descriptions take ${thousands(size)} characters of the ` +
        "space that the skills you do use need. The skills stay installed and still start when you type their name.",
      changes: members
        .sort((a, b) => b.size - a.size)
        .map((skill) => ({
          set: path,
          key: ["skillOverrides", skill.name],
          to: "name-only",
          label: skill.name,
          size: saved(skill),
        })),
      measure: { count: "listing", want: "less" },
    };
  });
}
