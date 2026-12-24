// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Finished items carry the exit code; older formats may lack some.
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { codexHome } from "../places.mjs";
import { Session, entriesOf, filesUnder, filled, folderName, millis, skillsReadBy, typed } from "./session.mjs";

export function* readCodex({ since, onSkip, onBlank }) {
  const files = [...filesUnder(join(codexHome(), "sessions"), (name) => /^rollout-.*\.jsonl$/.test(name))];
  for (const file of files.filter((path) => statSync(path).mtimeMs >= since)) {
    const session = new Session({ agent: "codex", profile: "codex", id: basename(file, ".jsonl"), file });
    yield* filled(session, (one) => fill(one, since), { onSkip, onBlank });
  }
}

function fill(session, since) {
  for (const entry of entriesOf(session.file, /"(?:session_meta|item_completed|turn_aborted)"/)) {
    const body = entry.payload ?? {};
    if (entry.type === "session_meta") {
      session.project ||= folderName(body.cwd);
      if (body.source && typeof body.source === "object" && "subagent" in body.source) session.kind = "subagent";
      continue;
    }
    const at = millis(entry.timestamp);
    if (at < since) session.explained = true;
    if (!(at >= since)) continue;
    if (body.type === "turn_aborted" && body.reason === "interrupted") session.stop(at);
    if (body.type === "item_completed") ITEMS[body.item?.type]?.(session, at, body.item);
  }
}

const ITEMS = {
  UserMessage(session, at, { content }) {
    const parts = (Array.isArray(content) ? content : []).filter((part) => typeof part?.text === "string");
    const said = parts.map((part) => typed(part.text)).filter(Boolean).join("\n");
    if (said) session.say(at, said);
  },
  CommandExecution(session, at, { id, command, exit_code: exit, status, aggregated_output: output }) {
    for (const skill of skillsReadBy(command)) session.act(at, null, { skill });
    session.act(at, id, { command });
    const code = exit === null || exit === undefined ? null : Number(exit);
    session.end(at, id, {
      ok: code === null ? status !== "failed" : code === 0,
      code,
      refused: status === "declined" ? "person" : null,
      text: code ? String(output ?? "").slice(-1000) : "",
    });
  },
  McpToolCall(session, at, { id, server, tool, status }) {
    session.act(at, id, { tool: `${server}:${tool}` });
    session.end(at, id, { ok: status !== "failed" });
  },
  FileChange(session, at, { id }) {
    session.act(at, id, { tool: "edit" });
  },
};
