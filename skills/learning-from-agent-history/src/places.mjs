// Where things live on this machine, and which files the skill may ever write to.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const AGENTS = ["claude", "codex", "antigravity"];

export const claudeHome = () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
export const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
export const geminiHome = () => join(homedir(), ".gemini");

/** Journal, runs, drafts and undo copies. Shared by every agent, so it belongs to none of them. */
export const stateHome = () =>
  resolve(process.env.LFAH_HOME || join(homedir(), ".agents", "learning-from-agent-history"));

/** The names in a folder, or none when there is no such folder. */
export const namesIn = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

/** Claude Code can keep several profiles (~/.claude, ~/.claude-work ...). Only the active one is read as cards. */
export function claudeProfiles() {
  const active = claudeHome();
  const others = namesIn(homedir())
    .filter((name) => /^\.claude(?:-[\w.-]+)?$/.test(name))
    .map((name) => join(homedir(), name))
    .filter((dir) => existsSync(join(dir, "projects")));
  return [...new Set([active, ...others])].map((dir) => ({
    dir,
    name: basename(dir).replace(/^\./, ""),
    active: dir === active,
  }));
}

export function skillRoots() {
  return {
    claude: [join(claudeHome(), "skills")],
    codex: [join(codexHome(), "skills"), join(homedir(), ".agents", "skills")],
    antigravity: [join(geminiHome(), "config", "skills"), join(geminiHome(), "antigravity", "skills")],
  };
}

/** "~/x" and relative paths become absolute ones. */
export function expand(path) {
  const text = String(path);
  return resolve(/^~(?=$|[\\/])/.test(text) ? join(homedir(), text.slice(1)) : text);
}

/** The shortest readable form of a path, with the home folder as "~" and forward slashes. */
export function short(path) {
  const inside = relative(homedir(), path);
  const own = inside && !inside.startsWith("..") && !isAbsolute(inside);
  return (own ? `~/${inside}` : path).replaceAll("\\", "/");
}

/** The repository a folder is in, or null. A home folder kept in Git does not count: it is not a project. */
export function repository(dir) {
  const homes = [homedir(), realTarget(homedir())]; // the current folder is reported with its links resolved
  for (let at = resolve(dir); !homes.includes(at); at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) break;
  }
  return null;
}

export function within(path, root) {
  const step = relative(root, path);
  return step === "" || (!step.startsWith(`..${sep}`) && step !== ".." && !isAbsolute(step));
}

/** The real location of a path that may not exist yet: links in its existing part are followed. */
export function realTarget(path) {
  const rest = [];
  let at = resolve(path);
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return resolve(path);
    rest.unshift(basename(at));
    at = up;
  }
  return join(realpathSync(at), ...rest);
}

/** Files and folders that hold credentials, databases or Git data, wherever they are. */
const OFF_LIMITS = [
  String.raw`\.env[^\\/]*`,
  String.raw`\.git`,
  String.raw`\.ssh`,
  String.raw`\.sandbox-secrets`,
  String.raw`auth\.json`,
  String.raw`\.credentials\.json`,
  String.raw`\.claude\.json`,
  "id_[a-z0-9]+",
  String.raw`[^\\/]+\.(?:pem|key|pfx|p12|db|sqlite3?|kdbx)`,
];
const NEVER = new RegExp(String.raw`(?:^|[\\/])(?:${OFF_LIMITS.join("|")})(?:[\\/]|$)`, "i");

const instructionFiles = () => [
  join(claudeHome(), "CLAUDE.md"),
  join(claudeHome(), "settings.json"),
  join(codexHome(), "AGENTS.md"),
  join(geminiHome(), "GEMINI.md"),
  join(geminiHome(), "AGENTS.md"),
  join(geminiHome(), "config", "AGENTS.md"),
  join(geminiHome(), "config", "GEMINI.md"),
  join(geminiHome(), "config", "skills.json"),
];

/**
 * Throws unless a draft may write here: a skill, agent or command folder, an instruction file, a settings file that
 * change.mjs edits key by key, or a file inside the project the run was made for.
 */
export function checkTarget(path, project = null) {
  const full = resolve(path);
  const refuse = (why) => {
    throw new Error(`Refusing to write ${short(full)}: ${why}`);
  };
  if (NEVER.test(full) || NEVER.test(realTarget(full))) {
    refuse("credentials, keys, databases and Git data are off limits");
  }
  if (instructionFiles().includes(full)) return full;

  const folders = [...Object.values(skillRoots()).flat(), join(claudeHome(), "agents"), join(claudeHome(), "commands")];
  if (folders.some((dir) => full !== dir && within(full, dir))) return full;

  if (project) {
    const root = resolve(project);
    if (full !== root && within(full, root) && within(realTarget(full), realTarget(root))) return full;
  }
  return refuse("it is not a skill, an instruction file or part of this project");
}
