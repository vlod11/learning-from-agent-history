// Small shared command-line helpers: "--key value" options with defaults, and the agent check.

export const AGENTS = ["claude", "codex", "antigravity"];

/** Reads every key of `defaults` as a "--key value" pair. "--help" prints `usage`; a flag with no value exits 2. */
export function readOptions(argv, usage, defaults) {
  if (argv.some((arg) => arg === "--help" || arg === "-h")) {
    process.stdout.write(`${usage}\n`);
    process.exit(0);
  }
  const chosen = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const at = argv.indexOf(`--${key}`);
    if (at < 0) continue;
    const value = argv[at + 1];
    if (!value) {
      console.error(`Missing value for --${key}\n${usage}`);
      process.exit(2);
    }
    chosen[key] = value;
  }
  return chosen;
}

/** Exits with status 2 unless `agent` is one this skill knows how to read. */
export function checkAgent(agent) {
  if (AGENTS.includes(agent)) return agent;
  console.error(`--agent must be one of: ${AGENTS.join(", ")}`);
  process.exit(2);
}
