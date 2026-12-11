import { memo, useMemo } from "react";
import { Text as NativeText, Platform, StyleSheet, View } from "react-native";
import { notePointerDown, pressWasDrag } from "../links/new-tab.ts";
import { openSystem } from "../links/open-url.ts";
import { useTheme } from "../theme/theme.tsx";
import { FONTS, SPACE, TYPE } from "../theme/tokens.ts";
import { Text } from "../ui/text.tsx";
import { type Block, parseMarkdown, type Span } from "./markdown.ts";

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });

/** React keys from places: blocks and spans have no identity of their own, and a message's text only grows, so their order is stable. */
function keyed<T>(values: readonly T[], prefix: string): { readonly key: string; readonly value: T }[] {
  return values.map((value, place) => ({ key: `${prefix}${place}`, value }));
}

/** Your Sylo's message, with the Markdown it writes shown as formatting rather than as marks. */
export const MarkdownText = memo(function Formatted({ text }: { readonly text: string }) {
  const blocks = useMemo(() => keyed(parseMarkdown(text), "b"), [text]);
  return (
    <View style={styles.blocks}>
      {blocks.map(({ key, value }) => (
        <BlockView key={key} block={value} />
      ))}
    </View>
  );
});

function BlockView({ block }: { readonly block: Block }) {
  if (block.kind === "list") {
    return (
      <View style={styles.list}>
        {keyed(block.items, "i").map(({ key, value }, place) => (
          <View key={key} style={styles.item}>
            <Text variant="message" color="onSyloBubble" style={styles.marker}>
              {block.ordered ? `${place + 1}.` : "•"}
            </Text>
            <Text variant="message" color="onSyloBubble" selectable style={styles.itemText}>
              <Spans spans={value} />
            </Text>
          </View>
        ))}
      </View>
    );
  }
  return (
    <Text variant={block.kind === "heading" ? "bodyMedium" : "message"} color="onSyloBubble" selectable>
      <Spans spans={block.spans} />
    </Text>
  );
}

function Spans({ spans }: { readonly spans: readonly Span[] }) {
  return (
    <>
      {keyed(spans, "s").map(({ key, value }) => (
        <SpanView key={key} span={value} />
      ))}
    </>
  );
}

function SpanView({ span }: { readonly span: Span }) {
  const { colors } = useTheme();
  switch (span.kind) {
    case "text":
      return span.text;
    case "bold":
      return (
        <NativeText style={styles.bold}>
          <Spans spans={span.spans} />
        </NativeText>
      );
    case "italic":
      return (
        <NativeText style={styles.italic}>
          <Spans spans={span.spans} />
        </NativeText>
      );
    case "code":
      return <NativeText style={[styles.code, { backgroundColor: colors.border }]}>{span.text}</NativeText>;
    case "link":
      return (
        <NativeText
          accessibilityRole="link"
          style={[styles.link, { color: colors.link }]}
          {...(Platform.OS === "web" ? ({ onPointerDown: notePointerDown } as object) : null)}
          // the click that ends a drag over the words is the end of the selection, not a tap on the link (web only)
          onPress={(e) => {
            if (Platform.OS === "web" && pressWasDrag(e)) {
              return;
            }
            openSystem(span.url).catch(() => undefined);
          }}
        >
          {span.text}
        </NativeText>
      );
  }
}

const styles = StyleSheet.create({
  blocks: { gap: SPACE.sm },
  list: { gap: 2 },
  item: { flexDirection: "row", gap: SPACE.sm },
  marker: { minWidth: 14 },
  itemText: { flexShrink: 1 },
  bold: { fontFamily: FONTS.semibold },
  italic: { fontStyle: "italic" },
  code: { fontFamily: MONO, fontSize: TYPE.footnote.fontSize, borderRadius: 4, paddingHorizontal: 3 },
  link: { textDecorationLine: "underline" },
});
