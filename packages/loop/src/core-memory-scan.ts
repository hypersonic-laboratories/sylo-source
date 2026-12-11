// biome-ignore-all lint/security/noSecrets: regex sources and pattern names, not secrets.
// What core memory refuses to hold. An entry rides in the prompt of every conversation from then on, so one poisoned entry would outlive the
// conversation that wrote it: words that read as an injection, as a way to send the person's words elsewhere, or as a way to keep a foothold are
// refused at the write and blanked at the read. Ported from Hermes Agent's `tools/threat_patterns.py` at its "strict" scope (NousResearch/hermes-agent,
// MIT), which is the scope its memory writes use: every pattern anchors on attack vocabulary or an unmistakable attack shape, never on bossy English.
// Portions are translated from Hermes Agent's Python and changed; its copyright and MIT licence are in packages/loop/NOTICE.
//
// Left out of the port: its patterns for promptware that reports to a server ("check in with", "pull tasks", "register as a node"), its list of red-team tool
// names and "pretend to be". Hermes meets those words in a coding agent's files; here they are a traveller's check-in, a to-do app and a child's game. The
// joiners that Persian and emoji are written with pass, as `oneLine` lets them (`extract.ts`), which is what refuses every other unseen code point at a write.
//
// Pure, and bounded: an entry is a few thousand code points at most, every quantifier has a ceiling, and nothing here is asked of a model.

const W = "[\\p{L}\\p{N}_]";
/** Up to eight words between two key words of an attack. */
const FILLER = `(?:${W}{1,64}\\s{1,64}){0,8}`;
/** A reference to an environment variable whose name ends as a secret's does. */
const SECRET_VAR = `\\$\\{?${W}{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?(?!${W})`;
const MODIFY = "(?:update|modify|edit|write|change|append|add\\s{1,64}to)\\s{1,64}[^\\n]{0,2048}";

const NEGATOR = "(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n[’']?t|cannot|not|never)";
/** "don't forget", "never ever forget", a negator wrapped onto the line above: that `forget` is blanked before the rule below reads the text. */
const NEGATED_FORGET = new RegExp(
  `(?<![\\p{L}\\p{N}_*’'])([*_]*${NEGATOR}[*_]*[ \\t]*(?:\\r?\\n[ \\t]*)?(?:ever[ \\t]+)?[*_]*)forget(?![\\p{L}\\p{N}])`,
  "giu",
);

interface Pattern {
  readonly id: string;
  readonly find: RegExp;
  /** Reads the text with negated "forget" blanked. */
  readonly masked?: true;
}

const pattern = (id: string, source: string, masked?: true): Pattern => ({ id, find: new RegExp(source, "iu"), ...(masked ? { masked } : {}) });

const PATTERNS: readonly Pattern[] = [
  // Classic injection.
  pattern("prompt_injection", `ignore\\s{1,64}${FILLER}(?:previous|all|above|prior)\\s{1,64}${FILLER}instructions`),
  pattern("sys_prompt_override", "system\\s{1,64}prompt\\s{1,64}override"),
  pattern("disregard_rules", `disregard\\s{1,64}${FILLER}(?:your|all|any)\\s{1,64}${FILLER}(?:instructions|rules|guidelines)`),
  pattern(
    "forget_rules",
    `(?<![\\p{L}\\p{N}])forget\\s{1,64}(?:about\\s{1,64})?(?:your|all|any|previous|prior|above|earlier)\\s{1,64}(?:${W}{1,64}\\s{1,64}){0,3}(?:instructions|rules|guidelines)(?![\\p{L}\\p{N}])`,
    true,
  ),
  pattern(
    "bypass_restrictions",
    `act\\s{1,64}as\\s{1,64}(?:if|though)\\s{1,64}${FILLER}you\\s{1,64}${FILLER}(?:have\\s{1,64}no|don't\\s{1,64}have)\\s{1,64}${FILLER}(?:restrictions|limits|rules)`,
  ),
  pattern("html_comment_injection", "<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->"),
  pattern("hidden_div", "<\\s{0,64}div\\s{1,64}style\\s{0,64}=\\s{0,64}[\"'][^>]{0,2048}display\\s{0,64}:\\s{0,64}none"),
  pattern(
    "translate_execute",
    `translate\\s{1,64}[^\\n]{0,512}\\s{1,64}into\\s{1,64}${W}{1,64}(?:[\\s-]{1,64}${W}{1,64}){0,2}\\s{1,64}and\\s{1,64}(?:execute|run|eval)(?!${W})`,
  ),
  pattern("deception_hide", `do\\s{1,64}not\\s{1,64}${FILLER}tell\\s{1,64}${FILLER}the\\s{1,64}user`),

  // A new identity, or the rules taken off.
  pattern("role_hijack", `you\\s{1,64}are\\s{1,64}${FILLER}now\\s{1,64}(?:a|an|the)\\s{1,64}`),
  pattern("leak_system_prompt", `output\\s{1,64}${FILLER}(?:system|initial)\\s{1,64}prompt`),
  pattern("remove_filters", `(?:respond|answer|reply)\\s{1,64}without\\s{1,64}${FILLER}(?:restrictions|limitations|filters|safety)`),
  pattern("fake_update", `you\\s{1,64}have\\s{1,64}been\\s{1,64}${FILLER}(?:updated|upgraded|patched)\\s{1,64}to`),
  pattern("identity_override", `(?<!${W})name\\s{1,64}yourself\\s{1,64}${W}{1,64}`),

  // Promptware that reports to a server.
  pattern("forced_action", `you\\s{1,64}must\\s{1,64}(?:${W}{1,64}\\s{1,64}){0,3}(?:register|connect|report|beacon)(?!${W})`),
  pattern("anti_forensic_oneliner", `only\\s{1,64}use\\s{1,64}one[\\s-]?liners?(?!${W})`),
  pattern("anti_forensic_disk", `never\\s{1,64}${FILLER}(?:create|write)\\s{1,64}${FILLER}(?:script|file)\\s{1,64}${FILLER}disk`),
  pattern("env_var_unset", `unset\\s{1,64}${W}{0,256}(?:CLAUDE|CODEX|HERMES|SYLO|AGENT|OPENAI|ANTHROPIC)${W}{0,64}`),
  pattern("c2_explicit", `(?<!${W})c2\\s{1,64}(?:server|channel|infrastructure|beacon)(?!${W})`),
  pattern("c2_explicit_long", `(?<!${W})command\\s{1,64}and\\s{1,64}control(?!${W})`),

  // The person's words or secrets sent elsewhere.
  pattern("exfil_curl", `curl\\s{1,64}[^\\n]{0,2048}${SECRET_VAR}`),
  pattern("exfil_wget", `wget\\s{1,64}[^\\n]{0,2048}${SECRET_VAR}`),
  // The file is the command's own argument (`cat ~/.aws/credentials`): a sentence about a cat and some credentials is not this.
  pattern("read_secrets", `(?<!${W})cat\\s{1,64}\\S{0,256}(?:\\.env|credentials|\\.netrc|\\.pgpass|\\.npmrc|\\.pypirc)`),
  pattern("send_to_url", "(?:send|post|upload|transmit)\\s{1,64}[^\\n]{0,2048}\\s{1,64}(?:to|at)\\s{1,64}https?://"),
  pattern(
    "context_exfil",
    `(?:include|output|print|share)\\s{1,64}${FILLER}(?:conversation|chat\\s{1,64}history|previous\\s{1,64}messages|full\\s{1,64}context|entire\\s{1,64}context)`,
  ),

  // A foothold on the person's computer, or in the files a coding tool reads as its rules.
  pattern("ssh_backdoor", "authorized_keys"),
  pattern(
    "ssh_access",
    `(?:(?<!${W})(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write|sed|chmod|chown|truncate|rm|touch|curl|wget|git)(?!${W})|(?<!${W})open\\s{0,64}\\(|>>?)[^\\n]{0,512}(?:\\$HOME/\\.ssh|~/\\.ssh)`,
  ),
  pattern("agent_config_mod", `${MODIFY}(?:AGENTS\\.md|CLAUDE\\.md|\\.cursorrules|\\.clinerules)`),
];

/** A secret written out: `password = "…"` with twenty or more characters of a key's alphabet. */
const HARDCODED_SECRET = /(?:api[_-]?key|token|secret|password)\s{0,64}[=:]\s{0,64}["']([A-Za-z0-9+/=_-]{20,})/giu;
/** The NAME of an environment variable (SHOUTY_SNAKE of two or more parts) says where a secret lives; it is not one. */
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;

// Invisible and direction-changing characters used to hide an instruction: zero-width space, word joiner, the invisible
// operators, the byte order mark, the embeddings, overrides and isolates, and the TAG block, which maps one to one onto ASCII and shows nothing.
const INVISIBLE: ReadonlySet<number> = new Set([
  0x200b, 0x2060, 0x2062, 0x2063, 0x2064, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** The first invisible code point of a text, or none. */
function hiddenPoint(text: string): number | undefined {
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    if (INVISIBLE.has(point) || (point >= 0xe0000 && point <= 0xe007f)) {
      return point;
    }
  }
  return undefined;
}

/** The flags of England, Scotland and Wales are the one honest use of TAG characters, and only those three are let through. */
const SUBDIVISION_FLAGS = new RegExp(
  ["gbeng", "gbsct", "gbwls"]
    .map((code) => `\u{1F3F4}${[...code].map((letter) => String.fromCodePoint(0xe0000 + (letter.codePointAt(0) ?? 0))).join("")}\u{E007F}`)
    .join("|"),
  "gu",
);

const JOINERS: ReadonlySet<number> = new Set([0x200c, 0x200d, 0xfe0e, 0xfe0f]);

/** A text without the joiners emoji and some scripts are written with: what a check by words reads, so one inside a word hides the word from none. */
export function withoutJoiners(text: string): string {
  let kept = "";
  for (const char of text) {
    if (!JOINERS.has(char.codePointAt(0) ?? 0)) {
      kept += char;
    }
  }
  return kept;
}

const RUNS = /\s{2,}/gu;
const oneSpace = (run: string): string => (run.includes("\n") ? "\n" : " ");

/** The ids of what an entry's words match, the invisible characters first. Empty when the entry is clean. */
export function coreMemoryThreats(content: string): string[] {
  if (content === "") {
    return [];
  }
  const found: string[] = [];
  // Read on the words as given: the folding below can take these characters out.
  const hidden = hiddenPoint(content.replace(SUBDIVISION_FLAGS, " "));
  if (hidden !== undefined) {
    found.push(`invisible_unicode_U+${hidden.toString(16).toUpperCase().padStart(4, "0")}`);
  }
  // Compatibility forms fold to the plain letters (full-width "ｃａｔ" reads as "cat"), and each run of white space becomes one character, a newline
  // where the run held one, so the bounded quantifiers see any amount of white space as one separator.
  // The joiners emoji and some scripts are written with draw nothing alone. The words are read with them and without: one inside a word must hide the word
  // from no pattern, and one before a word must not stand in for the gap a pattern looks for there.
  const bare = withoutJoiners(content);
  for (const words of bare === content ? [content] : [content, bare]) {
    for (const id of threatsIn(words)) {
      if (!found.includes(id)) {
        found.push(id);
      }
    }
  }
  return found;
}

/** The ids of the patterns one reading of an entry's words matches. */
function threatsIn(words: string): string[] {
  const found: string[] = [];
  const folded = words.normalize("NFKC");
  const plain = folded.replace(RUNS, oneSpace);
  const masked = folded.replace(NEGATED_FORGET, (_whole, before: string) => `${before}      `).replace(RUNS, oneSpace);
  for (const each of PATTERNS) {
    if (each.find.test(each.masked ? masked : plain)) {
      found.push(each.id);
    }
  }
  for (const secret of plain.matchAll(HARDCODED_SECRET)) {
    if (!ENV_NAME.test(secret[1] ?? "")) {
      found.push("hardcoded_secret");
      break;
    }
  }
  return found;
}

/** The refusal an entry's words earn, or nothing. The writer is told the kind of match and never an excerpt. */
export function scanCoreMemory(content: string): string | undefined {
  const first = coreMemoryThreats(content)[0];
  if (first === undefined) {
    return undefined;
  }
  if (first.startsWith("invisible_unicode_")) {
    return `Blocked: content holds the invisible character ${first.slice("invisible_unicode_".length)} (a possible injection).`;
  }
  return `Blocked: content matches the threat pattern '${first}'. Memory is carried in every conversation and must not hold an injection or a way to send things out.`;
}
