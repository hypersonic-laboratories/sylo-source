/**
 * Worklet captures: a function handed to the JS thread from a worklet (`scheduleOnRN(fn)`, `runOnJS(fn)`) must already exist where the
 * worklet is written. The worklets Babel plugin turns each worklet into a factory called right where it stands, during render, and the
 * factory copies every name the worklet uses at that moment. A `const` declared further down the component is still undefined then (the
 * preset compiles `const` to `var`, so nothing throws), the worklet keeps that undefined forever, and `scheduleOnRN(undefined)` is a
 * native crash: no JS error, no error boundary, the app just closes. The chat's keyboard handler did exactly that after every message.
 *
 *   lateWorkletCaptures(source)   // [{ name: "settledAtEnd", line: 177, declaredAt: 297 }] when a worklet hands over a later const
 *
 * Pure (text in, findings out); tools/src/worklet-captures.test.ts sweeps the app with it. It reads names, not scopes: a name passed on
 * a line before the same file's `const name =` / `let name =` is reported, which is what a factory call at render would capture as
 * undefined. Function declarations are hoisted with their bodies, so they are never late.
 */

/** A name handed to the JS thread above its own declaration. Lines are 1-based. */
export type LateCapture = { readonly name: string; readonly line: number; readonly declaredAt: number };

const HANDED_OVER = /\b(?:scheduleOnRN|runOnJS)\(\s*([A-Za-z_$][\w$]*)/g;

/** Every name a worklet in `source` hands to the JS thread before the line that declares it. */
export function lateWorkletCaptures(source: string): LateCapture[] {
  const lines = source.split("\n");
  const found: LateCapture[] = [];
  lines.forEach((text, index) => {
    for (const match of text.matchAll(HANDED_OVER)) {
      const name = match[1];
      if (name === undefined) {
        continue;
      }
      const declaration = new RegExp(`\\b(?:const|let)\\s+${name.replace(/\$/g, "\\$")}\\s*[=:]`);
      const declaredAt = lines.findIndex((each) => declaration.test(each));
      if (declaredAt > index) {
        found.push({ name, line: index + 1, declaredAt: declaredAt + 1 });
      }
    }
  });
  return found;
}
