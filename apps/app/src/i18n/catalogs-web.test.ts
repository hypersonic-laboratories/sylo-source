// The web's catalogs (./catalogs.web.ts): a Korean or Spanish chunk that comes back without its messages (a stale deploy answers a gone chunk with the page's
// HTML) is a failed download, never a language with no words.
import { describe, expect, it, vi } from "vitest";

vi.mock("./catalog-ko", () => ({}));
vi.mock("./catalog-es", () => ({ messages: {} }));

describe("a web catalog chunk", () => {
  // breaks when an empty chunk is taken as the catalog: the app shows Korean with no messages (raw ids in production)
  it("with no messages is a failed download", async () => {
    const { catalogOf } = await import("./catalogs.web");
    await expect(catalogOf("ko")).rejects.toThrow();
    await expect(catalogOf("es")).rejects.toThrow();
    expect(Object.keys(catalogOf("en")).length).toBeGreaterThan(1000);
  });
});
