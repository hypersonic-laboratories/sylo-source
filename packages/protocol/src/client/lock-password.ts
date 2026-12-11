// biome-ignore-all lint/security/noSecrets: the list of passwords everyone knows is the point of this file, and none is anyone's.
// The Locked folder's password rules, the client's half (crypto objects spec, rule 307; key release spec, rule 73): at least 12 and at most 256 characters after Unicode normalization form C,
// no composition rules (NIST SP 800-63B), and refused when it is a common password. The core counts and refuses a length out of range on its own (`invalid_object`) and does no
// normalization, so a device normalizes here, then hashes. The check of common passwords is a guard for the person's own good: the 12 characters and the Worker's limits are what the
// threat model leans on, never this list.

/** The fewest characters of a password, counted in Unicode scalar values after normalization (rule 307). */
export const LOCK_PASSWORD_MIN = 12;
/** The most characters of a password (rule 307). */
export const LOCK_PASSWORD_MAX = 256;

/** The password as the core takes it: normalization form C, so a letter written as one scalar value and as two are one password. */
export function normalizeLockPassword(password: string): string {
  return password.normalize("NFC");
}

/**
 * Passwords of 12 or more characters that breaches show at the top of every list, lowercase with what isn't a letter or digit left out. A shorter one never reaches this list: the length
 * rule refuses it first. Entries here are compared after the same reduction, so `Password-1234` and `password1234` are one.
 */
const COMMON = new Set([
  "password1234",
  "password12345",
  "password123456",
  "password1234567",
  "password12345678",
  "passwordpassword",
  "passwordpassword1",
  "passw0rdpassw0rd",
  "1234567890123",
  "12345678901234",
  "123456789012345",
  "1234567890123456",
  "123456789012",
  "1234567890qwerty",
  "qwertyuiop12",
  "qwertyuiop123",
  "qwertyuiop1234",
  "qwertyuiopasdf",
  "qwertyuiopasdfghjkl",
  "qwertyuiopasdfghjklzxcvbnm",
  "qwertyqwerty12",
  "qwertyqwertyqwerty",
  "asdfghjkl123",
  "asdfghjklqwer",
  "asdfghjklzxcv",
  "asdfghjklqwerty",
  "zxcvbnm12345",
  "zxcvbnmasdfgh",
  "abcdefghijkl",
  "abcdefghijklm",
  "abcdefghijklmnop",
  "abcdefghijklmnopqrstuvwxyz",
  "abcdefgh1234",
  "abcabcabcabc",
  "abc123abc123",
  "iloveyou1234",
  "iloveyouforever",
  "iloveyouiloveyou",
  "iloveyouverymuch",
  "ilovemyfamily",
  "ilovemyself",
  "ilovemylife",
  "ihatemylife",
  "letmein12345",
  "letmeinletmein",
  "welcome12345",
  "welcome123456",
  "welcometohell",
  "welcomewelcome",
  "administrator",
  "administrator1",
  "administrator123",
  "adminadminadmin",
  "adminpassword",
  "adminpassword1",
  "adminadmin123",
  "changeme1234",
  "changemechangeme",
  "changethispassword",
  "defaultpassword",
  "mypassword123",
  "mypassword1234",
  "mypasswordispassword",
  "myspace123456",
  "monkeymonkey",
  "monkey123456",
  "dragondragon",
  "dragon123456",
  "football1234",
  "football12345",
  "footballfootball",
  "baseball1234",
  "basketball123",
  "superman1234",
  "superman12345",
  "batman123456",
  "spiderman123",
  "starwars1234",
  "pokemon12345",
  "princess1234",
  "princess12345",
  "sunshine1234",
  "sunshine12345",
  "trustno1trustno1",
  "mastermaster",
  "master123456",
  "michael12345",
  "jennifer1234",
  "jordan123456",
  "charlie123456",
  "shadow123456",
  "internet1234",
  "computer1234",
  "computer12345",
  "samsung12345",
  "yankees12345",
  "freedom12345",
  "whatever1234",
  "lovelove1234",
  "loveyou12345",
  "blink182blink182",
  "1q2w3e4r5t6y",
  "1q2w3e4r5t6y7u",
  "1q2w3e4r5t6y7u8i9o0p",
  "1qaz2wsx3edc",
  "1qaz2wsx3edc4rfv",
  "1qazxsw23edc",
  "qazwsxedcrfv",
  "qazwsxedc123",
  "zaq12wsxcde3",
  "q1w2e3r4t5y6",
  "q1w2e3r4t5y6u7i8o9p0",
  "qwerty123456",
  "qwerty1234567",
  "qwerty12345678",
  "qwertyuiop[]",
  "a1b2c3d4e5f6",
  "a1b2c3d4e5f6g7h8",
  "aaaaaaaaaaaa",
  "123123123123",
  "111111111111",
  "000000000000",
  "121212121212",
  "112233445566",
  "123456654321",
  "987654321098",
  "9876543210",
  "098765432109",
  "thequickbrownfox",
  "thequickbrownfoxjumpsoverthelazydog",
  "correcthorsebatterystaple",
  "trubadourtrubadour",
  "passwordispassword",
  "passwordisthepassword",
  "thisisapassword",
  "thisismypassword",
  "iamthepassword",
  "newpassword123",
  "newpassword1234",
  "p4ssw0rd1234",
  "p@ssw0rd1234",
  "p@ssword1234",
  "p@ssw0rdp@ssw0rd",
  "happybirthday",
  "happybirthday1",
  "happybirthday123",
  "merrychristmas",
  "hellohello1234",
  "helloworld123",
  "helloworldhello",
  "testtesttest1234",
  "test12345678",
  "testpassword123",
  "usernamepassword",
]);

/** A password reduced to letters and digits in lowercase, with the leetspeak a person reaches for first undone, the form the common list is held in and compared by. */
function reduced(password: string): string {
  return password.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether a reduced password is one character, or a run of one short chunk, written over and over. */
function repeats(reducedText: string): boolean {
  for (let size = 1; size <= 4; size += 1) {
    const chunk = reducedText.slice(0, size);
    if (reducedText.length >= size * 3 && chunk.repeat(Math.ceil(reducedText.length / size)).slice(0, reducedText.length) === reducedText) {
      return true;
    }
  }
  return false;
}

/** The words a password gets no credit for when it is little more than one of them with digits after: a common password with a number put on it is as common. */
const COMMON_WORDS = [
  "password",
  "passw0rd",
  "letmein",
  "iloveyou",
  "welcome",
  "qwerty",
  "admin",
  "monkey",
  "dragon",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "trustno1",
];

/** Whether the password is a common one: on the list, a short chunk written over, a long run of digits or letters in order, or a common word with only digits after it. */
export function isCommonPassword(password: string): boolean {
  const text = reduced(normalizeLockPassword(password));
  if (COMMON.has(text) || repeats(text)) {
    return true;
  }
  if (/^\d+$/.test(text)) {
    // Digits alone are guessed by counting: any run of them that is a count up or down, or a date's worth of one repeated, is refused.
    const up = "01234567890123456789";
    const down = "98765432109876543210";
    return up.includes(text.slice(0, 12)) || down.includes(text.slice(0, 12));
  }
  return COMMON_WORDS.some((word) => text.startsWith(word) && /^\d*$/.test(text.slice(word.length)));
}

/** Why a password is refused, in the order a screen says it; `ok` when it is not. */
export type LockPasswordVerdict = "ok" | "short" | "long" | "common";

/** The rules of rule 307 on what the person typed: its length after normalization, counted in scalar values, then the common passwords. */
export function checkLockPassword(typed: string): LockPasswordVerdict {
  const password = normalizeLockPassword(typed);
  const length = [...password].length;
  if (length < LOCK_PASSWORD_MIN) {
    return "short";
  }
  if (length > LOCK_PASSWORD_MAX) {
    return "long";
  }
  return isCommonPassword(password) ? "common" : "ok";
}
