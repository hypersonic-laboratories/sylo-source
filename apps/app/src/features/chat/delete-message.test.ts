import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  askDelete,
  cancelDelete,
  canDelete,
  confirmDelete,
  DELETE_BODY,
  DELETE_BODY_WITH_FILES,
  DELETE_TITLE,
  deleteBody,
  deleteItems,
  useDeleteAsk,
} from "./delete-message";
import { useDeletedMessages } from "./deleted-quote";

beforeEach(() => {
  cancelDelete();
  useDeletedMessages.setState({ list: [], heard: [], local: [] });
});

const mine = { id: "p:c-1", text: "Which one is cheapest?", seq: 4 };

describe("the Delete item", () => {
  it("is offered for a message in your Sylo's record on a connection that takes it, the person's or Sylo's alike", () => {
    expect(canDelete({ seq: 4 }, true)).toBe(true);
    expect(deleteItems(mine, true).map((item) => item.key)).toEqual(["delete"]);
    expect(deleteItems({ id: "s:m-2", text: "Two near you.", seq: 2 }, true)).toHaveLength(1);
  });

  it("is red, and says only Delete", () => {
    expect(deleteItems(mine, true)[0]).toMatchObject({ label: "Delete", danger: true });
  });

  it("is left out for a message with no seq yet (being sent or written), and when the connection can't take it", () => {
    expect(deleteItems({ id: "p:c-2", text: "Sending…" }, true)).toEqual([]);
    expect(deleteItems(mine, false)).toEqual([]);
    expect(canDelete({ seq: 0 }, true)).toBe(false);
    expect(canDelete({ seq: 1.5 }, true)).toBe(false);
  });

  it("asks once, in words that name no assistant", () => {
    expect(DELETE_TITLE()).toBe("Delete message?");
    expect(DELETE_BODY()).toBe("This removes it from your Sylo's memory and from all your devices. This can't be undone.");
    expect(DELETE_BODY().toLowerCase()).not.toContain("assistant");
  });

  it("names Drive when the message carries pictures or files, and only then", () => {
    expect(deleteBody(undefined)).toBe(DELETE_BODY());
    expect(deleteBody(0)).toBe(DELETE_BODY());
    expect(deleteBody(2)).toBe(DELETE_BODY_WITH_FILES());
    expect(DELETE_BODY_WITH_FILES()).toMatch(/leave your Drive/u);
    expect(DELETE_BODY_WITH_FILES().toLowerCase()).not.toMatch(/assistant|agent|bot\b/u);
  });

  it("keeps how many it carries for the confirm", () => {
    askDelete({ id: "a", text: "x", seq: 4, attached: 2 });
    expect(useDeleteAsk.getState().ask).toMatchObject({ seq: 4, attached: 2 });
    askDelete({ id: "b", text: "y", seq: 5 });
    expect(useDeleteAsk.getState().ask?.attached).toBeUndefined();
    cancelDelete();
  });
});

describe("confirming", () => {
  it("opens the confirm on Delete, and Cancel closes it without sending", () => {
    const send = vi.fn();
    deleteItems(mine, true)[0]?.run();
    expect(useDeleteAsk.getState().ask).toMatchObject({ seq: 4 });
    cancelDelete();
    expect(useDeleteAsk.getState().ask).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(useDeletedMessages.getState().list).toEqual([]);
  });

  it("sends the seq, remembers the words for the replies that quote them, and closes", () => {
    const send = vi.fn();
    askDelete(mine);
    confirmDelete(send);
    expect(send).toHaveBeenCalledWith(4);
    expect(useDeleteAsk.getState().ask).toBeNull();
    expect(useDeletedMessages.getState().list).toEqual([{ words: "Which one is cheapest?" }]);
  });

  it("remembers a wordless message as what it was", () => {
    askDelete({ id: "p:c-3", text: "", quoteAs: "Photo", seq: 6 });
    confirmDelete(() => undefined);
    expect(useDeletedMessages.getState().list).toEqual([{ words: "Photo" }]);
  });

  it("does nothing when nothing is asked", () => {
    const send = vi.fn();
    confirmDelete(send);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Delete on a reply joined from old split messages", () => {
  it("sends every message it is made of, and a single message still sends one", () => {
    const send = vi.fn();
    askDelete({ id: "s:2", text: "A.\n\nB.\n\nC.", seq: 2, seqs: [2, 3, 4] });
    confirmDelete(send);
    expect(send.mock.calls).toEqual([[2], [3], [4]]);
    const one = vi.fn();
    askDelete({ id: "s:9", text: "Hi.", seq: 9 });
    confirmDelete(one);
    expect(one.mock.calls).toEqual([[9]]);
  });
});
