/**
 * A drawing, drawn: an SVG's words as an image and only an image. It is handed to the image view as a `data:` address (a document of no origin), so
 * a script in it never runs and nothing it names is loaded; words the decoder should not be given (too big, gzipped, UTF-16, a DOCTYPE or an entity)
 * are not drawn: the words say there is no preview.
 */

import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { drawableSvg, endsAsSvg } from "@/core/files/kind";
import { radius, useTheme } from "@/design";
import { DocumentMarkdown } from "@/features/chat/cards/artifacts/DocumentMarkdown";
import { Text } from "@/ui";
import { base64 } from "@/ui/pageDocument";

/** The address an SVG is drawn from, or undefined when it is not one a decoder is given. */
export function svgAddress(text: string): string | undefined {
  const bytes = new TextEncoder().encode(text);
  return drawableSvg(bytes) ? `data:image/svg+xml;base64,${base64(bytes)}` : undefined;
}

export function SvgPicture({ text, title, width, maxHeight = 640 }: { text: string; title: string; width?: number; maxHeight?: number }) {
  const { colors } = useTheme();
  const uri = useMemo(() => svgAddress(text), [text]);
  const [ratio, setRatio] = useState(4 / 3);
  // the address that failed to draw: a body that is fetched again and is good draws
  const [broken, setBroken] = useState<string | undefined>(undefined);
  // a note that opens with an inline drawing and goes on in words is read as the words it is
  if (!endsAsSvg(text)) return <DocumentMarkdown source={text} veil={colors.bg.canvas} />;
  if (uri === undefined || broken === uri) {
    return (
      <Text variant="body" color="secondary">
        <Trans>No preview here. Download it to open it.</Trans>
      </Text>
    );
  }
  // a width is the column's, in points; none is the whole of the room it is given
  const size =
    width === undefined ? { width: "100%" as const, aspectRatio: ratio, maxHeight } : { width, height: Math.min(Math.round(width / ratio), maxHeight) };
  return (
    <View>
      <Image
        source={{ uri }}
        contentFit="contain"
        accessibilityLabel={title}
        style={{ ...size, borderRadius: radius.row, backgroundColor: colors.bg.sunken }}
        transition={0}
        onError={() => setBroken(uri)}
        onLoad={(e) => e.source.width && e.source.height && setRatio(e.source.width / e.source.height)}
      />
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { borderRadius: radius.row, borderCurve: "continuous", boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
      />
    </View>
  );
}
