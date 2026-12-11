/**
 * The web shell's small glyphs, drawn inline (the sidebar's ≡, the menu's rows, close and send): in
 * the tab glyphs' hand (a 24-unit box, a 1.75 stroke with round caps and joins; sylo-nav.ts), so the
 * sidebar reads as one set, and never a font that arrives a moment late and pops in.
 *
 *   <Icon d={ICON.menu} size={24} />     // currentColor: the parent's ink
 */
const GEAR_TEETH = 8;

/** A gear's outline: eight square teeth on a ring, and its hole (built, not hand-drawn, so it's even). */
function gear(): string {
  const p = (r: number, deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(12 + r * Math.cos(a)).toFixed(2)} ${(12 + r * Math.sin(a)).toFixed(2)}`;
  };
  const [rOut, rIn, tip, base] = [9.75, 7.4, 8.5, 13];
  let d = "";
  for (let i = 0; i < GEAR_TEETH; i++) {
    const c = (i * 360) / GEAR_TEETH - 90;
    const next = ((i + 1) * 360) / GEAR_TEETH - 90;
    d += `${i === 0 ? "M" : "L"}${p(rIn, c - base)} L${p(rOut, c - tip)} A${rOut} ${rOut} 0 0 1 ${p(rOut, c + tip)} L${p(rIn, c + base)} A${rIn} ${rIn} 0 0 1 ${p(rIn, next - base)} `;
  }
  // the hole: two half arcs (a circle, r 3)
  return `${d}Z M15 12 A3 3 0 1 1 9 12 A3 3 0 1 1 15 12 Z`;
}

export const ICON = {
  /** ≡ as two dashes (the founder's word): the sidebar's menu. */
  menu: "M5 9.25h14M5 14.75h14",
  keyboard:
    "M5.25 6h13.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5H5.25a2.5 2.5 0 0 1-2.5-2.5v-7A2.5 2.5 0 0 1 5.25 6zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M7 13.75h.01M17 13.75h.01M10 14h4",
  /** Report an issue: a flag on its pole. */
  flag: "M5.5 21V4.5M5.5 5h12.25l-2.5 3.75 2.5 3.75H5.5",
  settings: gear(),
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  phone: "M8.5 2.75h7a2 2 0 0 1 2 2v14.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2zM10.75 18h2.5",
  send: "M12 18.5V5.5M6.5 11L12 5.5l5.5 5.5",
} as const;

export function Icon({ d, size = 24, stroke = 1.75 }: { d: string; size?: number; stroke?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}
