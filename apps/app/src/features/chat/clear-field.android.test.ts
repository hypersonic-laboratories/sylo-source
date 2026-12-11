/** An emptied Android field is cleared by the native command with the newest event count, so a key typed since the last render cannot make the field drop it as stale. */
import { expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { count: number; text: string | null; start: number; end: number }[]);
vi.mock("react-native/Libraries/Components/TextInput/AndroidTextInputNativeComponent", () => ({
  Commands: {
    setTextAndSelection: (_node: unknown, count: number, text: string | null, start: number, end: number) => {
      sent.push({ count, text, start, end });
    },
  },
}));

const { clearField } = await import("./clear-field.android");

it("clears with the newest event count and never calls the field's own clear", () => {
  const field = { clear: vi.fn() };
  clearField(field as never);
  expect(sent).toEqual([{ count: 2147483647, text: "", start: 0, end: 0 }]);
  expect(field.clear).not.toHaveBeenCalled();
});
