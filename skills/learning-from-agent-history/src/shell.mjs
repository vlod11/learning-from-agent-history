// Turns a shell command into the steps it performs: "git status", "npm run verify", "ssh: systemctl status".
// Arguments, hosts and paths are dropped; what is left is comparable between sessions, shells and agents.
import { win32 } from "node:path";

const wordSet = (...lines) => new Set(lines.join(" ").split(" "));

/** Programs whose next words say what they do, by how many of those words to keep. */
const ONE_VERB = wordSet(
  "git npm pnpm yarn docker systemctl cargo go dotnet winget choco scoop nvm pip pip3 uv",
  "vercel tailscale spark supabase firebase flyctl terraform brew apt apt-get claude codex wsl kubectl",
);
const TWO_VERBS = wordSet("gh aws az gcloud");
const verbsOf = (name) => (TWO_VERBS.has(name) ? 2 : ONE_VERB.has(name) ? 1 : 0);

const RUNS_A_FILE = wordSet(
  "node python python3 py bash sh zsh pwsh powershell deno bun tsx ts-node ruby perl php npx uvx",
);
const SHELLS = wordSet("bash sh zsh pwsh powershell cmd");
/** Words in front of a command that say how to run it, not what it does. */
const PREFIX = wordSet("sudo nohup time exec command env timeout nice xargs & then do else");
/** Commands that do nothing worth counting. */
const SILENT = wordSet(
  "cd pushd popd set-location push-location pop-location sl export set source . true false :",
  "echo printf write-output write-host sleep start-sleep",
  "clear exit return break continue wait shift local unset alias",
);
const SYNTAX = wordSet(
  "for foreach done if elif fi while until case esac try catch finally function param begin process end in",
  "{ } ( ) [ [[ !",
);
/** ssh options that take a value, which would otherwise be mistaken for the host. */
const SSH_OPTION_WITH_VALUE = /^-[bcDEeFIiJLlmOopQRSWw]$/;
const INLINE_CODE = /^(?:-c|-e|-p|--eval|--print|-|@inline|<inline)$/;
/** Commands inside commands inside commands are followed this deep. */
const DEEPEST = 4;

const fileName = (path) => win32.basename(path.replaceAll("/", "\\"));
const program = (word) => fileName(word).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();

/** Words with their quotes removed. Backtick (PowerShell) and backslash before a quote (POSIX) both escape. */
function words(text) {
  const out = [];
  let word = "";
  let quote = "";
  let open = false; // a quoted empty string is a word too
  const finish = () => {
    if (word || open) out.push(word);
    word = "";
    open = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] ?? "";
    if (quote !== "'" && (ch === "`" || (ch === "\\" && /["'`$]/.test(next)))) {
      word += next;
      open = true;
      i += 1;
    } else if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (/\s/.test(ch)) finish();
    else word += ch;
  }
  finish();
  return out;
}

/** An & that belongs to a redirection, as in 2>&1 and &>, does not end a statement. */
const redirects = (text, i) => {
  const [before, after] = [text[i - 1] ?? "", text[i + 1] ?? ""];
  return text[i] === "&" && after !== "&" && (/[>&|]/.test(before) || /[>\w]/.test(after));
};

/** Statements between ; newline && || and &. What follows a single | only reshapes the output, so it is left out. */
function statements(text) {
  const out = [];
  let quote = "";
  let from = 0;
  let filtered = false;
  const cut = (to) => {
    if (!filtered) out.push(text.slice(from, to));
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ((ch === "`" || ch === "\\") && quote !== "'" && /["'`$\r\n]/.test(text[i + 1] ?? "")) {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (!";\n|&".includes(ch) || redirects(text, i)) continue;
    // Text piped into a program is its input, so the program after such a pipe does count.
    const onlyInput = /^(?:@inline)?$/.test(text.slice(from, i).trim());
    cut(i);
    const doubled = text[i + 1] === ch && ch !== "\n";
    if (doubled) i += 1;
    filtered = ch === "|" && !doubled && !onlyInput;
    from = i + 1;
  }
  cut(text.length);
  return out.map((part) => part.trim()).filter(Boolean);
}

/** Heredocs and here-strings hold data or programs, not shell statements. */
const withoutBodies = (text) =>
  text
    .replace(/@(['"])\r?\n[^]*?\r?\n\1@/g, "@inline")
    .replace(/(<<-?[ \t]*(['"]?)(\w+)\2)([^\n]*)\n[^]*?\n[ \t]*\3[ \t]*(?=\r?\n|\)|$)/g, "$4 <inline");

/** Takes assignments, "sudo", "env" and opening brackets off the front, until the command itself is reached. */
function unprefixed(parts) {
  let rest = parts;
  for (let guard = 0; guard < 8 && rest.length; guard += 1) {
    const [first, second = ""] = rest;
    if (/^\$[\w:.]+$/.test(first) && /^[+]?=$/.test(second)) rest = rest.slice(2);
    else if (/^\$[\w:.]+=/.test(first)) {
      rest = [first.slice(first.indexOf("=") + 1), ...rest.slice(1)].filter(Boolean);
    } else if (/^[A-Za-z_]\w*=/.test(first)) {
      if (/=\$?\(/.test(first)) return [first.replace(/^\w+=\$?\(/, ""), ...rest.slice(1)];
      rest = rest.slice(1);
    } else if (PREFIX.has(first.toLowerCase())) {
      rest = rest.slice(1);
      while (/^(?:-|\d+[smh]?$)/.test(rest[0] ?? "")) rest = rest.slice(1);
    } else if (/^[({&!]+./.test(first)) rest = [first.replace(/^[({&!]+/, ""), ...rest.slice(1)];
    else break;
  }
  return rest;
}

const isWord = (value) => /^[a-z][\w:.-]{0,40}$/i.test(value ?? "");

/** The steps of a command given to a shell as text: bash -c "...", pwsh -Command "...", cmd /c ... */
function stepsInside(shell, args, depth) {
  const option = shell === "cmd" ? /^\/c$/i : /^p(?:ower|w)sh/.test(shell) ? /^-(?:c|command)$/i : /^-[a-z]*c$/;
  const at = args.findIndex((arg) => option.test(arg));
  return at >= 0 && args[at + 1] !== undefined ? steps(args.slice(at + 1).join(" "), depth + 1) : null;
}

function remoteSteps(args, depth) {
  const rest = [...args];
  while (rest.length && rest[0].startsWith("-")) rest.splice(0, SSH_OPTION_WITH_VALUE.test(rest[0]) ? 2 : 1);
  const [, ...command] = rest; // the first word is the host
  const there = depth < DEEPEST ? steps(command.join(" "), depth + 1) : [];
  return there.length ? there.map((step) => (step.startsWith("ssh: ") ? step : `ssh: ${step}`)) : ["ssh"];
}

/** "node verify.cjs", "python (inline)", "python -m pytest", "node --test" */
function runOfFile(name, args) {
  if (!args.length || args.some((arg) => INLINE_CODE.test(arg))) return `${name} (inline)`;
  const module = args.indexOf("-m");
  if (module >= 0 && isWord(args[module + 1])) return `${name} -m ${args[module + 1]}`;
  if (args.includes("--test")) return `${name} --test`;
  const file = args.find((arg, i) => !arg.startsWith("-") && !/^-[XWr]$/.test(args[i - 1] ?? ""));
  const base = file ? fileName(file) : "";
  return /^[\w@.+-]{1,60}$/.test(base) ? `${name} ${base}` : name;
}

/** "git status", "npm run verify", "gh pr view" */
function withVerbs(name, args) {
  const said = args
    .filter((arg) => !/^[-<>]|^\d?>/.test(arg))
    .filter((arg, i) => !(name === "git" && i === 0 && /[\\/]/.test(arg))); // git -C <folder>
  const kept = [];
  for (const word of said.slice(0, verbsOf(name))) {
    if (!isWord(word)) break;
    kept.push(word.toLowerCase());
  }
  if (/^(?:npm|pnpm|yarn)$/.test(name) && kept[0] === "run" && isWord(said[1])) kept.push(said[1]);
  return [name, ...kept].join(" ");
}

function describe(parts, depth) {
  const [first, ...args] = parts;
  if (!first || SYNTAX.has(first.toLowerCase()) || /^[$#@"'\])}|<>=-]/.test(first)) return [];
  const name = program(first);
  if (!/^[a-z][\w.+-]{0,40}$/.test(name) || SILENT.has(name)) return [];
  if (name === "ssh") return remoteSteps(args, depth);
  if (name === "tailscale" && args[0] === "ssh") return remoteSteps(args.slice(1), depth);
  const nested = SHELLS.has(name) && depth < DEEPEST ? stepsInside(name, args, depth) : null;
  if (nested) return nested;
  if (RUNS_A_FILE.has(name)) return [runOfFile(name, args)];
  return [verbsOf(name) ? withVerbs(name, args) : name];
}

/** Every step in a command, in order. An array is an argv, as Codex stores it. */
export function steps(command, depth = 0) {
  if (Array.isArray(command)) {
    const argv = command.map(String);
    const name = program(argv[0] ?? "");
    return (SHELLS.has(name) ? stepsInside(name, argv.slice(1), depth) : null) ?? describe(argv, depth);
  }
  const text = withoutBodies(String(command ?? ""));
  return statements(text).flatMap((part) => describe(unprefixed(words(part)), depth));
}

const anyOf = (...lines) => [...wordSet(...lines)].join("|");

/** Programs that exit with 1 to say "nothing found" or "they differ". That is an answer, not a failure. */
const SEARCHES = anyOf("rg grep findstr find diff fc test which where select-string test-path");
export const ANSWERS_WITH_ONE = new RegExp(`^(?:ssh: )?(?:get-[a-z]+|${SEARCHES}|git diff|git grep)$`);

/** Steps that only look around. They fill every session and say nothing about the job being done. */
const LOOKS = anyOf(
  "ls dir cat head tail sed awk wc pwd which where find rg grep findstr sort uniq cut tr tree type date whoami",
  "mkdir cp mv rm touch test stat file jq",
  "get-content get-childitem get-item get-command get-date get-location select-string test-path resolve-path",
  "new-item copy-item move-item remove-item set-content add-content out-file join-path",
  "select-object foreach-object where-object",
);
const GIT_LOOKS = anyOf(
  "status diff log show branch add rev-parse remote fetch config ls-files stash checkout switch worktree",
  "check-ignore cat-file merge-base grep",
);
export const LOOKING = new RegExp(`^(?:ssh: )?(?:${LOOKS}|git (?:${GIT_LOOKS}))$`);
