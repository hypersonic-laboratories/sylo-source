/**
 * The Hub's small line icons, drawn as the mockups draw them (apps/hub's design: 24-unit and 16-unit boxes, rounded caps). Each takes the colour it is in.
 */
import Svg, { Circle, Path, Rect } from "react-native-svg";

type P = { size?: number; color: string };

export function ChevronLeft({ color }: { color: string }) {
  return (
    <Svg width={12} height={20} viewBox="0 0 12 20">
      <Path d="M10 2 2 10l8 8" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ChevronRight({ color }: { color: string }) {
  return (
    <Svg width={12} height={20} viewBox="0 0 12 20">
      <Path d="m2 2 8 8-8 8" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function SearchIcon({ size = 18, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={10.5} cy={10.5} r={6.6} fill="none" stroke={color} strokeWidth={2.1} />
      <Path d="m15.6 15.6 5 5" stroke={color} strokeWidth={2.1} strokeLinecap="round" />
    </Svg>
  );
}

/** Two dashes, as the sidebar's ≡ draws it. */
export function MenuIcon({ size = 18, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M4.5 9h15M4.5 15h15" fill="none" stroke={color} strokeWidth={2.1} strokeLinecap="round" />
    </Svg>
  );
}

export function CloseIcon({ size = 14, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 14 14">
      <Path d="M2 2l10 10M12 2 2 12" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
    </Svg>
  );
}

export function ShareIcon({ color }: { color: string }) {
  return (
    <Svg width={20} height={22} viewBox="0 0 20 22">
      <Path d="M10 14V2M5.5 6 10 1.5 14.5 6" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
      <Path
        d="M6 9H4.5A2.5 2.5 0 0 0 2 11.5v7A2.5 2.5 0 0 0 4.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-7A2.5 2.5 0 0 0 15.5 9H14"
        fill="none"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function SealIcon({ size = 16, color, tick = "#fff" }: P & { tick?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Path
        d="M8 1.2 9.6 2.5l2-.2.6 1.9 1.8.9-.4 2 .9 1.8-1.5 1.4-.1 2-2 .3-1.2 1.6L8 13.4l-1.7.8-1.2-1.6-2-.3-.1-2-1.5-1.4.9-1.8-.4-2 1.8-.9.6-1.9 2 .2Z"
        fill={color}
      />
      <Path d="m5.4 7.8 1.8 1.8 3.4-3.4" fill="none" stroke={tick} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function CodeIcon({ size = 16, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Path d="M5.5 4 1.8 8l3.7 4M10.5 4l3.7 4-3.7 4" fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function LockIcon({ size = 16, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Rect x={3} y={7} width={10} height={7.5} rx={2} fill="none" stroke={color} strokeWidth={1.6} />
      <Path d="M5.3 7V5.2a2.7 2.7 0 0 1 5.4 0V7" fill="none" stroke={color} strokeWidth={1.6} />
    </Svg>
  );
}

export function CheckIcon({ size = 16, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Path d="m3 8.5 3.2 3.2L13 4.8" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function GlobeIcon({ size = 16, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={8.5} fill="none" stroke={color} strokeWidth={1.8} />
      <Path
        d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.2 3.4 8.5S14.4 18.1 12 20.5C9.6 18.1 8.6 15.3 8.6 12S9.6 5.9 12 3.5Z"
        fill="none"
        stroke={color}
        strokeWidth={1.6}
      />
    </Svg>
  );
}

export function BrowserIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={3} y={4.5} width={18} height={15} rx={3} fill="none" stroke={color} strokeWidth={1.8} />
      <Path d="M3 9.5h18" stroke={color} strokeWidth={1.8} />
      <Circle cx={6.4} cy={7} r={0.9} fill={color} />
      <Circle cx={9.2} cy={7} r={0.9} fill={color} />
    </Svg>
  );
}

export function PlugIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M9 3v5M15 3v5M6.5 8h11v3.2a5.5 5.5 0 0 1-11 0V8ZM12 16.7V21"
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ArrowUp({ size = 18, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function BookmarkIcon({ size = 20, color, filled = false }: P & { filled?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M7 3.8h10a1.2 1.2 0 0 1 1.2 1.2v15.2l-6.2-4.3-6.2 4.3V5A1.2 1.2 0 0 1 7 3.8Z"
        fill={filled ? color : "none"}
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function PinIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M9 3h6l-1 6 3.5 3.5v1.5h-11v-1.5L10 9Z" fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
      <Path d="M12 14v7" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

export function SparkIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 3.5c.6 3.9 2.6 5.9 6.5 6.5-3.9.6-5.9 2.6-6.5 6.5-.6-3.9-2.6-5.9-6.5-6.5 3.9-.6 5.9-2.6 6.5-6.5Z"
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      <Path d="M18.5 15.5c.3 1.7 1.1 2.5 2.8 2.8-1.7.3-2.5 1.1-2.8 2.8-.3-1.7-1.1-2.5-2.8-2.8 1.7-.3 2.5-1.1 2.8-2.8Z" fill={color} />
    </Svg>
  );
}

export function TrashIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M4 6.5h16M9.5 6.5V4.8c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v1.7M6.2 6.5l.9 12.2a2 2 0 0 0 2 1.8h5.8a2 2 0 0 0 2-1.8l.9-12.2"
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** A return arrow, turned back on itself: "go back to what you had" (not a bin, which reads as deleting). */
export function UndoIcon({ size = 20, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M9 5 4.5 9.5 9 14" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/** The external-link mark: a box with an arrow leaving its corner, for what opens outside Sylo. */
export function OutIcon({ size = 16, color }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
