// Nothing key-shaped is ever stored in the Journal (DECISIONS item 11): whatever the model writes, a token, a secret or the fragment of one is cut out of the
// text before it is kept. The prompts ask for none, and this is the check that doesn't rely on being asked. Pure, so every path an item or summary takes
// (an item, a headline, a bullet) goes through the same one.
//
// What a key looks like lives in secret-shapes.ts, shared with the host's mask. What is only the Journal's is here: a secret that is SAID, not shaped
// ("the password is swordfish"), which no shape finds, so it is found by the words around it.
import { cutSecretShapes, nameLike } from "./secret-shapes.ts";

// The words a secret follows. A strong cue is itself the thing kept secret, so the word after it (with `is`, `:`, `=` between) is cut whatever it is. A weak cue
// ("key", "token") is a word of everyday talk, so only a fragment that looks like a key is cut after it. "code" is the weakest: only one holding a digit.
const STRONG = new Set(["password", "passwords", "passcode", "passphrase", "passwd", "pin", "secret", "secrets"]);
const WEAK = new Set(["key", "keys", "token", "tokens", "credential", "credentials"]);
// Words that follow a cue in a sentence that carries no secret ("the password is required", "the secret is out", "the PIN is wrong").
// Tradeoff: a real secret that spells one of these is kept, and a plain word that is not here after "password is" is cut; cutting a
// word from a sentence costs little, keeping a password costs a lot, so the list holds only words that mean something about the cue.
const NOT_A_SECRET: readonly string[] = (
  "the a an my your our their his her its this that these those it be been being is are was were am not no now set reset changed updated required requires " +
  "incorrect wrong correct right invalid valid expired weak strong too very same different empty blank missing stored saved shown hidden visible long short " +
  "ok okay fine fixed broken unchanged rejected accepted optional mandatory needed enough sent ready and or but for with in on at of from by as if so then " +
  "there here still also only just never always again out safe secure hashed encrypted plain public private unknown unset used lost forgotten stolen leaked " +
  "revoked rotated what which who how when why all any some every each one two none nothing something anything"
).split(" ");
// "set the password to X", "changed my password to X": `to` only counts after a verb that sets one.
const SETTING = /\b(?:sets?|setting|change[ds]?|changing|reset|resets|update[ds]?|rotated?|made|make)\b[^.!?\n]{0,30}$/iu;

// cue, then what joins it to the fragment (nothing but space or a quote = "bare"; `is`, `:`, `=`, `to`, `ends in` = "explicit"), then the fragment itself.
const SPOKEN =
  /\b(password|passwords|passcode|passphrase|passwd|pin|secret|secrets|credentials?|keys?|tokens?|code)\b(?<join>[\s:="'`]+(?:(?:is|are|was|were|of|to|ends?\s+(?:in|with))\b[\s:="'`]*)?)(?<frag>[^\s"'`,;()<>]{3,60}?)(?<tail>[.!?:]*)(?<close>["'`]?)(?<after>[.!?:]*)(?=$|[\s"'`,;()<>])/giu;

// "key gpt4o", "secret santa2026": a name or a year after a bare cue is a name. Only bare: "the token is srn7" is still cut.
const NAMED = /^[A-Za-z][a-z]{2,}(?:\d{1,2}[a-z]{0,2}|(?:19|20)\d\d)$/u;

function mixed(token: string): boolean {
  return /\d/u.test(token) && /[A-Za-z]/u.test(token);
}

// A weak cue ("key", "token"): a fragment that mixes digits and letters, or (after `is`, `:`) a long number. A bare name or year ("key gpt4o") is kept.
function weakSecret(frag: string, bare: boolean): boolean {
  if (mixed(frag)) {
    // "the API key ends in 4f2a" is cut: four mixed characters are most of a short key, and no sentence needs them.
    return !bare || !NAMED.test(frag);
  }
  return !bare && /^\d{8,}$/u.test(frag);
}

// A strong cue ("password", "pin"): anything said after `is` or `:`; bare, only digits or a mix.
function strongSecret(frag: string, bare: boolean): boolean {
  return !bare || /^\d{4,12}$/u.test(frag) || (mixed(frag) && !NAMED.test(frag));
}

function spoken(cue: string, join: string, frag: string, before: string): boolean {
  const word = cue.toLowerCase();
  const bare = !/[:=a-z]/iu.test(join);
  if (NOT_A_SECRET.includes(frag.toLowerCase()) || nameLike(frag)) {
    return false;
  }
  if (/\bto\b/iu.test(join)) {
    return STRONG.has(word) && SETTING.test(before);
  }
  if (/\bof\b/iu.test(join)) {
    return WEAK.has(word) && mixed(frag);
  }
  if (word === "code") {
    return bare ? /^\d{5,10}$/u.test(frag) : /\d/u.test(frag) && frag.length >= 4;
  }
  return STRONG.has(word) ? strongSecret(frag, bare) : weakSecret(frag, bare);
}

/**
 * `text` without anything key-shaped; the rest of the sentence stays. Empty when nothing else was there. `keepsCodes` (lab) leaves what the person said
 * ("locker code 4471") and cuts only token-shaped strings, which are keys in pasted output.
 */
export function scrubKeys(text: string, keepsCodes = false): string {
  const shaped = cutSecretShapes(text);
  const cut = keepsCodes
    ? shaped
    : shaped.replace(SPOKEN, (...args: unknown[]) => {
        const [whole, cue] = args as [string, string];
        const at = args[args.length - 3] as number;
        const groups = args[args.length - 1] as { join: string; frag: string; tail: string; after: string };
        return spoken(cue, groups.join, groups.frag, shaped.slice(0, at)) ? `${cue}${groups.tail}${groups.after}` : whole;
      });
  return cut
    .replace(/\s{2,}/gu, " ")
    .replace(/\s+([,.;:!?])/gu, "$1")
    .trim();
}
