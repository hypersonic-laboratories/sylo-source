/**
 * The icon of a device, a browser or an extension in Devices: what it is, at a glance. A phone, a Mac, a PC, a terminal, Safari and the extension
 * are the symbol sets' own glyphs (glyphs.ts); Windows, Linux, Android, Chrome, Firefox and Edge are drawn here in the same 1.7 line on a 24 grid
 * and the same tint, so a column of them reads as one set and none is a logo that clashes with the rest.
 *
 *   <DeviceMark kind="chrome" size={20} tint={colors.text.primary} />
 */
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { radius, useTheme } from "@/design";
import type { Mark } from "./device-items";
import { DEVICE_BROWSER, DEVICE_COMPUTER, DEVICE_EXTENSION, DEVICE_IPAD, DEVICE_IPHONE, DEVICE_MAC, DEVICE_SAFARI, DEVICE_TERMINAL } from "./glyphs";
import type { Glyph } from "./parts";

const SET: Partial<Record<Mark, Glyph>> = {
  iphone: DEVICE_IPHONE,
  ipad: DEVICE_IPAD,
  mac: DEVICE_MAC,
  computer: DEVICE_COMPUTER,
  browser: DEVICE_BROWSER,
  terminal: DEVICE_TERMINAL,
  safari: DEVICE_SAFARI,
  extension: DEVICE_EXTENSION,
};

const STROKE = 1.7;

type Drawing = (tint: string) => ReactNode;

/** Chrome's ring, its centre and the three seams between its colours, at 2, 6 and 10 o'clock. */
const CHROME: Drawing = () => (
  <>
    <Circle cx={12} cy={12} r={9} />
    <Circle cx={12} cy={12} r={3.6} />
    <Path d="M15.1 10.2 20 7.4M12 15.6V21M8.9 10.2 4.1 7.4" />
  </>
);

const DRAWN: Partial<Record<Mark, Drawing>> = {
  windows: () => (
    <>
      <Rect x={3.5} y={3.5} width={7.5} height={7.5} rx={1.2} />
      <Rect x={13} y={3.5} width={7.5} height={7.5} rx={1.2} />
      <Rect x={3.5} y={13} width={7.5} height={7.5} rx={1.2} />
      <Rect x={13} y={13} width={7.5} height={7.5} rx={1.2} />
    </>
  ),
  linux: (tint) => (
    <>
      <Path d="M12 3c-2.2 0-3.4 2-3.4 4.4 0 1.4-.6 2.3-1.4 3.7C6 13 5 15 5 17c0 1.4.9 2 2.1 2.3.8.2 1.3.7 1.9 1.2h6c.6-.5 1.1-1 1.9-1.2C18.1 19 19 18.4 19 17c0-2-1-4-2.2-5.9-.8-1.4-1.4-2.3-1.4-3.7C15.4 5 14.2 3 12 3Z" />
      <Circle cx={10.3} cy={7.4} r={0.7} fill={tint} stroke="none" />
      <Circle cx={13.7} cy={7.4} r={0.7} fill={tint} stroke="none" />
      <Path d="m10.8 9.4 1.2.9 1.2-.9" />
      <Path d="M9.2 14.2c.6 1.6 1.6 2.4 2.8 2.4s2.2-.8 2.8-2.4" />
    </>
  ),
  android: (tint) => (
    <>
      <Path d="M5.5 16a6.5 6.5 0 0 1 13 0Z" />
      <Path d="M8.6 7.9 7.2 5.4M15.4 7.9l1.4-2.5" />
      <Circle cx={9.6} cy={13} r={0.75} fill={tint} stroke="none" />
      <Circle cx={14.4} cy={13} r={0.75} fill={tint} stroke="none" />
    </>
  ),
  chrome: CHROME,
  firefox: () => (
    <>
      <Path d="M20.5 12.6A8.5 8.5 0 1 1 12 3.5c1 1.2 1.1 2.4.6 3.4-.4.9-.2 2 .9 2.5 1 .5 2.4.3 3.1-.6.9 1 1.4 2.2 1.6 3.4" />
      <Path d="M8.6 9.2c.3 1.2 1.2 1.9 2.3 1.9" />
    </>
  ),
  edge: () => (
    <>
      <Path d="M5 13.4h14c0-4.2-2.9-7-7-7s-7 3-7 7.2c0 3.4 2.7 5.8 6.2 5.8 2.3 0 4.2-.9 5.6-2.6" />
    </>
  ),
};

/** Whether `kind` is drawn in code and not by a symbol set. */
export function isDrawn(kind: Mark): boolean {
  return DRAWN[kind] !== undefined;
}

export function DeviceMark({ kind, size = 20, tint }: { kind: Mark; size?: number; tint: string }) {
  const draw = DRAWN[kind];
  if (draw !== undefined) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={tint} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round">
        {draw(tint)}
      </Svg>
    );
  }
  return <SymbolView name={SET[kind] ?? DEVICE_COMPUTER} size={size} weight="regular" tintColor={tint} />;
}

const PLATE = 40;
const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

/** The 40 pt tile at a row's start (Plate.tsx's GlyphPlate), holding a device's mark. */
export function MarkPlate({ kind }: { kind: Mark }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.plate, { backgroundColor: colors.bg.sunken }]} {...HIDDEN}>
      <DeviceMark kind={kind} size={20} tint={colors.text.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { width: PLATE, height: PLATE, borderRadius: radius.tile, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
