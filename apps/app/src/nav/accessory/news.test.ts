import { describe, expect, test } from "vitest";

import { newsLine } from "./news";

describe("the News line when a turn ends while you are elsewhere", () => {
  test("counts the cards it brought, one as one", () => {
    expect(newsLine({ cards: [{}, {}, {}, {}] } as never)).toBe("Done: 4 options to compare");
    expect(newsLine({ cards: [{}] } as never)).toBe("Done: 1 option to compare");
  });

  test("without cards, a new reply", () => {
    expect(newsLine({} as never)).toBe("Done: a new reply in Chat");
    expect(newsLine({ cards: [] } as never)).toBe("Done: a new reply in Chat");
  });
});
