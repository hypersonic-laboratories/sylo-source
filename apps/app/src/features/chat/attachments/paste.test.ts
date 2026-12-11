import { describe, expect, it, vi } from "vitest";

import { type Carried, dragCarriesFiles, filesIn, listenForFiles, namePasted, pastedFiles } from "./paste";

const png = (name = "image.png", bytes = 4) => new File([new Uint8Array(bytes)], name, { type: "image/png" });
const pdf = (name = "plan.pdf") => new File([new Uint8Array(8)], name, { type: "application/pdf" });

/** A clipboard as a browser fills it: `files`, `items` and the text it holds. */
function clipboard(parts: { files?: File[]; items?: File[]; text?: string; html?: string }): Carried {
  const text = new Map<string, string>();
  if (parts.text !== undefined) text.set("text/plain", parts.text);
  if (parts.html !== undefined) text.set("text/html", parts.html);
  return {
    files: parts.files ?? [],
    items: [
      ...(parts.items ?? []).map((file) => ({ kind: "file", getAsFile: () => file })),
      ...[...text.keys()].map((type) => ({ kind: "string", getAsFile: () => null, type })),
    ],
    types: [...(parts.files?.length || parts.items?.length ? ["Files"] : []), ...text.keys()],
    getData: (type: string) => text.get(type) ?? "",
  };
}

/** The composer's column, as a page has it: an event target with the paste and the drop sent at it. */
function composer(take: "paste" | "drop" | "both" = "both") {
  const column = new EventTarget();
  const taken = vi.fn<(files: File[], event: Event) => void>();
  const stop = listenForFiles(column, taken, take);
  const send = (type: string, key: "clipboardData" | "dataTransfer", data: Carried | null) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { [key]: data });
    column.dispatchEvent(event);
    return event;
  };
  return {
    taken,
    stop,
    column,
    paste: (data: Carried | null) => send("paste", "clipboardData", data),
    over: (data: Carried) => send("dragover", "dataTransfer", data),
    drop: (data: Carried) => send("drop", "dataTransfer", data),
  };
}

describe("what a paste carries", () => {
  it("finds a picture off the clipboard, and it is named for what it is", () => {
    const { taken, paste } = composer();
    const event = paste(clipboard({ files: [png()], items: [png()] }));
    expect(event.defaultPrevented).toBe(true);
    expect(taken).toHaveBeenCalledOnce();
    const [files] = taken.mock.calls[0] ?? [[]];
    expect(files.map((file) => [file.name, file.type])).toEqual([["Pasted image.png", "image/png"]]);
  });

  it("finds several pictures, numbered, each counted once however the browser lists them", () => {
    const both = [png("image.png", 1), png("image.png", 2), png("image.png", 3)];
    const { taken, paste } = composer();
    paste(clipboard({ files: both, items: both }));
    expect(taken.mock.calls[0]?.[0].map((file) => [file.name, file.size])).toEqual([
      ["Pasted image 1.png", 1],
      ["Pasted image 2.png", 2],
      ["Pasted image 3.png", 3],
    ]);
  });

  it("reads a browser that lists the picture in its items alone", () => {
    expect(filesIn(clipboard({ items: [png()] })).map((file) => file.size)).toEqual([4]);
  });

  it("finds a file copied from a folder, keeps its own name, and leaves the name text it comes with out of the field", () => {
    const { taken, paste } = composer();
    const event = paste(clipboard({ files: [pdf()], text: "plan.pdf" }));
    expect(event.defaultPrevented).toBe(true);
    expect(taken.mock.calls[0]?.[0].map((file) => [file.name, file.type])).toEqual([["plan.pdf", "application/pdf"]]);
  });

  it("keeps a picture's own name when it has one, and a file and a picture pasted together arrive together", () => {
    const { taken, paste } = composer();
    paste(clipboard({ files: [png("holiday.png"), png("image.png"), pdf()] }));
    expect(taken.mock.calls[0]?.[0].map((file) => file.name)).toEqual(["holiday.png", "Pasted image.png", "plan.pdf"]);
  });

  it("leaves a paste of words alone, for the browser to put in the field", () => {
    const { taken, paste } = composer();
    const event = paste(clipboard({ text: "see you at six" }));
    expect(event.defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
  });

  it("leaves a paste with nothing in it, or no clipboard, alone", () => {
    const { taken, paste } = composer();
    expect(paste(clipboard({})).defaultPrevented).toBe(false);
    expect(paste(null).defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
  });

  it("pastes cells copied from a sheet as their text, not as the picture of them", () => {
    const { taken, paste } = composer();
    const event = paste(clipboard({ files: [png()], text: "a\tb\n1\t2", html: "<table><tr><td>a</td><td>b</td></tr></table>" }));
    expect(event.defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
    expect(pastedFiles(clipboard({ files: [png()], html: "<img src=x>", text: "" })).length).toBe(1);
  });

  it("takes a picture copied off a web page, which comes with its markup", () => {
    expect(pastedFiles(clipboard({ files: [png()], html: '<img src="https://example.com/a.png">' })).length).toBe(1);
  });

  it("stops listening when asked", () => {
    const { taken, paste, stop } = composer();
    stop();
    expect(paste(clipboard({ files: [png()] })).defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
  });
});

describe("naming what was pasted", () => {
  it("names by type, numbers only when there is more than one, and leaves a file that has a name", () => {
    const jpeg = new File([new Uint8Array(1)], "", { type: "image/jpeg" });
    expect(namePasted([jpeg]).map((file) => file.name)).toEqual(["Pasted image.jpg"]);
    expect(namePasted([jpeg, jpeg]).map((file) => file.name)).toEqual(["Pasted image 1.jpg", "Pasted image 2.jpg"]);
    expect(namePasted([pdf("image.pdf")]).map((file) => file.name)).toEqual(["image.pdf"]);
  });
});

describe("what is dropped on the composer", () => {
  it("accepts a drag of files and takes the files it is dropped with", () => {
    const { taken, over, drop } = composer();
    const data = clipboard({ files: [png("shot.png"), pdf()] });
    expect(dragCarriesFiles(data)).toBe(true);
    expect(over(data).defaultPrevented).toBe(true);
    expect(drop(data).defaultPrevented).toBe(true);
    expect(taken.mock.calls[0]?.[0].map((file) => file.name)).toEqual(["shot.png", "plan.pdf"]);
  });

  it("leaves a drag of words or a link to the browser", () => {
    const { taken, over, drop } = composer();
    const data = clipboard({ text: "https://example.com" });
    expect(dragCarriesFiles(data)).toBe(false);
    expect(over(data).defaultPrevented).toBe(false);
    expect(drop(data).defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
  });
});

describe("the chat page takes the drop, the composer's column the paste", () => {
  it("a page listener claims a drag of files over any part of it and takes the drop, but not a paste", () => {
    const { taken, over, drop, paste } = composer("drop");
    const data = clipboard({ files: [png("shot.png")] });
    expect(over(data).defaultPrevented).toBe(true);
    expect(drop(data).defaultPrevented).toBe(true);
    expect(taken).toHaveBeenCalledOnce();
    expect(paste(clipboard({ files: [png()], items: [png()] })).defaultPrevented).toBe(false);
    expect(taken).toHaveBeenCalledOnce();
  });

  it("the column listener takes a paste, and leaves the drag to the page (one drop is one staging)", () => {
    const { taken, over, drop, paste } = composer("paste");
    const data = clipboard({ files: [png("shot.png")] });
    expect(over(data).defaultPrevented).toBe(false);
    expect(drop(data).defaultPrevented).toBe(false);
    expect(taken).not.toHaveBeenCalled();
    expect(paste(clipboard({ files: [png()], items: [png()] })).defaultPrevented).toBe(true);
    expect(taken).toHaveBeenCalledOnce();
  });

  it("a page listener leaves a drag of words alone, and tells the file's event to the one that takes it", () => {
    const { taken, over, drop } = composer("drop");
    expect(over(clipboard({ text: "words" })).defaultPrevented).toBe(false);
    drop(clipboard({ files: [pdf()] }));
    expect(taken.mock.calls[0]?.[1]).toBeInstanceOf(Event);
  });
});
