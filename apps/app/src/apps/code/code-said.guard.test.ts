import { ATTACHED_ALONE, NOTE_HEAD, withoutNote } from "@sylo/protocol/client/remote-said";
import { expect, test } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

// The host writes the note (attach.rs `words`) and the protocol package takes it off a transcript line (`withoutNote`): two halves of one format that live in two
// languages. This reads the host's source, so the day either side changes without the other the test fails and not the person's thread.
const attach = fs.readFileSync(new URL("../../../../desktop/src-tauri/host-core/src/code/attach.rs", import.meta.url), "utf8");
const words = attach.slice(attach.indexOf("pub fn words("), attach.indexOf("#[cfg(test)]"));

test("the host's note about files starts with the head withoutNote knows, after one blank line", () => {
  // The sentence is a constant of attach.rs: `words` starts the note with it, and the computer's own classifier cuts the note by it (`without_note`).
  expect(attach).toContain(`const NOTE_LEAD: &str = "\\n\\n${NOTE_HEAD}";`);
  expect(words).toContain("String::from(NOTE_LEAD)");
});

test("the host lists each file as '- <path> (kind)' on a line of its own, and the kinds are picture, PDF and file", () => {
  expect(words).toContain('text.push_str(&format!("\\n- {} ({what})", file.path.display()));');
  expect([...words.matchAll(/Kind::\w+ => "([^"]+)"/gu)].map((each) => each[1])).toEqual(["picture", "PDF", "file"]);
});

test("a note built the way the host builds it is taken off", () => {
  const note = `\n\n${NOTE_HEAD}\n- /a/b (picture)\n- /a/c (PDF)\n- /a/d (file)`;
  expect(withoutNote(`hello${note}`)).toEqual({ words: "hello", files: 3 });
});

// A send of pictures with no words (capability remote_attach_alone): the computer still refuses an empty turn and the released ones stay as they are, so the edge
// gives it one fixed line, and `withoutNote` takes that line off with the note. The line lives in the protocol package, once; nothing else spells it.
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

test("the computer still refuses empty words, which is why the edge supplies the lead and the host changes nothing", () => {
  expect(read("../../../../desktop/src-tauri/host-core/src/code/sessions.rs")).toContain("if text.trim().is_empty() || text.chars().count() > MAX_TEXT");
  for (const path of [
    "../../../../desktop/src-tauri/host-core/src/code/attach.rs",
    "../../../../desktop/src-tauri/host-core/src/code/sessions.rs",
    "../../../../desktop/src-tauri/host-core/src/ops.rs",
  ]) {
    expect(read(path), path).not.toContain(ATTACHED_ALONE);
  }
});

test("the lead is spelled in the protocol package once, and the edge and the app name it, never spell it", () => {
  const said = read("../../../../../packages/protocol/src/client/remote-said.ts");
  expect(said.split(JSON.stringify(ATTACHED_ALONE)).length - 1).toBe(1);
  const edge = read("../../../../edge/src/remote.ts");
  expect(edge).toContain('import { ATTACHED_ALONE } from "@sylo/protocol/client/remote-said";');
  expect(edge).toMatch(/text: ATTACHED_ALONE/);
  expect(edge).not.toContain(ATTACHED_ALONE);
  for (const file of [
    "store.ts",
    "sent.ts",
    "model.ts",
    "harness.ts",
    "live.ts",
    "CodeComposer.tsx",
    "thread/ThreadView.tsx",
    "thread/Row.tsx",
    "thread/items.ts",
  ]) {
    expect(read(`./${file}`), file).not.toContain(ATTACHED_ALONE);
  }
});

test("a lead and a note built the way the edge and the host build them are taken off, and the lead alone is not", () => {
  const note = `\n\n${NOTE_HEAD}\n- /a/b (picture)`;
  expect(withoutNote(`${ATTACHED_ALONE}${note}`)).toEqual({ words: "", files: 1 });
  expect(withoutNote(ATTACHED_ALONE)).toEqual({ words: ATTACHED_ALONE, files: 0 });
});
