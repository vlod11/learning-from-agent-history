# Automation levels

Every workflow this skill touches sits on one of four levels. The level says how much the agent does on its own and how much the person still does by hand. A review moves an entry by one level at most. Anything that leaves the machine (a message, a push, a publish, a deletion) needs a manual yes below the top level. The top level may run such a step unattended only after the person has said yes to it by hand several times.

Contents: the four levels · what to build at each level · reviewing an entry · the proposal file · the ledger file

## The four levels

**Level 1: Visible.** The agent only makes something easier to see: a remembered fact, an instruction-file rule, a page or dashboard, a short status digest. The person reads it and does the work.

**Level 2: Checklist.** A skill spells out the steps and the exact commands. The agent works through them and stops before each step that leaves the machine, so the person approves every step.

**Level 3: Delegated.** The skill gains helpers (scripts, a shortcut command, a hook that reminds, a subagent) and the agent runs the flow end to end. The person approves only sends, pushes, publishes and deletions.

**Level 4: Autopilot.** A scheduled job, an enforcing hook or an unattended agent does the work. The person checks results and hears about exceptions.

Example: "tell me what's waiting in my inbox".
- Level 1: a page listing unread threads by sender and category, rebuilt on request.
- Level 2: a skill that walks the threads one at a time, suggests archive, reply or follow-up, and asks before any reply is sent.
- Level 3: a script gathers the threads, a short command starts it, and the agent drafts the replies.
- Level 4: a job on weekday mornings rebuilds the page and flags threads that have waited more than two days.

## What to build at each level

Each block has a lowest level it may appear at. Never propose a block below its level.

From level 1:
- `memory`: a fact about the person the agent should keep. Goes in the agent's memory folder.
- `claude-md` (or `agents-md`, `gemini-md`): a rule the agent has to follow in all sessions, either everywhere or inside one project. Goes in the matching user or project instruction file.
- `artifact`: a page to read information from or to collect answers with. Published as an artifact, or saved as an HTML file on disk.

From level 2:
- `skill`: a repeated job with several steps and some know-how. Goes in `skills/<name>/SKILL.md`.
- `mcp`: a connection to a tool or service the agent has no way into today. Goes in `.mcp.json` or the user's MCP configuration.
- `setting`: permission rules, the model, the output style or environment variables. Goes in `settings.json`.
- `link`: one canonical skill folder shared by several agents through a junction or symlink. Lives in each agent's skill root and points at an existing canonical folder.

From level 3:
- `command`: a short trigger the person types to start a skill or prompt. Goes in `commands/<name>.md`.
- `agent`: work that is better done in its own context window or on a cheaper model. Goes in `agents/<name>.md`.
- `hook`: something that has to happen every single time. Goes under `hooks` in `settings.json`.

Level 4 only:
- `loop`: a job that reruns on its own timetable, set up as an app-scheduled task, the `/loop` command, or a routine that runs in the cloud.

Before proposing a `link`, compare hashes of both whole folders, their canonical targets, permissions, any local changes, and whether every agent involved can follow links. Equal hashes alone never justify deleting or replacing a folder. Plugin-cache paths usually include a version number, so a link into one can break after an update; point at a stable folder the person owns where possible and recheck the target after updates. On Windows, junctions and symlinks need different privileges and behave differently, so resolve the real path before changing either.

When the person keeps forgetting the same rule and the target agent supports hooks, a local hook can remind them. Confirm the agent supports it and leave existing permissions as they are. The hook only reminds until the entry reaches level 4; only then may it block.

## Reviewing an entry

Judge each entry only by what happened after its last `changed` date. Counting the whole discovery period instead would let old activity lift an entry that nobody uses any more. So `run.mjs` groups the ledger's active and accepted entries by their `changed` date and mines each history agent since each date into `history-since-<date>-<agent>.json`; `ledger_review.since` in `run.json` says which entries belong to which date. A separate 30-day run, `history-30d-<agent>.json`, answers whether an entry went unused lately. To redo one pass by hand, run `count-history.mjs` with `--since` set to the days since that date. Read the `skills`, `slash_commands` and `tools` counts and any corrections that concern the entry.

Then go through these checks in order and stop at the first that applies:

1. Status `rejected` and the rejection is under 90 days old: skip it.
2. Status `deferred`: offer it again without changes.
3. Status `proposed`: still waiting for a decision. Leave it; it is not a rejection.
4. Changed less than 14 days ago: too early to judge. Leave it.
5. Not used even once in the 30-day run: move it down with `demote`, or `retire` it when it already sits at level 1.
6. The same correction about it appears 2 or more times: `adapt` it at its current level and build the fix in.
7. Used 3 or more times, with no corrections about it and no outward step ever refused by the person (`rejected_tools`; a block by a rule or safety check in `blocked_tools` is not the person's refusal): `promote` it one level.
8. Otherwise: leave it where it is.

## The proposal file

`<run>/proposals.json` is what `build-review-page.mjs` reads:

```json
{
  "generated": "2026-03-02",
  "summary": "Two sentences: the main pattern found, then the gist of the proposals.",
  "history": { "source": "codex", "sessions": 57, "prompts": 640, "first": "2025-12-03", "last": "2026-03-01" },
  "proposals": [
    {
      "id": "inbox-digest-view",
      "title": "Inbox digest page",
      "block": "artifact",
      "change": "new",
      "level": 1,
      "why": "Most mornings start with a request to summarise new mail. A page with that summary skips the request.",
      "evidence": "inbox summary requested in 19 of 33 sessions; the mail CLI ran in 48% of sessions",
      "next": "Page opened on 3 or more days within a fortnight -> level 2 triage skill",
      "files": ["~/.codex/harness/views/inbox-digest.html"],
      "preview": "Sections: needs reply, waiting on others, newsletters, everything else"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `block` | One of: memory, claude-md, agents-md, gemini-md, artifact, skill, mcp, setting, link, command, agent, hook, loop. Use the instruction file that matches the target agent, and check the agent supports any other block first. |
| `change` | One of: new, adapt, extend, promote, demote, retire. |
| `level` | The level the workflow will be at after the change. |
| `preview` | A shortened copy of the actual text or JSON that would be written. |
| `agents` | The agents the proposal changes. Falls back to a top-level `target_agents`; the top-level `history_agents` lists where the data came from. On runs across agents, keep the paths to the evidence. |

## The ledger file

`ledger.json` remembers every entry between reviews:

```json
{
  "entries": [
    {
      "id": "inbox-digest-view",
      "workflow": "Morning inbox summary",
      "block": "artifact",
      "level": 1,
      "status": "active",
      "paths": ["~/.codex/harness/views/inbox-digest.html"],
      "usage_signal": "skills:email-triage, terms:review",
      "changed": "2026-03-02",
      "history": [{ "date": "2026-03-02", "change": "new", "level": 1 }]
    }
  ],
  "last_review": "2026-03-02"
}
```

| Field | Meaning |
|---|---|
| `status` | One of: proposed, accepted, active, deferred, rejected, retired. `proposed` means nobody has decided yet. |
| fingerprint | Every rendered revision of a proposal gets one, so a changed proposal needs a fresh decision. |
| `usage_signal` | Which counters in `history-<agent>.json` reflect this workflow (for example `skills:email-triage`), so later reviews know where to look. |
