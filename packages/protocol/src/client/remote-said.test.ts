import { describe, expect, it } from "vitest";
import { ATTACHED_ALONE, NOTE_HEAD, sameWords, senderTag, withoutNote, withoutSenderTag } from "./remote-said.ts";

const PATH = "/Users/maya/work/app/.sylo-attachments/0c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f/photo.webp";
const NOTE = `\n\n${NOTE_HEAD}\n- ${PATH} (picture)`;
const TWO = `\n\n${NOTE_HEAD}\n- ${PATH} (picture)\n- /Users/maya/work/app/.sylo-attachments/0c1d2e3f/report.pdf (PDF)\n- /w/.sylo-attachments/x/notes.md (file)`;

describe("sameWords", () => {
  it("matches the same words with their whitespace and U+2028 flattened", () => {
    expect(sameWords("run the tests\nagain", "run the tests again")).toBe(true);
    expect(sameWords("run the tests again", "run   the tests again ")).toBe(true);
  });

  it("matches the front of the words when the host cut a long turn with an ellipsis", () => {
    expect(sameWords("run the tests again and tell me what failed", "run the tests again…")).toBe(true);
    expect(sameWords("run the tests again and tell me what failed", "run the tests again and tell me what failed…")).toBe(true);
  });

  it("does not match other words, a longer line, or nothing", () => {
    expect(sameWords("run the tests", "run the build")).toBe(false);
    expect(sameWords("run", "run the tests")).toBe(false);
    expect(sameWords("run the tests", "run the tests…")).toBe(true);
    expect(sameWords("run the tests", "walk…")).toBe(false);
    expect(sameWords("", "")).toBe(false);
    expect(sameWords("  ", "run")).toBe(false);
  });

  it("matches words whose line carries the host's note about the files they went with", () => {
    const words = "what is in this picture?";
    expect(sameWords(words, words + NOTE)).toBe(true);
    expect(sameWords(words, (words + TWO).replaceAll("\n", " "))).toBe(true);
    expect(sameWords(`${words}\nand again`, `${words} and again${NOTE.replaceAll("\n", " ")}`)).toBe(true);
    expect(sameWords("something else", words + NOTE)).toBe(false);
    // the note is not the words: a line that is only a note says nothing
    expect(sameWords(NOTE_HEAD, `${words}${NOTE}`)).toBe(false);
  });
});

describe("withoutNote", () => {
  it("takes off the note and counts the files it names", () => {
    expect(withoutNote(`look at this${NOTE}`)).toEqual({ words: "look at this", files: 1 });
    expect(withoutNote(`look at this${TWO}`)).toEqual({ words: "look at this", files: 3 });
  });

  it("takes off a note whose path is masked", () => {
    const masked = `\n\n${NOTE_HEAD}\n- /Users/maya/work/.sylo-attachments/[secret]/[secret].webp (picture)`;
    expect(withoutNote(`look${masked}`)).toEqual({ words: "look", files: 1 });
  });

  it("reads the host's own line form, with U+2028 for each break", () => {
    expect(withoutNote(`two lines${TWO.replaceAll("\n", " ")}`)).toEqual({ words: "two\nlines", files: 3 });
  });

  it("takes off a note the host cut inside its file list", () => {
    expect(withoutNote(`look${NOTE}\n- /Users/maya/work/.sylo…`)).toEqual({ words: "look", files: 2 });
    expect(withoutNote(`look${NOTE}\n-…`)).toEqual({ words: "look", files: 2 });
    expect(withoutNote(`look${NOTE}…`)).toEqual({ words: "look", files: 1 });
    expect(withoutNote(`look\n\n${NOTE_HEAD}…`)).toEqual({ words: "look", files: 0 });
  });

  it("takes off a note the host cut inside its head, at a word", () => {
    expect(withoutNote("look\n\nThe person attached these in Sylo. They are saved…")).toEqual({ words: "look", files: 0 });
    expect(withoutNote("look\n\nThe person attached…")).toEqual({ words: "look", files: 0 });
  });

  it("leaves words alone that are not exactly the note", () => {
    const mid = `look\n\n${NOTE_HEAD}\n- ${PATH} (picture)\n\nand then I wrote more`;
    expect(withoutNote(mid)).toEqual({ words: mid, files: 0 });
    const noBlank = `look ${NOTE_HEAD}\n- ${PATH} (picture)`;
    expect(withoutNote(noBlank)).toEqual({ words: noBlank, files: 0 });
    const noList = `look\n\n${NOTE_HEAD}`;
    expect(withoutNote(noList)).toEqual({ words: noList, files: 0 });
    const oddList = `look\n\n${NOTE_HEAD}\n- ${PATH} (video)`;
    expect(withoutNote(oddList)).toEqual({ words: oddList, files: 0 });
    const aloneNote = `${NOTE_HEAD}\n- ${PATH} (picture)`;
    expect(withoutNote(aloneNote)).toEqual({ words: aloneNote, files: 0 });
    // a cut inside the head that is too short to be the head, or ends inside a word
    expect(withoutNote("look\n\nThe person…").words).toBe("look\n\nThe person…");
    expect(withoutNote("look\n\nThe person attached thes…").words).toBe("look\n\nThe person attached thes…");
    // words that are the head's own wording, said earlier in the message, keep their place
    const quoted = `he said:\n\n${NOTE_HEAD}\n- x (file)\n\nok?${NOTE}`;
    expect(withoutNote(quoted)).toEqual({ words: `he said:\n\n${NOTE_HEAD}\n- x (file)\n\nok?`, files: 1 });
  });

  it("changes nothing in words without a note", () => {
    expect(withoutNote("just words")).toEqual({ words: "just words", files: 0 });
    expect(withoutNote("one two")).toEqual({ words: "one two", files: 0 });
  });
});

describe("the lead the edge gives a send with no words", () => {
  const lead = ATTACHED_ALONE;

  it("is no words: the lead and the whole note come back as no words and the files", () => {
    expect(withoutNote(`${lead}${NOTE}`)).toEqual({ words: "", files: 1 });
    expect(withoutNote(`${lead}${TWO}`)).toEqual({ words: "", files: 3 });
    // as the edge reads a host's line, with U+2028 for each break
    expect(withoutNote(`${lead}${TWO}`.replaceAll("\n", "\u2028"))).toEqual({ words: "", files: 3 });
  });

  it("is no words when the host cut the note, in the head or in the list", () => {
    expect(withoutNote(`${lead}${NOTE}\n- /Users/maya/work/.sylo…`)).toEqual({ words: "", files: 2 });
    expect(withoutNote(`${lead}${NOTE}\n-…`)).toEqual({ words: "", files: 2 });
    expect(withoutNote(`${lead}\n\n${NOTE_HEAD}…`)).toEqual({ words: "", files: 0 });
    expect(withoutNote(`${lead}\n\nThe person attached these in Sylo. They are saved…`)).toEqual({ words: "", files: 0 });
    expect(withoutNote(`${lead}\n\nThe person attached…`)).toEqual({ words: "", files: 0 });
  });

  it("stays whole alone, with other words around it, with a note that is not exactly the note, or with the note in the middle", () => {
    expect(withoutNote(lead)).toEqual({ words: lead, files: 0 });
    expect(withoutNote(`${lead} Thanks.`)).toEqual({ words: `${lead} Thanks.`, files: 0 });
    expect(withoutNote(`Hi. ${lead}${NOTE}`)).toEqual({ words: `Hi. ${lead}`, files: 1 });
    expect(withoutNote(`${lead} Thanks.${NOTE}`)).toEqual({ words: `${lead} Thanks.`, files: 1 });
    const mid = `${lead}${NOTE}\n\nand then I wrote more`;
    expect(withoutNote(mid)).toEqual({ words: mid, files: 0 });
    const noBlank = `${lead} ${NOTE_HEAD}\n- ${PATH} (picture)`;
    expect(withoutNote(noBlank)).toEqual({ words: noBlank, files: 0 });
    const noList = `${lead}\n\n${NOTE_HEAD}`;
    expect(withoutNote(noList)).toEqual({ words: noList, files: 0 });
    const oddList = `${lead}\n\n${NOTE_HEAD}\n- ${PATH} (video)`;
    expect(withoutNote(oddList)).toEqual({ words: oddList, files: 0 });
    const lower = `see what i attached.${NOTE}`;
    expect(withoutNote(lower)).toEqual({ words: "see what i attached.", files: 1 });
    const spaced = `${lead} ${NOTE}`;
    expect(withoutNote(spaced).words).toBe(`${lead} `);
  });

  it("settles a send of no words against its line and no other", () => {
    expect(sameWords("", `${lead}${NOTE}`)).toBe(true);
    expect(sameWords("  ", `${lead}${TWO}`.replaceAll("\n", " "))).toBe(false);
    expect(sameWords("", `${lead}${TWO}`.replaceAll("\u2028", "\n"))).toBe(true);
    expect(sameWords("", lead)).toBe(false);
    expect(sameWords("", `${lead} Thanks.${NOTE}`)).toBe(false);
    expect(sameWords("", `look${NOTE}`)).toBe(false);
    expect(sameWords("", "")).toBe(false);
    // words that are the lead itself, sent with a picture, settle too
    expect(sameWords(lead, `${lead}${NOTE}`)).toBe(true);
    expect(sameWords("something else", `${lead}${NOTE}`)).toBe(false);
  });
});

describe("senderTag", () => {
  it("opens the words with who sent them, and a device takes it off again", () => {
    expect(senderTag("Maxi")).toBe("[From Maxi] ");
    expect(withoutSenderTag(`${senderTag("Maxi")}run the tests`)).toBe("run the tests");
    expect(withoutSenderTag("run [From Maxi] the tests")).toBe("run [From Maxi] the tests");
  });
  it("names an unnamed or odd name safely, and still matches the line the host writes", () => {
    expect(senderTag("")).toBe("[From your Sylo] ");
    expect(senderTag("Ma]xi\n[x")).toBe("[From Maxi x] ");
    expect(sameWords(`${senderTag("Maxi")}run\nthe tests`, "[From Maxi] run the tests")).toBe(true);
  });
});
