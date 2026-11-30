// Workflow labels: a prompt belongs to a label when it matches both the label's topic and its action expression.
// Only label names and session counts ever reach the output, never the text that matched.
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

/** Generic labels shipped with the skill: [name, topic, action]. */
export const BUILT_IN_WORKFLOWS = [
  ["code_review", /\bPR\b|pull request|merge request|\bdiff\b|code review|changes/iu, /review|check|look over|feedback|zkontrol/iu],
  ["bug_fixing", /\bbug|error|exception|crash|fail|traceback|broken|chyba|nefung/iu, /fix|debug|investigat|why|diagnos|oprav/iu],
  ["testing", /\btests?\b|spec|coverage|unit test|e2e/iu, /write|add|run|fix|failing|update/iu],
  ["deploy_release", /deploy|release|publish|ship|rollout/iu, /prod|staging|version|run|check|tag/iu],
  ["email_review", /e.?mail|inbox|mailbox|schránk/iu, /review|summar|search|triage|reply|draft|projdi/iu],
  ["agent_harness", /codex|antigravity|claude|agent|skill|harness|hook|mcp/iu, /skill|harness|instruction|rule|hook|improv|audit|setup|configur|nastav/iu],
  ["os_troubleshooting", /windows|powershell|macos|linux|terminal|shell|wsl|docker/iu, /error|not work|fix|problem|permission|install|nastav/iu],
  ["research_comparison", /research|search|look up|investigat|find out/iu, /compar|alternativ|best|recommend|versus|\bvs\b/iu],
  ["docs_writing", /readme|\bdocs?\b|documentation|changelog|guide/iu, /write|update|draft|rewrite|improve/iu],
  ["data_analysis", /csv|spreadsheet|excel|\bsql\b|dataset|\bdata\b/iu, /analy|summar|chart|query|clean|report/iu],
];

const LABEL = /^[a-z0-9_]{1,40}$/;

/**
 * Reads personal labels from a JSON file: an array (or { workflows: [...] }) of { name, topic, action }.
 * A missing file means no personal labels; bad entries are skipped with a warning on stderr.
 */
export function personalWorkflows(file, warn = (message) => console.error(message)) {
  if (!file || !existsSync(file)) return [];
  const shown = basename(file);
  let data;
  try { data = JSON.parse(readFileSync(file, "utf8")); } catch (error) { warn(`Ignoring ${shown}: ${error.message}`); return []; }
  const entries = Array.isArray(data) ? data : data?.workflows;
  if (!Array.isArray(entries)) { warn(`Ignoring ${shown}: expected an array of {name, topic, action}`); return []; }
  const labels = [];
  for (const entry of entries) {
    const usable = LABEL.test(entry?.name ?? "") && typeof entry.topic === "string" && typeof entry.action === "string";
    if (!usable) { warn(`Ignoring a workflow entry in ${shown}: needs a snake_case name and topic/action regex strings`); continue; }
    try { labels.push([entry.name, new RegExp(entry.topic, "iu"), new RegExp(entry.action, "iu")]); }
    catch (error) { warn(`Ignoring workflow ${entry.name}: ${error.message}`); }
  }
  return labels;
}

/** Personal labels first; a built-in label is dropped when a personal one uses its name. */
export function workflowLabels(file, warn) {
  const own = personalWorkflows(file, warn);
  const taken = new Set(own.map(([name]) => name));
  return [...own, ...BUILT_IN_WORKFLOWS.filter(([name]) => !taken.has(name))];
}
