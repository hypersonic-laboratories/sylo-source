/**
 * A locked file on screen (spec 2.3.3, steps 3 and 7): fetched, opened on this device and drawn from memory only: a blob URL on the web, a data URL with no image cache on a phone.
 * Every relock (leaving the view, the background, idle) revokes the URL and zeroes the bytes; closing the sheet does the same. Nothing is written to disk, a preview cache or a share.
 */
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Text } from "@/ui";
import { onLockDrop } from "./locked-store";
import type { LockedWorld, OpenedFile } from "./locked-world";

const TEXT_MOST = 20_000;

type Shown = { kind: "image"; uri: string } | { kind: "text"; text: string } | { kind: "other" };

/** The bytes as something to draw, and how to let it go: the URL revoked and the buffer zeroed. */
export function renderInMemory(opened: OpenedFile): { shown: Shown; release: () => void } {
  const media = opened.media.toLowerCase();
  if (media.startsWith("image/") && media !== "image/svg+xml") {
    if (Platform.OS === "web" && typeof URL !== "undefined" && typeof Blob !== "undefined") {
      const uri = URL.createObjectURL(new Blob([opened.bytes as BlobPart], { type: media }));
      return {
        shown: { kind: "image", uri },
        release: () => {
          URL.revokeObjectURL(uri);
          opened.bytes.fill(0);
        },
      };
    }
    let binary = "";
    for (let at = 0; at < opened.bytes.length; at += 0x8000) binary += String.fromCharCode(...opened.bytes.subarray(at, at + 0x8000));
    return { shown: { kind: "image", uri: `data:${media};base64,${btoa(binary)}` }, release: () => opened.bytes.fill(0) };
  }
  if (media.startsWith("text/")) {
    const text = new TextDecoder().decode(opened.bytes.subarray(0, TEXT_MOST * 4)).slice(0, TEXT_MOST);
    return { shown: { kind: "text", text }, release: () => opened.bytes.fill(0) };
  }
  return { shown: { kind: "other" }, release: () => opened.bytes.fill(0) };
}

export function LockedViewer({ world, id }: { world: LockedWorld; id: string }) {
  const { colors } = useTheme();
  const [state, setState] = useState<"loading" | "failed" | Shown>("loading");
  useEffect(() => {
    let release: (() => void) | undefined;
    let gone = false;
    const drop = () => {
      gone = true;
      release?.();
      release = undefined;
      setState("failed");
    };
    const off = onLockDrop(drop);
    void world.openFile?.(id).then((opened) => {
      if (gone) return opened?.bytes.fill(0);
      if (opened === undefined) return setState("failed");
      const drawn = renderInMemory(opened);
      release = drawn.release;
      setState(drawn.shown);
    });
    return () => {
      gone = true;
      off();
      release?.();
    };
  }, [world, id]);

  if (state === "loading")
    return (
      <Text variant="footnote" color="secondary">
        Opening…
      </Text>
    );
  if (state === "failed")
    return (
      <Text variant="footnote" color="secondary">
        Couldn’t open this file.
      </Text>
    );
  if (state.kind === "image")
    return (
      <Image
        source={{ uri: state.uri }}
        cachePolicy="none"
        contentFit="contain"
        style={[styles.image, { backgroundColor: colors.bg.grouped }]}
        accessibilityLabel="The file"
      />
    );
  if (state.kind === "text") {
    return (
      <ScrollView style={styles.text}>
        <Text variant="footnote">{state.text}</Text>
      </ScrollView>
    );
  }
  return (
    <View>
      <Text variant="footnote" color="secondary">
        This kind of file can’t be shown here. Take it out of Locked to open it.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  image: { width: "100%", height: 280, borderRadius: 12 },
  text: { maxHeight: 280 },
});
