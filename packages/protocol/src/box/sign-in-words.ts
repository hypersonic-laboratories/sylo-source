// The words a sign-in's fields are named by, read one way by the box (which marks a field) and the edge (which refuses the model's typing into one), so the mark and
// the gate cannot differ. Pure: no page, no address, no state.

/**
 * The words that make a phrase no secret when they come just before it: a search field's "palabra clave" is a keyword, and the month and year
 * of "DD/MM/YYYY" are a date (a flight's, a birth date's), not a card's expiry.
 */
const NOT_AFTER: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["clave", new Set(["palabra", "palabras"])],
  ...["mm yy", "mm yyyy", "mm aa", "mm aaaa"].map((phrase) => [phrase, new Set(["dd"])] as const),
]);

/**
 * A text as rule 68 reads it, as words: marks removed once decomposed, a lowercase letter and the uppercase one after it split apart (and an
 * uppercase run from the word it starts), a letter and a digit split apart, in lowercase, and every other character a break.
 */
export function wordsOf(text: string): string[] {
  const plain = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{L})(\p{N})/gu, "$1 $2")
    .replace(/(\p{N})(\p{L})/gu, "$1 $2")
    .toLowerCase();
  return plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

/** Whether a phrase stands in `words` as whole words in a row (and not after a word that makes it no secret), or a word holds one of the stems. */
export function holdsWords(words: readonly string[], phrases: readonly (readonly string[])[], stems: readonly string[]): boolean {
  const phrased = phrases.some((phrase) =>
    words.some((_, at) => phrase.every((word, index) => words[at + index] === word) && !afterNotSecret(words, at, phrase)),
  );
  return phrased || words.some((word) => stems.some((stem) => word.includes(stem)));
}

function afterNotSecret(words: readonly string[], at: number, phrase: readonly string[]): boolean {
  return NOT_AFTER.get(phrase.join(" "))?.has(words[at - 1] ?? "") === true;
}

// The words that make a text field a sign-in's identifier (rule 78), read as `wordsOf` reads them: whole words in a row, or a word holding a stem
// (`useremail`, `loginname`). The words of a search are none of them.
const IDENTIFIER_PHRASES: readonly (readonly string[])[] = ["e mail", "user name", "user id", "log in", "sign in name", "account name", "account user"].map(
  wordsOf,
);
// Korean writes "ID" and "email" as one word each, a particle often joined (`아이디를`): held as parts of a word, as `login` is.
const IDENTIFIER_STEMS: readonly string[] = ["email", "username", "userid", "login", "아이디", "이메일"].map((stem) => wordsOf(stem).join(""));
// A search's words, and another person's (a payment's recipient or payee): a field holding one is never an identifier.
const NOT_IDENTIFIER_WORDS: ReadonlySet<string> = new Set(["search", "find", "recipient", "payee", ...["받는"].map((word) => wordsOf(word).join(""))]);
// The same in Korean, held as parts of a word for the particles Korean joins (`검색어를`, `아이디검색`), with "idea" (`아이디어`), which starts as "ID" does.
const NOT_IDENTIFIER_STEMS: readonly string[] = ["검색", "수취인", "수신자", "아이디어"].map((word) => wordsOf(word).join(""));
const notIdentifier = (word: string): boolean => NOT_IDENTIFIER_WORDS.has(word) || NOT_IDENTIFIER_STEMS.some((stem) => word.includes(stem));
// A number's words: they rule out only an `account` phrase (an account number is a figure, never a sign-in name), so "Email or phone number",
// "Username or account number" and "Login ID (no spaces)" stay identifiers.
const NOT_ACCOUNT_WORDS: ReadonlySet<string> = new Set(["number", "num", "no", "iban", "routing"]);
const ACCOUNT_PHRASES: readonly (readonly string[])[] = ["account name", "account user"].map(wordsOf);
const IDENTIFIER_PHRASES_BUT_ACCOUNT = IDENTIFIER_PHRASES.filter((phrase) => phrase[0] !== "account");

/**
 * Whether `text` holds a sign-in identifier's words (rule 78) and none of a search's or a payee's: the box's rule for one of a field's three names (its accessible name,
 * `id` or `name`), as `isIdentifierField` reads each. Account phrases count unless the text also holds a number's words.
 */
export function holdsIdentifierWords(text: string): boolean {
  const words = wordsOf(text);
  if (words.some(notIdentifier)) {
    return false;
  }
  return (
    holdsWords(words, IDENTIFIER_PHRASES_BUT_ACCOUNT, IDENTIFIER_STEMS) ||
    (!words.some((word) => NOT_ACCOUNT_WORDS.has(word)) && holdsWords(words, ACCOUNT_PHRASES, []))
  );
}

// A phone number is an identifier on the edge's reading (the model's typing at a sign-in), though not on the box's mark: a box mark of `phone` fields would change which
// fields the Vault fills, a gate that refuses more only keeps the model's hands off.
const PHONE_WORDS: ReadonlySet<string> = new Set(["phone", "mobile"]);

/** Whether a field named `name` takes a sign-in's account: an identifier's words (`holdsIdentifierWords`) or a phone's, never with a search's or a payee's. */
export function namesIdentifier(name: string): boolean {
  if (holdsIdentifierWords(name)) {
    return true;
  }
  const words = wordsOf(name);
  return !words.some(notIdentifier) && words.some((word) => PHONE_WORDS.has(word));
}

// The address parser of the box and the edge, which is where `signInPath` runs (the protocol's own library has no DOM or Node types).
declare const URL: new (address: string) => { readonly pathname: string; readonly hash: string };

/** The path segments of a site's own sign-in page, whole and in any case. */
export const SIGN_IN_SEGMENTS: readonly string[] = Object.freeze([
  "login",
  "log-in",
  "logon",
  "signin",
  "sign-in",
  "sign_in",
  "session",
  "sessions",
  "auth",
  "authenticate",
  "identity",
  "sso",
]);

/** Whether an address has a sign-in's own path: a whole segment of the closed set, with or without a file extension (`login.php`, `Login.aspx`) and path parameters (`login.jsp;jsessionid=x`), in the path or in a hash route. */
export function signInPath(address: string): boolean {
  try {
    const parsed = new URL(address);
    const hash = parsed.hash.replace(/^#!?/u, "").split("?")[0] ?? "";
    return [...parsed.pathname.split("/"), ...hash.split("/")].some((segment) => {
      const name = (segment.split(";")[0] ?? "").toLowerCase();
      return SIGN_IN_SEGMENTS.includes(name) || SIGN_IN_SEGMENTS.includes(name.replace(/\.[a-z0-9]{1,5}$/u, ""));
    });
  } catch {
    return false;
  }
}

// The words of a page that is a sign-in's or a sign-up's (rule 78, the sign-in cue): whole words in a row, or a word holding a stem (a script written without
// spaces is one word). "Sign out", "log out", "invite", "email" and a bare "account" are no cue: a console says each of them everywhere.
const SIGN_IN_CUE_PHRASES: readonly (readonly string[])[] = [
  "sign in",
  "log in",
  "log on",
  "sign on",
  "sign up",
  "create account",
  "create an account",
  "register",
  "single sign on",
  "magic link",
  "welcome back",
  "continue with",
  "one time code",
  "verification code",
  "login",
  "logon",
  "signin",
  "signup",
  "password",
  "passkey",
  "sso",
  "se connecter",
  "iniciar sesion",
  "logga in",
  // Spanish, Portuguese, German, French, Russian, Turkish, Indonesian and Malay, Vietnamese, Arabic.
  "inicia sesion",
  "ingresar",
  "entrar",
  "acceder",
  "acceda",
  "anmeldung",
  "identifiez vous",
  "вход",
  "giris yap",
  "masuk",
  "dang nhap",
  "đăng nhập",
  "تسجيل الدخول",
].map(wordsOf);
const SIGN_IN_CUE_STEMS: readonly string[] = [
  "anmelden",
  "einloggen",
  "connexion",
  "accedi",
  "inloggen",
  "zaloguj",
  "войти",
  "ログイン",
  "サインイン",
  "登录",
  "登入",
  "로그인",
].map((stem) => wordsOf(stem).join(""));

/** Whether `text` (the words a page or a dialog shows) holds a sign-in's or a sign-up's words, as the box reads a lone email field's cue (rule 78). */
export function holdsSignInCue(text: string): boolean {
  return holdsWords(wordsOf(text), SIGN_IN_CUE_PHRASES, SIGN_IN_CUE_STEMS);
}
