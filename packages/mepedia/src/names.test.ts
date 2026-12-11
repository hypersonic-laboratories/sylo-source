import { describe, expect, it } from "vitest";

import { escapeLiterals, expandNames, hasNameToken, holdsTokens, isPlainSyloName, tokenizeNames, toOwner } from "./names.ts";

const jack = { person: "Jack", sylo: "Max" };

describe("expandNames", () => {
  it("reads the tokens as the names held now, possessives included", () => {
    expect(expandNames("{sylo} is {user}'s primary Sylo.", jack)).toBe("Max is Jack's primary Sylo.");
    expect(expandNames("{user}’s dog and {sylo}’s look", jack)).toBe("Jack’s dog and Max’s look");
  });

  it("follows a rename at once, with nothing stored changed", () => {
    const stored = "{user} named {sylo} and chose how {sylo} looks.";
    expect(expandNames(stored, jack)).toBe("Jack named Max and chose how Max looks.");
    expect(expandNames(stored, { person: "Jackie", sylo: "Pip" })).toBe("Jackie named Pip and chose how Pip looks.");
  });

  it("reads the first word of a name of several for {user.first}, and the whole name for {user}", () => {
    const kim = { person: "Jack Kim", sylo: "Max" };
    expect(expandNames("{user} is {user.first}. {user.first}'s Sylo is {sylo}.", kim)).toBe("Jack Kim is Jack. Jack's Sylo is Max.");
    expect(expandNames("{user.first} is {user}", { person: "Jack" })).toBe("Jack is Jack");
  });

  it("says 'the person' and 'this Sylo' while no name is given, capitalised where a sentence opens", () => {
    expect(expandNames("{user} lives in Porto. Then {user} moved.", {})).toBe("The person lives in Porto. Then the person moved.");
    expect(expandNames("{sylo} is {user}'s primary Sylo.[^n1] {sylo} texts.", { person: " ", sylo: "" })).toBe(
      "This Sylo is the person's primary Sylo.[^n1] This Sylo texts.",
    );
    expect(expandNames("## {user}\n\n{user} is here", {})).toBe("## The person\n\nThe person is here");
  });

  it("leaves text without a token, and braces that are not one, alone", () => {
    expect(expandNames("a {user-name} and {other}", jack)).toBe("a {user-name} and {other}");
    expect(hasNameToken("{sylo} runs")).toBe(true);
    expect(hasNameToken("no token")).toBe(false);
  });

  it("never reads a name held that would itself read as a token or as markup: that is no name", () => {
    expect(expandNames("{user} is here", { person: "{sylo}", sylo: "Max" })).toBe("The person is here");
    expect(expandNames("{user} is here", { person: "Jack [x]" })).toBe("The person is here");
  });
});

describe("a literal token of the generated text", () => {
  it("is kept by an escape that no reader shows, and reads back as the very words", () => {
    // biome-ignore lint/security/noSecrets: sample words.
    for (const words of ["{user}", "a {sylo} and {user.first}", "{\u2060user}", "{{user}}", "no brace"]) {
      const kept = escapeLiterals(words);
      expect(expandNames(kept, { person: "Jack", sylo: "Max" })).toBe(words);
      expect(expandNames(kept, {})).toBe(words);
      expect(kept.replace(/\u2060/gu, "")).toBe(words.replace(/\u2060/gu, ""));
    }
  });

  it("is told from a token, so a record that holds only an escaped literal is read for tokens, and one with neither is not", () => {
    expect(holdsTokens("{user} runs")).toBe(true);
    expect(holdsTokens(escapeLiterals("a literal {user}"))).toBe(true);
    expect(holdsTokens("a {user-name} and {other}")).toBe(false);
    expect(holdsTokens("no brace")).toBe(false);
    expect(hasNameToken(escapeLiterals("a literal {user}"))).toBe(false);
  });
});

describe("words are never read for a name", () => {
  it("expands nothing a person or the model wrote: only a record the store marks is read at all, and its text has no name in it to find", () => {
    // there is no reading of names to tokens in this package: a name in words is only words
    expect(expandNames("Jack likes tea. The person is Jack.", { person: "Mia", sylo: "Pip" })).toBe("Jack likes tea. The person is Jack.");
    expect(expandNames("May 3 is the deadline.", { person: "Mia" })).toBe("May 3 is the deadline.");
  });
});

describe("expandNames for the person themselves (owner)", () => {
  it("says what is theirs as 'Your', and 'your' inside a sentence, while no name is held", () => {
    expect(expandNames("{user}'s locker is A4.", {}, { owner: true })).toBe("Your locker is A4.");
    expect(expandNames("Ana feeds {user}’s cat. {user}'s flat is in Leeds.", { person: " " }, { owner: true })).toBe(
      "Ana feeds your cat. Your flat is in Leeds.",
    );
    expect(expandNames("{user.first}'s desk is by the window.", {}, { owner: true })).toBe("Your desk is by the window.");
  });
  it("reads only the token: words that say 'the person's' are someone else's, and a bare token keeps its verb", () => {
    expect(expandNames("Ana met a man; the person's name is Tom. {user}'s bus is the 12.", {}, { owner: true })).toBe(
      "Ana met a man; the person's name is Tom. Your bus is the 12.",
    );
    expect(expandNames("The person's coming at 5.", {}, { owner: true })).toBe("The person's coming at 5.");
    expect(expandNames("{user} lives in Leeds.", {}, { owner: true })).toBe("The person lives in Leeds.");
    expect(expandNames(escapeLiterals("a literal {user}'s"), {}, { owner: true })).toBe("a literal {user}'s");
  });
  it("changes nothing while a name is held, or without the option", () => {
    expect(expandNames("{user}'s dentist is Dr Lind.", { person: "Sam Rivera" }, { owner: true })).toBe("Sam Rivera's dentist is Dr Lind.");
    expect(expandNames("{user}'s locker is A4.", {})).toBe("The person's locker is A4.");
  });
});

describe("toOwner, for a reader with no token", () => {
  it("says code's own owner form as 'Your ...' while no name is held", () => {
    expect(toOwner("The person's locker is A4.", {})).toBe("Your locker is A4.");
    expect(toOwner("The person’s gym locker is B12.", { person: " " })).toBe("Your gym locker is B12.");
  });
  it("leaves words that are not plainly a thing of theirs: inside a sentence, a name, 'is' or 'has'", () => {
    expect(toOwner("Ana met a man; the person's name is Tom.", {})).toBe("Ana met a man; the person's name is Tom.");
    expect(toOwner("The person's coming at 5.", {})).toBe("The person's coming at 5.");
    expect(toOwner("The person's name is Tom.", {})).toBe("The person's name is Tom.");
    expect(toOwner("The person's arrived, and the person's bag is here.", {})).toBe("The person's arrived, and the person's bag is here.");
    expect(toOwner("The person's not well.", {})).toBe("The person's not well.");
    expect(toOwner("The person's allergic to nuts.", {})).toBe("The person's allergic to nuts.");
    expect(toOwner("The person's happy with it.", {})).toBe("The person's happy with it.");
    expect(toOwner("The person lives in Leeds.", {})).toBe("The person lives in Leeds.");
    expect(toOwner("Ana has the person's keys.", {})).toBe("Ana has the person's keys.");
  });
  it("changes nothing while a name is held", () => {
    expect(toOwner("Sam Rivera's dentist is Dr Lind.", { person: "Sam Rivera" })).toBe("Sam Rivera's dentist is Dr Lind.");
    expect(toOwner("The person's car was towed.", { person: "Sam Rivera" })).toBe("The person's car was towed.");
  });
});

// biome-ignore lint/security/noSecrets: a function's name.
describe("isPlainSyloName", () => {
  it("is true for the product's own word, with or without a determiner, and for none", () => {
    expect(isPlainSyloName("Sylo")).toBe(true);
    expect(isPlainSyloName("your sylo")).toBe(true);
    expect(isPlainSyloName(undefined)).toBe(true);
    expect(isPlainSyloName("Max")).toBe(false);
  });
});

describe("tokenizeNames", () => {
  it("puts the held name back as the token where it stands as a whole word", () => {
    expect(tokenizeNames("Mira's locker is A4.", { person: "Mira" })).toBe("{user}'s locker is A4.");
    expect(tokenizeNames("Mirage and Amira", { person: "Mira" })).toBe("Mirage and Amira");
    expect(tokenizeNames("The person moved.", {})).toBe("{user} moved.");
  });

  it("reads a cased name with a Korean or Japanese particle attached as the name", () => {
    expect(tokenizeNames("Mira는 다음 달에 부산으로 이사한다.", { person: "Mira" })).toBe("{user}는 다음 달에 부산으로 이사한다.");
    // biome-ignore lint/security/noSecrets: a sentence in Japanese, not a secret.
    expect(tokenizeNames("姉とMiraは東京に住んでいる", { person: "Mira" })).toBe("姉と{user}は東京に住んでいる");
    expect(tokenizeNames("Miranda는 왔다", { person: "Mira" })).toBe("Miranda는 왔다");
  });

  it("leaves a name in an uncased script inside a longer word as it is", () => {
    expect(tokenizeNames("미라는 왔다", { person: "미라" })).toBe("미라는 왔다");
    expect(tokenizeNames("미라 왔다", { person: "미라" })).toBe("{user} 왔다");
  });
});
