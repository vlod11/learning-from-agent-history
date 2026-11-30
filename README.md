# learning-from-agent-history

An [Agent Skill](https://agentskills.io) that audits your **Claude Code**, **OpenAI Codex** or **Google Antigravity** setup by reading your own local session history, then suggests skills, hooks, memory entries, `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` rules, MCP servers, permissions, subagents and scheduled jobs that fit how you actually work.

Nothing changes until you approve it: every suggestion appears on a review page where you choose Accept, Later or Reject.

## What it does

1. **Scopes the run.** It asks whose history to read, which agents it may change, and over what time range.
2. **Mines history locally.** Transcripts become anonymized counts: sessions, active days, tools, skills, command heads, repeated corrections and workflow labels. Raw prompts and command arguments are never saved, and secrets and personal identifiers are redacted.
3. **Takes stock of what you already have**, so it reworks an existing skill, hook or rule instead of adding a duplicate.
4. **Offers an import** of ChatGPT or claude.ai memory, but only when your history is too thin to show patterns.
5. **Writes up to 10 proposals** on four automation levels. A workflow starts as something to look at (level 1) or a checklist (level 2) and only gains helper scripts, hooks or a scheduled job when the evidence supports it.
6. **Shows a review page.** You decide on each proposal, and only accepted ones are applied, with backups and a ledger so later runs can promote, demote or skip ideas.

## Example prompts

- "Tune my agent setup."
- "Analyze my Claude Code history and tell me what to automate."
- "Look at how I use Codex and suggest skills or hooks."
- "Audit my CLAUDE.md and AGENTS.md against how I actually work."
- "Bring my ChatGPT memory into Claude."

## Install

**Any agent that supports Agent Skills (skills CLI):**

```sh
npx skills add vlod11/learning-from-agent-history
```

**Claude Code plugin marketplace:**

```
/plugin marketplace add vlod11/learning-from-agent-history
/plugin install learning-from-agent-history@learning-from-agent-history
```

**Manual:** copy `skills/learning-from-agent-history/` into one of these folders:

| Agent | Folder |
|---|---|
| Claude Code | `~/.claude/skills/` |
| Codex | `~/.codex/skills/` |
| Antigravity | `~/.gemini/antigravity/skills/` |

## Requirements

- Node.js 18 or newer
- Python 3, only for reading Antigravity's SQLite data
- Everything runs on your machine. The scripts make no network calls.

## Privacy

- Only aggregate counts and fixed labels are written to disk.
- Tool, skill and command names and file paths are kept, and those can still be sensitive, so review a run folder before sharing it.
- Personal workflow labels go in `~/.codex/harness/workflows.json`, which is not part of this repo. See [the history-sources reference](skills/learning-from-agent-history/references/history-sources.md).

## Tests

```sh
cd skills/learning-from-agent-history
node --test evals/*.test.mjs
```

Each folder under `evals/` with a `prompt.md` is a routing check. Three requests should load this skill (`direct-request`, `indirect-request`, `audit-request`). One, `single-skill-request`, asks for a single named skill: there this skill must stay out of the way and a skill-authoring skill should be loaded instead.

## License

MIT. See [LICENSE](LICENSE).
