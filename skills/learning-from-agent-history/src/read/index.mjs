// Every session of the chosen agents since a given moment, one at a time.
import { claudeProfiles } from "../places.mjs";
import { DAY } from "../time.mjs";
import { readAntigravity } from "./antigravity.mjs";
import { readClaude } from "./claude.mjs";
import { readCodex } from "./codex.mjs";

/**
 * `skipped` collects files that could not be read and `blank` those that were read but gave nothing, so a gap is
 * reported instead of looking like silence. None of the three agents documents its format.
 */
export async function* sessions({ agents, days, now = Date.now(), otherProfiles = false, skipped = [], blank = [] }) {
  const since = now - days * DAY;
  const onSkip = (file, error) => skipped.push({ file, why: error.message });
  const onBlank = ({ agent, file }) => blank.push({ agent, file });

  if (agents.includes("claude")) {
    for (const profile of claudeProfiles()) {
      if (!profile.active && !otherProfiles) continue;
      for (const session of readClaude({ profile, since, onSkip, onBlank: profile.active ? onBlank : null })) {
        yield Object.assign(session, { active: profile.active });
      }
    }
  }
  if (agents.includes("codex")) yield* readCodex({ since, onSkip, onBlank });
  if (agents.includes("antigravity")) yield* readAntigravity({ since, onSkip, onBlank });
}
