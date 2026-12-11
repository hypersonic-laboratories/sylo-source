// Sparks and other counts as the Settings screens and the Hub say them; pure, so a test of a screen's words reads it without the stores.

/**
 * "250M", "1.25B", "24.5M", "980K": three significant digits at most, rounded down (what's left is
 * never overstated), trailing zeros dropped.
 */
export function amount(n: number): string {
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [v, u] of units) {
    if (n >= v) {
      const x = n / v;
      const s = x >= 100 ? Math.floor(x) : x >= 10 ? Math.floor(x * 10) / 10 : Math.floor(x * 100) / 100;
      return `${s}${u}`;
    }
  }
  return Math.floor(n).toString();
}
