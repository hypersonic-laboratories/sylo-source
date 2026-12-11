/**
 * A pairing link as a QR, for the other device's camera (the pairing code spec, rule 11), drawn anew whenever the link changes, so it always
 * holds the code shown under it. Dark modules on a light square in both themes, as cameras read a QR, with its margin inside the square.
 */

import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { qrMatrix, qrPath } from "@/core/pairing/qr";
import { noPaint } from "@/core/ui/no-paint";
import { useLanguageUpdates } from "@/i18n/Provider";

const LIGHT = "#FFFFFF";
const DARK = "#000000";
/** About 6 points a module for a code of 29 modules and its margin: comfortable for a camera at arm's length. */
const SIDE = 224;

/** The QR of `link`, at most `size` points square. */
export function PairingQr({ link, size = SIDE }: { link: string; size?: number }) {
  useLanguageUpdates();
  const drawn = useMemo(() => qrPath(qrMatrix(link)), [link]);
  // a whole number of points a module, so every edge falls on a pixel and no seam shows between rows
  const side = Math.max(1, Math.floor(size / drawn.side)) * drawn.side;
  return (
    <View
      {...noPaint}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t`QR code for your other device's camera`}
      style={{ width: side, height: side }}
    >
      <Svg width={side} height={side} viewBox={`0 0 ${drawn.side} ${drawn.side}`}>
        <Rect x={0} y={0} width={drawn.side} height={drawn.side} fill={LIGHT} />
        <Path d={drawn.d} fill={DARK} />
      </Svg>
    </View>
  );
}
