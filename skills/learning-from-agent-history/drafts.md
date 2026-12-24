# Writing a draft

One folder per job in the run's `drafts/`, named after the job id:

```
check-shop-server/
  draft.json
  files/        what would be installed
  trial/        how it is tested
```

```json
{
  "id": "check-shop-server",
  "form": "script",
  "title": "One command for the state of the shop",
  "why": "Six times in a month you asked for this and I tried three service names first.",
  "from": ["1a2b3c4d", "5e6f7a8b"],
  "changes": [
    { "put": "~/.claude/skills/shop-status/status.mjs", "file": "status.mjs" },
    { "put": "~/.claude/skills/shop-status/SKILL.md", "file": "SKILL.md" }
  ],
  "check": { "run": ["node", "trial/check.mjs"], "subject": "status.mjs" },
  "measure": { "count": "trouble", "match": "^ssh: systemctl", "want": "less", "used": "status\\.mjs" }
}
```

`title` and `why` are read by the person: plain words, their language, what it cost them, no praise. `from` lists the sessions you wrote it from.

## Changes

- `{ "put": path, "file": name }` writes a file from `files/`. Add `"replace": true` to improve one that exists.
- `{ "add": path, "line": text, "under": "## Heading" }` adds one line to an instruction file. `under` is optional.
- `{ "set": "~/.claude/settings.json", "key": ["skillOverrides", "old-skill"], "to": "name-only" }` hides a skill's description.

Skills, agents, commands, instruction files and the project given to `collect` can be written. Permissions, hooks, environment and credentials cannot. If several agents share one file through links, write it once.

When descriptions already fill their space, a new skill has to hide an old one in the same draft. To replace an earlier idea, use a new id and `"supersedes": ["old-id"]`.

## The four forms

**script**: for work that is nearly the same each time. It should print the answer, not raw output, and only read unless the job is to change something. Never put a secret in it. The agent has to learn that it exists, so add one instruction line or a small SKILL.md that names it.

**rule**: exactly one line, the shortest that would have prevented the correction. Say what to do, and when.

**skill**: a SKILL.md of 600 words at most, better 200, and three files at most. Leave out what the model already knows. Keep the exact commands, names, traps and the order that mattered. The description, one line, says what it does and when to use it, in the words the person uses.

**note**: facts that were looked up again and again, put where the agent will read them. No secrets, and nothing that changes weekly.

## The test of a script

`check.run` starts in a temporary copy that holds `files/` and `trial/`. Give the script made-up input and compare its output. The same check must fail when `subject` is empty, so test the result, not that the file exists. Never touch a live system: put a small stand-in for it in `trial/`.

## The test of a rule, skill or note

At least three tasks, each from a held-back session. Finish the draft first, then open one with `lfah cards --id <card> --for-test <draft>`. From then on the draft may not change.

```
trial/sources.json              { "july-notes": "9c0d1e2f" }
trial/july-notes/prompt.md      ---
                                max_turns: 6
                                allowed_tools: [Read]
                                ---
                                the request, with everything needed to do it
trial/july-notes/graders/audience.md
                                ---
                                type: llm
                                ---
                                Passes if the notes speak to customers and name no internal module.
```

- Write the request as the person would, without hinting at the rule. If it hints, the agent does well without the draft and the draft is dropped.
- Grade the result, never whether the skill was loaded. Use `type: regex` with `pattern` where a word decides, and `type: llm` with the criterion as the text where judgement does.
- On Windows the tasks cannot use a shell. Paste in the output the agent would have seen.

A draft passes when it scores at least 0.15 higher overall and is worse on no task.

## The measure

Choose the number that should move if the idea works. It is an average over the sessions of this job only, taken now and again after 30 days.

| `count` | Counts | `match` is tried on |
|---|---|---|
| `trouble` | minutes from a failure to the same step working | steps |
| `step` | how often a step ran | steps, as the cards show them |
| `skill` | how often a skill was used | skill names |
| `correction` | corrections | their text, or the skill before them |

`want` is `less` or `more`. A script or skill also needs `used`, a pattern for the thing itself, such as its file name. It is then judged by the share of the job's sessions in which it did the work: half or more is keep, none is remove. An improvement to something the job already used is judged by the number alone, because its use proves nothing.
