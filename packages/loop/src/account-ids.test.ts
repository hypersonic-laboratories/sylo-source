import { spawn } from "node:child_process";
import { cpus } from "node:os";
import { describe, expect, it } from "vitest";
import { asksToSignIn, personalId, personNameId, withoutAccount, YOUR_ACCOUNT } from "./account-ids.ts";

// How long a text takes is not tested, as a clock gives a different answer on a busy machine. What is tested is how many steps V8's regexp interpreter takes
// (a count that is the same on any machine): a shape of text at 4 times the length may take at most `MostTimes` as many steps as at the shorter length. A
// linear shape is 4 times, a quadratic one 16.
interface Shape {
  /** The text before the run, the run (`unit` repeated to the length asked for), and the text after it. */
  readonly head: string;
  readonly unit: string;
  readonly tail?: string;
  readonly ids?: readonly string[];
}
/** A step count needs a child process and V8's regexp trace, which only Node has: the loop's tests run in workerd too, and skip these. */
const stepsIt = it.skipIf(typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers");
const Short = 60;
const Long = 4 * Short;
const MostTimes = 6;
const Batches = 8;
const Marker = "Start bytecode interpreter. Pattern /STEPS_";
/**
 * What a child runs under V8's regexp interpreter, which prints each bytecode it executes: `withoutAccount` on each shape at each length, and between the runs
 * a regexp that is not a plain word (a plain word V8 searches for as a string and prints nothing), which marks where each run begins.
 */
const StepsChild = `
const { shapes, sizes, module } = JSON.parse(process.argv[1]);
const { withoutAccount } = await import(module);
let mark = 0;
for (const shape of shapes) {
  for (const size of sizes) {
    new RegExp("STEPS_" + mark++ + "|x+", "u").test("");
    withoutAccount(shape.head + shape.unit.repeat(Math.ceil(size / shape.unit.length)) + shape.tail, shape.ids, { addresses: true });
  }
}
new RegExp("STEPS_END|x+", "u").test("");
`;

/** Runs the shapes in child processes (so the interpreter's trace is read from outside), several at once; the shapes that grow too fast are said, with their steps. */
async function growsTooFast(shapes: readonly Shape[]): Promise<string[]> {
  const size = Math.ceil(shapes.length / Math.min(Batches, Math.max(1, cpus().length)));
  const batches = Array.from({ length: Math.ceil(shapes.length / size) }, (_, at) => shapes.slice(at * size, (at + 1) * size));
  const said = await Promise.all(batches.map((batch) => stepsOf(batch)));
  return said.flat();
}

function stepsOf(batch: readonly Shape[]): Promise<string[]> {
  const jobs = batch.map((shape) => ({ head: shape.head, unit: shape.unit, tail: shape.tail ?? "", ids: shape.ids ?? [] }));
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--regexp-interpret-all",
        "--trace-regexp-bytecodes",
        "--input-type=module",
        "-e",
        StepsChild,
        JSON.stringify({ shapes: jobs, sizes: [Short, Long], module: new URL("./account-ids.ts", import.meta.url).href }),
      ],
      { stdio: ["ignore", "pipe", "inherit"], timeout: 100_000 },
    );
    const steps = new Map<number, number>();
    let mark = -1;
    let carry: Buffer = Buffer.alloc(0);
    // a step is a line of the trace; the line that starts the run of a marker says which run the lines after it are of. Read as bytes: the trace is large.
    const count = (data: Buffer, from: number, to: number) => {
      let lines = 0;
      for (let at = data.indexOf(10, from); at !== -1 && at < to; at = data.indexOf(10, at + 1)) {
        lines++;
      }
      if (mark >= 0) {
        steps.set(mark, (steps.get(mark) ?? 0) + lines);
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const data = Buffer.concat([carry, chunk]);
      const limit = Math.max(0, data.length - Marker.length - 16);
      let at = 0;
      for (let found = data.indexOf(Marker, at); found !== -1 && found < limit; found = data.indexOf(Marker, at)) {
        count(data, at, found);
        const word = data.toString("latin1", found + Marker.length, found + Marker.length + 12).match(/^\d+/u)?.[0];
        mark = word === undefined ? -1 : Number(word);
        at = found + Marker.length;
      }
      count(data, at, limit);
      carry = data.subarray(Math.max(at, limit));
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 || steps.size === 0) {
        reject(new Error(`the steps of ${batch.length} shapes were not counted (exit ${code})`));
        return;
      }
      const slow = batch.flatMap((shape, at) => {
        const [short = 0, long = 0] = [steps.get(2 * at) ?? 0, steps.get(2 * at + 1) ?? 0];
        return long > MostTimes * short ? [`${JSON.stringify(shape)}: ${short} steps to ${long}`] : [];
      });
      resolve(slow);
    });
  });
}

const IDS = ["ana.lima@example.com", "Ana Lima", "+1 (415) 555-0100"];

describe("withoutAccount", () => {
  it("says an email, in any case and inside an address, as your account", () => {
    expect(withoutAccount("Signed in as ana.lima@example.com", IDS)).toBe(`Signed in as ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Signed in as ANA.Lima@Example.COM.", IDS)).toBe(`Signed in as ${YOUR_ACCOUNT}.`);
    expect(withoutAccount("https://site.test/u?email=ana.lima%40example.com&x=1", IDS)).toBe(`https://site.test/u?email=${YOUR_ACCOUNT}&x=1`);
    expect(withoutAccount("https://site.test/people/ana.lima@example.com/edit", IDS)).toBe(`https://site.test/people/${YOUR_ACCOUNT}/edit`);
  });

  it("says an email's local part of 4 or more characters as a whole word only", () => {
    expect(withoutAccount("Welcome back, ana.lima!", IDS)).toBe(`Welcome back, ${YOUR_ACCOUNT}!`);
    expect(withoutAccount("ana.limaverse and xana.lima are other words", IDS.slice(0, 1))).toBe("ana.limaverse and xana.lima are other words");
    // under 4 characters it is no word to look for
    expect(withoutAccount("Hi abc and abc@example.com", ["abc@example.com"])).toBe(`Hi abc and ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Hi ab9c and 12345", ["ab9c@example.com"])).toBe(`Hi ${YOUR_ACCOUNT} and 12345`);
  });

  it("says a phone number in either format", () => {
    expect(withoutAccount("Code sent to +14155550100", IDS)).toBe(`Code sent to ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Code sent to (415) 555-0100.", IDS)).toBe(`Code sent to ${YOUR_ACCOUNT}.`);
    expect(withoutAccount("Code sent to 415.555.0100", ["415 555 0100"])).toBe(`Code sent to ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Code sent to +1 415 555 0100", ["(415) 555-0100"])).toBe(`Code sent to ${YOUR_ACCOUNT}`);
    // a longer number is not the person's
    expect(withoutAccount("Order 94155550100123", IDS)).toBe("Order 94155550100123");
  });

  it("says a name as a whole phrase, whatever the case and spacing", () => {
    expect(withoutAccount("User dropdown menu for Ana Lima", IDS)).toBe(`User dropdown menu for ${YOUR_ACCOUNT}`);
    expect(withoutAccount("dear ANA   LIMA", IDS)).toBe(`dear ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Banana Limassol", IDS)).toBe("Banana Limassol");
  });

  it("leaves text with no identifier, and a call with no ids, as it was", () => {
    expect(withoutAccount("Dashboard · Courses", IDS)).toBe("Dashboard · Courses");
    expect(withoutAccount("Signed in as ana.lima@example.com", [])).toBe("Signed in as ana.lima@example.com");
    expect(withoutAccount("Signed in", ["", "  ", "12"])).toBe("Signed in");
  });

  it("takes the email whole before its local part, and several ids at once", () => {
    expect(withoutAccount("ana.lima@example.com / ana.lima / Ana Lima", IDS)).toBe(`${YOUR_ACCOUNT} / ${YOUR_ACCOUNT} / ${YOUR_ACCOUNT}`);
    expect(withoutAccount("a.b+c@sub.example.org", ["a.b+c@sub.example.org"])).toBe(YOUR_ACCOUNT);
  });
});

describe("withoutAccount with addresses", () => {
  const On = { addresses: true } as const;

  it("says any email address as your account, whoever's it is, and the ids still go as before", () => {
    expect(withoutAccount("Signed in as jane.doe@example.com", [], On)).toBe(`Signed in as ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Signed in as jane.doe@mail.example.co.uk.", [], On)).toBe(`Signed in as ${YOUR_ACCOUNT}.`);
    expect(withoutAccount("https://site.test/u?email=jane.doe%40example.com&x=1", [], On)).toBe(`https://site.test/u?email=${YOUR_ACCOUNT}&x=1`);
    expect(withoutAccount("Ana Lima (jane.doe@example.com)", IDS, On)).toBe(`${YOUR_ACCOUNT} (${YOUR_ACCOUNT})`);
  });

  it("keeps an address the person wrote, in any case, and no other", () => {
    const keep = ["Sign me in as Jane.Doe@example.com please"];
    expect(withoutAccount("Signed in as jane.doe@example.com", [], { ...On, keep })).toBe("Signed in as jane.doe@example.com");
    expect(withoutAccount("jane.doe@example.com and other@example.com", [], { ...On, keep })).toBe(`jane.doe@example.com and ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Signed in as other@example.com", [], { ...On, keep: [] })).toBe(`Signed in as ${YOUR_ACCOUNT}`);
  });

  it("leaves a masked address, which is no address, and text with none", () => {
    expect(withoutAccount("Code sent to j***@gmail.com", [], On)).toBe("Code sent to j***@gmail.com");
    expect(withoutAccount("Code sent to j•••@gmail.com and j···@gmail.com", [], On)).toBe("Code sent to j•••@gmail.com and j···@gmail.com");
    expect(withoutAccount("Dashboard @ home, mail us at support", [], On)).toBe("Dashboard @ home, mail us at support");
  });

  it("says an address inside Markdown emphasis, after an ellipsis or a bullet, and the tail of a masked one, as your account", () => {
    expect(withoutAccount("Signed in as **jane.doe@example.com** now", [], On)).toBe(`Signed in as **${YOUR_ACCOUNT}** now`);
    expect(withoutAccount("Signed in as *jane.doe@example.com*", [], On)).toBe(`Signed in as *${YOUR_ACCOUNT}*`);
    expect(withoutAccount("Signed in as _jane.doe@example.com_ and `jane.doe@example.com`", [], On)).toBe(
      `Signed in as ${YOUR_ACCOUNT}_ and \`${YOUR_ACCOUNT}\``,
    );
    expect(withoutAccount("…jane.doe@example.com, ·jane.doe@example.com, •jane.doe@example.com", [], On)).toBe(
      `…${YOUR_ACCOUNT}, ·${YOUR_ACCOUNT}, •${YOUR_ACCOUNT}`,
    );
    expect(withoutAccount("Code sent to ****an@gmail.com", [], On)).toBe(`Code sent to ****${YOUR_ACCOUNT}`);
    expect(withoutAccount("**Me@Mine.example.org**", [], { ...On, keep: ["me@mine.example.org"] })).toBe("**Me@Mine.example.org**");
  });

  it("says an address whole before the ids are looked for, and an address with a non-ASCII letter or an apostrophe in it", () => {
    expect(withoutAccount("Signed in as jane.doe@example.com", ["Doe", "jane.doe@other.test"], On)).toBe(`Signed in as ${YOUR_ACCOUNT}`);
    expect(withoutAccount("jöhn@example.com and o'brien@example.com", [], On)).toBe(`${YOUR_ACCOUNT} and ${YOUR_ACCOUNT}`);
  });

  stepsIt("looks through a long text in linear time", { timeout: 60_000 }, async () => {
    expect(
      await growsTooFast([
        { head: "", unit: "a'" },
        { head: "", unit: "a" },
        { head: "a@", unit: "b." },
        { head: "", unit: "a.", tail: "@b" },
      ]),
    ).toEqual([]);
  });

  it("says nothing of an address without the option", () => {
    expect(withoutAccount("Signed in as jane.doe@example.com", [])).toBe("Signed in as jane.doe@example.com");
    expect(withoutAccount("Signed in as jane.doe@example.com", IDS, {})).toBe("Signed in as jane.doe@example.com");
    expect(withoutAccount("Signed in as jane.doe@example.com", [], { keep: [] })).toBe("Signed in as jane.doe@example.com");
  });
});

describe("withoutAccount: the words of a name", () => {
  const Jane = ["Jane Doe"];

  it("says each word of 3 or more letters of a name alone, and the whole name as one", () => {
    expect(withoutAccount("The page greets Jane today", Jane)).toBe(`The page greets ${YOUR_ACCOUNT} today`);
    expect(withoutAccount("Profile of DOE", Jane)).toBe(`Profile of ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Profile of Jane Doe", Jane)).toBe(`Profile of ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Janet Doeville", Jane)).toBe("Janet Doeville");
  });

  it("looks for no word of fewer than 3 letters alone", () => {
    expect(withoutAccount("Jo is here, Doe too", ["Jo Doe"])).toBe(`Jo is here, ${YOUR_ACCOUNT} too`);
    expect(withoutAccount("Jo is here", ["Jo Doe"])).toBe("Jo is here");
  });

  it("looks for the words of an email or a number alone no more than before", () => {
    expect(withoutAccount("Doe and 415 and example", ["jane.doe@example.com", "415 555 0100"])).toBe("Doe and 415 and example");
  });

  it("drops a greeted name and says the other words of a name where it stands", () => {
    expect(withoutAccount("Hi Jane, signed in", Jane)).toBe("Hi, signed in");
    expect(withoutAccount("Hello Jane Doe", Jane)).toBe("Hello");
    expect(withoutAccount("The profile of Doe is open", Jane)).toBe(`The profile of ${YOUR_ACCOUNT} is open`);
  });
});

describe("withoutAccount: an account named in a sentence", () => {
  const Jane = ["Jane Doe"];
  const On = { addresses: true } as const;

  it("drops the name of a sign-in sentence, and nothing else of it", () => {
    expect(withoutAccount("Signed in to miro.com as Jane, then signed out.", Jane)).toBe("Signed in to miro.com, then signed out.");
    expect(withoutAccount("Signed in to miro.com as Pat, then signed out.", Jane)).toBe("Signed in to miro.com, then signed out.");
    expect(withoutAccount("Logged in as @jk_42.", Jane)).toBe("Logged in.");
    expect(withoutAccount("Signed in as “Pat Q”.", Jane)).toBe("Signed in.");
    expect(withoutAccount('She logged into miro.com as "Pat Q" and went on', Jane)).toBe("She logged into miro.com and went on");
    expect(withoutAccount("Signed in to the miro.com dashboard as jk_42 on the first try", [], On)).toBe(
      "Signed in to the miro.com dashboard on the first try",
    );
    expect(withoutAccount("signed in as Pat Q Public Esq", Jane)).toBe("signed in Esq");
    expect(withoutAccount("Signed in as Pat\nNext line", Jane)).toBe("Signed in\nNext line");
  });

  it("drops an account noun's name after a verb or a colon, and leaves the noun", () => {
    expect(withoutAccount("Your username is jk_42.", Jane)).toBe("Your username.");
    expect(withoutAccount("It showed your display name: Pat.", Jane)).toBe("It showed your display name.");
    expect(withoutAccount("The handle reads @jk_42 on the card", Jane)).toBe("The handle on the card");
    expect(withoutAccount("Account name: Pat Q", Jane)).toBe("Account name");
    expect(withoutAccount("Open the username field and the profile name box", Jane)).toBe("Open the username field and the profile name box");
  });

  it("drops the name a page greeted, and leaves the greeting", () => {
    expect(withoutAccount("Welcome back, Pat", Jane)).toBe("Welcome back");
    expect(withoutAccount("The page said: Hello Pat Q!", Jane)).toBe("The page said: Hello!");
    expect(withoutAccount("Welcome back", Jane)).toBe("Welcome back");
  });

  it("leaves ordinary English as it was", () => {
    for (const text of [
      "Signed in as soon as the page loaded",
      "Sign in as a guest",
      "Sign in as guest",
      "It signed in as expected and as usual",
      "It signed in as well",
      "Signed in as you asked",
      "Signed in as the person asked",
      "Signed in to miro.com",
      "Welcome to Miro",
      "Hi there",
      "Hello everyone",
      "hello world",
      "Welcome back to the dashboard",
      "Hello and welcome",
    ]) {
      expect(withoutAccount(text, Jane)).toBe(text);
    }
  });

  it("leaves the stand-ins of an address, and an address the person wrote, where they are", () => {
    expect(withoutAccount("Signed in as ana.lima@example.com", IDS)).toBe(`Signed in as ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Signed in as other@example.com", Jane, On)).toBe(`Signed in as ${YOUR_ACCOUNT}`);
    expect(withoutAccount("Signed in as me@mine.example.org", Jane, { ...On, keep: ["me@mine.example.org"] })).toBe("Signed in as me@mine.example.org");
    expect(withoutAccount("Signed in as other@example.com", Jane)).toBe("Signed in as other@example.com");
    expect(withoutAccount("Your username is your account", Jane, On)).toBe("Your username is your account");
  });

  it("changes nothing without ids or the option to say addresses, and for a text that names no account", () => {
    expect(withoutAccount("Signed in as Pat", [])).toBe("Signed in as Pat");
    expect(withoutAccount("Signed in as Pat", [], {})).toBe("Signed in as Pat");
    expect(withoutAccount("Signed in as Pat", [], { addresses: false })).toBe("Signed in as Pat");
    expect(withoutAccount("Dashboard · Courses", Jane, On)).toBe("Dashboard · Courses");
    expect(withoutAccount("Signed in as Pat", [], On)).toBe("Signed in");
  });

  stepsIt("looks through a long text in linear time", { timeout: 60_000 }, async () => {
    const shapes: Shape[] = [
      { head: "", unit: "signed in " },
      { head: "", unit: "signed in to a " },
      { head: "", unit: "hi " },
      { head: "", unit: "your handle is " },
      { head: "", unit: "a b " },
      { head: "signed in as ", unit: "Pat " },
      { head: "signed in as ", unit: "a." },
      { head: "signed in as ", unit: "“" },
      { head: "signed in ", unit: "x" },
      { head: "signed in as", unit: " ", tail: "x" },
      { head: "", unit: "Jane " },
    ];
    expect(await growsTooFast(shapes.map((shape) => ({ ...shape, ids: Jane })))).toEqual([]);
  });
});

describe("withoutAccount: which id found a match", () => {
  const phone = ["Jane Doe", "+1 415 555 0100"];
  const email = ["Jane Doe", "jane.doe@example.com"];
  const longName = [`J${"a".repeat(40)} Doe`, "415 555 0100"];

  it("reads the name's mask as a name and a number's or an email's as neither, whichever pattern is the longest", () => {
    for (const ids of [phone, email]) {
      expect(withoutAccount("Signed in to miro.com as Jane, then signed out.", ids)).toBe("Signed in to miro.com, then signed out.");
    }
    expect(withoutAccount("Signed in as 415 555 0100 now", phone)).toBe(`Signed in as ${YOUR_ACCOUNT} now`);
    expect(withoutAccount("Signed in as 415 555 0100 now", longName)).toBe(`Signed in as ${YOUR_ACCOUNT} now`);
    expect(withoutAccount("Signed in as jane.doe@example.com now", email)).toBe(`Signed in as ${YOUR_ACCOUNT} now`);
  });
});

describe("withoutAccount: only a name's shape is a name", () => {
  const Jane = ["Jane Doe"];
  const On = { addresses: true } as const;

  it("leaves a sentence about the wrong account, a failed sign-in or a form's complaint as it was", () => {
    for (const text of [
      "Your username is incorrect.",
      "The username is taken.",
      "Your username is required",
      "Display name: required",
      "The site says your username is not recognized.",
      "Signed in as the wrong account, so I signed out.",
      "I could not log in as the password was wrong",
      "log in as the password was wrong",
      "Logging in as the user failed",
      "signed in as per the instructions",
      "I signed in as a different user than you.",
      "Logged in as someone else, not you.",
      "Signed in on miro.com as the owner of the board",
      "Sign in as Work account",
      "Sign in as Personal Account",
      "Signed in as Work login",
      "Signed in as 415 555 0100",
      "Welcome back, friend",
    ]) {
      expect(withoutAccount(text, Jane, On)).toBe(text);
    }
  });

  it("drops a handle-like word, Capitalized words and a title with them, and a lower case word ends the name", () => {
    expect(withoutAccount("Signed in as pat.q now", Jane, On)).toBe("Signed in now");
    expect(withoutAccount("Your username is jk_42 on miro.com", Jane, On)).toBe("Your username on miro.com");
    expect(withoutAccount("Signed in to miro.com as Dr. Pat Q, then out", Jane, On)).toBe("Signed in to miro.com, then out");
    expect(withoutAccount("Signed in as Mx Pat and left", Jane, On)).toBe("Signed in and left");
    expect(withoutAccount("Signed in as Pat Q went home", Jane, On)).toBe("Signed in went home");
    expect(withoutAccount("Signed in as Pat Q Public Esq", Jane, On)).toBe("Signed in Esq");
  });

  it("reads any white space between the words of a sentence, but not a line end", () => {
    expect(withoutAccount("Signed in to miro.com as jk_42", Jane, On)).toBe("Signed in to miro.com");
    // biome-ignore lint/security/noSecrets: a sentence, not a secret.
    expect(withoutAccount("Signed\u2009in\u3000as Pat", Jane, On)).toBe("Signed\u2009in");
    expect(withoutAccount("Signed in as\nPat", Jane, On)).toBe("Signed in as\nPat");
  });
});

describe("withoutAccount: a word of a name is a word of the name", () => {
  it("masks a part with its first letter as kept, and not an ordinary word that is the same letters", () => {
    expect(withoutAccount("Will said hi. This will sign you out.", ["Will Price"])).toBe(`${YOUR_ACCOUNT} said hi. This will sign you out.`);
    expect(withoutAccount("Should I grant miro.com access? GRANT is shown", ["Grant Lee"])).toBe(`Should I grant miro.com access? ${YOUR_ACCOUNT} is shown`);
    expect(withoutAccount("The whole name still goes: grant lee", ["Grant Lee"])).toBe(`The whole name still goes: ${YOUR_ACCOUNT}`);
  });

  it("leaves a word with an apostrophe and a letter after a part whole, but for a possessive", () => {
    expect(withoutAccount("Don't share this code", ["Don Q"])).toBe("Don't share this code");
    expect(withoutAccount("Don’t share this code", ["Don Q"])).toBe("Don’t share this code");
    expect(withoutAccount("Jane's boards, Don Q's too", ["Jane Doe", "Don Q"])).toBe(`${YOUR_ACCOUNT}'s boards, ${YOUR_ACCOUNT}'s too`);
  });
});

describe("withoutAccount: the slot that names the account takes a name in any case", () => {
  const Jane = ["Jane Doe"];
  const On = { addresses: true } as const;

  it("drops a part of a kept name in any case, emphasis or a title, where the sentence names the account", () => {
    for (const written of ["jane", "JANE", "Jane", "**Jane**", "*jane*", "__jane__", "Dr. Jane", "dr. jane", "Mx jane"]) {
      expect(withoutAccount(`Signed in to miro.com as ${written}, then signed out.`, Jane)).toBe("Signed in to miro.com, then signed out.");
    }
    expect(withoutAccount("Welcome back, jane", Jane)).toBe("Welcome back");
    expect(withoutAccount("Your username is doe.", Jane)).toBe("Your username.");
    expect(withoutAccount("Signed in as jane doe now", Jane)).toBe("Signed in now");
    expect(withoutAccount("Signed in as jane and Pat Q too", Jane)).toBe("Signed in and Pat Q too");
  });

  it("keeps a word that is a part of a kept name in lower case, where the sentence names no account", () => {
    expect(withoutAccount("This will sign you out", ["Will Q"])).toBe("This will sign you out");
    expect(withoutAccount("Should I grant miro.com access?", ["Grant Lee"])).toBe("Should I grant miro.com access?");
    expect(withoutAccount("Will you allow it?", ["Will Q"])).toBe(`${YOUR_ACCOUNT} you allow it?`);
    expect(withoutAccount("It said jane twice", Jane)).toBe("It said jane twice");
  });

  it("masks a part in upper case for a name kept in lower case, and a lower case one only where the account is named", () => {
    expect(withoutAccount("The page greets Jane today", ["jane doe"])).toBe(`The page greets ${YOUR_ACCOUNT} today`);
    expect(withoutAccount("jane greets, Jane greets", ["jane doe"])).toBe(`${YOUR_ACCOUNT} greets, ${YOUR_ACCOUNT} greets`);
    expect(withoutAccount("Signed in as Jane", ["jane doe"])).toBe("Signed in");
  });

  it("drops Markdown emphasis and a name in it, and a possessive name as 'the'", () => {
    expect(withoutAccount("Signed in as **Pat Q**", [], On)).toBe("Signed in");
    expect(withoutAccount("Signed in as _Pat_ now", [], On)).toBe("Signed in now");
    expect(withoutAccount("Signed in as Pat Q's account", [], On)).toBe("Signed in as the account");
    expect(withoutAccount("Signed in as Pat Q’s account", [], On)).toBe("Signed in as the account");
    expect(withoutAccount("Signed in as Jane's account", Jane)).toBe("Signed in as the account");
    expect(withoutAccount("Signed in as jane's account", Jane)).toBe("Signed in as the account");
  });

  it("leaves a status word, a kind of account and a run that ends in one whole, with no fragment of a shorter run", () => {
    for (const text of [
      "Your username is Incorrect.",
      "Your username is Required",
      "The username is Taken.",
      "Display name: Missing",
      "Signed in as Wrong account",
      "Sign in as Work account",
      "Sign in as Work Account",
      "Signed in as Pat Work Account",
      "Signed in as Personal login",
      "Signed in as Pat Q user",
    ]) {
      expect(withoutAccount(text, [], On)).toBe(text);
    }
  });

  stepsIt("looks through a long text in linear time", { timeout: 60_000 }, async () => {
    const shapes: Shape[] = [
      { head: "signed in as ", unit: "Pat " },
      { head: "signed in as ", unit: "**" },
      { head: "signed in as ", unit: "Ab ", tail: "account" },
      { head: "signed in as ", unit: "Ab's " },
      { head: "", unit: "signed in as Ab Cd Ef account " },
      { head: "signed in as ", unit: "Dr. " },
      { head: "your username is ", unit: "A." },
      { head: "signed in as ", unit: "jane " },
    ];
    expect(await growsTooFast(shapes.map((shape) => ({ ...shape, ids: Jane })))).toEqual([]);
  });
});

describe("withoutAccount: hardening", () => {
  const Jane = ["Jane Doe"];
  const On = { addresses: true } as const;

  it("drops a handle in code formatting, and leaves an acronym that follows 'as' whole", () => {
    expect(withoutAccount("Signed in to miro.com as `jk_42`.", Jane, On)).toBe("Signed in to miro.com.");
    expect(withoutAccount("Your username is `jk_42`", Jane, On)).toBe("Your username");
    for (const text of ["Signed in as MFA verified", "Signed in as SSO user", "Signed in as OTP now"]) {
      expect(withoutAccount(text, Jane, On)).toBe(text);
    }
    expect(withoutAccount("Signed in as JANE now", Jane)).toBe("Signed in now");
    expect(withoutAccount("Signed in as Jordan's account, not yours.", [], On)).toBe("Signed in as the account, not yours.");
  });

  it("reads no mark of its own in a text: a forged or an unclosed one is dropped on the way in", () => {
    expect(withoutAccount("Signed in as \uE001Pat", [], On)).toBe("Signed in");
    expect(withoutAccount("a\uE000b \uE001c\uE002 d", Jane, On)).toBe("ab c d");
    // biome-ignore lint/security/noSecrets: marks and a word, not a secret.
    expect(withoutAccount("\uE001jane\uE002 and jane", Jane, On)).toBe("jane and jane");
  });

  it("finds an address after stops", () => {
    expect(withoutAccount("Signed in as me@mine.example.org.", [], { ...On, keep: ["me@mine.example.org"] })).toBe("Signed in as me@mine.example.org.");
  });

  stepsIt("a long run of stops in the middle of a word costs no more than a line", { timeout: 60_000 }, async () => {
    expect(
      await growsTooFast([
        { head: "Signed in to miro.com as A", unit: ".", tail: "b.", ids: Jane },
        { head: "Your username is A", unit: ".", tail: "b.", ids: Jane },
      ]),
    ).toEqual([]);
  });
});

// The class: no head and no run of one kind of character is worse than linear. Each line is a run of one unit (every ASCII punctuation mark, each mark of
// this module, a space, letters, a word, emphasis marks), alone and after each head of the grammar.
describe("withoutAccount: no line grows faster than its length", () => {
  const punctuation = Array.from({ length: 95 }, (_, at) => String.fromCharCode(32 + at)).filter((mark) => !/[A-Za-z0-9]/u.test(mark));
  const units = [...new Set([...punctuation, "\uE000", "\uE001", "\uE002", " ", "a", "A", "as ", "Jane ", "*", "_", "`", ". ", ".a", "a."])];
  const heads = ["", "Signed in to miro.com as ", "Your username is ", "Welcome back, "];
  const someIds = ["Jane Doe", "+1 415 555 0100", "jane@example.com"];
  const idSets = [someIds, []];

  stepsIt("holds for every unit after every head, with ids and with none", { timeout: 120_000 }, async () => {
    const shapes = idSets.flatMap((ids) => heads.flatMap((head) => units.map((unit) => ({ head, unit, ids }))));
    expect(await growsTooFast(shapes)).toEqual([]);
  });

  // The steps are those of regexps; code that is not a regexp is caught only by a clock, so this one is set 200 times above the time it takes (about 50 ms).
  it("takes no line of 100 KB ten seconds", () => {
    const started = performance.now();
    for (const head of heads) {
      for (const unit of ["a", " ", "a.", "Jane "]) {
        withoutAccount(head + unit.repeat(Math.ceil(100_000 / unit.length)), someIds, { addresses: true });
      }
    }
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("asksToSignIn: the words of a task that ask to sign in", () => {
  it("reads the words that ask to sign in: a verb of signing or logging in with what goes on from it, whole and in any case", () => {
    for (const words of [
      "Sign in to Replit in my Chrome using my saved login, then sign out.",
      "Signing in to Evernote",
      "please SIGNED INTO bestbuy.com",
      "sign-in to Best Buy",
      "Log in to Replit",
      "logging on to the portal",
      "sign me in to Hugging Face",
      "Log me in",
      "log me into replit",
      "login to the site",
      "SIGNIN to the site",
      "Please sign in.",
      "sign in with Google",
      "log in and check my orders",
      "I am signed in as someone else",
      "Sign in",
    ]) {
      expect(asksToSignIn([words]), words).toBe(true);
    }
    expect(asksToSignIn(["Reading Replit", "see the notes", "Sign in to X"])).toBe(true);
  });

  it("reads no other words: a sign, a log, a design, an assignment, a sign out, a name that holds the letters, a log in a tool, a sign on a line, a login rate", () => {
    for (const words of [
      "Read the sign by the door",
      "Check the logs",
      "assign insurance",
      "Sign insurance",
      "a design for the plugin",
      "Sign out of Replit",
      "Dana signified it",
      "an error log in Sentry",
      "sign on the dotted line",
      "the login rate went up",
      "go to the login page",
      "look at the log in the console",
      "the sign in the window",
      "",
    ]) {
      expect(asksToSignIn([words]), words).toBe(false);
    }
    expect(asksToSignIn([])).toBe(false);
  });

  it("reads a very long text correctly: only its first characters are read, and no part of its pattern repeats", () => {
    for (const unit of ["sign ", "sign-", "sign", " ", "-", "log  ", "signing ", "s"]) {
      expect(asksToSignIn([unit.repeat(400_000)])).toBe(false);
    }
    expect(asksToSignIn([`${"x ".repeat(100)}sign in to Replit${" y".repeat(1_000_000)}`])).toBe(true);
    // past the characters it reads, a sign-in word is not looked for
    expect(asksToSignIn([`${"x ".repeat(3_000)}sign in to Replit`])).toBe(false);
  });
});

describe("withoutAccount: the name given to Sylo that is also a common word is the person only where it names them", () => {
  const commonNames = ["Will", "May", "Mark", "Rose", "An", "Bill", "Grace", "Art"];

  it("leaves an ordinary word that is the name's letters, and says the name where it is one", () => {
    for (const name of commonNames) {
      const id = personNameId(name);
      const lower = name.toLowerCase();
      expect(withoutAccount(`I ${lower} check it`, [id]), name).toBe(`I ${lower} check it`);
      expect(withoutAccount(`Done. ${name} the box and go.`, [id]), name).toBe(`Done. ${name} the box and go.`);
      expect(withoutAccount(`Thanks, ${name}`, [id]), name).toBe(`Thanks, ${YOUR_ACCOUNT}`);
      expect(withoutAccount(`The order for ${name} shipped`, [id]), name).toBe(`The order for ${YOUR_ACCOUNT} shipped`);
    }
  });

  it("says the name where it is in capitals, a possessive, followed by a comma or a colon, at the end of its line, in brackets or in quotes", () => {
    const id = [personNameId("Will")];
    expect(withoutAccount("Will, you're signed in to Replit.", id)).toBe(`${YOUR_ACCOUNT}, you're signed in to Replit.`);
    expect(withoutAccount("Will's workspace is open.", id)).toBe(`${YOUR_ACCOUNT}'s workspace is open.`);
    expect(withoutAccount("Shows WILL SMITH here", id)).toBe(`Shows ${YOUR_ACCOUNT} SMITH here`);
    expect(withoutAccount("Mark: done", [personNameId("Mark")])).toBe(`${YOUR_ACCOUNT}: done`);
    expect(withoutAccount("Thanks.\nWill\nDone", id)).toBe(`Thanks.\n${YOUR_ACCOUNT}\nDone`);
    expect(withoutAccount("Hello (Will) there", id)).toBe(`Hello (${YOUR_ACCOUNT}) there`);
    expect(withoutAccount('He said "Will" twice', id)).toBe(`He said "${YOUR_ACCOUNT}" twice`);
    expect(withoutAccount("Name - Will", id)).toBe(`Name - ${YOUR_ACCOUNT}`);
  });

  it("keeps every other name given to Sylo masked wherever it is", () => {
    expect(withoutAccount("Dana said hi. Ask Dana.", [personNameId("Dana")])).toBe(`${YOUR_ACCOUNT} said hi. Ask ${YOUR_ACCOUNT}.`);
  });

  it("leaves a name Personal Info keeps masked as it always was, in any case and place (the same word given to Sylo does not relax it)", () => {
    for (const ids of [["Will"], [personNameId("Will"), "Will"], ["Will", personNameId("Will")]]) {
      expect(withoutAccount("Will, you're signed in to Replit.", ids)).toBe(`${YOUR_ACCOUNT}, you're signed in to Replit.`);
      expect(withoutAccount("Will you check it? I will.", ids)).toBe(`${YOUR_ACCOUNT} you check it? I ${YOUR_ACCOUNT}.`);
      expect(withoutAccount("Account: will", ids)).toBe(`Account: ${YOUR_ACCOUNT}`);
    }
  });

  it("never masks less than a Personal Info value alone does, where the name given to Sylo is the same word (the Personal Info match decides, in either order)", () => {
    const sentences = [
      "Will opened your orders.",
      "Mark opened the door.",
      "Mark the box and Will you check it? mark will.",
      "An order shipped. an hour",
      "WILL opened it",
      "will opened it",
    ];
    const cases: ReadonlyArray<{ readonly pi: readonly string[]; readonly name: string }> = [
      { pi: ["Will Smith"], name: "Will" },
      { pi: ["Mark Jones"], name: "Mark" },
      { pi: ["mark@example.com"], name: "Mark" },
      { pi: ["will"], name: "Will" },
      { pi: ["WILL"], name: "Will" },
      { pi: ["Will Smith", "will@example.com"], name: "Will" },
    ];
    for (const { pi, name } of cases) {
      const alone = (text: string) => withoutAccount(text, pi);
      for (const ids of [
        [...pi, personNameId(name)],
        [personNameId(name), ...pi],
      ]) {
        for (const text of sentences) {
          expect(withoutAccount(text, ids), `${pi.join("+")} ${name}: ${text}`).toBe(alone(text));
        }
      }
    }
    expect(withoutAccount("Will opened your orders.", ["Will Smith", personNameId("Will")])).toBe(`${YOUR_ACCOUNT} opened your orders.`);
    expect(withoutAccount("Mark opened the door.", [personNameId("Mark"), "mark@example.com"])).toBe(`${YOUR_ACCOUNT} opened the door.`);
  });

  it("reads a Personal Info value that begins with the mark of the name given to Sylo as that value, never as the name", () => {
    const forged = personNameId("Will");
    // `personalId` is how the edge turns a kept value into an id: the mark is taken out of it
    expect(personalId(forged)).toBe("Will");
    expect(personNameId(forged)).toBe(personNameId("Will"));
    expect(withoutAccount("Will opened your orders.", [personalId(forged)])).toBe(`${YOUR_ACCOUNT} opened your orders.`);
  });

  it("forges nothing: the mark of the name given to Sylo in a text is dropped, as the others are", () => {
    expect(withoutAccount("aWill b", [personNameId("Dana")])).toBe("aWill b");
  });
});

describe("withoutAccount: a line of the name given to Sylo that is a common word grows no faster than its length", () => {
  const ids = [personNameId("Will"), "Jane Doe"];
  stepsIt("holds for a line of the name alone, and after a word, a comma and a stop", { timeout: 60_000 }, async () => {
    const shapes = ["Will ", "a Will ", "Will, ", "a. Will ", "Will'", "(Will) ", "WILL "].map((unit) => ({ head: "", unit, ids }));
    expect(await growsTooFast(shapes)).toEqual([]);
  });
});

describe("an identifier the person gave is not their name", () => {
  const ids = ["jack kim"];
  const login = "jack_kim_digital_archives";

  it("keeps a login that holds the words of their name", () => {
    expect(withoutAccount(`Saved the RoboForm login ${login}.`, ids)).toBe(`Saved the RoboForm login ${login}.`);
    expect(withoutAccount(`Find ${login} in RoboForm`, ids, { addresses: true })).toBe(`Find ${login} in RoboForm`);
  });

  it("keeps a handle, a path and a dotted word that hold a word of their name", () => {
    for (const text of ["@jack_kim", "@jack", "https://example.com/kim/profile", "jack.kim.archive", "kim_2024"]) {
      expect(withoutAccount(`Use ${text} to sign in`, ids)).toBe(`Use ${text} to sign in`);
    }
  });

  it("keeps a username they asked to save, even when the sentence names the account", () => {
    const keep = [`Save my RoboForm login, the ID is ${login}`];
    expect(withoutAccount(`Your username is ${login}`, ids, { addresses: true, keep })).toBe(`Your username is ${login}`);
    expect(withoutAccount(`Signed in as ${login}`, ids, { addresses: true, keep })).toBe(`Signed in as ${login}`);
    // a handle they did not write stays as the closed shapes had it
    expect(withoutAccount(`Signed in as ${login}`, ids, { addresses: true })).not.toContain(login);
  });

  it("still says their name as a name", () => {
    expect(withoutAccount("Signed in as Jack Kim", ids)).not.toContain("Jack");
    expect(withoutAccount("Thanks, Jack. Kim is next", ids)).not.toMatch(/Jack|Kim/u);
  });
});
