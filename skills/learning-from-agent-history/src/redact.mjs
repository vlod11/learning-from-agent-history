// Takes secrets and personal identifiers out of text, and decides which sessions are too personal to read at all.
import { homedir } from "node:os";

const SECRET_WORD = [
  "access[_-]?key",
  "api[_-]?key",
  "auth",
  "client[_-]?secret",
  "passphrase",
  "passwd",
  "password",
  "heslo",
  "пароль",
  "private[_-]?key",
  "pwd",
  "secret",
  "session[_-]?string",
  "token",
].join("|");
const VALUE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"',;]+)`;
const TOKEN_SHAPES = [
  String.raw`sk-[\w-]{16,}`,
  String.raw`AKIA[A-Z\d]{16}`,
  String.raw`gh[opsru]_[A-Za-z\d]{20,}`,
  String.raw`github_pat_\w{20,}`,
  String.raw`glpat-[\w-]{20,}`,
  String.raw`AIza[\w-]{30,}`,
  String.raw`ya29\.[\w-]{20,}`,
  String.raw`hf_[A-Za-z\d]{30,}`,
  String.raw`npm_[A-Za-z\d]{30,}`,
  String.raw`xox[abprs]-[A-Za-z\d-]{10,}`,
  String.raw`[prs]k_(?:live|test)_[A-Za-z\d]{16,}`,
  String.raw`whsec_[A-Za-z\d]{16,}`,
  String.raw`eyJ[\w-]{8,}(?:\.[\w-]{8,}){2}`,
  String.raw`\d{8,10}:[\w-]{35}`,
].join("|");

/** password: "x", API_KEY=x, heslo je x */
const NAMED_SECRET = new RegExp(
  String.raw`(["']?)(?<![\p{L}\p{N}])((?:[\w-]*[_-])?(?:${SECRET_WORD}))\1(\s*[:=]\s*|\s+(?:is|je)\s+)${VALUE}`,
  "giu",
);
const IPV6 = new RegExp(
  String.raw`(?<![\w:])(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}` +
    String.raw`|(?:[\da-f]{1,4}:){1,6}:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})(?![\w:])`,
  "gi",
);

// Applied in this order: whole credentials first, so that no later rule can cut one in half and leave a piece behind.
const RULES = [
  [/-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}[^]*?(?:-{5}END [A-Z ]*PRIVATE KEY-{5}|$)/g, "[key]"],
  [/https:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/\S+/gi, "[webhook]"],
  [/(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, "$1[login]@"],
  [new RegExp(String.raw`(?<![\w-])(?:${TOKEN_SHAPES})(?![\w-])`, "g"), "[secret]"],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g, "$1 [secret]"],
  [NAMED_SECRET, "$1$2$1$3[secret]"],
  [new RegExp(String.raw`(--?(?:${SECRET_WORD}))\s+${VALUE}`, "gi"), "$1 [secret]"],
  [/([?&](?:access_token|api_key|code|key|password|secret|sig|signature|token)=)[^&\s]+/gi, "$1[secret]"],
  [/[\w.%+-]+@[A-Za-z\d.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z\d]{4}){3,7}(?: ?[A-Z\d]{1,4})?\b/g, "[account]"],
  [/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, "[id]"],
  [/\b[\da-f]{24,}\b/gi, "[blob]"],
  [/(?<![\w/])[A-Za-z\d+/]{48,}={0,2}/g, "[blob]"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[ip]"],
  [IPV6, "[ip]"],
  [/(?<!\d)\d{6}\/\d{3,4}(?!\d)/g, "[number]"],
  [/(?<![\w.-])\+?\d(?:[ ()-]?\d){8,14}(?![\w.-])/g, "[number]"],
];

export function redact(text) {
  let out = String(text ?? "");
  for (const [pattern, mask] of RULES) out = out.replace(pattern, mask);
  out = out.replaceAll("\\", "/");
  const own = homedir().replaceAll("\\", "/");
  if (own.length > 3) out = out.split(own).join("~");
  return out.replace(/\b[A-Z]:\/Users\/[^/\s"']+/gi, "~").replace(/\/(?:home|Users)\/[^/\s"']+/g, "~");
}

/** One redacted line of at most `max` characters. */
export function line(text, max = 160) {
  const flat = redact(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

// Topics an automation tool has no business reading. Each entry is the start of a word; \b ends it.
const PERSONAL = {
  english: [
    ["therap(?:y|ist|ies)", "depress(?:ed|ion)", "anxiety", "panic attack", "medication", "symptoms?", "illness"],
    ["disease", "pregnan", "girlfriend", "boyfriend", "my (?:wife|husband|partner|ex)\\b", "divorc", "breakup"],
    ["dating", "(?:on|for|another|first|second) (?:a )?date\\b", "(?:this|that|a|the) girls?\\b", "in love\\b"],
    ["tinder", "porn", "sex(?:ual)?\\b", "suicid", "self.harm", "alcoholi", "debts?\\b", "mortgage", "my salary"],
    ["bank account", "lawsuit", "asylum", "passport number"],
  ],
  czech: [
    ["terapeut", "terapi", "depres", "úzkost", "antidepres", "lék(?:y|ař)", "nemoc", "těhot", "přítelkyn", "manžel"],
    ["rozvod", "rozvád", "rand[ei]\\b", "holk[auo]\\b", "zamilov", "dluh", "hypoték", "výplat", "rodné číslo"],
    ["žalob"],
  ],
  russianAndUkrainian: [
    ["терап", "депресс", "депрес", "тревожн", "тривожн", "таблетк", "лекарств", "врач", "лікар", "болезн", "хвороб"],
    ["беремен", "вагітн", "девушк", "свидани", "влюб", "побачення", "закоха", "дівчин", "жен[аыеу]\\b", "дружин"],
    ["развод", "розлуч", "секс", "суицид", "суїцид", "долг[иа]?\\b", "борг", "ипотек", "іпотек", "зарплат"],
  ],
};
const PERSONAL_STEMS = Object.values(PERSONAL)
  .flat(2)
  .map((stem) => stem.replaceAll("\\b", "(?![\\p{L}\\p{N}])")); // \b does not know letters outside English
const PERSONAL_WORD = new RegExp(`(?<![\\p{L}\\p{N}])(?:${PERSONAL_STEMS.join("|")})`, "giu");

const personalWords = (text) => (text.match(PERSONAL_WORD) ?? []).map((word) => word.toLowerCase());

/** True when the person opened with a private topic, or came back to one more than once. */
export function isPersonal(said) {
  if (!said.length) return false;
  const [opening, ...rest] = said;
  return personalWords(opening).length > 0 || new Set(rest.flatMap(personalWords)).size >= 2;
}
