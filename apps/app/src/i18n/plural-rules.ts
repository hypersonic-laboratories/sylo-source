/**
 * `Intl.PluralRules` for runtimes without it. Hermes ships no PluralRules, and every plural message (Lingui reads it through `new Intl.PluralRules`)
 * threw there. The app's languages need only: English one/other (ordinal one/two/few/other), Spanish one/many/other (many: whole millions), Korean other.
 */
type Category = "zero" | "one" | "two" | "few" | "many" | "other";

class ShimPluralRules {
  readonly #locale: string;
  readonly #ordinal: boolean;

  constructor(locales?: string | readonly string[], options?: { readonly type?: "cardinal" | "ordinal" }) {
    this.#locale = (Array.isArray(locales) ? locales[0] : (locales as string | undefined)) ?? "en";
    this.#ordinal = options?.type === "ordinal";
  }

  select(n: number): Category {
    if (this.#locale.startsWith("ko")) return "other";
    if (this.#locale.startsWith("es")) return this.#ordinal ? "other" : n === 1 ? "one" : n !== 0 && n % 1_000_000 === 0 ? "many" : "other";
    if (!this.#ordinal) return n === 1 ? "one" : "other";
    const ten = n % 10;
    const hundred = n % 100;
    if (ten === 1 && hundred !== 11) return "one";
    if (ten === 2 && hundred !== 12) return "two";
    if (ten === 3 && hundred !== 13) return "few";
    return "other";
  }

  resolvedOptions() {
    return { locale: this.#locale };
  }

  static supportedLocalesOf(locales?: string | readonly string[]): string[] {
    return locales === undefined ? [] : typeof locales === "string" ? [locales] : [...locales];
  }
}

export function installPluralRules(): void {
  if (typeof Intl === "object" && typeof Intl.PluralRules !== "function") {
    (Intl as unknown as { PluralRules: unknown }).PluralRules = ShimPluralRules;
  }
}
