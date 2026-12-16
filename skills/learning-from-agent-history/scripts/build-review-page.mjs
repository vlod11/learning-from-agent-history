#!/usr/bin/env node
// Turns proposals.json into a page where the person marks each proposal Accept, Later or Reject. Every proposal
// is also written to the ledger as `proposed`; nothing becomes a decision until the person's choices come back.
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fingerprint, recordProposals } from "./ledger.mjs";

const argv = process.argv.slice(2);
const valueOf = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const inFile = valueOf("--in");
const outFile = valueOf("--out");
const lang = valueOf("--lang", "en");
const asArtifact = argv.includes("--artifact");
const ledgerFile = valueOf("--ledger", join(process.env.CODEX_HOME || join(homedir(), ".codex"), "harness", "ledger.json"));

function stop(message) {
  console.error(message);
  process.exit(2);
}

if (!inFile || !outFile || !["en", "cs"].includes(lang)) stop("build-review-page.mjs --in <proposals.json> --out <page.html> [--lang en|cs] [--artifact] [--ledger <file>]");

let data;
try { data = JSON.parse(readFileSync(inFile, "utf8")); } catch (error) { stop(`Cannot read the proposals file as JSON: ${error.message}`); }
if (!Array.isArray(data.proposals)) stop("proposals must be an array");

// Ordered by the lowest level each block may start at.
const BLOCKS = ["memory", "claude-md", "agents-md", "gemini-md", "artifact", "skill", "mcp", "setting", "link", "command", "agent", "hook", "loop"];
const CHANGES = new Set(["new", "adapt", "extend", "promote", "demote", "retire"]);
const REQUIRED_TEXT = ["id", "title", "block", "change", "why", "evidence", "next"];

const seenIds = new Set();
for (const proposal of data.proposals) {
  const shapeOk = proposal && typeof proposal === "object" && REQUIRED_TEXT.every((field) => typeof proposal[field] === "string" && proposal[field] !== "");
  const valuesOk = shapeOk && [1, 2, 3, 4].includes(proposal.level) && BLOCKS.includes(proposal.block) && CHANGES.has(proposal.change);
  if (!valuesOk || seenIds.has(proposal.id)) stop("Invalid or duplicate proposal");
  seenIds.add(proposal.id);
}

const LABELS = {
  en: {
    title: "Proposed setup changes", empty: "Nothing to decide this time.", evidence: "Evidence", next: "What would move it up", files: "Files",
    preview: "Preview", accept: "Accept", later: "Later", reject: "Reject", note: "Note (optional), e.g. only in one project, or start a level lower",
    copy: "Copy my decisions", fallback: "Select and copy this text:", copied: "Copied to the clipboard", restLater: "Set the rest to Later",
    progress: "{done} of {total} decided", all: "All", sessions: "sessions", prompts: "prompts", levelOf: "Level {n} of 4",
    levels: ["Visible", "Checklist", "Delegated", "Autopilot"],
    levelHint: ["only shows information", "a checklist, you approve each step", "the agent acts, you approve outward steps", "runs on its own"],
    change: { new: "new", adapt: "adapt", extend: "extend", promote: "promote", demote: "demote", retire: "retire" },
  },
  cs: {
    title: "Navržené změny nastavení", empty: "Tentokrát není o čem rozhodovat.", evidence: "Podklady", next: "Co by ho posunulo výš", files: "Soubory",
    preview: "Náhled", accept: "Přijmout", later: "Později", reject: "Zamítnout", note: "Poznámka (nepovinná), např. jen v jednom projektu nebo o úroveň níž",
    copy: "Zkopírovat rozhodnutí", fallback: "Označte a zkopírujte tento text:", copied: "Zkopírováno do schránky", restLater: "Zbytek na Později",
    progress: "Rozhodnuto {done} z {total}", all: "Vše", sessions: "relací", prompts: "promptů", levelOf: "Úroveň {n} ze 4",
    levels: ["Viditelné", "Kontrolní seznam", "Delegované", "Autopilot"],
    levelHint: ["jen ukazuje informace", "postup, každý krok schvalujete", "agent jedná, schvalujete kroky ven", "běží samo"],
    change: { new: "nové", adapt: "upravit", extend: "rozšířit", promote: "povýšit", demote: "snížit", retire: "vyřadit" },
  },
};
const t = LABELS[lang];

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
// Prose fields may mark code with backticks, as Markdown does. Escape first, then turn each `pair` into <code>,
// so the markup can only come from this function and never from the proposal text.
const prose = (value) => html(value).replace(/`([^`\n]+)`/g, "<code>$1</code>");
// JSON placed inside a <script> element must not be able to close it or break a line.
const scriptJson = (value) => JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

// A four-segment bar: segments below the proposal's level are reached, its own level is current, the one above is next.
function levelBar(level) {
  const segmentClass = (n) => (n < level ? "reached" : n === level ? "current" : n === level + 1 ? "upcoming" : "");
  let segments = "";
  t.levels.forEach((label, i) => {
    segments += `<span class="lfah-step ${segmentClass(i + 1)}"><b>${i + 1}</b> ${label}</span>`;
  });
  return `<div class="lfah-levels" role="img" aria-label="${t.levelOf.replace("{n}", level)}: ${t.levels[level - 1]}">${segments}</div>`;
}

function card(p) {
  const parts = [
    `<div class="lfah-tags"><span class="lfah-tag">${html(p.block)}</span><span class="lfah-tag lfah-change">${t.change[p.change]}</span></div>`,
    `<h2>${prose(p.title)}</h2>`,
    levelBar(p.level),
    `<p>${prose(p.why)}</p>`,
    `<p class="lfah-detail"><b>${t.evidence}:</b> ${prose(p.evidence)}</p>`,
    `<p class="lfah-detail"><b>${t.next}:</b> ${prose(p.next)}</p>`,
  ];
  if (p.files?.length) parts.push(`<p class="lfah-detail"><b>${t.files}:</b> ${p.files.map((file) => `<code>${html(file)}</code>`).join(", ")}</p>`);
  if (p.preview) parts.push(`<details><summary>${t.preview}</summary><pre>${html(p.preview)}</pre></details>`);
  const buttons = ["accept", "later", "reject"].map((choice) => `<button type="button" data-choice="${choice}">${t[choice]}</button>`);
  parts.push(`<div class="lfah-choices">${buttons.join("")}</div>`, `<textarea class="note" placeholder="${html(t.note)}" aria-label="${html(t.note)}"></textarea>`);
  return `<article data-id="${html(p.id)}" data-block="${html(p.block)}" data-fingerprint="${fingerprint(p)}">${parts.join("")}</article>`;
}

const cardsHtml = data.proposals.map(card).join("");
const storeKey = `agent-history-review-${createHash("sha256").update(JSON.stringify(data.proposals)).digest("hex").slice(0, 20)}`;

// One line about the history behind the proposals, built only from the fields that are present.
const h = data.history ?? {};
const facts = [
  data.generated && html(data.generated),
  h.source && html(h.source),
  Number.isFinite(h.sessions) ? `${h.sessions} ${t.sessions}` : null,
  Number.isFinite(h.prompts) ? `${h.prompts} ${t.prompts}` : null,
  h.first && h.last ? `${html(h.first)} &ndash; ${html(h.last)}` : null,
].filter(Boolean);

const blocksPresent = BLOCKS.filter((block) => data.proposals.some((p) => p.block === block));
const filterBar = blocksPresent.length > 1
  ? `<div class="lfah-filters" role="toolbar">${["all", ...blocksPresent].map((block) => `<button type="button" class="lfah-filter" data-filter="${block}" aria-pressed="${block === "all"}">${block === "all" ? t.all : block}</button>`).join("")}</div>`
  : "";
const legend = `<ol class="lfah-legend">${t.levels.map((name, i) => `<li><b>${i + 1} ${name}</b> &ndash; ${t.levelHint[i]}</li>`).join("")}</ol>`;

const style = `<style>
/* Dark theme only, whatever the system or host setting. */
.lfah-review {
  --bg: #141413; --surface: #1e1e1b; --text: #edece6; --muted: #a4a299; --rule: #34332e; --pill: #2b2a26;
  --brand: #a5b4fc; --on-brand: #141413; --go: #4cc285; --wait: #e6ac45; --stop: #f27a7a;
  color-scheme: dark; background: var(--bg); color: var(--text);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 16px; line-height: 1.55;
  max-width: 52rem; margin-inline: auto; padding: 1.5rem 1rem 0; border-radius: 12px;
}
.lfah-review * { box-sizing: border-box; }
.lfah-review h1 { font-size: 1.45rem; margin: 0 0 .25rem; }
.lfah-review h2 { font-size: 1.1rem; margin: .35rem 0 .5rem; }
.lfah-meta, .lfah-detail, .lfah-legend { color: var(--muted); }
.lfah-meta { font-size: .9rem; margin: 0 0 .75rem; }
.lfah-legend { display: flex; flex-wrap: wrap; gap: .25rem 1rem; padding: 0; margin: .5rem 0 1rem; list-style: none; font-size: .85rem; }
.lfah-review button { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--rule); border-radius: 999px; padding: .3rem .9rem; cursor: pointer; }
.lfah-review button:hover { border-color: var(--brand); }
.lfah-review button:focus-visible, .lfah-review textarea:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.lfah-filters { display: flex; flex-wrap: wrap; gap: .4rem; margin: 0 0 .5rem; }
.lfah-filter[aria-pressed="true"] { background: var(--brand); border-color: var(--brand); color: var(--on-brand); }
.lfah-review article { background: var(--surface); border: 1px solid var(--rule); border-left: 5px solid var(--rule); border-radius: 12px; padding: 1rem 1.1rem; margin: .9rem 0; transition: border-color .15s, opacity .15s; }
.lfah-review article[data-decision="accept"] { border-left-color: var(--go); }
.lfah-review article[data-decision="later"] { border-left-color: var(--wait); }
.lfah-review article[data-decision="reject"] { border-left-color: var(--stop); opacity: .72; }
.lfah-review article[hidden] { display: none; }
.lfah-tags { display: flex; gap: .4rem; }
.lfah-tag { background: var(--pill); border-radius: 6px; padding: 0 .5rem; font-size: .78rem; font-family: ui-monospace, Consolas, monospace; }
.lfah-change { color: var(--brand); }
.lfah-levels { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin: .25rem 0 .75rem; font-size: .78rem; }
.lfah-step { border-top: 4px solid var(--rule); padding-top: .2rem; color: var(--muted); }
.lfah-step.reached { border-top-color: color-mix(in srgb, var(--brand) 45%, var(--rule)); }
.lfah-step.current { border-top-color: var(--brand); color: var(--text); font-weight: 600; }
.lfah-step.upcoming { border-top-style: dashed; border-top-color: var(--brand); }
.lfah-review code, .lfah-review pre { font-family: ui-monospace, Consolas, monospace; font-size: .85rem; }
.lfah-review :not(pre) > code { font-size: .9em; background: var(--pill); border-radius: 4px; padding: .05rem .3rem; overflow-wrap: anywhere; }
.lfah-review pre { background: var(--bg); border-radius: 8px; padding: .6rem; white-space: pre-wrap; overflow-wrap: anywhere; }
.lfah-choices { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .75rem; }
.lfah-choices [data-choice="accept"][aria-pressed="true"] { background: var(--go); border-color: var(--go); color: var(--surface); }
.lfah-choices [data-choice="later"][aria-pressed="true"] { background: var(--wait); border-color: var(--wait); color: var(--surface); }
.lfah-choices [data-choice="reject"][aria-pressed="true"] { background: var(--stop); border-color: var(--stop); color: var(--surface); }
.lfah-review textarea { width: 100%; min-height: 2.6rem; margin-top: .6rem; font: inherit; font-size: .9rem; color: var(--text); background: var(--bg); border: 1px solid var(--rule); border-radius: 8px; padding: .4rem .6rem; }
.lfah-bar { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: .6rem; margin: 1rem -1rem 0; padding: .75rem 1rem; background: var(--surface); border-top: 1px solid var(--rule); border-radius: 0 0 12px 12px; }
.lfah-bar #lfah-progress { margin-right: auto; color: var(--muted); font-size: .9rem; }
.lfah-bar #copy-decisions { background: var(--brand); border-color: var(--brand); color: var(--on-brand); }
.lfah-review [hidden] { display: none; }
#decisions-box textarea { min-height: 8rem; font-family: ui-monospace, Consolas, monospace; }
</style>`;

const bar = `<div class="lfah-bar"><span id="lfah-progress" aria-live="polite"></span><button type="button" id="rest-later">${t.restLater}</button><button type="button" id="copy-decisions">${t.copy}</button></div>
<p id="copy-status" aria-live="polite"></p>
<div id="decisions-box" hidden><label for="decisions-text">${t.fallback}</label><textarea id="decisions-text" readonly></textarea></div>`;
const head = `<h1>${t.title}</h1>${facts.length ? `<p class="lfah-meta">${facts.join(" &middot; ")}</p>` : ""}<p>${prose(data.summary)}</p>`;
const body = `<div class="lfah-review">${head}${cardsHtml ? legend + filterBar + cardsHtml + bar : `<p>${t.empty}</p>`}</div>`;

// Runs in the browser: keeps each choice and note in localStorage and builds the JSON the person pastes back.
const behaviour = `<script>
(() => {
  const storeKey = ${scriptJson(storeKey)};
  const labels = ${scriptJson(t)};
  const items = Array.from(document.querySelectorAll(".lfah-review article"));
  const filters = Array.from(document.querySelectorAll(".lfah-filter"));
  const progress = document.getElementById("lfah-progress");
  let choices = {};
  try { choices = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch {}
  const remember = () => { try { localStorage.setItem(storeKey, JSON.stringify(choices)); } catch {} };
  const decisionOf = (item) => (choices[item.dataset.id] || {}).decision;
  const update = (item, change) => {
    choices[item.dataset.id] = Object.assign({}, choices[item.dataset.id], change, { fingerprint: item.dataset.fingerprint });
    remember();
  };
  const showProgress = () => {
    const done = items.filter((item) => decisionOf(item)).length;
    progress.textContent = labels.progress.replace("{done}", done).replace("{total}", items.length);
  };
  const reflect = (item) => {
    const current = choices[item.dataset.id] || {};
    item.dataset.decision = current.decision || "";
    for (const button of item.querySelectorAll("[data-choice]")) button.setAttribute("aria-pressed", String(button.dataset.choice === current.decision));
    item.querySelector(".note").value = current.note || "";
  };
  for (const item of items) {
    reflect(item);
    for (const button of item.querySelectorAll("[data-choice]")) {
      button.addEventListener("click", () => { update(item, { decision: button.dataset.choice }); reflect(item); showProgress(); });
    }
    item.querySelector(".note").addEventListener("input", (event) => update(item, { note: event.target.value }));
  }
  for (const filter of filters) {
    filter.addEventListener("click", () => {
      const wanted = filter.dataset.filter;
      for (const other of filters) other.setAttribute("aria-pressed", String(other === filter));
      for (const item of items) item.hidden = wanted !== "all" && item.dataset.block !== wanted;
    });
  }
  document.getElementById("rest-later").addEventListener("click", () => {
    for (const item of items) if (!decisionOf(item)) { update(item, { decision: "later" }); reflect(item); }
    showProgress();
  });
  document.getElementById("copy-decisions").addEventListener("click", async () => {
    const decisions = {};
    for (const item of items) {
      const entry = choices[item.dataset.id];
      if (entry && entry.decision) decisions[item.dataset.id] = entry;
    }
    const text = JSON.stringify({ decisions }, null, 2);
    const box = document.getElementById("decisions-box");
    const area = document.getElementById("decisions-text");
    box.hidden = false;
    area.value = text;
    area.focus();
    area.select();
    try {
      await navigator.clipboard.writeText(text);
      document.getElementById("copy-status").textContent = labels.copied;
    } catch {}
  });
  showProgress();
})();
</script>`;
const script = cardsHtml ? behaviour : "";

const page = asArtifact
  ? `<meta charset="utf-8">${style}${body}${script}`
  : `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="initial-scale=1, width=device-width">
<title>${t.title}</title>
${style}
<meta name="color-scheme" content="dark">
<style>body { margin: 0; padding: 1rem 0; background: #0d0d0c; }</style>
</head>
<body>${body}${script}</body>
</html>`;

mkdirSync(dirname(resolve(outFile)), { recursive: true });
writeFileSync(outFile, page, "utf8");
recordProposals(resolve(ledgerFile), data, resolve(outFile));
console.log(`Wrote ${outFile}: ${data.proposals.length} proposals; ledger ${ledgerFile}`);
