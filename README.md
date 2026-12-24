# learning-from-agent-history

An [Agent Skill](https://agentskills.io) that reads your own Claude Code, Codex and Antigravity sessions, finds the jobs you keep repeating or correcting, and turns each one worth fixing into something that is **tested before you see it**: a script, one rule, a short skill or a note.

You decide on a review page. Nothing is installed without your click, every install can be undone to the exact old files, and after 30 days each one is measured: how much of the job has it really taken over?

## How a run goes

| Step | Who does it | What happens |
|---|---|---|
| Read | script | Sessions of all three agents become short, redacted cards: what you asked, what you corrected or approved, what was run, how long errors took |
| Name | your agent | Reads the cards and names the jobs. Meaning is the one thing a script cannot see |
| Rank | script | Counts sessions and days, drops what is too rare, ranks by time lost, holds the newest sessions back |
| Doubt | your agent | Reads the sessions of each job again and looks for reasons why they are not one job. No draft gets through without it |
| Draft | your agent | Writes a draft for every job worth fixing, from the sessions that were not held back |
| Test | script | A script must pass a check that an emptied script fails. A rule or skill is tried with and without it on tasks from the held-back sessions. No clear gain, or worse on one task: dropped |
| Decide | you | Every idea that passed, on one page: Install, Later, No |
| Measure | both | After 30 days your agent names the sessions of the job again, and the script counts in how many of them the new thing did the work: keep, fix or remove. What you keep is measured again after 90 days |

It also lists the skills you have not used in 90 days in any agent, grouped by family, and offers to show only their names. Their descriptions otherwise push out those of the skills you do use. Nothing is deleted.

## One real run

The author's own history from December 2026: 414 cards from 30 days, eight jobs that repeat, four ideas accepted.

| | Before | After |
|---|---|---|
| Skill descriptions that every Claude Code session starts with | 44,694 characters | **26,874 characters (40% less)**, by listing 32 skills that had not been used in 90 days by name only |
| Shipping a change to a server | 20 sessions in the month, 902 minutes, 60 of them lost to errors and corrections. The median session ran 22 commands on the server | One script does the deploy. Installed on 23 December, so its share of the job is not known before 22 January |
| Looking up who uses an app and what they do | 10 sessions, 326 minutes, 46 lost. The median session ran 26 commands on the server | One script prints the answer. Not known before 22 January either |

Why not simply count the commands? Because that mostly shows how busy the month was: one use of the script next to five deploys by hand would look like a success in a quiet month. Other work also runs the same commands. In this history the pattern for the deploy commands matched 37 sessions, and only 16 of them were among the 20 that shipped something. So an idea is judged only inside the sessions of its own job.

## Install

```sh
npx skills add vlod11/learning-from-agent-history
```

Or as a Claude Code plugin:

```
/plugin marketplace add vlod11/learning-from-agent-history
/plugin install learning-from-agent-history@learning-from-agent-history
```

Or copy `skills/learning-from-agent-history/` into `~/.claude/skills/`, `~/.codex/skills/` or `~/.gemini/antigravity/skills/`.

It needs Node.js 22.5 or newer and nothing else. Testing a rule or skill also needs Claude Code, logged in; it uses your plan or API key and shows its size first. No new run starts once the limit you set is reached, but up to three that are already going still finish, so it can end above the limit.

Then ask your agent: "Look at my history and tell me what is worth automating", or "Which skills do I never use?"

## Privacy

- The scripts make no network calls. Your agent, however, reads the cards, so **their text goes to your model provider**, like anything else your agent reads. If your sessions hold an employer's or a client's work, check that this is allowed.
- Secrets, e-mail addresses, phone and account numbers and IP addresses are redacted. Sessions that look like they are about health, relationships or money are left out. Both work by patterns and can miss something. The word lists in `src/redact.mjs` and `src/card.mjs` cover four languages; if you write in another one, add your words there.
- Cards are deleted when the review opens, at the next run, or after a day. What stays is a journal of ideas and the old copies that undo needs, in `~/.agents/learning-from-agent-history`.
- With several Claude profiles (`~/.claude`, `~/.claude-work`), only the active one is read. For the others it only counts which skills were used.
- A draft can write skills, instruction files and, when you ask for it, one project. It cannot touch permissions, hooks, environment variables or credentials.

## Tests

```sh
node --test "test/*.test.mjs"
```

They run on made-up history in a temporary home folder. CI runs them on Windows, Linux and macOS, with Node.js 24 and with 22.5.0, the oldest supported version. `evals/` holds cases for `claude plugin eval . --no-publish`: when the skill should load, when it should stay away, and whether an agent finds the three real jobs among look-alikes.

## License

MIT. See [LICENSE](LICENSE).
