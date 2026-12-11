// The picker's line for a computer that did not answer, as each language draws it: a line missing from a catalog is drawn as its message id (a short code), which
// is what the sheet showed before the catalogs had it.
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@/i18n";
import { didntAnswerWords } from "./model";

afterEach(() => setLocale("en"));

describe("the words for a computer that did not answer", () => {
  it("read as words in English, Spanish and Korean, never as a message id", () => {
    expect(didntAnswerWords("Bison")).toBe("Bison didn't answer yet.");
    setLocale("es");
    expect(didntAnswerWords("Bison")).toBe("Bison aún no ha respondido.");
    setLocale("ko");
    expect(didntAnswerWords("Bison")).toBe("Bison에서 아직 응답이 없어요.");
  });
});
