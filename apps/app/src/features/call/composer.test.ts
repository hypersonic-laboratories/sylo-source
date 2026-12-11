import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import {
  ANSWER_MAX,
  answering,
  type Box,
  cueOf,
  EMPTY,
  heardOf,
  modeOf,
  NOTE_MAX,
  noteAgain,
  type Outlets,
  type Place,
  route,
  saying,
  send,
  settle,
  textOf,
  typing,
} from "./composer";

const at = (ask: number | undefined, call = "c1"): Place => ({ call, ask });

/** Type a line a few changes at a time, the question (if any) as it stands at each change. */
function typeLine(box: Box, steps: readonly { text: string; ask: number | undefined; call?: string }[]): Box {
  return steps.reduce((b, s) => typing(b, s.text, at(s.ask, s.call)), box);
}

/** What a send reached: the answers taken, the notes told. `open` is the question the chat still holds. */
function outlets(open: number | undefined) {
  const sent = { answers: [] as { words: string; ask: number }[], notes: [] as string[] };
  const out: Outlets = {
    answer: (words, ask) => {
      if (ask !== open) return false;
      sent.answers.push({ words, ask });
      return true;
    },
    tell: (words) => void sent.notes.push(words),
  };
  return { sent, out };
}

describe("the box is a private note, whatever the call is doing and however the words arrive", () => {
  test("a note typed, a question arrives mid-sentence: send is still a note, and the box says so", () => {
    const box = typeLine(EMPTY, [
      { text: "d", ask: undefined },
      { text: "don't tell them my budget", ask: undefined },
      { text: "don't tell them my budget is 400", ask: 7 },
    ]);
    expect(modeOf(box, at(7))).toBe("note");
    expect(route(box, at(7))).toEqual({ to: "note", words: "don't tell them my budget is 400" });
    expect(cueOf(box, at(7), "Sylo")?.words).toBe("Private note. Only Sylo hears this.");
    const { sent, out } = outlets(7);
    send(box, at(7), out);
    expect(sent).toEqual({ answers: [], notes: ["don't tell them my budget is 400"] });
  });

  test("a question open from the start changes nothing: words typed into the box are a note", () => {
    const box = typeLine(EMPTY, [{ text: "Thursday works", ask: 7 }]);
    expect(modeOf(box, at(7))).toBe("note");
    const { sent, out } = outlets(7);
    send(box, at(7), out);
    expect(sent).toEqual({ answers: [], notes: ["Thursday works"] });
  });

  test("cut, paste back and dictation after a question arrives: never an answer", () => {
    let box = typeLine(EMPTY, [{ text: "keep my budget from them", ask: undefined }]);
    box = typing(box, "", at(undefined)); // cut: empty for a moment
    box = typing(box, "keep my budget from them", at(7)); // a question arrived; pasted back
    expect(modeOf(box, at(7))).toBe("note");
    const { sent, out } = outlets(7);
    send(box, at(7), out);
    expect(sent).toEqual({ answers: [], notes: ["keep my budget from them"] });
    // dictation: the first words land only after a question is open
    const dictated = typing(EMPTY, "she should know the dog is friendly", at(8));
    const again = outlets(8);
    send(dictated, at(8), again.out);
    expect(again.sent).toEqual({ answers: [], notes: ["she should know the dog is friendly"] });
  });

  test("a note sent with a question open, then another typed in the same box, is a note again", () => {
    let box = typeLine(EMPTY, [
      { text: "ask about price", ask: undefined },
      { text: "ask about price", ask: 3 },
    ]);
    const { sent, out } = outlets(3);
    box = send(box, at(3), out); // the box keeps the keyboard up; the question still stands
    box = typing(box, "my budget is 200 max", at(3));
    expect(modeOf(box, at(3))).toBe("note");
    send(box, at(3), out);
    expect(sent).toEqual({ answers: [], notes: ["ask about price", "my budget is 200 max"] });
  });

  test("no sequence of questions arriving and closing around a note ever sends it as an answer", () => {
    const asks = [undefined, 1, 2, undefined, 1];
    for (const a of asks)
      for (const b of asks)
        for (const c of asks) {
          let box = typing(EMPTY, "first", at(a));
          box = typing(box, "first and more", at(b));
          const { sent, out } = outlets(c);
          send(box, at(c), out);
          expect(sent.answers).toEqual([]);
          expect(sent.notes).toEqual(["first and more"]);
        }
  });

  test("an empty box sends nothing, and shows no line", () => {
    expect(route(EMPTY, at(3))).toBeUndefined();
    expect(cueOf(EMPTY, at(3), "Sylo")).toBeUndefined();
    expect(route(typing(EMPTY, "   ", at(3)), at(3))).toBeUndefined();
  });
});

describe("an answer begins only with the Answer action on the question's own block", () => {
  test("Answer turns the box into an answer for that question: shown as one, sent as one tied to the question, then a note again", () => {
    let box = typeLine(EMPTY, [{ text: "a note in progress", ask: 7 }]);
    box = answering(box, at(7));
    expect(modeOf(box, at(7))).toBe("answer");
    // the note's words stay apart: the box shows an empty answer
    expect(textOf(box, at(7))).toBe("");
    expect(cueOf(box, at(7), "Sylo")).toEqual({ mode: "answer", warn: false, words: "Your answer to the question above. Sylo tells them." });
    box = typing(box, "Thursday works", at(7));
    expect(route(box, at(7))).toEqual({ to: "answer", words: "Thursday works", ask: 7 });
    const { sent, out } = outlets(7);
    box = send(box, at(7), out);
    expect(sent).toEqual({ answers: [{ words: "Thursday works", ask: 7 }], notes: [] });
    expect(modeOf(box, at(7))).toBe("note");
    expect(textOf(box, at(7))).toBe("a note in progress");
    // the next line is a note, with the question still open
    box = typing(box, "next, privately", at(7));
    send(box, at(7), out);
    expect(sent.answers).toHaveLength(1);
    expect(sent.notes).toEqual(["next, privately"]);
  });

  test("there is nothing to answer when no question is open", () => {
    expect(modeOf(answering(EMPTY, at(undefined)), at(undefined))).toBe("note");
  });

  test("going back to a note keeps the words written for the answer, as part of the note", () => {
    let box = typeLine(EMPTY, [{ text: "mine", ask: 7 }]);
    box = typing(answering(box, at(7)), "Thursday", at(7));
    box = noteAgain(box, at(7));
    expect(modeOf(box, at(7))).toBe("note");
    expect(textOf(box, at(7))).toBe("mine Thursday");
  });
});

describe("the question goes while an answer is being written: nothing is lost, nothing reaches the business", () => {
  test("it closes: the words fall back into the note, kept, and the box says so; send is a note", () => {
    let box = typing(answering(EMPTY, at(7)), "Thursday works", at(7));
    expect(modeOf(box, at(undefined))).toBe("note");
    expect(textOf(box, at(undefined))).toBe("Thursday works");
    expect(cueOf(box, at(undefined), "Sylo")?.words).toBe("That question has passed. Your words are kept here as a private note to Sylo.");
    const { sent, out } = outlets(undefined);
    box = send(box, at(undefined), out);
    expect(sent).toEqual({ answers: [], notes: ["Thursday works"] });
    expect(box.note).toBe("");
  });

  test("another question takes its place: the answer is not an answer to it", () => {
    const box = typing(answering(EMPTY, at(7)), "Thursday", at(7));
    expect(modeOf(box, at(8))).toBe("note");
    expect(route(box, at(8))).toEqual({ to: "note", words: "Thursday" });
  });

  test("it closes and a new Answer is chosen on the next question: a fresh, empty answer for that one", () => {
    let box = typing(answering(EMPTY, at(7)), "Thursday", at(7));
    box = answering(box, at(8));
    expect(route(box, at(8))).toBeUndefined();
    box = typing(box, "Friday", at(8));
    expect(route(box, at(8))).toEqual({ to: "answer", words: "Friday", ask: 8 });
  });

  test("it closes between the screen and the send (the chat refuses): the words go to Sylo as a note and the box says so", () => {
    const box = typing(answering(EMPTY, at(7)), "Thursday works", at(7));
    const { sent, out } = outlets(8);
    const after = send(box, at(7), out);
    expect(sent).toEqual({ answers: [], notes: ["Thursday works"] });
    expect(after.answer).toBeNull();
    expect(cueOf(after, at(7), "Sylo")?.words).toBe("That question had passed. Your words went to Sylo as a private note.");
    // the next thing typed starts clean
    expect(cueOf(typing(after, "x", at(7)), at(7), "Sylo")?.words).toBe("Private note. Only Sylo hears this.");
  });

  test("a long answer the chat refuses is kept in the box as a note to shorten, never cut or sent", () => {
    const long = "a".repeat(NOTE_MAX + 20);
    const box = typing(answering(EMPTY, at(7)), long, at(7));
    const { sent, out } = outlets(8);
    const after = send(box, at(7), out);
    expect(sent).toEqual({ answers: [], notes: [] });
    expect(after.note).toBe(long);
    expect(cueOf(after, at(7), "Sylo")?.warn).toBe(true);
    expect(route(after, at(7))).toBeUndefined();
  });
});

describe("the call on screen changes: the words stay, as a note, and the box says so", () => {
  test("a note half typed on call a is a note for call b, kept, never aimed at b's question", () => {
    const box = typeLine(EMPTY, [{ text: "she has a dog", ask: undefined, call: "a" }]);
    expect(textOf(box, at(1, "b"))).toBe("she has a dog");
    expect(modeOf(box, at(1, "b"))).toBe("note");
    expect(cueOf(box, at(1, "b"), "Sylo")?.words).toBe("The call on screen changed. Your words are now a private note for this call.");
    const { sent, out } = outlets(1);
    send(box, at(1, "b"), out);
    expect(sent).toEqual({ answers: [], notes: ["she has a dog"] });
  });

  test("an answer written for question 1 of call a is not an answer to question 1 of call b", () => {
    const box = typing(answering(EMPTY, at(1, "a")), "Thursday", at(1, "a"));
    expect(modeOf(box, at(1, "b"))).toBe("note");
    expect(textOf(box, at(1, "b"))).toBe("Thursday");
    expect(route(box, at(1, "b"))).toEqual({ to: "note", words: "Thursday" });
    expect(cueOf(box, at(1, "b"), "Sylo")?.words).toMatch(/call on screen changed/);
  });

  test("coming back to call a before anything is typed, the box is as it was", () => {
    const box = typing(answering(EMPTY, at(1, "a")), "Thursday", at(1, "a"));
    expect(settle(box, at(1, "a"))).toBe(box);
    expect(modeOf(box, at(1, "a"))).toBe("answer");
  });

  test("an empty box on another call is just empty", () => {
    const box = typing(typing(EMPTY, "x", at(undefined, "a")), "", at(undefined, "a"));
    expect(cueOf(box, at(1, "b"), "Sylo")).toBeUndefined();
  });
});

describe("words over the limit are held and the box says so, never cut", () => {
  test("a paste over 500 characters into a note is kept whole and not sent until it is shortened", () => {
    const long = "b".repeat(NOTE_MAX + 40);
    let box = typing(EMPTY, long, at(undefined));
    expect(textOf(box, at(undefined))).toBe(long);
    expect(route(box, at(undefined))).toBeUndefined();
    expect(cueOf(box, at(undefined), "Sylo")?.words).toBe(`A note holds ${NOTE_MAX} characters, and this is longer. Shorten it to send it to Sylo.`);
    const { sent, out } = outlets(undefined);
    send(box, at(undefined), out);
    expect(sent.notes).toEqual([]);
    box = typing(box, "b".repeat(NOTE_MAX), at(undefined));
    expect(route(box, at(undefined))?.to).toBe("note");
  });

  test("an answer holds more than a note, up to its own limit", () => {
    const box = typing(answering(EMPTY, at(7)), "c".repeat(NOTE_MAX + 100), at(7));
    expect(route(box, at(7))?.to).toBe("answer");
    const over = typing(box, "c".repeat(ANSWER_MAX + 1), at(7));
    expect(route(over, at(7))).toBeUndefined();
    expect(cueOf(over, at(7), "Sylo")?.words).toBe(`That is over 1,000 characters. Shorten it to send the answer.`);
  });
});

describe("the call screen draws what the box says and decides nothing from the keyboard", () => {
  const source = ts.sys.readFile(filePathOf(new URL("./CallScreen.tsx", import.meta.url))) ?? "";
  const composerSource = ts.sys.readFile(filePathOf(new URL("./composer.ts", import.meta.url))) ?? "";

  test("a send is decided and delivered by the box (./composer.ts), never by whether a question is open when it is pressed", () => {
    const sendFn = source.slice(source.indexOf("const send = () => {"), source.indexOf("const ended = "));
    expect(sendFn).toMatch(/sendBox\(box, place,/);
    expect(sendFn).toMatch(/answer: \(words, ask\) => useCall\.getState\(\)\.answer\(place\.call, \{ words, ask \}\)/);
    expect(sendFn).toMatch(/tell: \(words\) => useCall\.getState\(\)\.tell\(words, place\.call\)/);
    expect(sendFn).not.toMatch(/card\.ask/);
    expect(source).toMatch(/cueOf\(box, place, sylo\)/);
  });

  test("nothing about focus, first characters or slicing picks the purpose or cuts the words", () => {
    expect(source).not.toMatch(/onFocus|onBlur|\.slice\(0, /);
    expect(composerSource).not.toMatch(/focus|\baim\b|firstChar/i);
    expect(source).toMatch(/const box = settle\(typed, place\)/);
  });

  test("the only way into an answer is the Answer action on the question's block", () => {
    expect(source).toMatch(/const answerHere = \(\) => \{[^}]*answering\(b, place\)/);
    expect(source).toMatch(/onPress=\{answering \? undefined : onAnswer\}/);
    expect(source).toMatch(/\{answering \? t`Answering below` : t`Type an answer`\}/);
    expect((source.match(/answering\(/g) ?? []).length).toBe(1);
  });

  test("a button's spoken name starts with the words it draws, so Voice Control and Voice Access can say them", () => {
    const pairs: [drawn: string, label: string][] = [
      ["Type an answer", "Type an answer"],
      ["Answering below", "Answering below"],
      ["Back to a note", "Back to a note"],
    ];
    for (const [drawn] of pairs) expect(source).toContain(drawn);
    expect(source).toMatch(/accessibilityLabel=\{answering \? t`Answering below` : t`Type an answer`\}/);
    expect(source).toMatch(/accessibilityLabel=\{t`Back to a note`\}/);
    // the longer meaning is in the hint, never the name
    expect(source).not.toMatch(/accessibilityLabel=\{?"(?:Answer in your own words|Answering in the box below|Back to a private note)/);
    expect(source).toMatch(/Answer in your own words\. Turns the box below into your answer to this question/);
  });

  test("the box's spoken name holds its drawn placeholder: it is named for what it shows, and the longer meaning is in the hint", () => {
    expect(source).toMatch(/placeholder=\{aimed === "answer" \? t`Your answer` : t`Tell \$\{sylo\} privately`\}/);
    expect(source).toMatch(/accessibilityLabel=\{aimed === "answer" \? t`Your answer to the question above` : t`Tell \$\{sylo\} privately`\}/);
    expect(source).not.toMatch(/`A private note for \$\{sylo\}`/);
  });

  const files = (ext: RegExp) =>
    ts.sys.readDirectory(filePathOf(new URL("./", import.meta.url)), [".ts", ".tsx"]).filter((f) => ext.test(f) && !/\.test\./.test(f));
  const read = (f: string) => ts.sys.readFile(f) ?? "";

  test("the screen is fitted to its measured room, with the box for your words pinned as the last child of the keyboard's column", () => {
    // the room is the column's own height; what each part wants is measured, and fitCallScreen (./stage.ts) says what each gets
    expect(source).toMatch(/fitCallScreen\(roomH - dockPad, measured\)/);
    expect(source).not.toMatch(/fitStage\(room \?\? /);
    expect(source).not.toContain("KeyboardAvoidingView");
    // the dock (the notices, the cue line, the box and Send, Listen in, End) is the room's last child and never shrinks
    expect(source).toMatch(/\{dock\}\s*<\/View>\s*<\/Animated\.View>/);
    expect(source).toMatch(/<Animated\.View style=\{\[styles\.dockPad, room\.dock\]\}/);
    expect(source).toMatch(/dockPad: \{ flexShrink: 0 \}/);
    // every part above it has no minimum height and clips or scrolls; nothing between the column and the dock has a fixed or minimum height
    expect(source).toMatch(/part: \{ flexShrink: 1, minHeight: 0, overflow: "hidden" \}/);
    expect(source).toMatch(/stage: \{[^}]*flexShrink: 1, minHeight: 0, overflow: "hidden"/);
    expect(source).toMatch(/captionArea: \{ flex: 1, minHeight: 0, overflow: "hidden"/);
    expect(source).toMatch(/askWrap: \{ flexShrink: 1, minHeight: 0, overflow: "hidden" \}/);
    const room = source.match(/\n\s+room: \{([^}]*)\}/)?.[1] ?? "";
    expect(room).toMatch(/minHeight: 0/);
    expect(room).not.toMatch(/(?<!min)[hH]eight/);
    // the question's room is a box of its own that scrolls, its head row outside it
    expect(source).toMatch(/<ScrollView\s+scrollEnabled=\{cut\}/);
    // the caption is whole lines of the newest words, not a scroll box, and the old floor is gone
    expect(source).not.toMatch(/<ScrollView style=\{styles\.captionBox\}/);
    expect(source).toMatch(/\{fit\.size > 0 \? <CallAvatar|\{stageFit\.size > 0 \? <CallAvatar size=\{stageFit\.size\}/);
  });

  test("a part with no room is laid out at its natural height all the same: out of the flow, never in a box of no height", () => {
    // Android lays a child of a box with no height out at no height, so the part reported 0, was drawn whole, reported its own height, was hidden, and so on
    // until React stopped it ("Maximum update depth exceeded", seen on the emulator with a note typed over a question). Out of the flow it keeps its height.
    expect(source).toMatch(/partInnerAway: \{ position: "absolute", left: 0, right: 0, top: 0 \}/);
    expect(source).toMatch(/style=\{\[styles\.partInner, !shown && styles\.partInnerAway\]\}/);
    // the question's panel is hidden the same way (it is measured while it is not drawn), and kept from the screen reader
    expect(source).toMatch(/style=\{fit\?\.ask && !fit\.ask\.shown \? styles\.partInnerAway : undefined\}/);
    expect(source).toMatch(/accessibilityElementsHidden=\{fit\?\.ask \? !fit\.ask\.shown : false\}/);
  });

  test("the keyboard is the chat's own lift on iOS and Android and the visual viewport on the web, and the dev keyboard never reaches a release build", () => {
    const native = read(filePathOf(new URL("./keyboard-room.ts", import.meta.url)));
    const web = read(filePathOf(new URL("./keyboard-room.web.ts", import.meta.url)));
    expect(native).toMatch(/from "\.\.\/chat\/KeyboardColumn"/);
    expect(native).toMatch(/useKeyboardLift\(\)/);
    expect(native).toMatch(/useComposerPad\(insets\.bottom \+ 12, 8\)/);
    expect(web).toMatch(/window\.visualViewport/);
    expect(web).toMatch(/Object\.keys\(\{ resize: 0, scroll: 0 \}\)/);
    expect(web).toMatch(/for \(const type of VIEWPORT_EVENTS\) vv\.addEventListener\(type, update\)/);
    expect(web).toMatch(/const dev = __DEV__ && simulated > 0/);
    expect(web).toMatch(/bottomPad\(\{ keyboard, insets \}\)/);
    expect(source).toMatch(/useKeyboardRoom\(insets, __DEV__ \? Number\(params\.kb\) \|\| 0 : 0\)/);
  });

  test("there is no floor under the caption, the button says Minimize, and 'needs you' is said once", () => {
    for (const f of files(/./)) {
      const text = read(f);
      expect(text, f).not.toContain("CAPTION_MIN");
      expect(text, f).not.toMatch(/minimis/i);
    }
    // the question's own head says who needs you and for how long; the stage's status line says what the call is doing
    expect(source.match(/t`\$\{sylo\} needs you`/g)?.length).toBe(1);
    expect(source).toMatch(/held\.call\.state === "asking"\s*\? t`They're holding`/);
    expect(source).toMatch(/label=\{t`Minimize`\}/);
  });

  test("a change of mode and a new notice are said aloud (iOS ignores the live region), and not on every key", () => {
    expect(source).toMatch(/announce\(saying\(last\.current, box, place, sylo\), \{ shownIn: "live-region" \}\)/);
    expect(source).toMatch(/\}, \[now\.mode, now\.notice\]\)/);
    expect(source).toMatch(/<SaidAloud box=\{box\} place=\{place\} sylo=\{sylo\} \/>/);
  });

  test("a quick reply names the question it answers", () => {
    expect(source).toMatch(/answer\(callId, \{ ask: ask\.id, reply: option \}\)/);
  });
});

describe("what is said aloud", () => {
  const say = (prev: Box, next: Box, place: Place) => saying(heardOf(prev, place), next, place, "Sylo");

  test("typing a note says nothing, and neither does more of the same", () => {
    const a = typing(EMPTY, "h", at(7));
    expect(say(EMPTY, a, at(7))).toBeUndefined();
    expect(say(a, typing(a, "hello", at(7)), at(7))).toBeUndefined();
  });

  test("turning the box into an answer says so, in the cue's words, and going back says it is a note again", () => {
    const note = typing(EMPTY, "mine", at(7));
    const answer = answering(note, at(7));
    expect(say(note, answer, at(7))).toBe("Your answer to the question above. Sylo tells them.");
    expect(say(answer, noteAgain(answer, at(7)), at(7))).toBe("Back to a private note. Only Sylo hears this.");
  });

  test("the question passing, the call changing and an answer sent as a note are each said once", () => {
    const writing = typing(answering(EMPTY, at(7)), "Thursday", at(7));
    expect(saying(heardOf(writing, at(7)), writing, at(undefined), "Sylo")).toBe(
      "That question has passed. Your words are kept here as a private note to Sylo.",
    );
    const moved = typing(EMPTY, "a dog", at(undefined, "a"));
    expect(saying(heardOf(moved, at(undefined, "a")), moved, at(undefined, "b"), "Sylo")).toBe(
      "The call on screen changed. Your words are now a private note for this call.",
    );
    const { out } = outlets(8);
    const told = send(writing, at(7), out);
    expect(say(writing, told, at(7))).toBe("That question had passed. Your words went to Sylo as a private note.");
    // said once: with the notice already heard, the same box says nothing more
    expect(saying(heardOf(told, at(7)), told, at(7), "Sylo")).toBeUndefined();
  });

  test("an answer sent in the usual way says the box is a note again", () => {
    const writing = typing(answering(EMPTY, at(7)), "Thursday", at(7));
    const { out } = outlets(7);
    expect(say(writing, send(writing, at(7), out), at(7))).toBe("Back to a private note. Only Sylo hears this.");
  });
});
