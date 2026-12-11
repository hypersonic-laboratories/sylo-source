// A browser task's box begins while the model is still writing the command that starts it. The line `sylo task start --browser ...` says so in
// its first words, long before its brief is written out, so the box has those seconds to come up instead of the seconds after.

/** The words of a command line that have fully arrived, each with whether any of it was quoted; the last word still arriving is left out. */
function wholeWords(command: string): { readonly text: string; readonly quoted: boolean }[] {
  const words: { text: string; quoted: boolean }[] = [];
  let text = "";
  let quoted = false;
  let open: string | undefined;
  let inWord = false;
  for (const char of command) {
    if (open !== undefined) {
      if (char === open) {
        open = undefined;
      } else {
        text += char;
      }
    } else if (char === '"' || char === "'") {
      open = char;
      quoted = true;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) {
        words.push({ text, quoted });
        text = "";
        quoted = false;
        inWord = false;
      }
    } else {
      text += char;
      inWord = true;
    }
  }
  return words;
}

const HEAD = ["sylo", "task", "start"] as const;

/**
 * What a command line, as far as it has arrived, says of a browser task: `yes` for `sylo task start` with `--browser` or `--open` among its
 * flags, named outside any quotes; `no` when it is another command, or names `--in` (or `--in=`), which sends a task to one of the person's own
 * browsers; `pending` until the words that decide have arrived. A word still arriving never counts, and a `yes` or `no` is final for the line.
 */
export function browserStart(command: string): "yes" | "no" | "pending" {
  const words = wholeWords(command);
  for (const [at, word] of words.slice(0, HEAD.length).entries()) {
    if (word.quoted || word.text !== HEAD[at]) {
      return "no";
    }
  }
  if (words.length < HEAD.length) {
    return "pending";
  }
  const flags = words.slice(HEAD.length).filter((word) => !word.quoted);
  if (flags.some((word) => word.text === "--in" || word.text.startsWith("--in="))) {
    return "no";
  }
  return flags.some((word) => word.text === "--browser" || word.text === "--open") ? "yes" : "pending";
}

/** Whether a command line, as far as it has arrived, is a task started in the browser (`browserStart` says `yes`). */
export function startsBrowserTask(command: string): boolean {
  return browserStart(command) === "yes";
}

/**
 * A command line is being written: begins the box through `expect` when it starts a browser task and the person's tasks go to the cloud. A task
 * that names no browser goes to the one they chose, and their own Chrome needs no box. True once the line needs no more reading.
 */
export function startAhead(command: string, toCloud: boolean, expect: () => void): boolean {
  if (!toCloud) {
    return true;
  }
  const start = browserStart(command);
  if (start === "yes") {
    expect();
  }
  return start !== "pending";
}
