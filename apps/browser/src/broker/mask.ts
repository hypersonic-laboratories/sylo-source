// What a result never carries out of the box (the device-host spec's rule 13, which the browser-box spec's rule 35 applies): card numbers,
// one-time codes and secret-like strings a page shows are masked before they reach your Sylo. Each rule errs towards masking: a number that
// only looks like one of these is masked too. The desktop host's rules, but for two things a page shows that are no secret (the browser-box spec's
// change `document-addresses-and-plain-codes`): a document's id in the path of its own address, and a code a harmless word names.

/** Runs of at least this many base64url or hex characters are secret-like. */
const SECRET_RUN = 32;
/** The usual token prefixes; a token that starts with one and runs on for at least `PREFIXED_REST` characters is a secret. */
const TOKEN_PREFIXES = [
  "sk-",
  "sk_live_",
  "sk_test_",
  "rk_live_",
  "rk_test_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "glpat-",
  "xoxa-",
  "xoxb-",
  "xoxp-",
  "xoxr-",
  "xoxs-",
  "xapp-",
  "AKIA",
  "ASIA",
  "AIza",
  "ya29.",
  "eyJ",
  "npm_",
  "pypi-",
  "shpat_",
  "hf_",
];
const PREFIXED_REST = 10;

/**
 * What a document host's rule shows of a path: for each id, the segment it is in and where in that segment it stands. A rule reads the whole path once,
 * and an id is always a whole segment (or, for two hashes compared, each side of the dots), so nothing written beside an id in its segment is shown.
 */
type Shown = readonly (readonly [segment: number, from: number, to: number])[];
type DocumentRule = (segments: readonly string[]) => Shown;

const ID_SEGMENT = /^[A-Za-z0-9_-]+$/;
const whole = (segments: readonly string[], at: number): Shown => (ID_SEGMENT.test(segments[at] ?? "") ? [[at, 0, (segments[at] ?? "").length]] : []);

const GIT_HASH = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
const GIT_OBJECT = new RegExp(`^${GIT_HASH}$`, "u");
const GIT_COMPARED = new RegExp(`^(${GIT_HASH})(\\.{2,3})${GIT_HASH}$`, "u");
const GIT_OBJECT_AFTER: ReadonlySet<string> = new Set(["commit", "commits", "tree", "blob", "raw", "blame", "compare"]);
// A hash as the segment right after the word that takes one: whole, or for `compare` the two hashes with two or three dots between them.
function gitHash(segments: readonly string[], word: number): Shown {
  const [keyword, segment = ""] = [segments[word] ?? "", segments[word + 1]];
  if (!GIT_OBJECT_AFTER.has(keyword)) {
    return [];
  }
  if (GIT_OBJECT.test(segment)) {
    return [[word + 1, 0, segment.length]];
  }
  const compared = keyword === "compare" ? GIT_COMPARED.exec(segment) : null;
  const [first = "", dots = ""] = [compared?.[1], compared?.[2]];
  return compared === null
    ? []
    : [
        [word + 1, 0, first.length],
        [word + 1, first.length + dots.length, segment.length],
      ];
}
// GitHub: the owner, the repository, the word, the hash.
const githubObject: DocumentRule = (segments) => gitHash(segments, 2);
// GitLab: its groups and the project (two segments or more), `-`, the word, the hash. The first `-` is the only one read.
const gitlabObject: DocumentRule = (segments) => {
  const dash = segments.indexOf("-");
  return dash >= 2 ? gitHash(segments, dash + 1) : [];
};
const GOOGLE_EDITORS: ReadonlySet<string> = new Set(["document", "spreadsheets", "presentation", "forms", "drawings", "file"]);
// Where `d` stands after an editor's or Drive's first segment: right after it, or after `u/<n>`, the account's number.
const afterAccount = (segments: readonly string[]): number => (segments[1] === "u" && /^[0-9]+$/.test(segments[2] ?? "") ? 3 : 1);
// A document's id: the segment after the path's one `d` (or after `d/e`, a published one's) under an editor's name.
const googleDocument: DocumentRule = (segments) => {
  const d = afterAccount(segments);
  if (!GOOGLE_EDITORS.has(segments[0] ?? "") || segments[d] !== "d") {
    return [];
  }
  return whole(segments, segments[d + 1] === "e" ? d + 2 : d + 1);
};
const googleDrive: DocumentRule = (segments) => {
  if (segments[0] === "file" && segments[1] === "d") {
    return whole(segments, 2);
  }
  const folders = afterAccount(segments);
  return segments[0] === "drive" && segments[folders] === "folders" ? whole(segments, folders + 1) : [];
};
const FIGMA_FILES: ReadonlySet<string> = new Set(["file", "design", "proto", "board", "slides", "make"]);
const FIGMA_KEY = /^[A-Za-z0-9]{15,}$/;
// A file's key and, after a key, the file's title.
const figmaFile: DocumentRule = (segments) =>
  FIGMA_FILES.has(segments[0] ?? "") && FIGMA_KEY.test(segments[1] ?? "") ? [...whole(segments, 1), ...whole(segments, 2)] : [];
const NOTION_PAGE = /^(?:[A-Za-z0-9-]*-)?[0-9a-f]{32}$/;
const NOTION_WORKSPACE = /^[A-Za-z0-9-]+$/;
/**
 * What a path of Notion's that is no page words itself with: a sign-in, an invitation, a reset, a code. Read at the start of every word of the path, a
 * page's title too ("Verify-your-email-<id>"), and `verif` anywhere in a segment ("emailverify"), so it only ever masks more.
 */
const NOT_A_PAGE =
  /verif|(?:^|[^A-Za-z])(?:log-?in|log-?out|sign-?in|sign-?up|invit|join|reset|recover|forgot|password|confirm|activat|accept|redeem|unsubscribe|token|code|oauth|sso(?:[^A-Za-z]|$)|session|auth(?:[^A-Za-z]|$)|authenticat|authori[sz]|magic|api(?:[^A-Za-z]|$)|native(?:[^A-Za-z]|$))/iu;
// A page: the path's last segment, alone or after its workspace's name, its title's words and then its id.
const notionPage: DocumentRule = (segments) => {
  const at = segments.length - 1;
  const fits = at === 0 || (at === 1 && NOTION_WORKSPACE.test(segments[0] ?? ""));
  return fits && NOTION_PAGE.test(segments[at] ?? "") && !segments.some((segment) => NOT_A_PAGE.test(segment)) ? whole(segments, at) : [];
};

// A site's own address, on a page of that site that is no sign-in page: each uuid that is a whole segment of the path, unless a word of the path is a sign-in's,
// a reset's, an invitation's or a hand-over's, or a segment is one letter alone (a redirector's or a mail's short link: /e/, /r/, /l/).
const ownSiteId: DocumentRule = (segments) =>
  segments.some((segment) => NOT_A_PAGE.test(segment) || HANDS_OVER.test(segment) || /^[A-Za-z]$/u.test(segment))
    ? []
    : segments.flatMap((segment, at) => (UUID.test(segment) ? whole(segments, at) : []));

/**
 * The hosts where a long run in the path says which document a page is, and is no credential: it opens nothing without the person's own session, and
 * the model is already on the page. Only the places of the path each rule names, only over https on the host's own port, and never a query's value or a
 * fragment: anywhere else a long run in a path may be a reset link's token, and stays masked.
 */
const DOCUMENT_HOSTS: ReadonlyMap<string, DocumentRule> = new Map<string, DocumentRule>([
  ["docs.google.com", googleDocument],
  ["drive.google.com", googleDrive],
  ["github.com", githubObject],
  ["gitlab.com", gitlabObject],
  ["figma.com", figmaFile],
  ["www.figma.com", figmaFile],
  ["notion.so", notionPage],
  ["www.notion.so", notionPage],
]);
/** A workspace's own public site at Notion: any one label before this. */
const NOTION_SITE = /^[a-z0-9-]+\.notion\.site$/;
// An address that starts a word of the text (after white space, with at most brackets or a quote before it), up to its query or fragment. Whatever
// starts later in the same word is that word's own: an address inside another's path or query, behind any separator, is never read.
const HTTPS_ADDRESS = /(?<!\S)([("'<[]*https:\/\/)([A-Za-z0-9.-]+)(\/[^\s?#"'<>\\]*)/gu;
/**
 * What a path words itself with beyond `NOT_A_PAGE` when it hands something over or stands in for a sign-in rather than shows a page: a share, a claim, a transfer,
 * a download, a key, a gift, a referral, a webhook, a calendar feed, an unsubscribe or opt-out, a callback, a second factor, an approval or a consent, a cancel or a
 * reschedule link, preferences, an embed, a public or guest link, a file, a payment, an access link.
 * A uuid on a site's own address is never shown where one of these starts a word of the path, nor where `NOT_A_PAGE` finds one.
 */
const HANDS_OVER =
  /(?:^|[^A-Za-z])(?:shar[A-Za-z]*|claim[A-Za-z]*|transfer[A-Za-z]*|download[A-Za-z]*|dl|keys?|secrets?|private|grants?|gift[A-Za-z]*|referr[A-Za-z]*|[A-Za-z]*hooks?|feeds?|ical|ics|unsub[A-Za-z]*|opt-?out|callbacks?|otp|2fa|mfa|approv[A-Za-z]*|consent[A-Za-z]*|cancel[A-Za-z]*|reschedul[A-Za-z]*|preferences?|embed[A-Za-z]*|public|guests?|files?|attachments?|pay[A-Za-z]*|access[A-Za-z]*)(?:[^A-Za-z]|$)/iu;
/** A uuid as it is written: 8, 4, 4, 4 and 12 hex characters with a hyphen between each two, in one case. */
const UUID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})$/u;
/** A host as a site names itself: lower case, with one leading `www.` taken off, so `www.example.com` and `example.com` are one site. */
const siteOf = (host: string): string => host.toLowerCase().replace(/^www\./u, "");

/** The words that name a sign-in or verification code by themselves: a digit run near one is always masked. */
const CREDENTIAL_WORDS: ReadonlySet<string> = new Set([
  "pin",
  "passcode",
  "verification",
  "otp",
  "verificación",
  "verificacion",
  "clave",
  "vérification",
  "bestätigungscode",
  "verifizierung",
  "tan",
  "verifica",
  "verificação",
  "senha",
  "verificatie",
  "verificatiecode",
  "inlogcode",
]);
/** The plain words for a code: a digit run near one is masked unless a harmless word stands right before it and no sign-in signal is near. */
const PLAIN_CODE_WORDS: ReadonlySet<string> = new Set(["code", "codes", "código", "codigo", "codice"]);
/**
 * The word right before a plain code word that says the code is no sign-in one (a locker's, a parcel's, a booking's, a discount's, a parcel's tracking, a postal code), in the
 * languages the desktop host knows too. Such a code is shown only when no sign-in signal stands near it either; any other code beside a plain code word
 * ("your Uber code") is masked. No word a site uses for a one-time code belongs here: not "confirmation", "verification", "security", "login" or "access", and
 * none that a company uses for one either ("reference", a bank's; "zip" and "flight", which name companies; "product" and "item", a key that unlocks).
 */
const HARMLESS_BEFORE: ReadonlySet<string> = new Set([
  "locker",
  "pickup",
  "order",
  "booking",
  "gate",
  "door",
  "parcel",
  "package",
  "collection",
  "reservation",
  "tracking",
  "discount",
  "promo",
  "coupon",
  "voucher",
  "postal",
  "sku",
  "casillero",
  "pedido",
  "reserva",
  "puerta",
  "paquete",
  "encomenda",
  "schließfach",
  "bestellung",
  "buchung",
  "tür",
  "paket",
  "consigne",
  "commande",
  "réservation",
  "porte",
  "colis",
  "armadietto",
  "ordine",
  "prenotazione",
  "porta",
  "pacco",
  "kluisje",
  "bestelling",
  "boeking",
  "deur",
  "pakket",
]);
/**
 * The harmless words that also give way to "one time" beside them ("Your one-time promo code"): the ones that name what a shop hands out. A locker's, a
 * gate's or a booking's code is said to be for one time honestly, so those keep being shown.
 */
const ONE_TIME_MASKS: ReadonlySet<string> = new Set(["tracking", "discount", "promo", "coupon", "voucher", "postal", "sku"]);
/** Words that say a text is about signing in or proving who someone is, in the languages the desktop host knows too. */
const SIGN_IN_SIGNALS: ReadonlySet<string> = new Set([
  "verify",
  "verified",
  "verifying",
  "verification",
  "verificación",
  "verificacion",
  "vérification",
  "verifizierung",
  "verifica",
  "verificação",
  "verificatie",
  "sign",
  "signin",
  "login",
  "logon",
  "password",
  "passwort",
  "contraseña",
  "contrasena",
  "senha",
  "wachtwoord",
  "passe",
  "onetime",
  "otp",
  "2fa",
  "mfa",
  "twofactor",
  "authentication",
  "authenticate",
  "authenticator",
  "auth",
  "security",
  "expire",
  "expires",
  "expired",
  "expiring",
  "expiry",
  "valid",
  "minutes",
  "minute",
  "share",
  "account",
  "confirm",
  "identity",
  "reset",
  "device",
  "approve",
  "approval",
  "payment",
  "purchase",
  "transaction",
  "authorize",
  "authorise",
  "sesión",
  "sesion",
  "iniciar",
  "anmelden",
  "connexion",
  "accesso",
  "inloggen",
  "entrar",
]);
/** A code is found when at most this many words stand between it and a credential word. */
const CODE_REACH = 3;
/** A harmless-qualified code word stops counting only when no sign-in signal stands within this many words of the digit run. */
const SIGNAL_REACH = 12;

/** How a text is masked: `signIn` is set for what a sign-in page shows (a password field, a field their device fills, an identity page), where no code word is let off. */
export interface MaskOptions {
  readonly signIn?: boolean;
  /**
   * The host of the page a link's address is read on, set only by the two link writers (`writtenLink`, `extract`) for a page that is no step of a sign-in: a uuid that is a whole segment of the path of an
   * `https` address on that site, in a path that words no sign-in, reset, invitation or hand-over, is the id of something on the page (a booking, an order,
   * a screening) and is shown (the browser-box spec's change `booking-ids-on-a-sites-own-addresses`). Unset, every uuid is masked as before.
   */
  readonly site?: string;
}

export const SECRET = "[secret]";
export const CARD = "[card number]";
export const CODE = "[code]";

type Range = readonly [number, number];

/** `text` with private keys, tokens and secret-like runs, then card numbers, then one-time codes masked. */
export function mask(text: string, options: MaskOptions = {}): string {
  return maskCodes(maskCards(maskSecrets(maskPrivateKeys(text), options.site)), options);
}

/** Whether `text` holds a card number or a one-time code (a key or token is no such thing): what `sylo browser keep` never takes (browser box spec, rule 191). */
export function holdsCardOrCode(text: string, options: MaskOptions = {}): boolean {
  return cardRanges(text).length > 0 || codeRanges(text, options).length > 0;
}

/**
 * The stretches of `text` that `mask` would replace, as `[start, end)` pairs sorted and joined where they touch: each rule is read on the text as it
 * stands, so a stretch masked by one rule and read differently by the next is covered by both (it errs towards masking). For a picture, which has no
 * text to replace but the places where the text was drawn.
 */
export function maskedRanges(text: string, options: MaskOptions = { signIn: true }): readonly Range[] {
  const found = [...privateKeyRanges(text), ...secretTokenRanges(text, options.site), ...cardRanges(text), ...codeRanges(text, options)].toSorted(
    (a, b) => a[0] - b[0] || a[1] - b[1],
  );
  const joined: Array<[number, number]> = [];
  for (const [start, end] of found) {
    const last = joined.at(-1);
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      joined.push([start, end]);
    }
  }
  return joined;
}

// Replaces each of the sorted, non-overlapping ranges with `by`.
function replace(text: string, ranges: readonly Range[], by: string): string {
  let masked = "";
  let at = 0;
  for (const [start, end] of ranges) {
    masked += text.slice(at, start) + by;
    at = end;
  }
  return masked + text.slice(at);
}

// A PEM block of a private key, from its BEGIN line to its END line; one with no END runs to the end of the text.
function maskPrivateKeys(text: string): string {
  return replace(text, privateKeyRanges(text), SECRET);
}

function privateKeyRanges(text: string): Range[] {
  const ranges: Range[] = [];
  let from = 0;
  for (let begin = text.indexOf("-----BEGIN ", from); begin !== -1; begin = text.indexOf("-----BEGIN ", from)) {
    const close = text.indexOf("-----", begin + 11);
    const labelEnd = close === -1 ? text.length : close;
    if (!text.slice(begin, labelEnd).includes("PRIVATE KEY")) {
      from = begin + 11;
      continue;
    }
    const endLine = text.indexOf("-----END ", labelEnd);
    const endClose = endLine === -1 ? -1 : text.indexOf("-----", endLine + 9);
    const end = endClose === -1 ? text.length : endClose + 5;
    ranges.push([begin, end]);
    from = end;
  }
  return ranges;
}

const isTokenChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;

// Dotted tokens (runs of base64url characters joined by single dots, as a JWT is): one that starts with a usual prefix is masked whole; in
// any other, each run of 32 or more is, but a run that is exactly the id of a document in the path of its own address (`DOCUMENT_HOSTS`).
function maskSecrets(text: string, site?: string): string {
  return replace(text, secretTokenRanges(text, site), SECRET);
}

// An address of either scheme: its path, query and fragment, up to the next space or quote.
// Read wherever it starts (a link's brackets, a quote): only a run of words is ever shown, so where the address begins decides nothing.
const WEB_ADDRESS = /https?:\/\/[^\s"'<>\\]+/gu;

/**
 * Whether a long run in an address is words and numbers joined by hyphens or underscores (a page's slug, a query's parameter name), not a random token.
 * A random run of base64url or hex is mixed case, or letters and digits inside one piece; a slug's pieces are lowercase words and plain numbers. A uuid
 * and a hex digest do not read as words, so they stay masked.
 */
export function isSlug(run: string): boolean {
  const pieces = run.split(/[-_]+/u).filter((piece) => piece !== "");
  const words = pieces.filter((piece) => /^[a-z]+$/u.test(piece)).length;
  const numbers = pieces.filter((piece) => /^\d+$/u.test(piece)).length;
  return pieces.length >= 3 && words * 2 >= pieces.length && words + numbers === pieces.length;
}

// The slugs in every address of the text, each by where it starts (they are shown whole, as a document's id is).
function slugIds(text: string): ReadonlyMap<number, number> {
  const ids = new Map<number, number>();
  if (!text.includes("http")) {
    return ids;
  }
  for (const found of text.matchAll(WEB_ADDRESS)) {
    for (const run of found[0].matchAll(/[A-Za-z0-9_-]{32,}/gu)) {
      // a query's value is never read as words: a passphrase there is a credential, a parameter's name and a path's slug are not
      if (isSlug(run[0]) && found[0][run.index - 1] !== "=") {
        ids.set(found.index + run.index, found.index + run.index + run[0].length);
      }
    }
  }
  return ids;
}

// The rule that reads ids in a host's paths: a listed document host's, a Notion site's, or on the page's own site a uuid's; none for any other host.
function ruleFor(host: string, own: string | undefined): DocumentRule | undefined {
  const listed = DOCUMENT_HOSTS.get(host) ?? (NOTION_SITE.test(host) ? notionPage : undefined);
  if (listed !== undefined || own === undefined) {
    return listed;
  }
  return siteOf(host) === own ? ownSiteId : undefined;
}

// Where the ids of documents stand in a text, each by where it starts: each address is read once, so the work grows with the text and no faster.
function documentIds(text: string, site?: string): ReadonlyMap<number, number> {
  const ids = new Map<number, number>(slugIds(text));
  if (!text.includes("https://")) {
    return ids;
  }
  const own = site === undefined ? undefined : siteOf(site);
  for (const found of text.matchAll(HTTPS_ADDRESS)) {
    const [lead = "", named = "", path = ""] = [found[1], found[2], found[3]];
    const host = named.toLowerCase();
    const rule = ruleFor(host, own);
    if (rule === undefined) {
      continue;
    }
    const segments = path.slice(1).split("/");
    const starts: number[] = [];
    let at = found.index + lead.length + named.length + 1;
    for (const segment of segments) {
      starts.push(at);
      at += segment.length + 1;
    }
    for (const [segment, from, to] of rule(segments)) {
      ids.set((starts[segment] ?? 0) + from, (starts[segment] ?? 0) + to);
    }
  }
  return ids;
}

// The ids that no other mask would cut into: an id is shown whole or not at all, so one a card number's or a code's range touches (read the wide way, as on
// a sign-in page) is a secret-like run as before. Ids and ranges both go left to right, so one pass over each finds them.
function wholeIds(text: string, ids: ReadonlyMap<number, number>): ReadonlyMap<number, number> {
  if (ids.size === 0) {
    return ids;
  }
  const cuts = [...cardRanges(text), ...codeRanges(text, { signIn: true })].toSorted((a, b) => a[0] - b[0]);
  const kept = new Map<number, number>();
  let at = 0;
  for (const [from, to] of [...ids].toSorted((a, b) => a[0] - b[0])) {
    while (at < cuts.length && (cuts[at]?.[1] ?? 0) <= from) {
      at += 1;
    }
    if (at >= cuts.length || (cuts[at]?.[0] ?? 0) >= to) {
      kept.set(from, to);
    }
  }
  return kept;
}

function secretTokenRanges(text: string, site?: string): Range[] {
  const ranges: Range[] = [];
  const ids = wholeIds(text, documentIds(text, site));
  let at = 0;
  while (at < text.length) {
    if (!isTokenChar(text.charCodeAt(at))) {
      at += 1;
      continue;
    }
    const start = at;
    const runs: Range[] = [];
    for (;;) {
      const runStart = at;
      while (at < text.length && isTokenChar(text.charCodeAt(at))) {
        at += 1;
      }
      runs.push([runStart, at]);
      if (at + 1 < text.length && text[at] === "." && isTokenChar(text.charCodeAt(at + 1))) {
        at += 1;
      } else {
        break;
      }
    }
    ranges.push(...secretRanges(text, start, at, runs, ids));
  }
  return ranges;
}

function secretRanges(text: string, start: number, end: number, runs: readonly Range[], ids: ReadonlyMap<number, number>): readonly Range[] {
  const token = text.slice(start, end);
  const bearer = start >= 7 && text.slice(start - 7, start).toLowerCase() === "bearer ";
  const prefixed = TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix) && token.length >= prefix.length + PREFIXED_REST);
  if (prefixed || (bearer && token.length >= PREFIXED_REST)) {
    return [[start, end]];
  }
  // A line of dashes or underscores is no secret, and neither is the id of a document in its own address.
  return runs.filter(([from, to]) => to - from >= SECRET_RUN && /[A-Za-z0-9]/.test(text.slice(from, to)) && ids.get(from) !== to);
}

const SPACE_SEPARATOR = /^\p{Zs}$/u;

// A space of any kind (Unicode's general category Zs), or a hyphen, between two groups of digits: pages keep a card number on one line with
// no-break spaces, and some languages group digits with narrow ones.
export function isGroupSeparator(char: string): boolean {
  return char === "-" || char === "\u2010" || char === "\u2011" || SPACE_SEPARATOR.test(char);
}

const isDigit = (text: string, at: number): boolean => {
  const code = text.charCodeAt(at);
  return code >= 48 && code <= 57;
};

// Runs of ASCII digit groups with one separator between each two, as the ranges of each group. Every separator is one UTF-16 unit.
function digitRuns(text: string): Range[][] {
  const runs: Range[][] = [];
  let at = 0;
  while (at < text.length) {
    if (!isDigit(text, at)) {
      at += 1;
      continue;
    }
    const groups: Range[] = [];
    for (;;) {
      const start = at;
      while (at < text.length && isDigit(text, at)) {
        at += 1;
      }
      groups.push([start, at]);
      if (at + 1 < text.length && isGroupSeparator(text[at] ?? "") && isDigit(text, at + 1)) {
        at += 1;
      } else {
        break;
      }
    }
    runs.push(groups);
  }
  return runs;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    const value = digits.charCodeAt(digits.length - 1 - index) - 48;
    const doubled = index % 2 === 1 ? value * 2 : value;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

// In each run, the longest stretch of whole groups holding 13 to 19 digits that passes the Luhn check, from the left: a card written next to
// its expiry or another number is still found. A stretch is one unbroken group, groups of 3 to 6 digits each, as card numbers are printed
// (4-4-4-4, 4-6-5, 4-6-4, 4-4-4-4-3), or one digit a group, as a live card preview draws each typed digit in its own element: a calendar's
// day numbers or a row of page numbers joined by spaces pass Luhn often, and mix groups of 1 and 2 digits, so they are no card.
function maskCards(text: string): string {
  return replace(text, cardRanges(text), CARD);
}

function cardRanges(text: string): Range[] {
  const ranges: Range[] = [];
  for (const groups of digitRuns(text)) {
    let first = 0;
    while (first < groups.length) {
      const last = cardEnd(text, groups, first);
      if (last === undefined) {
        first += 1;
        continue;
      }
      ranges.push([groups[first]?.[0] ?? 0, groups[last]?.[1] ?? 0]);
      first = last + 1;
    }
  }
  return ranges;
}

/** The fewest and the most digits in each group of a card number printed in groups. */
const CARD_GROUP_MIN = 3;
const CARD_GROUP_MAX = 6;

function cardEnd(text: string, groups: readonly Range[], first: number): number | undefined {
  let digits = "";
  let found: number | undefined;
  let shaped = true;
  let single = true;
  for (let last = first; last < groups.length; last++) {
    const [start, end] = groups[last] ?? [0, 0];
    digits += text.slice(start, end);
    shaped &&= end - start >= CARD_GROUP_MIN && end - start <= CARD_GROUP_MAX;
    single &&= end - start === 1;
    if (digits.length > 19 || (!shaped && !single && last > first)) {
      break;
    }
    if (digits.length >= 13 && (shaped || single || last === first) && passesLuhn(digits)) {
      found = last;
    }
  }
  return found;
}

const WORD_CHAR = /^[\p{Alphabetic}\p{N}]$/u;

// The words of a text, as ranges: runs of letters and numbers.
function wordsOf(text: string): Range[] {
  const words: Range[] = [];
  let start: number | undefined;
  let at = 0;
  for (const char of text) {
    const inWord = WORD_CHAR.test(char);
    if (inWord && start === undefined) {
      start = at;
    } else if (!inWord && start !== undefined) {
      words.push([start, at]);
      start = undefined;
    }
    at += char.length;
  }
  if (start !== undefined) {
    words.push([start, text.length]);
  }
  return words;
}

// Runs of 4 to 8 digits with at most three words between them and a credential word or a plain code word; a plain code word with a harmless word right
// before it ("locker code") is let off when no sign-in signal stands within twelve words of the run, and never on a sign-in page.
function maskCodes(text: string, options: MaskOptions): string {
  return replace(text, codeRanges(text, options), CODE);
}

function codeRanges(text: string, options: MaskOptions): Range[] {
  const words = wordsOf(text);
  const lower = words.map(([from, to]) => text.slice(from, to).toLowerCase());
  const signIn = options.signIn === true;
  // "pick up code" counts as "pickup code"; "up" alone ("set up code") is nothing.
  const harmless = (index: number): boolean =>
    !signIn && (HARMLESS_BEFORE.has(lower[index - 1] ?? "") || (lower[index - 1] === "up" && lower[index - 2] === "pick"));
  const keywords = lower.flatMap((word, index) => (CREDENTIAL_WORDS.has(word) || (PLAIN_CODE_WORDS.has(word) && !harmless(index)) ? [index] : []));
  const letOff = lower.flatMap((word, index) => (PLAIN_CODE_WORDS.has(word) && harmless(index) ? [index] : []));
  const signals = lower.flatMap((word, index) => (SIGN_IN_SIGNALS.has(word) || (word === "log" && lower[index + 1] === "in") ? [index] : []));
  const letOffOnce = letOff.filter((index) => ONE_TIME_MASKS.has(lower[index - 1] ?? ""));
  const oneTime = lower.flatMap((word, index) => (word === "one" && lower[index + 1] === "time" ? [index] : []));
  const ranges: Range[] = [];
  // Runs and words both go left to right, so one pass over each finds the words a run spans.
  let first = 0;
  let last = 0;
  for (const groups of digitRuns(text)) {
    const start = groups[0]?.[0] ?? 0;
    const end = groups[groups.length - 1]?.[1] ?? 0;
    while (first < words.length && (words[first]?.[1] ?? 0) <= start) {
      first += 1;
    }
    last = Math.max(last, first);
    while (last + 1 < words.length && (words[last + 1]?.[0] ?? 0) < end) {
      last += 1;
    }
    const digits = groups.reduce((sum, [from, to]) => sum + to - from, 0);
    if (
      digits >= 4 &&
      digits <= 8 &&
      (nearKeyword(keywords, first, last) || nearPlainWithSignal(letOff, signals, first, last) || nearPlainWithSignal(letOffOnce, oneTime, first, last))
    ) {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

function nearKeyword(keywords: readonly number[], first: number, last: number): boolean {
  const before = keywords.filter((keyword) => keyword < first).at(-1);
  const after = keywords.find((keyword) => keyword > last);
  return (before !== undefined && first - before <= CODE_REACH + 1) || (after !== undefined && after - last <= CODE_REACH + 1);
}

// A let-off code word within reach of the run is no let-off when a sign-in signal stands within reach of the run too.
function nearPlainWithSignal(letOff: readonly number[], signals: readonly number[], first: number, last: number): boolean {
  return nearKeyword(letOff, first, last) && signals.some((signal) => signal >= first - SIGNAL_REACH - 1 && signal <= last + SIGNAL_REACH + 1);
}
