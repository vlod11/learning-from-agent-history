# History sources and how to read them

Read this before drawing conclusions from a `history-<agent>.json` file.

## In this file
- What is stored
- How each source is mined
- How skill use is counted
- Reading the results

## What is stored

Only aggregate counts and coarse topic categories are saved. Raw prompts, excerpts, individual prompt words, command arguments and memory contents are never written. Tool names, skill names, slash command names, file paths and metadata are kept, and these can still be sensitive.

## How each source is mined

- `--project <substring>` matches Codex sessions on their recorded cwd and Antigravity sessions on their indexed workspace URI. Sessions whose workspace is unknown are counted as skipped; their project is never guessed.
- **Claude Code:** transcripts under `~/.claude/projects`, plus the longer-lived prompt log `history.jsonl` for the period before the oldest transcript (prompts only, no tool use there). Sidechain (subagent) entries are skipped.
- **Codex:** only completed UserMessage records are used. Prompts that came from subagents are dropped based on session metadata, and injected context is removed block by block. Formats the miner does not recognise are marked incomplete. Report subagent exclusions and ambiguous exclusions as separate figures.
- **Antigravity:** transcripts are matched to read-only SQLite steps by conversation ID and step index, and a user step missing from only one side is recovered once, without being counted twice. This requires Python 3 and relies on a reverse-engineered format. Unknown protobuf fields and absent timestamps are tallied. Sessions found only in the database have no tool-call details.

## How skill use is counted

- **Claude Code:** each `Skill` tool call counts once. A skill the person starts by typing `/<name>` appears under `slash_commands` with its name, not under `skills`; check both. Built-in commands such as `/model` appear there too.
- **Codex and Antigravity:** these agents have no Skill tool, so a skill counts as used when its `SKILL.md` is read: a read-file tool call on that path, or a shell command that reads it (`Get-Content`, `cat`, `sed`, `type` and similar). Writes and edits do not count, since they are authoring, not use.
- Reading a `SKILL.md` to inspect or review it also counts as a use, so counts can run high in sessions spent working on skills.
- A skill that loads in some other way (another agent's own mechanism, a subagent transcript the miner does not scan) is missed. A skill with zero detected uses is therefore not proven unused; look at its domain's prompts and tools before proposing to demote or retire it.

## Reading the results

- Missing data is not zero activity. Check `coverage` for errors and gaps.
- Command counts look inside common shell wrappers and record a safe program/subcommand pair with the number of distinct sessions. Only programs from a fixed list are named; anything else, such as a project's own script, is `other`. A statement after a single `|` only filters output, so it is not counted, and the bodies of heredocs and here-strings are skipped. Shell parsing is best effort, so nested, repeated or unfamiliar commands can be miscounted.
- `rejected_tools` (Claude Code only) counts tool calls the person turned down in a permission prompt. `blocked_tools` counts calls stopped without asking them: by permission rules, the auto mode classifier, a built-in safety check or a hook. OS and network errors that merely contain "denied" or "rejected" are in neither.
- The permission review sorts the rules it finds and lists candidates for a human to look at. It never grants anything, and seeing a command in history does not make it safe; examine its arguments, its scope, any existing denies and its side effects.
- Tool-call totals are estimates, since nested and completed calls can overlap.
- The inventory names plugins and MCP servers, but a plugin sitting in the cache may not be active.
- `workflow_candidates` holds only fixed topic-plus-action labels with counts of unique sessions. They point somewhere worth looking; they do not prove the sessions did the same thing. Look at the related existing skills and confirm with a focused, privacy-preserving check before turning one into a proposal.
- The built-in labels are generic (`code_review`, `bug_fixing`, `testing`, `deploy_release`, `email_review`, `agent_harness`, `os_troubleshooting`, `research_comparison`, `docs_writing`, `data_analysis`). To track a person's own recurring topics, add `${CODEX_HOME:-~/.codex}/harness/workflows.json` (or pass `--workflows <file>` to `count-history.mjs`) holding an array of `{"name": "snake_case_label", "topic": "<regex>", "action": "<regex>"}`; a prompt counts when both expressions match. Only the label and its session count are saved, never the matched text. A personal label with the same name replaces the built-in one, and invalid entries are skipped with a warning. Keep this file out of anything you share, since its patterns can name private projects.
- On a follow-up review, open the target ledger yourself if you need it; the inventory only reports whether one exists and does not copy what is in it.
- An import of a `.md` or `.txt` memory list reports only `imported_statement_count`; the facts themselves are not saved.
