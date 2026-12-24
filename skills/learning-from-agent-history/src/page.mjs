// The review page: every open decision, each with the full text that would be installed and how it did in its test.
import { readFileSync } from "node:fs";
import { kindOf, targetOf } from "./change.mjs";
import { byShare } from "./measure.mjs";
import { expand, short } from "./places.mjs";
import { plural, thousands } from "./text.mjs";

const part = (name) => readFileSync(new URL(`./page/${name}`, import.meta.url), "utf8");

const TITLE = "Learning from your agent history";
const FORMS = { script: "Script", rule: "Rule", skill: "Skill", note: "Note", hide: "Tidy up" };
const COUNTED = {
  trouble: "minutes lost to this error",
  step: "runs of the commands it watches",
  skill: "uses of the skill",
  correction: "corrections of this",
  listing: "characters of skill descriptions",
};
const ADVICE = {
  keep: "Suggestion: keep it.",
  fix: "Suggestion: keep it for now and improve it.",
  remove: "Suggestion: remove it.",
};
const CHECKED = "Its check passes, and fails when the script is emptied.";
const UNTESTED = "Not tested: this only changes what is listed, and undo brings it back.";
/** What the page itself says after a click. */
const CLIENT_TEXT = {
  installed: "Installed",
  snoozed: "Left for next time.",
  declined: "Turned down. It will not come back for 90 days.",
  kept: "Kept.",
  removed: "Removed.",
  undone: "Undone. The old files are back.",
  undo: "Undo",
  finished: "Finished. You can close this page.",
  lost: "The review has ended. Ask your agent to open it again.",
};

// ---- the words of one item, shared by the page and the plain text ----

const formOf = (item) => FORMS[item.draft?.form ?? item.form] ?? item.form;

function titleOf({ hide, draft, title }) {
  if (!hide) return draft?.title ?? title;
  return `Show only the names of ${hide.count} ${hide.family || "other"} skills`;
}

function whyOf({ hide, draft }) {
  if (!hide) return draft.why;
  return (
    `No recorded use in ${hide.days} days in any agent. Their descriptions take ${thousands(hide.size)} characters ` +
    "of the space your other skills need. The skills stay installed and still start when you type their name. " +
    "Some uses are not recorded, so untick any you know you need."
  );
}

const counted = (spec) => COUNTED[spec.count] + (spec.count === "listing" ? "" : " per session of this job");

function numberOf({ before, already, draft }) {
  const now = typeof before === "number" ? thousands(before) : "?";
  const later = byShare(draft.measure, already)
    ? "After 30 days: how much of this job it has taken over."
    : "Checked again after 30 days.";
  return `Now: ${now} ${counted(draft.measure)}. ${later}`;
}

function resultOf({ on, kept, why, advice }) {
  return `Installed ${on}${kept ? `, kept ${kept}` : ""}. ${why[0].toUpperCase()}${why.slice(1)}. ${ADVICE[advice]}`;
}

const percent = (score) => `${Math.round(score * 100)}%`;

// ---- the page ----

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** Text of a draft, where `code` in backticks is the only markup. */
const rich = (text) => esc(text).replace(/`([^`\n]+)`/g, "<code>$1</code>");
const quiet = (text) => `<p class="quiet">${esc(text)}</p>`;
const section = (title, content, name = "") => `<section class="${name}"><h3>${title}</h3>${content}</section>`;

function changeHtml(change) {
  const path = `<code class="path">${esc(short(expand(targetOf(change))))}</code>`;
  const file = (note, text = "") => `<div class="file">${path} <span>${esc(note)}</span>${text}</div>`;
  switch (kindOf(change)) {
    case "put":
      return file(change.replace ? "replaces the present version" : "", `<pre>${esc(change.text)}</pre>`);
    case "add":
      return file(
        `adds one line${change.under ? `, under ${change.under}` : ""}`,
        `<pre class="plus">${esc(change.line)}</pre>`,
      );
    case "set":
      return file(`sets ${change.key.join(".")} = ${JSON.stringify(change.to)}`);
    default:
      return file(`takes out ${change.value}`);
  }
}

function barHtml(label, score) {
  const width = percent(score);
  return `<div class="bar"><span>${label}</span><i><b style="width:${width}"></b></i><em>${width}</em></div>`;
}

function testHtml({ draft, trial }) {
  if (!trial) return quiet(UNTESTED);
  const bars = () => barHtml("with it", trial.with) + barHtml("without it", trial.without);
  return section("Test", draft.form === "script" ? `<p>${CHECKED}</p>` : bars());
}

/** Changes with a label can be left out one by one. */
function picksHtml(changes) {
  const row = ({ label, size }) =>
    `<li><label><input type="checkbox" checked value="${esc(label)}"> ${esc(label)} ` +
    `<span>${size ? `${size} characters` : ""}</span></label></li>`;
  const all =
    '<p><button type="button" class="link" data-all="1">All</button> ' +
    '<button type="button" class="link" data-all="">None</button></p>';
  return section("What will change", `${all}<ul>${changes.map(row).join("")}</ul>`, "picks");
}

function buttonsHtml(buttons) {
  const hint = "Reason (optional)";
  const button = ([answer, label, main]) =>
    `<button data-answer="${answer}"${main ? ' class="main"' : ""}>${label}</button>`;
  return (
    `<footer><input type="text" maxlength="300" placeholder="${hint}" aria-label="${hint}">` +
    `${buttons.map(button).join("")}</footer><p class="result" role="status" hidden></p>`
  );
}

function measuredHtml({ measured }) {
  const { spec, already, advice } = measured;
  const remove = advice === "remove";
  return [
    `<p>${esc(resultOf(measured))}</p>`,
    byShare(spec, already) ? "" : quiet(counted(spec)),
    buttonsHtml([
      ["keep", "Keep", !remove],
      ["remove", "Remove", remove],
    ]),
  ];
}

function newHtml(item) {
  const { draft, job } = item;
  const picks = draft.changes.filter((change) => change.label);
  const fixed = draft.changes.filter((change) => !change.label);
  const cost =
    job &&
    `${job.sessions} sessions on ${job.days} days, ${job.minutes} minutes of work, ` +
      `${job.lost} of them lost to errors and corrections`;
  return [
    `<p>${rich(whyOf(item))}</p>`,
    cost ? quiet(cost) : "",
    testHtml(item),
    picks.length ? picksHtml(picks) : "",
    fixed.length ? section("What will change", fixed.map(changeHtml).join("")) : "",
    quiet(numberOf(item)),
    buttonsHtml([
      ["yes", "Install", true],
      ["later", "Later"],
      ["no", "No"],
    ]),
  ];
}

function itemHtml(item) {
  const old = item.waiting ? " <span>still open from last time</span>" : "";
  return [
    `<article data-id="${esc(item.id)}" data-rev="${esc(item.draft?.rev ?? item.rev)}">`,
    `<header><p class="tag">${esc(formOf(item))}${old}</p><h2>${rich(titleOf(item))}</h2></header>`,
    ...(item.kind === "measured" ? measuredHtml(item) : newHtml(item)),
    "</article>",
  ]
    .filter(Boolean)
    .join("\n");
}

export function page(items, { key = "", nonce = "" } = {}) {
  const rules = "Nothing is installed until you press Install, and every install can be undone.";
  const intro = items.length ? `${plural(items.length, "decision")}. ${rules}` : "Nothing needs a decision.";
  const data = JSON.stringify({ key, text: CLIENT_TEXT }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${TITLE}</title>
<style nonce="${nonce}">
${part("style.css")}</style>
</head>
<body>
<main>
<h1>${TITLE}</h1>
<p>${intro}</p>
${items.map(itemHtml).join("\n")}
<button id="end">Finish</button>
</main>
<script type="application/json" id="data" nonce="${nonce}">${data}</script>
<script nonce="${nonce}">
${part("client.js")}</script>
</body>
</html>
`;
}

// ---- the same decisions as plain text, for an agent without a browser ----

function changeText(change) {
  const text = String(change.text ?? change.line ?? "");
  return [
    `   ${kindOf(change)} ${short(expand(targetOf(change)))}`,
    ...text.split("\n").map((line) => `     | ${line}`),
  ];
}

function testText({ draft, trial }) {
  if (draft.form === "script") return `   Test: ${CHECKED}`;
  return `   Test: ${percent(trial.with)} with it, ${percent(trial.without)} without it`;
}

function itemText(item, i) {
  const head = (kind) => `${i + 1}. ${item.id} (${kind}): ${titleOf(item)}`;
  if (item.kind === "measured") return `${head("measured")}\n   ${resultOf(item.measured)}`;
  const { changes } = item.draft;
  const picks = changes.filter((change) => change.label).map((change) => change.label);
  return [
    head(formOf(item)),
    `   ${whyOf(item)}`,
    ...(item.trial ? [testText(item)] : []),
    ...changes.filter((change) => !change.label).flatMap(changeText),
    `   ${numberOf(item)}`,
    ...(picks.length ? [`   ${picks.join(", ")}`] : []),
  ].join("\n");
}

export const asText = (items) => items.map(itemText).join("\n\n");
