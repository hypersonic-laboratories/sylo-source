// What a public folder of source may not hold. Each rule names what it found and where, never the text itself: a finding is a secret that must not be copied
// into a log. The Hub's content is plain text and pictures: it names no private, staging or internal host and holds no key, token, account or id. The rules are a
// cheap tripwire; the judgement of what is private belongs to the review a version goes through before it is signed (`reviewed`, and Audit).

interface Rule {
  readonly rule: string;
  readonly pattern: RegExp;
  /** A match that is only a finding when this says so: the shape alone is not enough to tell an id from noise. */
  readonly accepts?: (match: string) => boolean;
}

/** Whether a run has at least this many different characters. An id is drawn from the alphabet; a flat area of pixels is one or two bytes over and over. */
const distinctAtLeast =
  (count: number) =>
  (run: string): boolean =>
    new Set(run.toLowerCase()).size >= count;

/**
 * The shapes of a credential that has a prefix or a structure of its own, one row per provider. Add a provider here and nothing else: every row is a finding named
 * "a token or API key", and the test holds a synthetic sample for each row, so a row without one fails.
 */
export const TOKEN_SHAPES: readonly { readonly provider: string; readonly pattern: RegExp }[] = [
  { provider: "GitHub", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { provider: "GitLab", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { provider: "Hugging Face", pattern: /\bhf_[A-Za-z0-9]{30,}/ },
  { provider: "OpenAI, Anthropic and OpenRouter", pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { provider: "Stripe", pattern: /\b(?:[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,})/ },
  { provider: "Slack", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { provider: "AWS access key id", pattern: /\bA[KS]IA[0-9A-Z]{16}\b/ },
  { provider: "Google", pattern: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { provider: "npm", pattern: /\bnpm_[A-Za-z0-9]{30,}/ },
  { provider: "Telegram", pattern: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/ },
  // A bot token: the account's id in base64 (24 to 26 characters, starting M, N or O), a six-character time, and the HMAC.
  { provider: "Discord", pattern: /\b[MNO][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/ },
  { provider: "Resend", pattern: /\bre_[A-Za-z0-9_]{20,}/ },
  { provider: "SendGrid", pattern: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/ },
  { provider: "a signed token (JWT)", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

/** The classes a letter or digit of a key is drawn from: lower case, upper case, digit. */
const classOf = (char: string): number => {
  if (/[a-z]/.test(char)) {
    return 0;
  }
  return /[A-Z]/.test(char) ? 1 : 2;
};

/**
 * The fewest pieces a key breaks into, per character. A piece is a word, a capitalised word or a number: where the class changes, except from a capital to the
 * lower case letters of its own word. A draw from the alphabet breaks about every other character (measured: 0.48 on average, 0.40 or more in four keys of five);
 * `reactNativeReanimated4`, `Ai_Cf_Baai_Bge_Base_Input` or a slug break every four or five.
 */
const KEY_PIECES_PER_CHARACTER = 0.4;

/**
 * Whether a run of base64 characters is a random key and not a name. A run of 40 or more is a key whatever it looks like: the length alone is the evidence.
 * Shorter, down to 20 (a 16 byte key is 22 characters), it must also break into as many pieces as a draw from the alphabet does. Hyphens, underscores and
 * slashes are the joints of a name, not letters of a key, so they are left out of the count. About one key in five is missed this way, and no name is found.
 */
export const looksLikeKey = (run: string): boolean => {
  if (run.length >= 40) {
    return true;
  }
  const letters = run.replace(/[^A-Za-z0-9]/g, "");
  let pieces = letters.length === 0 ? 0 : 1;
  for (let at = 1; at < letters.length; at += 1) {
    const [before, here] = [classOf(letters.charAt(at - 1)), classOf(letters.charAt(at))];
    pieces += before === here || (before === 1 && here === 0) ? 0 : 1;
  }
  return pieces >= letters.length * KEY_PIECES_PER_CHARACTER;
};

const RULES: readonly Rule[] = [
  // The armor line of a private key of any kind: RSA, OPENSSH, EC, and `PGP PRIVATE KEY BLOCK`, whose name is followed by more words before the dashes.
  { rule: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY/ },
  ...TOKEN_SHAPES.map(({ pattern }): Rule => ({ rule: "a token or API key", pattern })),
  // A key with no prefix: a Cloudflare API token (40 characters), an AWS secret key (40 base64 characters), a 16 or 24 byte key in base64 (22 or 32 characters).
  // A run of 20 or more with a digit, a lower and an upper case letter, that is random (see `looksLikeKey`).
  {
    rule: "a long mixed-case secret",
    pattern: /(?<![A-Za-z0-9/+_-])(?=[A-Za-z0-9/+_-]*\d)(?=[A-Za-z0-9/+_-]*[a-z])(?=[A-Za-z0-9/+_-]*[A-Z])[A-Za-z0-9/+_-]{20,}(?![A-Za-z0-9/+_-])/g,
    accepts: looksLikeKey,
  },
  { rule: "a credential in an address", pattern: /\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/ },
  { rule: "a bearer or basic credential", pattern: /\b(?:Bearer|Basic) [A-Za-z0-9+/=_-]{20,}/ },
  {
    rule: "a secret assigned to a name",
    pattern: /\b(?:api[_-]?key|secret|passwd|password|token|private[_-]?key)["']?\s*[:=]\s*["'][A-Za-z0-9+/=_-]{16,}["']/i,
  },
  // An account id, a Durable Object id, a git hash, a key's hex: a hex run of any long length with at least six different digits, in text and pictures alike.
  // (Compressed pixels hold runs like `cccc…` or `3333…`, with one or two; an id never does. The hashes of a file are in catalogue.json, which is not scanned.)
  { rule: "a hex id (24 or more hex digits)", pattern: /(?<![0-9a-fA-F])[0-9a-fA-F]{24,}(?![0-9a-fA-F])/g, accepts: distinctAtLeast(6) },
  { rule: "a UUID", pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  // An address as people write one, in any case. A few bytes of lossless pixels spell `T@B.Bzs`, `KL@r.cb`, `4p@f.iGh` or `I@C.wU`: a local part of one or two characters
  // and a one-character label. So an address counts when its local part has three characters or more (`jack@x.com`), or when every label of its domain has two or
  // more (`jo@sylo.im`). `x@t.co` has neither, and pixels cannot be told from it.
  {
    rule: "an email address",
    pattern: /\b[A-Za-z0-9._%+-]{3,}@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![A-Za-z0-9])|\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]{2,}\.)+[A-Za-z]{2,}(?![A-Za-z0-9])/,
  },
  { rule: "an IP address", pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
  { rule: "a path on someone's machine", pattern: /(?:\/Users\/|\/home\/[a-z]|C:\\Users\\)/ },
];

/** A dotted name, which may be a host. */
const HOST_SHAPE = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi;
const URL_SHAPE = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;
/** The labels of a host that say it is not a public one. A top-level label is the registry's (`web.dev`), so only the labels before it count. */
const INTERNAL_LABELS = new Set([
  "staging",
  "stage",
  "dev",
  "internal",
  "corp",
  "local",
  "localhost",
  "lan",
  "intranet",
  "ngrok",
  "ngrok-free",
  "trycloudflare",
  "railway",
  "preview",
]);
const INTERNAL_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".localhost",
  ".corp",
  ".home.arpa",
  ".workers.dev",
  ".pages.dev",
  ".railway.app",
  ".ngrok.io",
  ".ngrok-free.app",
  ".trycloudflare.com",
];

/** Whether a host is one only people at Sylo can reach: staging, development, internal, a tunnel, a Worker's own address, an address, a name without a dot. */
export function isPrivateHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  const labels = name.split(".");
  return (
    labels.length < 2 ||
    /^[\d.]+$/.test(name) ||
    name.startsWith("[") ||
    INTERNAL_SUFFIXES.some((suffix) => name.endsWith(suffix)) ||
    // A label counts when it is one of these or is built from one (`staging-api`, `dev-app`): hyphens join the parts of a name.
    labels.slice(0, -1).some((label) => INTERNAL_LABELS.has(label) || label.split("-").some((part) => INTERNAL_LABELS.has(part)))
  );
}

export interface Finding {
  readonly path: string;
  readonly line: number;
  readonly rule: string;
}

const TEXT = /\.(?:md|txt|json|js|mjs|css|html|svg|toml|yml|yaml)$/;
/** A WebP's chunks that carry text about where and how it was made. */
const WEBP_METADATA = new Set(["EXIF", "XMP "]);
/** The only WebP chunks that hold image data or its layout: a compressed bitstream, its alpha, its animation. Nothing else in the file is pixels. */
const WEBP_IMAGE_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);
/** The chunks whose size the format fixes: a longer one is room for text. */
const WEBP_FIXED_SIZES = new Map([
  ["VP8X", 10],
  ["ANIM", 6],
]);
const LATIN1 = new TextDecoder("latin1");

/**
 * The chunks of a WebP, or nothing for bytes that are not one. `exact` is whether the file is a RIFF whose size is the file's (`length - 8`) and whose chunks
 * end where it ends: a byte after that, or a chunk that runs past it, is not part of the image.
 */
function webpChunks(bytes: Uint8Array): { chunks: { tag: string; size: number }[]; exact: boolean } | undefined {
  const tag = (from: number) => LATIN1.decode(bytes.subarray(from, from + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WEBP") {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: { tag: string; size: number }[] = [];
  let at = 12;
  for (; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    chunks.push({ tag: tag(at), size });
    at += 8 + size + (size % 2);
  }
  return { chunks, exact: view.getUint32(4, true) === bytes.length - 8 && at === bytes.length };
}

/** What is wrong with a picture before its text is read, or nothing for a WebP made only of image data. */
function pictureProblem(picture: Uint8Array): string | undefined {
  const webp = webpChunks(picture);
  if (webp === undefined) {
    return "a .webp that is not a WebP";
  }
  if (webp.chunks.some(({ tag }) => WEBP_METADATA.has(tag))) {
    return "a picture that carries EXIF or XMP metadata";
  }
  const image = webp.chunks.every(({ tag, size }) => WEBP_IMAGE_CHUNKS.has(tag) && (WEBP_FIXED_SIZES.get(tag) ?? size) === size);
  return webp.exact && image ? undefined : "a picture with bytes that are not image data";
}

/**
 * Everything in `files` (by path) that is not public source: a key, a token, a hex id, an email, an address of a private host, a path on a machine, a picture
 * that carries EXIF or XMP or any byte that is not image data, a file that is neither text nor a WebP, a control character in text. Every rule reads every byte,
 * a picture's included, so a string hidden in one is found; so is each file's path, which names the item and the file. Findings name the path, the line and the
 * rule. Bytes are decoded whole, never spread into arguments, so a picture of any size the build allows is read.
 */
export function scan(files: ReadonlyMap<string, Uint8Array>): Finding[] {
  const findings: Finding[] = [];
  for (const [path, bytes] of files) {
    // The path is read as one line, without its extension (`dev.md` names no host).
    scanText(path, path.replace(/\.[A-Za-z0-9]+$/, ""), findings, 0, true);
    if (path.endsWith(".webp")) {
      const problem = pictureProblem(bytes);
      if (problem !== undefined) {
        findings.push({ path, line: 0, rule: problem });
      }
      scanText(path, LATIN1.decode(bytes), findings);
    } else if (TEXT.test(path)) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      // UTF-16, or any text with a NUL between its letters, is valid UTF-8 that no rule reads as the words it spells.
      if (hasControl(text)) {
        findings.push({ path, line: 0, rule: "a control character in a text file" });
      }
      scanText(path, text, findings, undefined, true);
    } else {
      findings.push({ path, line: 0, rule: "a file that is neither text nor a WebP" });
    }
  }
  return findings;
}

/** Whether text holds a C0 control character but tab, line feed and carriage return: never in written text. */
const hasControl = (text: string): boolean => [...text].some((char) => char < " " && char !== "\t" && char !== "\n" && char !== "\r");

/** `fixedLine` is the line a finding names when the text is one thing, not a file (a path). */
const EMAIL_RULE = "an email address";
/** The email rule for written text, where a letter is any letter (`jack@bücher.de`, and a Cyrillic `у` among Latin ones). Pictures keep the ASCII rule: their bytes spell letters by accident. */
const UNICODE_EMAIL =
  /(?<![\p{L}\p{N}])[\p{L}\p{N}._%+-]{3,}@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]{2,}\.)+\p{L}{2,}(?![\p{L}\p{N}])/u;
/** An @ written as an escape: in a URL, in HTML, in a JavaScript or JSON string. */
const AT_ESCAPES = /\\@|%40|&#0*64;|&#x0*40;|&commat;|\\u0040|\\x40/gi;
/** A line of written text as a reader sees it: compatibility forms folded (`＠` is `@`, `ｊ` is `j`), invisible format characters dropped, an escaped @ decoded. */
export const canonical = (line: string): string =>
  line
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(AT_ESCAPES, "@");

function scanText(path: string, text: string, findings: Finding[], fixedLine?: number, written = false): void {
  text.split("\n").forEach((line, index) => {
    for (const rule of new Set([...rulesFound(line, written), ...(written ? rulesFound(canonical(line), true) : [])])) {
      findings.push({ path, line: fixedLine ?? index + 1, rule });
    }
  });
}

const hostOf = (url: string): string => (url.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0] ?? "").toLowerCase();

const found = ({ pattern, accepts }: Rule, line: string): boolean => (accepts === undefined ? pattern.test(line) : (line.match(pattern) ?? []).some(accepts));

/** The rules one line breaks, the same for text and for a picture's bytes. */
function rulesFound(line: string, written = false): string[] {
  const rules = RULES.filter((each) => found(each, line)).map(({ rule }) => rule);
  if (written && UNICODE_EMAIL.test(line) && !rules.includes(EMAIL_RULE)) {
    rules.push(EMAIL_RULE);
  }
  if ((line.match(HOST_SHAPE) ?? []).some(isPrivateHost) || (line.match(URL_SHAPE) ?? []).some((url) => isPrivateHost(hostOf(url)))) {
    rules.push("a private, staging or internal host");
  }
  return rules;
}
