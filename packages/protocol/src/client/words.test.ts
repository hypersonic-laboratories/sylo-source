import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import type { CustomWord } from "./voice.ts";
import { applyWords, compileWords, MAX_PROMPT_CHARACTERS, MAX_PROMPT_TERMS, wordsPrompt } from "./words.ts";

const dictionary: CustomWord[] = [
  { word: "Sylo", heard: ["silo"] },
  { word: "Sylos", heard: ["silos"] },
  { word: "Sylo Cloud" },
  { word: "Mepedia" },
  { word: "ChatGPT", heard: ["chat gpt"] },
  { word: "Groq", heard: ["grok"] },
  { word: "Grok Bot", heard: ["grokbot"] },
  { word: "MCP" },
  { word: "UI" },
  { word: "palette", heard: ["pallet"] },
];

const rules = compileWords(dictionary);
const fixed = (text: string): string => applyWords(rules, text).text;

describe("applyWords", () => {
  it.each([
    ["the whole point", "I was talking to silo about it", "I was talking to Sylo about it"],
    ["sentence initial", "Silo should know this", "Sylo should know this"],
    ["a shout stays a shout", "I said SILO not the other thing", "I said SYLO not the other thing"],
    ["plural has its own entry", "both silos are running", "both Sylos are running"],
    ["case normalisation", "check mepedia for it", "check Mepedia for it"],
    ["an acronym", "the mcp server", "the MCP server"],
    ["two words joined by a space", "ask chat gpt about it", "ask ChatGPT about it"],
    ["two words joined by a hyphen", "ask chat-gpt about it", "ask ChatGPT about it"],
    ["two words with extra space", "ask chat   gpt about it", "ask ChatGPT about it"],
    ["multi-word canonical", "on sylo cloud", "on Sylo Cloud"],
    ["longest form wins", "grokbot answered", "Grok Bot answered"],
    ["the shorter form still applies", "running on grok", "running on Groq"],
    ["an alias of a plain word", "stack it on the pallet", "stack it on the palette"],
    ["never inside an identifier", "see sylo_messages_ui/us", "see sylo_messages_ui/us"],
    ["the term UI does not reach into an identifier", "sylo_messages_ui and ui_kit and my_ui", "sylo_messages_ui and ui_kit and my_ui"],
    ["never inside a longer word", "silos are silicone", "Sylos are silicone"],
    ["a digit is part of a word", "sylo3 is not silo4", "sylo3 is not silo4"],
    ["punctuation between words is not a phrase", "chat, gpt", "chat, gpt"],
    ["ordinary sentence", "Can you send me the notes from yesterday?", "Can you send me the notes from yesterday?"],
    ["empty", "", ""],
    ["punctuation preserved", "silo, silo. (silo)", "Sylo, Sylo. (Sylo)"],
    ["single quotes around a word", "he said 'silo' twice", "he said 'Sylo' twice"],
    ["a curly apostrophe inside a word is kept", "silo’s own", "silo’s own"],
    ["a phrase that is already right is left as it is", "Sylo Cloud is Sylo Cloud", "Sylo Cloud is Sylo Cloud"],
  ])("%s", (_name, input, want) => {
    expect(fixed(input)).toBe(want);
  });

  it("corrects the case of the person's own spelling, even to lower case", () => {
    const own = compileWords([{ word: "quoll" }, { word: "hyperrouter" }]);
    expect(applyWords(own, "Quoll and HyperRouter").text).toBe("quoll and hyperrouter");
  });

  it("only corrects the canonical by case, never by its punctuation", () => {
    const own = compileWords([{ word: "Sylo-pod" }]);
    expect(applyWords(own, "the Sylo Pod and sylo-pod").text).toBe("the Sylo Pod and Sylo-pod");
  });

  it("fixes the engine's spellings and leaves the rest of the sentence alone", () => {
    const list: CustomWord[] = [{ word: "Sylo", heard: ["silo"] }, { word: "quoll" }, { word: "hyperrouter", heard: ["hyperutter"] }];
    expect(applyWords(compileWords(list), "Hey Silo, Hollowmere is shipping Quoll with Chunky and Hyperutter next week").text).toBe(
      "Hey Sylo, Hollowmere is shipping quoll with Chunky and hyperrouter next week",
    );
  });

  it("is idempotent", () => {
    for (const input of ["I was talking to silo about it", "grokbot and grok and chat gpt", "Sylo Cloud runs the MCP server"]) {
      const once = fixed(input);
      const again = applyWords(rules, once);
      expect(again.text).toBe(once);
      expect(again.replacements).toEqual([]);
    }
  });

  it("reports what it changed as indexes into the text it was given", () => {
    const input = "silo and grokbot";
    const { text, replacements } = applyWords(rules, input);
    expect(text).toBe("Sylo and Grok Bot");
    expect(replacements).toHaveLength(2);
    expect(replacements[0]).toEqual({ start: 0, end: 4, before: "silo", after: "Sylo" });
    for (const entry of replacements) {
      expect(input.slice(entry.start, entry.end)).toBe(entry.before);
    }
  });

  it("returns clean text as the same string with no replacements", () => {
    const input = "Please book the room for Tuesday and let the team know.";
    const result = applyWords(rules, input);
    expect(result.text).toBe(input);
    expect(result.replacements).toEqual([]);
  });

  it("keeps the first claim on a form, however many entries want it", () => {
    const claims = compileWords([
      { word: "Groq", heard: ["grok"] },
      { word: "Grok", heard: ["grok"] },
    ]);
    for (let run = 0; run < 5; run += 1) {
      expect(applyWords(claims, "on grok").text).toBe("on Groq");
    }
  });

  it("changes nothing in text with no name in it when there are no words, and does not touch its input", () => {
    const input = "remind me at noon";
    expect(applyWords(compileWords([]), input)).toEqual({ text: input, replacements: [] });
    const list: CustomWord[] = [{ word: "Sylo", heard: ["silo"] }];
    const before = structuredClone(list);
    applyWords(compileWords(list), input);
    expect(list).toEqual(before);
  });

  it("reads a long text with many words in time linear in its length", () => {
    // A wall-clock bound measures the runner's load, not the growth, so `growth` reads the text at a length (ten times over) and at ten times it, in the same process, which is the
    // same total work if the cost is linear: the ratio is about 1 for a linear read and about 10 for a quadratic one, and is bounded well between.
    const many = compileWords(Array.from({ length: 100 }, (_, index) => ({ word: `Name${index}`, heard: [`nayme ${index}`, `neim${index}`] })));
    const text = (length: number) =>
      "We talked about the roadmap and agreed to ship it on silo next week with nayme 7 and neim42. ".repeat(Math.ceil(length / 90)).slice(0, length);
    expect(applyWords(many, text(16_000)).text).toContain("Name7 and Name42");
    const { small, large, ratio } = growth((length) => {
      const input = text(length);
      return () => {
        applyWords(many, input);
      };
    }, 1_600);
    expect(ratio, `1,600 characters ten times over took ${small} ms, 16,000 took ${large} ms`).toBeLessThan(4);
  }, 120_000);
});

describe("your Sylo's own name", () => {
  const none = compileWords([]);

  it.each(["Silo", "Cylo", "Sylow", "Sila", "Silla", "Celo", "Sailo", "Cilo", "silo", "SILLA"])("is written for %s with no custom words at all", (heard) => {
    const text = applyWords(none, `Hey ${heard}, remind me at noon.`).text;
    expect(text).toBe(heard === "SILLA" ? "Hey SYLO, remind me at noon." : "Hey Sylo, remind me at noon.");
  });

  it("is put right as a whole word only", () => {
    expect(applyWords(none, "the silos in Silverton; silo's door; sylophone").text).toBe("the silos in Silverton; silo's door; sylophone");
    expect(applyWords(none, "plan for Cylo.").text).toBe("plan for Sylo.");
  });

  it("gives way to the person's own words", () => {
    const farmer = compileWords([{ word: "silo" }, { word: "Cylo", heard: ["sylow"] }]);
    expect(applyWords(farmer, "Fill the Silo. Cylo, hello. Sylow too.").text).toBe("Fill the silo. Cylo, hello. Cylo too.");
  });

  it("still applies beside a list that does not mention it", () => {
    const beside = compileWords([{ word: "Quoll", heard: ["kwoll"] }]);
    expect(applyWords(beside, "silla and kwoll").text).toBe("Sylo and Quoll");
  });

  it("is not sent to the provider as a prompt of its own", () => {
    expect(wordsPrompt([])).toBe("");
  });
});

describe("wordsPrompt", () => {
  it("lists the words as written, without how they are misheard", () => {
    expect(wordsPrompt([{ word: "Sylo", heard: ["silo"] }, { word: "quoll" }])).toBe("Names and terms: Sylo, quoll.");
  });

  it("is empty for no words", () => {
    expect(wordsPrompt([])).toBe("");
  });

  it("names a word once however it is cased", () => {
    expect(wordsPrompt([{ word: "Sylo" }, { word: "sylo" }, { word: "Sylo  Cloud" }, { word: "sylo cloud" }])).toBe("Names and terms: Sylo, Sylo  Cloud.");
  });

  it("stops at 32 terms", () => {
    const prompt = wordsPrompt(Array.from({ length: 50 }, (_, index) => ({ word: `w${index}` })));
    expect(prompt.slice("Names and terms: ".length, -1).split(", ")).toHaveLength(MAX_PROMPT_TERMS);
  });

  it("stops before a term that would not fit whole", () => {
    const words = Array.from({ length: 20 }, (_, index) => ({ word: `${String(index).padStart(2, "0")}${"x".repeat(38)}` }));
    const prompt = wordsPrompt(words);
    expect(prompt.length).toBeLessThanOrEqual(MAX_PROMPT_CHARACTERS);
    expect(prompt.endsWith(`${"x".repeat(38)}.`)).toBe(true);
    expect(prompt.split(", ").every((term) => term.replace(/^Names and terms: |\.$/gu, "").length === 40)).toBe(true);
  });
});
