// Hides secrets and personal identifiers before any script in this skill writes text out.
// Order matters. Whole credentials are replaced before the URL masks run, which then never see a raw token, and
// home folders are shortened at the very end, after addresses inside paths have already been replaced.
import { homedir } from "node:os";

// Setting names whose value is a secret, alphabetical. Each is matched as a whole word.
const SECRET_NAMES = [
  "access[_-]?key", "api[_-]?key", "apikey", "auth", "client[_-]?secret", "passphrase", "passwd", "password",
  "private[_-]?key", "pwd", "secret", "session[_-]?string", "token",
].join("|");
// The value after the name: a single- or double-quoted string (backslash escapes allowed) or one bare word.
const SECRET_VALUE = String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)`;

// Well-known key formats, by provider.
const KEY_FORMATS = {
  anthropicOrOpenai: String.raw`sk-[\w-]{16,}`,
  awsAccessKey: String.raw`AKIA[A-Z\d]{16}`,
  github: String.raw`gh[opsru]_[A-Za-z\d]{20,}`,
  githubFineGrained: String.raw`github_pat_\w{20,}`,
  gitlab: String.raw`glpat-[\w-]{20,}`,
  googleApi: String.raw`AIza[\w-]{30,}`,
  googleOauth: String.raw`ya29\.[\w-]{20,}`,
  huggingFace: String.raw`hf_[A-Za-z\d]{30,}`,
  npm: String.raw`npm_[A-Za-z\d]{30,}`,
  slack: String.raw`xox[abprs]-[A-Za-z\d-]{10,}`,
  stripe: String.raw`[prs]k_(?:live|test)_[A-Za-z\d]{16,}`,
};

const MASKS = [
  { name: "pem", pattern: /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}[^]*?-{5}END [A-Z ]*PRIVATE KEY-{5}/g, mask: "[PRIVATE_KEY]" },
  // name=value, name: value, "name": "value" or "name is value"; the name may be quoted as in JSON.
  { name: "named-secret", pattern: new RegExp(String.raw`(["']?)\b(${SECRET_NAMES})\b\1(\s*[:=]\s*|\s+is\s+)${SECRET_VALUE}`, "gi"), mask: "$1$2$1$3[SECRET]" },
  { name: "auth-header", pattern: /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g, mask: "$1 [SECRET]" },
  { name: "jwt", pattern: /\beyJ[\w-]{8,}(?:\.[\w-]{8,}){2}/g, mask: "[JWT]" },
  { name: "provider-token", pattern: new RegExp(String.raw`\b(?:${Object.values(KEY_FORMATS).join("|")})\b`, "g"), mask: "[SECRET]" },
  // Telegram bot token: the bot's numeric id, a colon, then a 35-character secret.
  { name: "telegram-bot", pattern: /\b\d{8,10}:[\w-]{35}\b/g, mask: "[SECRET]" },
  { name: "connection-string", pattern: /\b(AccountKey|Password|Pwd|SharedAccessKey|Uid|User ID)\s*=\s*[^;"'\s]+/gi, mask: "$1=[SECRET]" },
  { name: "url-credentials", pattern: /(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, mask: "$1[CREDENTIALS]@" },
  { name: "url-query-secret", pattern: /([?&](?:access_token|api_key|code|key|password|secret|sig|signature|token)=)[^&\s]+/gi, mask: "$1[SECRET]" },
  { name: "webhook", pattern: /https:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/\S+/gi, mask: "[WEBHOOK]" },
  { name: "email", pattern: /[\w.%+-]+@[A-Za-z\d.-]+\.[A-Za-z]{2,}/g, mask: "[EMAIL]" },
  { name: "ipv4", pattern: /\b\d{1,3}(?:\.\d{1,3}){3}\b/g, mask: "[IP]" },
  // IPv6 needs all eight groups, or "::" with hex on both sides; a clock time such as 12:30:45 has neither.
  { name: "ipv6", pattern: /(?<![\w:])(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,6}:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})(?![\w:])/gi, mask: "[IP]" },
  { name: "uuid", pattern: /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, mask: "[ID]" },
  { name: "hex-blob", pattern: /\b[\da-f]{24,}\b/gi, mask: "[BLOB]" },
  // Long base64 runs: encoded keys, Telegram session strings, inlined files.
  { name: "base64-blob", pattern: /\b[A-Za-z\d+/]{40,}={0,2}/g, mask: "[BLOB]" },
  { name: "phone", pattern: /\+?\d[\d ()-]{8,}\d/g, mask: "[PHONE]" },
];

const HOME_DIR = homedir().replaceAll("\\", "/");

// Replaces the current user's home folder, and any other C:/Users/<name> or /home/<name>, with "~".
function tildeHome(text) {
  const own = HOME_DIR ? text.split(HOME_DIR).join("~") : text;
  return own.replace(/\b[A-Z]:\/Users\/[^/\s]+/gi, "~").replace(/\/(?:home|Users)\/[^/\s]+/g, "~");
}

/** Applies every mask. Names of people written in ordinary prose are not detected. */
export function scrub(text) {
  const masked = MASKS.reduce((current, rule) => current.replace(rule.pattern, rule.mask), String(text ?? ""));
  // Backslashes become slashes only after masking, so an escaped quote still ends a quoted secret above.
  return tildeHome(masked.replaceAll("\\", "/"));
}

/** A scrubbed single line, cut to `maxChars`, that hints at a prompt's subject without carrying its content. */
export function clip(text, maxChars = 160) {
  const line = scrub(text).replace(/\s+/g, " ").trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 3)}...` : line;
}

export const MASK_NAMES = MASKS.map((rule) => rule.name);
