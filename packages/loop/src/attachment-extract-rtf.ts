// Text out of RTF: control words and groups are stripped, destination groups (fonts, colours, pictures, field instructions and the like)
// are skipped whole, and group nesting is capped.

import { ExtractFail, type Gathered, gathered, latin1Char, newSink, type Sink } from "./attachment-extract-core.ts";

const RTF_DEPTH_MAX = 64;
const WORD_MAX = 32;
const PARAM_DIGITS_MAX = 10;
const BYTE_CHUNK = 8192;

const DESTINATIONS: ReadonlySet<string> = new Set(
  (
    "fonttbl colortbl stylesheet info pict object header footer headerl headerr headerf footerl footerr footerf themedata colorschememapping " +
    "latentstyles datastore listtable listoverridetable rsidtbl xmlnstbl generator fldinst private revtbl filetbl nonshppict"
  ).split(" "),
);

const WORD_TEXT: ReadonlyMap<string, string> = new Map([
  ["emdash", "—"],
  ["endash", "–"],
  ["bullet", "•"],
  ["lquote", "‘"],
  ["rquote", "’"],
  ["ldblquote", "“"],
  ["rdblquote", "”"],
  ["emspace", " "],
  ["enspace", " "],
  ["par", "\n"],
  ["line", "\n"],
  ["sect", "\n"],
  ["page", "\n"],
  ["row", "\n"],
  ["tab", "\t"],
  ["cell", "\t"],
]);

const SPECIAL = new Set(["{", "}", "\\"]);

interface Group {
  readonly skip: boolean;
  readonly unicodeSkip: number;
}

interface State {
  readonly src: string;
  readonly sink: Sink;
  readonly stack: Group[];
  skip: boolean;
  unicodeSkip: number;
  at: number;
}

function isLetter(char: string): boolean {
  return /^[A-Za-z]$/.test(char);
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

interface Word {
  readonly name: string;
  readonly param: number | undefined;
  readonly end: number;
}

function readWord(src: string, from: number): Word {
  let i = from;
  while (i < src.length && i - from < WORD_MAX && isLetter(src.charAt(i))) {
    i++;
  }
  const name = src.slice(from, i);
  const digitsFrom = src.charAt(i) === "-" ? i + 1 : i;
  let j = digitsFrom;
  while (j < src.length && j - digitsFrom < PARAM_DIGITS_MAX && isDigit(src.charAt(j))) {
    j++;
  }
  const param = j > digitsFrom ? Number(src.slice(digitsFrom, j)) * (digitsFrom > i ? -1 : 1) : undefined;
  const end = param === undefined ? i : j;
  return { name, param, end: src.charAt(end) === " " ? end + 1 : end };
}

/** Skips the characters a Unicode escape says an old reader would show instead: `\'hh` counts as one, other control words are left alone. */
function skipFallback(state: State): void {
  for (let n = 0; n < state.unicodeSkip && state.at < state.src.length; n++) {
    if (state.src.startsWith("\\'", state.at)) {
      state.at += 4;
    } else if (!SPECIAL.has(state.src.charAt(state.at))) {
      state.at++;
    }
  }
}

function unicodeChar(state: State, param: number | undefined): void {
  if (param === undefined || state.skip) {
    return;
  }
  state.sink.add(String.fromCharCode(param < 0 ? param + 65536 : param));
  skipFallback(state);
}

function applyWord(state: State, word: Word): void {
  switch (word.name) {
    case "uc":
      state.unicodeSkip = word.param ?? 1;
      return;
    case "bin":
      state.at += Math.max(0, word.param ?? 0);
      return;
    case "u":
      unicodeChar(state, word.param);
      return;
    default:
      if (!state.skip) {
        state.sink.add(WORD_TEXT.get(word.name) ?? "");
      }
  }
}

function controlWord(state: State): void {
  const word = readWord(state.src, state.at + 1);
  state.at = word.end;
  if (DESTINATIONS.has(word.name)) {
    state.skip = true;
  }
  applyWord(state, word);
}

function hexByte(state: State): void {
  const hex = state.src.slice(state.at + 2, state.at + 4);
  if (!state.skip && /^[0-9a-fA-F]{2}$/.test(hex)) {
    state.sink.add(latin1Char(Number.parseInt(hex, 16)));
  }
  state.at += 4;
}

function controlSymbol(state: State): void {
  const next = state.src.charAt(state.at + 1);
  if (next === "'") {
    hexByte(state);
    return;
  }
  state.at += 2;
  if (next === "*") {
    state.skip = true;
  } else if (!state.skip && (next === "\n" || next === "\r")) {
    state.sink.add("\n");
  } else if (!state.skip && next === "~") {
    state.sink.add(" ");
  } else if (!state.skip && SPECIAL.has(next)) {
    state.sink.add(next);
  }
}

function openGroup(state: State): void {
  if (state.stack.length >= RTF_DEPTH_MAX) {
    throw new ExtractFail("too_complex");
  }
  state.stack.push({ skip: state.skip, unicodeSkip: state.unicodeSkip });
  state.at++;
}

function closeGroup(state: State): void {
  const top = state.stack.pop();
  state.skip = top?.skip ?? state.skip;
  state.unicodeSkip = top?.unicodeSkip ?? state.unicodeSkip;
  state.at++;
}

function textRun(state: State): void {
  let end = state.at + 1;
  while (end < state.src.length && !SPECIAL.has(state.src.charAt(end))) {
    end++;
  }
  if (!state.skip) {
    state.sink.add(state.src.slice(state.at, end).replace(/[\r\n]+/g, ""));
  }
  state.at = end;
}

function step(state: State): void {
  switch (state.src.charAt(state.at)) {
    case "{":
      openGroup(state);
      return;
    case "}":
      closeGroup(state);
      return;
    case "\\":
      if (isLetter(state.src.charAt(state.at + 1))) {
        controlWord(state);
      } else {
        controlSymbol(state);
      }
      return;
    default:
      textRun(state);
  }
}

export function extractRtf(bytes: Uint8Array): Gathered {
  let src = "";
  for (let i = 0; i < bytes.length; i += BYTE_CHUNK) {
    src += String.fromCharCode(...bytes.subarray(i, i + BYTE_CHUNK));
  }
  const state: State = { src, sink: newSink(), stack: [], skip: false, unicodeSkip: 1, at: 0 };
  while (state.at < src.length && !state.sink.full()) {
    step(state);
  }
  return gathered(state.sink);
}
