// From sylo3-rs app/src/features/thread/renderCount.ts @ fe58b765
/**
 * A render counter for measuring, off unless a harness sets `globalThis.__rsRenders = {}` before the app loads (a headless
 * browser's init script). Costs one property read per render when off.
 */
export function countRender(name: string): void {
  const g = globalThis as { __rsRenders?: Record<string, number> };
  if (g.__rsRenders) g.__rsRenders[name] = (g.__rsRenders[name] ?? 0) + 1;
}
