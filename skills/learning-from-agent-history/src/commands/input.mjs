// What a command gets from the command line, and how it answers.

/** Options that stand alone. All others take a value. */
const SWITCHES = new Set(["go", "text", "later", "help"]);

/** `lfah test my-draft --runs 3` -> { command: "test", words: ["my-draft"], options: { runs: "3" } } */
export function parse(argv) {
  const options = {};
  const words = [];
  const rest = [...argv];
  while (rest.length) {
    const word = rest.shift();
    if (!word.startsWith("--")) {
      words.push(word);
      continue;
    }
    const name = word.slice(2);
    if (!SWITCHES.has(name) && !rest.length) throw new Error(`--${name} needs a value`);
    options[name] = SWITCHES.has(name) ? true : rest.shift();
  }
  const [command, ...others] = words;
  return { command, words: others, options };
}

export function number(value, otherwise, name) {
  const out = value === undefined ? otherwise : Number(value);
  if (!(out > 0)) throw new Error(`--${name} must be a positive number`);
  return out;
}

export function one(words, what) {
  if (!words[0]) throw new Error(`Say which ${what}`);
  return words[0];
}

/** Prints lines and lists of lines. Anything false is left out, so a line can depend on a condition. */
export function say(...lines) {
  const shown = lines.flat().filter((line) => line || line === "");
  console.log(shown.join("\n"));
}

/** "Fix this:" and one line for each thing that is wrong. */
export const listed = (title, items) => `${title}:\n- ${items.join("\n- ")}`;
