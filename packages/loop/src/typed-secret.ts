// A PASSWORD THE PERSON TYPED INTO THE CHAT, found before the message is kept anywhere (lab; the edge's inbound `send` admission calls this and nothing else reads the words first).
//
// Pure and keyless: no storage, no log, no clock, no module state, so it runs on Workers and Node and holds nothing between two calls. Precision first: a miss leaves a secret in the chat
// (the residual risk, listed in the pull request), while a false match only loses a word. Every scan is one pass over whitespace-separated tokens with string methods and anchored,
// non-nested patterns on a single token, so the work is linear in the message whatever it holds.

/** What a masked span reads as, in the admitted text. */
export const KEPT_OUT = "[password kept out of the chat]";

/** One secret in a message: the span `[start, end)` of its words, never its words. */
export interface TypedSecret {
  readonly start: number;
  readonly end: number;
  /** Plain words that only their place says are a password. They may be talk after all, so they are kept out and nothing else is made of the message: it is answered as any other. */
  readonly byPlace?: true;
}

/** What the message says that is not secret, to prefill the Vault's add card with: a host name and a username or email, when it names them. */
export interface TypedSecretHints {
  readonly site?: string;
  readonly username?: string;
}

const CUES = new Set(["password", "passwd", "pw", "pwd", "pass", "passcode", "pin", "contraseña", "clave", "비밀번호", "암호"]);
/** Words after a cue that join it to its token. */
const JOINERS = new Set(["is", "es", "are", "was", "=", ":", "-", "—", "–", "->", "→", "는", "은", "is:", "es:"]);
/** Korean particles that can end the cue's own token. */
const KOREAN_PARTICLES = ["는", "은", "이", "가", "를", "을"];
/** A word after a cue that is talk about passwords, never one. */
const NOT_SECRETS = new Set([
  "manager",
  "managers",
  "reset",
  "field",
  "fields",
  "input",
  "box",
  "page",
  "screen",
  "prompt",
  "required",
  "incorrect",
  "invalid",
  "wrong",
  "correct",
  "saved",
  "strength",
  "policy",
  "change",
  "changed",
  "hint",
  "protected",
  "expired",
  "expires",
  "here",
  "below",
  "again",
  "please",
  "that",
  "this",
  "what",
  "with",
  "from",
  "when",
  "mine",
  "okay",
  "works",
  "worked",
  "same",
  "long",
  "short",
  "weak",
  "strong",
  "login",
  "logins",
  "entry",
  "vault",
  "email",
  "username",
  "olvidé",
  "nueva",
  "vieja",
  "incorrecta",
  "correcta",
  "aquí",
  "변경",
  "재설정",
  "관리자",
]);
/** The ordinary words of a sentence, in English and Spanish: a passphrase is made of none, so one among the words after a cue says they are talk. */
const TALK_WORDS = new Set([
  ..."the a an my mine your yours our their his her its this that these those it they them you we she he him us me someone anyone everyone".split(" "),
  ..."everybody nobody something anything everything nothing who what whatever which when whenever where wherever why how not never always".split(" "),
  ..."still also just only now then too very really quite pretty rather so more less most least much many any all some none each every both".split(" "),
  ..."either neither other another enough else even ever once twice no yes ok okay sure sorry please thanks thank maybe perhaps probably".split(" "),
  ..."possibly likely currently apparently actually already again almost nearly basically supposedly today tomorrow yesterday tonight later".split(" "),
  ..."soon next last for from with without into onto about than but because since until till while if unless whether and or nor of in on at".split(" "),
  ..."to by as per via up down off out over under near behind inside outside below above beside between before after during through across".split(" "),
  ..."against around along upon within is are was were be been being am has have had having do does did done can cannot could should would".split(" "),
  ..."will must may might shall need needs needed let get gets getting got give gives given go goes going gone keep keeps kept make makes".split(" "),
  ..."made says said say asks asked see seen know knows known set sets taped printed written wrote stored using used uses use shared called".split(" "),
  ..."named different example characters character letters digits numbers symbols uppercase lowercase minimum maximum el la los las un una".split(" "),
  ..."unos unas mi mis tu tus su sus lo le les te se nos ese esa este esta esto eso que qué quien cual cuando donde como cómo porque pero".split(" "),
  ..."para por con sin sobre entre desde hasta según de del al en y o u ni si sí muy más menos tan demasiado siempre nunca todavía aún ya".split(" "),
  ..."también solo sólo casi igual misma mismo otra otro hoy mañana ayer ahora luego gracias favor es son era fue está están estaba ser estar".split(" "),
  ..."ha han hay tiene tienen debe deben puede pueden necesita caracteres letras números".split(" "),
]);
/** Words that carry the sentence on after a passphrase. */
const CARRY_ON = new Set(["and", "y", "please", "gracias", "thanks"]);
/** Words that say a message is about keeping a login, in each language: the second shape is looked for only then. */
const KEEPING = ["save", "add", "store", "remember", "keep", "guard", "añad", "agrega", "recuerd", "almacen", "저장", "추가", "기억"];
const LOGINS = [
  "login",
  "log-in",
  "log in",
  "password",
  "passcard",
  "credential",
  "sign-in",
  "sign in",
  "contraseña",
  "cuenta",
  "acceso",
  "로그인",
  "비밀번호",
  "계정",
];

// biome-ignore lint/security/noSecrets: quotation marks, read as a high-entropy string.
const QUOTES = "\"'`“”‘’«»「」";
const MIN_SECRET = 4;
const MAX_SECRET = 128;

interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** The text in lower case with the marks around it taken off, once something has read it (`plain`). */
  readonly low?: string;
}

function tokens(text: string): Token[] {
  const found: Token[] = [];
  let from = -1;
  for (let i = 0; i <= text.length; i += 1) {
    const code = i === text.length ? 32 : text.charCodeAt(i);
    // whitespace as `\s` reads it, for the characters a message holds: space, the C0 spaces, no-break space and the line and paragraph separators
    const space = code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 0x2028 || code === 0x2029 || code === 0x3000 || code === 0xfeff;
    if (space && from >= 0) {
      found.push({ text: text.slice(from, i), start: from, end: i });
      from = -1;
    } else if (!space && from < 0) {
      from = i;
    }
  }
  return found;
}

function trimQuotes(word: string): string {
  let from = 0;
  let to = word.length;
  while (from < to && QUOTES.includes(word.charAt(from))) {
    from += 1;
  }
  while (to > from && QUOTES.includes(word.charAt(to - 1))) {
    to -= 1;
  }
  return word.slice(from, to);
}

/** `name@host.tld`: exactly one `@`, a host with a dot inside it. Index scans only. */
function isEmail(word: string): boolean {
  const at = word.indexOf("@");
  if (at <= 0 || at !== word.lastIndexOf("@")) {
    return false;
  }
  const host = word.slice(at + 1);
  const dot = host.lastIndexOf(".");
  return dot > 0 && dot < host.length - 1;
}

function isUrl(word: string): boolean {
  const lower = word.toLowerCase();
  return lower.includes("://") || lower.startsWith("www.");
}

/** `example.com`: dot-separated parts of letters, digits and hyphens. */
function isHost(word: string): boolean {
  const parts = word.toLowerCase().split(".");
  return parts.length >= 2 && parts.every((part) => part.length > 0 && /^[a-z0-9-]+$/.test(part)) && /^[a-z]{2,}$/.test(parts[parts.length - 1] ?? "");
}

function hasDigitOrSymbol(word: string): boolean {
  return /[\d]/u.test(word) || /[^\p{L}\p{N}]/u.test(word);
}

/** `word` without the given characters at its end: a scan from the end, so a long run of them costs one pass (a `+$` pattern retried at each start would not). */
function trimEndOf(word: string, chars: string): string {
  let to = word.length;
  while (to > 0 && chars.includes(word.charAt(to - 1))) {
    to -= 1;
  }
  return word.slice(0, to);
}

function stripEnd(word: string): string {
  let to = word.length;
  while (to > 0 && ".,;!?)".includes(word.charAt(to - 1)) && to > MIN_SECRET) {
    to -= 1;
  }
  return word.slice(0, to);
}

/** Whether `candidate`, the words after a cue, are a secret: a run of 4 to 128 characters that is not talk, a link or an address. */
function plausible(cue: string, candidate: string, joined: boolean): boolean {
  const word = trimQuotes(candidate);
  if (word.length < MIN_SECRET || word.length > MAX_SECRET) {
    return false;
  }
  if (isUrl(word) || isEmail(word) || word.includes(KEPT_OUT) || word.startsWith("[password")) {
    return false;
  }
  if (cue === "pin") {
    return /^\d{4,12}$/.test(word);
  }
  const lower = word.toLowerCase();
  if (NOT_SECRETS.has(lower) || NOT_SECRETS.has(stripEnd(lower))) {
    return false;
  }
  // "password Hunter2!xyz" with no joiner is read only for a word with a digit or a symbol in it: "password manager", "password reset" are talk.
  return joined || hasDigitOrSymbol(word);
}

interface Cue {
  readonly cue: string;
  readonly rest: string;
  readonly joined: boolean;
}

/** The cue a token is, and what stays of it after: `password:`, `password=Hunter2!xyz`, `비밀번호는`. */
function cueOf(token: string): Cue | undefined {
  const lower = token.toLowerCase();
  const split = [...lower].findIndex((char) => char === ":" || char === "=" || char === "：");
  if (split >= 0) {
    const head = lower.slice(0, split);
    if (CUES.has(head)) {
      return { cue: head, rest: token.slice(split + 1), joined: true };
    }
    return undefined;
  }
  if (CUES.has(lower)) {
    return { cue: lower, rest: "", joined: false };
  }
  for (const particle of KOREAN_PARTICLES) {
    if (lower.endsWith(particle) && CUES.has(lower.slice(0, -particle.length))) {
      return { cue: lower.slice(0, -particle.length), rest: "", joined: true };
    }
  }
  return undefined;
}

function afterCue(words: readonly Token[], at: number, head: Token, seen: Cue): TypedSecret | undefined {
  if (seen.rest.length > 0) {
    if (!plausible(seen.cue, seen.rest, true)) {
      return undefined;
    }
    return { start: head.end - seen.rest.length, end: head.end };
  }
  let next = at + 1;
  let joined = seen.joined;
  const joiner = words[next];
  if (joiner !== undefined && JOINERS.has(joiner.text.toLowerCase())) {
    joined = true;
    next += 1;
  }
  const secret = words[next];
  if (secret === undefined || !plausible(seen.cue, secret.text, joined)) {
    return undefined;
  }
  return { start: secret.start, end: secret.end };
}

function mentions(lower: string, words: readonly string[]): boolean {
  return words.some((word) => lower.includes(word));
}

/** A word that could be the password of a login being kept: plausible, not a host name, with a digit or a symbol in it, and not an address. */
function secretish(word: string): boolean {
  const bare = trimQuotes(word);
  return plausible("", word, false) && !isHost(bare) && hasDigitOrSymbol(bare) && !isEmail(bare);
}

/** One token, `name@host.tld/pass`, `name@host.tld:pass` or `name@host.tld|pass`: the span after the first separator that follows the `@`. */
function joinedPair(word: Token): TypedSecret | undefined {
  const bare = trimQuotes(word.text);
  const at = bare.indexOf("@");
  let stop = -1;
  for (let i = at + 1; at > 0 && i < bare.length && stop < 0; i += 1) {
    const char = bare.charAt(i);
    stop = char === "/" || char === ":" || char === "|" ? i : -1;
  }
  if (stop < 0 || !isEmail(bare.slice(0, stop)) || !secretish(bare.slice(stop + 1))) {
    return undefined;
  }
  const end = word.start + word.text.lastIndexOf(bare.slice(stop + 1)) + bare.length - stop - 1;
  return { start: end - (bare.length - stop - 1), end };
}

/** `user / pass`, `user : pass`, `user | pass` and `email pass`: the token after a username or an email, with or without a separator word between. */
function spacedPair(words: readonly Token[], at: number): TypedSecret | undefined {
  const user = trimEndOf(trimQuotes(words[at]?.text ?? ""), ",;");
  const separated = ["/", ":", "|", "-", "="].includes(words[at + 1]?.text ?? "");
  const next = words[separated ? at + 2 : at + 1];
  const plainUser = separated && /^[\p{L}\p{N}._-]{2,64}$/u.test(user) && !CUES.has(user.toLowerCase());
  return next !== undefined && (isEmail(user) || plainUser) && secretish(next.text) ? { start: next.start, end: next.end } : undefined;
}

/** The `user / pass`, `user : pass`, `user|pass`, `user/pass` and `email pass` shapes, in a message about keeping a login. */
function pairs(words: readonly Token[], lower: string): TypedSecret[] {
  if (!mentions(lower, KEEPING) || !mentions(lower, LOGINS)) {
    return [];
  }
  const found: TypedSecret[] = [];
  for (const [i, word] of words.entries()) {
    const span = joinedPair(word) ?? spacedPair(words, i);
    if (span !== undefined) {
      found.push(span);
    }
  }
  return found;
}

/** The word with the brackets and quotation marks around it taken off, and where that starts in it. A "!" or "?" at its end goes only where the sentence may end there (`more`: something follows it). */
function core(word: string, more: boolean): { readonly text: string; readonly from: number } {
  let from = 0;
  let to = word.length;
  while (from < to && `${QUOTES}([{`.includes(word.charAt(from))) {
    from += 1;
  }
  let inside = more;
  while (to > from && `${QUOTES})]},;.:!?`.includes(word.charAt(to - 1))) {
    const last = word.charAt(to - 1);
    if ((last === "!" || last === "?") && inside) {
      break;
    }
    // a bracket, a comma or a quotation mark after it: the "!" inside belongs to the word
    inside = inside || `${QUOTES})]},;`.includes(last);
    to -= 1;
  }
  return { text: word.slice(from, to), from };
}

// A password typed to sign in with: "log in with the demo login (tomsmith / SuperSecretPassword!)". The pair must stand near the words of a sign-in, be
// introduced, and read as a password by its own shape, so a log line, a path or a brand pair ("Google / Apple") near them is left alone: a false match costs the person their whole answer, since code answers a masked message.

/** Where a message speaks of signing in, in each language. It never decides what is done with the message, only that a pair of words near it may be a user and a password to keep out. */
const SIGN_IN =
  /(?<!\p{L})(?:(?:log|sign)(?:ging|ning)?\s+(?:(?:me|us|it|back)\s+){0,2}(?:in|on)(?:to)?|log-?in|sign-?in|creds|credentials|inici\p{L}{1,4}\s+sesi[oó]n|(?:acced|entra|ingres)\p{L}{0,3}\s+(?:a|en|con))(?!\p{L})|로그인|접속/giu;
/** How many tokens may stand between those words and the pair's user, after them and before them. */
const AFTER_WORDS = 16;
const BEFORE_WORDS = 6;
const SEPARATORS = new Set(["/", ":", "|"]);
/** What comes right before the user of a pair. */
const PAIR_INTROS = new Set([
  "with",
  "using",
  "use",
  "as",
  "login",
  "credentials",
  "creds",
  "account",
  "user",
  "username",
  "password",
  "id",
  "is",
  "are",
  "es",
  "con",
  "usando",
  "usa",
  "como",
  "usuario",
  "cuenta",
  "contraseña",
  "계정",
  "아이디",
]);
const WITH = new Set(["with", "using", "con"]);
const NAMES_USER = new Set(["as", "como", "user", "username", "usuario"]);

/** A token in lower case with the marks around it taken off. */
const plain = (token: Token | undefined): string => token?.low ?? core(token?.text ?? "", false).text.toLowerCase();

/** Whether each token stands near the words of a sign-in. One pass over the matches and the tokens. */
function nearSignIn(words: readonly Token[], text: string): readonly boolean[] {
  const near = words.map(() => false);
  let at = 0;
  for (const match of text.matchAll(SIGN_IN)) {
    while (at < words.length && (words[at]?.end ?? 0) <= match.index) {
      at += 1;
    }
    const last = match.index + match[0].length;
    let to = at;
    while (to < words.length && (words[to]?.start ?? 0) < last) {
      to += 1;
    }
    for (let each = Math.max(0, at - BEFORE_WORDS); each < Math.min(words.length, to + AFTER_WORDS); each += 1) {
      near[each] = true;
    }
  }
  return near;
}

/** A symbol no plain word, host, path, version, time or file name holds. */
const SYMBOL = /[!@#$%^*+]/u;

/** `acme/web@2.1`, a package and its version. */
const VERSIONED = /@v?\p{N}[\p{N}.]*$/u;
/** `web#42`, what is left of an issue's `acme/web#42` or `acme / web#42`. */
const REFERENCE = /^[\p{Ll}\p{N}._-]+#\p{N}+$/u;
/** "2026-11-29T10:00:00+00:00": nothing but digits and a timestamp's marks. */
const TIMESTAMP = /^[\p{N}TZ:.,+-]+$/u;
/** "US$7.99" and "Email+Password": a price, and two words joined. */
const PRICE_OR_WORDS = /^(?:\p{L}{0,3}\p{Sc}\p{N}|\p{L}+(?:\+\p{L}+)+$)/u;

const bothCases = (word: string): boolean => /\p{Lu}/u.test(word) && /\p{Ll}/u.test(word);

/**
 * Whether a word is a password by its own shape: a symbol inside it (or before its first letter, where something `introduced` the pair), and a digit or letters of both cases. `apart`: it stands
 * alone, so "/", "=" and ":" may be its own; joined to its user, those may be a path's.
 */
function strong(word: string, apart: boolean, introduced: boolean): boolean {
  const other = [VERSIONED, REFERENCE, PRICE_OR_WORDS, TIMESTAMP].some((each) => each.test(word)) || (!apart && /[/\\=:]/u.test(word));
  if (!plausible("", word, true) || isHost(word) || other || word.length < 6) {
    return false;
  }
  const inside = SYMBOL.test(word.slice(1, -1)) || (introduced && /^[!#$%^*~+]\p{L}/u.test(word) && /\p{N}/u.test(word));
  return inside && (/\p{N}/u.test(word) || bothCases(word));
}

/** Whether a word holds "password" or "secret" as one made up for a login does ("SuperSecretPassword!", "secret_sauce", "Passw0rd1"), not as plain talk ("passwords", "signInWithPassword"). */
function saysItself(word: string): boolean {
  const lower = word.toLowerCase();
  const holds = ["password", "passwd", "secret"].some((each) => lower.includes(each) && lower.length > each.length);
  return holds && !word.includes("-") && (/[\p{N}_]/u.test(word) || SYMBOL.test(word) || (/^\p{Lu}/u.test(word) && /\p{Ll}\p{Lu}/u.test(word)));
}

/** "user1 / user2", "tester1 / editor2", "client_id / client_secret", "Microsoft / Office365", "ABC123 / DEF456": two names of one kind, so neither is the other's password. */
function twoNames(user: string, word: string): boolean {
  const stem = (each: string): string => each.toLowerCase().replace(/\p{N}{1,8}$/u, "");
  const brand = /^\p{Lu}\p{L}+\p{N}*$/u;
  const code = /^[\p{Lu}\p{N}]+$/u;
  const under = user.indexOf("_");
  return (
    (/\p{N}$/u.test(user) && stem(user) === stem(word)) ||
    (under > 0 && word.startsWith(user.slice(0, under + 1))) ||
    (brand.test(user) && brand.test(word)) ||
    (code.test(user) && code.test(word)) ||
    (/^\p{Ll}+\p{N}{1,3}$/u.test(user) && /^\p{Ll}+\p{N}{1,3}$/u.test(word))
  );
}

/** How a pair is written: the user and the password apart ("a / b"), an address with its password, joined in one token ("a:b", or "a/b", which may be a path), by a label's colon ("a: b"), an address and the next word, or "a and b". */
type Written = "apart" | "address" | "joined" | "slashed" | "label" | "beside" | "and";

/** Whether a plainer word is the password of a pair near the words of a sign-in: "SuperSecretPassword!", "secret_sauce", "Summer2025". The closer the writing is to ordinary text, the more it needs. */
function plainer(user: string, word: string, written: Written): boolean {
  if (
    PRICE_OR_WORDS.test(word) ||
    !plausible("", word, true) ||
    isHost(word) ||
    /[/\\=:,]/u.test(word) ||
    word.length < 5 ||
    !/^[\p{L}\p{N}]/u.test(word) ||
    twoNames(user, word)
  ) {
    return false;
  }
  if (saysItself(word)) {
    return written !== "label";
  }
  const digits = /\p{N}/u.test(word) && /\p{L}/u.test(word);
  switch (written) {
    case "apart":
    case "address":
      // "prod-2" and "site-2" are names: with a hyphen it needs letters of both cases too
      return digits && word.length >= 6 && (!word.includes("-") || (word.length >= 8 && bothCases(word)));
    case "slashed":
      return digits && word.toLowerCase().startsWith(user.toLowerCase());
    case "joined":
      return digits && (word.toLowerCase().startsWith(user.toLowerCase()) || (word.length >= 8 && bothCases(word) && !word.includes("-")));
    case "beside":
      // an address's next word is most often the sentence's own ("iPhone15", "Windows11")
      return digits && (/\p{L}\p{N}{4,}$/u.test(word) || SYMBOL.test(word));
    default:
      return false;
  }
}

const isUser = (word: string): boolean =>
  /^[\p{L}\p{N}._-]{2,64}$/u.test(word) && (/\p{L}/u.test(word) || /^\p{N}{5,}$/u.test(word)) && !CUES.has(word.toLowerCase()) && !isHost(word);

/** The tokens of one pair: the user, and the token the password is in, from `from` characters into it. */
interface Pair {
  readonly user: string;
  readonly at: number;
  readonly from: number;
  readonly written: Written;
  /** Something before it introduces it, or an earlier pair was found: else only a strong word that stands apart is its password. */
  readonly introduced: boolean;
}

/** `user/pass`, `user:pass`, `sam@x.com:pass` in the one token `at`. */
function joinedAt(words: readonly Token[], at: number, introduced: boolean): Pair | undefined {
  const raw = words[at]?.text ?? "";
  const bare = core(raw, true);
  const split = bare.text.search(/[/:|]/u);
  const user = bare.text.slice(0, Math.max(split, 0));
  const email = isEmail(user);
  const named = split > 0 && split < bare.text.length - 1 && !isUrl(raw) && (email || (introduced && isUser(user)));
  const joined = bare.text.charAt(split) === "/" ? "slashed" : "joined";
  return named ? { user, at, from: bare.from + split + 1, written: email ? "address" : joined, introduced } : undefined;
}

/** The word before the token `at`, as it introduces a pair: "with", "login:", "(username/password:". */
const introducer = (words: readonly Token[], at: number): string => {
  const before = trimEndOf(plain(words[at - 1]), ":");
  return before.slice(before.lastIndexOf("/") + 1);
};

/** Whether something before the token `at` introduces a pair: "with", "as", a bracket, the site, or the message's start. */
function introduces(words: readonly Token[], at: number): boolean {
  const before = introducer(words, at);
  const site = hostOf(plain(words[at - 1])) !== undefined;
  return at === 0 || site || (words[at]?.text ?? "").startsWith("(") || PAIR_INTROS.has(before) || /[에로]$/u.test(before);
}

/** The pair whose user is the token `at`, as far as its shape goes; `anywhere` when an earlier pair was found, so nothing need introduce it. */
function pairAt(words: readonly Token[], at: number, anywhere: boolean): Pair | undefined {
  const introduced = anywhere || introduces(words, at);
  const user = trimEndOf(core(words[at]?.text ?? "", false).text, ",;:/|");
  const email = isEmail(user);
  return joinedAt(words, at, introduced) ?? (email || isUser(user) ? spacedAt(words, at, user, introduced) : undefined);
}

/** `user / pass`, `user: pass`, `user, pass`, "as user with pass", "user and pass" and `email pass`. */
function spacedAt(words: readonly Token[], at: number, user: string, introduced: boolean): Pair | undefined {
  const email = isEmail(user);
  const pair = (step: number, written: Written): Pair => ({
    user,
    at: at + step,
    from: 0,
    written: email && written !== "beside" ? "address" : written,
    introduced,
  });
  const separator = words[at + 1]?.text ?? "";
  // with nothing to introduce it, "|" is a table's as often as a login's
  if (SEPARATORS.has(separator) && (introduced || email || separator !== "|")) {
    return pair(2, "apart");
  }
  return email || introduced ? closeAt(words, at, email, pair) : undefined;
}

/** A pair with no separator standing alone between its two words. */
function closeAt(words: readonly Token[], at: number, email: boolean, pair: (step: number, written: Written) => Pair): Pair | undefined {
  const raw = words[at]?.text ?? "";
  const next = plain(words[at + 1]);
  if (/[/|:]$/u.test(raw)) {
    return pair(1, raw.endsWith(":") ? "label" : "apart");
  }
  if (next === "and" || next === "y" || (WITH.has(next) && (email || NAMES_USER.has(plain(words[at - 1]))))) {
    return pair(2, "and");
  }
  if (email) {
    return pair(1, "beside");
  }
  return raw.endsWith(",") ? pair(1, "and") : undefined;
}

/** A word in bold or italics. */
const MARKDOWN = /^[*_]{1,3}[^*_]+[*_]{1,3}$/u;

/** The span of a pair's password, when its word is one; `near`: it stands near the words of a sign-in, so a plainer word may be it. */
function pairSpan(words: readonly Token[], pair: Pair, near: boolean): TypedSecret | undefined {
  const token = words[pair.at];
  if (token === undefined) {
    return undefined;
  }
  const after = words[pair.at + 1]?.text.charAt(0) ?? "";
  const inner = core(token.text.slice(pair.from), after !== "" && after === after.toLowerCase());
  if (MARKDOWN.test(inner.text)) {
    return undefined;
  }
  const same = pair.user === inner.text && inner.text.length >= MIN_SECRET && inner.text === inner.text.toLowerCase();
  const { written, introduced } = pair;
  const open = introduced || isEmail(pair.user) || (written === "apart" && saysItself(inner.text));
  const bySaying = near && open && ((same && written !== "and") || plainer(pair.user, inner.text, written));
  if (!(bySaying || strong(inner.text, pair.from === 0 || written === "address", introduced))) {
    return undefined;
  }
  const start = token.start + pair.from + inner.from;
  let end = start + inner.text.length;
  // sentence punctuation right after it may be its own last character, so it goes too
  while (end < token.end && "!?.:;".includes(token.text.charAt(end - token.start))) {
    end += 1;
  }
  return { start, end };
}

/** "with username admin and password letmein", "as admin, password letmein": the password's own cue names it, at the user's token `at`. */
function labelledAt(words: readonly Token[], at: number): TypedSecret | undefined {
  const before = plain(words[at - 1]);
  const labelled = ["user", "username", "usuario"].includes(before) && WITH.has(plain(words[at - 2]));
  if (!(labelled || before === "as" || before === "como") || !isUser(core(words[at]?.text ?? "", false).text)) {
    return undefined;
  }
  const cue = ["and", "y", "&", "/"].includes(words[at + 1]?.text.toLowerCase() ?? "") ? at + 2 : at + 1;
  const secret = words[cue + 1];
  const said = secret !== undefined && cueOf(words[cue]?.text ?? "")?.rest === "" && plausible("password", secret.text, true);
  return said ? { start: secret.start, end: secret.end } : undefined;
}

/** A passphrase's word: Latin letters alone, so a sentence in Korean, whose particles are parts of its words, is never read as one. */
const PHRASE_WORD = /^(?=\p{Script=Latin}+$)\p{L}\p{Ll}{2,}$/u;
/** A passphrase is this many words: three are a sentence's end as often ("password is wrong again"), and past eight it is prose. */
const PHRASE_LEAST = 4;
const PHRASE_MOST = 8;

/** A token's word without the marks around it, where it stands in the text, and whether the clause ends with it. */
function wordAt(
  words: readonly Token[],
  at: number,
  text: string,
): { readonly low: string; readonly word: string; readonly start: number; readonly end: number; readonly ends: boolean } {
  const token = words[at];
  if (token === undefined) {
    return { low: "", word: "", start: 0, end: 0, ends: true };
  }
  const { text: word, from } = core(token.text, false);
  const start = token.start + from;
  const next = words[at + 1];
  const ends = next === undefined || start + word.length < token.end || text.slice(token.end, next.start).includes("\n");
  return { low: word.toLowerCase(), word, start, end: start + word.length, ends };
}

/** Whether nothing of the clause stands after the token `at`, or only a word that carries on past a password. */
const closes = (words: readonly Token[], at: number, text: string): boolean => wordAt(words, at, text).ends || CARRY_ON.has(plain(words[at + 1]));

/** "password is correct horse battery staple": from four to eight plain words after a joined cue that end their clause, none of them a sentence's own. */
function phraseAfter(words: readonly Token[], from: number, text: string): TypedSecret | undefined {
  const start = wordAt(words, from, text).start;
  for (let at = from; at < Math.min(words.length, from + PHRASE_MOST); at += 1) {
    const { word, low, end } = wordAt(words, at, text);
    // "correct" is said of a password, and is the first word of the best known passphrase
    if (!PHRASE_WORD.test(word) || TALK_WORDS.has(low) || CUES.has(low) || (NOT_SECRETS.has(low) && low !== "correct")) {
      return undefined;
    }
    if (closes(words, at, text)) {
      return at - from + 1 < PHRASE_LEAST ? undefined : { start, end, byPlace: true };
    }
  }
  return undefined;
}

/** The passphrase after the cue `at`, where something joins the two. */
function phraseOf(words: readonly Token[], at: number, seen: Cue, text: string): TypedSecret | undefined {
  if (seen.rest.length > 0 || seen.cue === "pin") {
    return undefined;
  }
  if (JOINERS.has(words[at + 1]?.text.toLowerCase() ?? "")) {
    return phraseAfter(words, at + 2, text);
  }
  return seen.joined ? phraseAfter(words, at + 1, text) : undefined;
}

/** Where the person's own words begin: after the lines a reply quotes. */
function ownFrom(text: string): number {
  let at = 0;
  while (text.startsWith(">", at)) {
    const end = text.indexOf("\n", at);
    if (end < 0) {
      return 0;
    }
    at = end + 1;
  }
  return at;
}

/** The password whose user is the token `at`. */
function signInSpan(words: readonly Token[], at: number, near: boolean, anywhere: boolean): TypedSecret | undefined {
  const pair = pairAt(words, at, anywhere);
  return (near ? labelledAt(words, at) : undefined) ?? (pair === undefined ? undefined : pairSpan(words, pair, near));
}

/** The passwords typed to sign in with: every token looks at its neighbours alone, so the work is linear in the message. */
function signInPairs(all: readonly Token[], text: string): TypedSecret[] {
  const own = ownFrom(text);
  const words = all.filter((word) => word.start >= own).map((word) => ({ ...word, low: plain(word) }));
  const near = nearSignIn(words, text);
  const found: TypedSecret[] = [];
  for (const at of words.keys()) {
    // once a password is found, a later pair of the message ("and if it fails, admin / P2") need not stand near
    const later = found.length > 0;
    const span = near[at] === true || later ? signInSpan(words, at, near[at] === true, later) : undefined;
    if (span !== undefined) {
      found.push(span);
    }
  }
  return found;
}

/** The secrets a message holds as spans, in order and not overlapping. A message that has none, a sentence about passwords included, gives an empty list. */
export function findTypedSecrets(text: string): TypedSecret[] {
  if (text.length < MIN_SECRET + 2) {
    return [];
  }
  const words = tokens(text);
  const found: TypedSecret[] = [];
  for (const [i, word] of words.entries()) {
    const seen = cueOf(word.text);
    if (seen !== undefined) {
      found.push(...[afterCue(words, i, word, seen), phraseOf(words, i, seen, text)].filter((each) => each !== undefined));
    }
  }
  const lower = text.toLowerCase();
  found.push(...pairs(words, lower), ...signInPairs(words, text));
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: TypedSecret[] = [];
  for (const each of found) {
    const last = merged[merged.length - 1];
    if (last !== undefined && each.start < last.end) {
      const byPlace = last.byPlace === true && each.byPlace === true;
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, each.end), ...(byPlace ? { byPlace: true } : {}) };
    } else {
      merged.push(each);
    }
  }
  return merged;
}

/** `text` with every span replaced by `KEPT_OUT`; the words of a span are not kept anywhere. */
export function maskTypedSecrets(text: string, found: readonly TypedSecret[]): string {
  let out = "";
  let at = 0;
  for (const span of found) {
    out += text.slice(at, span.start) + KEPT_OUT;
    at = span.end;
  }
  return out + text.slice(at);
}

/** The host name a word names, `https://www.example.com/x` or `example.com`, lower case, or undefined. */
function hostOf(bare: string): string | undefined {
  if (bare.includes("@")) {
    return undefined;
  }
  const host = bare
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^www\./, "");
  const end = [...host].findIndex((char) => char === "/" || char === "?" || char === "#" || char === ":");
  const name = end >= 0 ? host.slice(0, end) : host;
  return isHost(name) && name.length <= 253 ? name : undefined;
}

/** The host name and the username or email that `masked` (the message with its secrets cut out) names, for the Vault card: the first of each, and nothing a secret could be. */
export function typedSecretHints(masked: string): TypedSecretHints {
  let username: string | undefined;
  let site: string | undefined;
  for (const word of tokens(masked)) {
    const bare = trimEndOf(trimQuotes(word.text), ",;.)").replace(/^\(+/, "");
    if (username === undefined && isEmail(bare) && bare.length <= 128) {
      username = bare;
    } else if (site === undefined) {
      site = hostOf(bare);
    }
  }
  return { ...(site === undefined ? {} : { site }), ...(username === undefined ? {} : { username }) };
}
