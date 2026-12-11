// The language runtime when a catalog is downloaded, as the web's Korean and Spanish are (./catalogs.web.ts): the app stays in the language it shows until the
// catalog is in, shows the last language asked for, and asks again after a download that failed.
import { beforeEach, describe, expect, it, vi } from "vitest";

const downloads = vi.hoisted(() => ({ waiting: [] as { locale: string; resolve: (m: object) => void; reject: (e: Error) => void }[] }));

vi.mock("./catalogs", () => ({
  catalogOf: (locale: string) =>
    locale === "en"
      ? { hello: ["Hello"] }
      : new Promise((resolve, reject) => {
          downloads.waiting.push({ locale, resolve, reject });
        }),
}));

async function fresh() {
  vi.resetModules();
  downloads.waiting.length = 0;
  return await import("./index");
}

/** Lets the download's callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a downloaded catalog", () => {
  beforeEach(() => {
    downloads.waiting.length = 0;
  });

  it("is shown once it is in, and the app reads English until then", async () => {
    const { i18n, setLocale, hasLocale } = await fresh();
    setLocale("ko");
    expect(i18n.locale).toBe("en");
    expect(i18n._("hello")).toBe("Hello");
    expect(hasLocale("ko")).toBe(false);
    downloads.waiting[0]?.resolve({ hello: ["안녕하세요"] });
    await settle();
    expect(hasLocale("ko")).toBe(true);
    expect(i18n.locale).toBe("ko");
    expect(i18n._("hello")).toBe("안녕하세요");
  });

  it("is kept but not shown when another language was asked for meanwhile", async () => {
    const { i18n, setLocale } = await fresh();
    setLocale("ko");
    setLocale("es");
    expect(downloads.waiting.map((d) => d.locale)).toEqual(["ko", "es"]);
    downloads.waiting[1]?.resolve({ hello: ["Hola"] });
    await settle();
    expect(i18n.locale).toBe("es");
    downloads.waiting[0]?.resolve({ hello: ["안녕하세요"] });
    await settle();
    expect(i18n.locale).toBe("es");
    setLocale("ko");
    expect(i18n.locale).toBe("ko");
  });

  it("is asked for once while it downloads, and again after a download that failed", async () => {
    const { i18n, setLocale, loadLocale } = await fresh();
    setLocale("es");
    void loadLocale("es");
    expect(downloads.waiting).toHaveLength(1);
    downloads.waiting[0]?.reject(new Error("offline"));
    await settle();
    expect(i18n.locale).toBe("en");
    setLocale("es");
    expect(downloads.waiting).toHaveLength(2);
    downloads.waiting[1]?.resolve({ hello: ["Hola"] });
    await settle();
    expect(i18n.locale).toBe("es");
  });
});
