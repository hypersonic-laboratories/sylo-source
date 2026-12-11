/**
 * The attachments of one of the person's messages, drawn with the bubble: pictures as thumbnails (one keeps its shape, up to 240 wide; several are a
 * grid of squares), files as compact cards (a kind word, the name, the kind and size). A picture opens in the viewer, swiped between the
 * message's pictures; a file opens its words in a reader. What this device just sent is drawn from the local picture; what a reload or another
 * device brings is asked of your Sylo, lazily, as it comes on screen. One that is gone says so on its tile or card, never blank. A file that was kept in
 * the Library when the message was sent (rule 1010) opens there; the words of the file are for one that was not.
 */

import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { Image } from "expo-image";
import { type Href, useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLibrary } from "@/features/library/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Skeleton, SkeletonBlock, Text } from "@/ui";
// its own module, so a test that stands in for the ui barrel still draws the tile's rim
import { PictureRim } from "@/ui/PictureRim";
import { AudioCard } from "./AudioCard";
import { isAudioRef } from "./audio-card";
import { useDesk } from "./desk";
import { FileReader } from "./FileReader";
import { chipOpens, offerFiled } from "./filed";
import { Lightbox } from "./Lightbox";
import { attachmentLabel, fileCard, missingWords, type PictureTile, pictureLayout, retryWords, splitRefs, TILE_GAP, thumbSize } from "./model";
import { isTranscriptPicture } from "./picture-source";
import { FilePreview } from "./preview/FilePreview";
import { useBody, usePicture, usePictureRetry } from "./use-body";

/** Tiles round to the bubble's own corner less the gap: the bubble is 20, a tile 14. */
const TILE_R = 14;

/**
 * `side` "them": the pictures of a reply stand at its left edge, where the reply's words do; the default is the person's own bubble, at the right.
 * A gallery (what a SendUserFile call handed over) is `threeUp`, with its `caption` in small words under the grid and in the viewer, which pages across just these pictures.
 */
export function AttachmentsBlock({
  refs,
  side = "you",
  caption,
  threeUp = false,
  thumbs = false,
}: {
  refs: readonly AttachmentRef[];
  side?: "you" | "them";
  caption?: string;
  threeUp?: boolean;
  /** Small whole thumbnails, as a coding session's bubble draws them. */
  thumbs?: boolean;
}) {
  const { pictures, files } = splitRefs(refs);
  const { columns, tiles } = pictureLayout(pictures, threeUp, thumbs);
  const said = caption === undefined || caption === "" ? undefined : caption;
  const [viewing, setViewing] = useState<string | undefined>(undefined);
  const [reading, setReading] = useState<AttachmentRef | undefined>(undefined);
  const router = useRouter();
  const open = (file: AttachmentRef) => {
    const opens = chipOpens(file, useLibrary.getState());
    if (opens.kind === "library") router.push(`/file/${encodeURIComponent(opens.id)}` as Href);
    else setReading(file);
  };
  return (
    <View style={[styles.block, side === "them" ? styles.blockThem : null]}>
      {tiles.length > 0 ? (
        <View style={[styles.grid, side === "them" ? styles.gridThem : null, columns === 1 ? null : { width: widthOf(tiles, columns) }]}>
          {tiles.map((tile) => (
            <Tile key={tile.ref.id} tile={tile} whole={thumbs} onPress={() => setViewing(tile.ref.id)} />
          ))}
        </View>
      ) : null}
      {said === undefined ? null : (
        <Text variant="footnote" color="secondary">
          {said}
        </Text>
      )}
      {files.map((file) =>
        isAudioRef(file) ? (
          <AudioCard key={file.id} file={file} onOpen={() => open(file)} />
        ) : (
          <FileCard key={file.id} file={file} onPress={() => open(file)} />
        ),
      )}
      {viewing === undefined ? null : <Lightbox pictures={pictures} startId={viewing} caption={said} onClose={() => setViewing(undefined)} />}
      {reading === undefined ? null : <Reader file={reading} onClose={() => setReading(undefined)} />}
    </View>
  );
}

/** A file this device sent opens as the file it is (its own preview); one that came from your Sylo opens its words. */
function Reader({ file, onClose }: { file: AttachmentRef; onClose: () => void }) {
  const source = useDesk((d) => d.held[file.id]?.source);
  return source === undefined ? (
    <FileReader file={file} onClose={onClose} />
  ) : (
    <FilePreview file={{ name: file.name, mime: file.mime, size: file.size, source }} onClose={onClose} />
  );
}

const widthOf = (tiles: readonly PictureTile[], columns: number) => (tiles[0]?.width ?? 0) * columns + TILE_GAP * (columns - 1);

function Tile({ tile, whole, onPress }: { tile: PictureTile; whole: boolean; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const state = usePicture(tile.ref, "thumb");
  // a picture sent from here has no known shape until it is drawn: its thumbnail takes the shape it loads with
  const [loaded, setLoaded] = useState<{ width: number; height: number } | undefined>(undefined);
  const size = whole && loaded !== undefined && tile.ref.w === undefined ? loaded : tile;
  const retry = usePictureRetry();
  const ready = state.status === "ready";
  const transcript = isTranscriptPicture(tile.ref.id);
  // a picture that did not load is asked for again by a tap on its tile (and only that one); a few drawn before the connection could take them wait as loading.
  // A picture of a session's transcript retries only when it failed: gone and unavailable ones say why and stay as they are
  const retries = state.status === "failed" || (state.status === "unavailable" && !transcript);
  const words =
    state.status === "ready" || state.status === "loading" || state.status === "text"
      ? undefined
      : state.status === "failed"
        ? retryWords()
        : missingWords(state.status, state.status === "unavailable" ? state.words : undefined);
  return (
    <PressableScale
      onPress={retries ? () => retry(tile.ref) : onPress}
      disabled={!ready && !retries}
      accessibilityLabel={transcript && words !== undefined ? t`${{ attachmentLabel: attachmentLabel(tile.ref) }}. ${words}` : attachmentLabel(tile.ref)}
      accessibilityHint={ready ? t`Opens the photo` : retries ? t`Asks for the photo again` : undefined}
      pressScale="press"
      hitSlop={0}
      style={[{ width: size.width, height: size.height, borderRadius: TILE_R, backgroundColor: colors.bg.muted }, styles.tile]}
    >
      {state.status === "ready" ? (
        <>
          <Image
            source={{ uri: state.uri }}
            style={StyleSheet.absoluteFill}
            contentFit={whole ? "contain" : "cover"}
            transition={120}
            // the person's own attachment, not a browser still: kept as expo-image keeps it by default, said here so the still scan tells them apart
            cachePolicy="memory-disk"
            onLoad={whole ? (e) => e.source.width > 0 && e.source.height > 0 && setLoaded(thumbSize(e.source.width, e.source.height)) : undefined}
            accessibilityIgnoresInvertColors
            recyclingKey={tile.ref.id}
          />
          {/* a pale photo keeps its edge on a white chat, a dark one on a dark chat */}
          <PictureRim radius={TILE_R} />
        </>
      ) : state.status === "loading" ? (
        // a picture on its way is bones in the tile's own shape, never a bare grey box
        <Skeleton
          loading
          label={t`Loading the photo`}
          style={StyleSheet.absoluteFill}
          bones={<SkeletonBlock width={tile.width} height={tile.height} radius={0} />}
        >
          {null}
        </Skeleton>
      ) : words === undefined ? null : (
        <View style={styles.missing}>
          <SymbolView name={{ ios: "photo", android: "image", web: "image" }} size={22} weight="regular" tintColor={colors.text.tertiary} />
          <Text variant="caption" color="tertiary" align="center" numberOfLines={3}>
            {words}
          </Text>
        </View>
      )}
    </PressableScale>
  );
}

function FileCard({ file, onPress }: { file: AttachmentRef; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const card = fileCard(file);
  // a file has no thumbnail: asking for one is how this learns whether your Sylo still holds it (not while it is still going up with its message: it holds nothing yet)
  const going = useDesk((d) => d.held[file.id]?.going === true);
  const probe = useBody(file.id, "thumb", !going);
  // a file kept in the Library outlives the attachment it came from, so its chip is still good (rule 1010)
  const gone = probe?.status === "gone" && file.file === undefined;
  // this device sent the file and has it in hand: its Library thumbnail is made of it now (rule 1010)
  const sent = useDesk((d) => d.held[file.id]?.source);
  useEffect(() => {
    void offerFiled(file, sent);
  }, [file, sent]);
  return (
    <PressableScale
      onPress={onPress}
      disabled={gone}
      accessibilityLabel={gone ? t`${{ attachmentLabel: attachmentLabel(file) }}. No longer available` : attachmentLabel(file)}
      accessibilityHint={gone ? undefined : t`Opens the words in the file`}
      pressScale="press"
      hitSlop={0}
      style={[styles.card, { backgroundColor: colors.bg.surfaceRaised, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`, opacity: gone ? 0.7 : 1 }]}
    >
      <View style={[styles.kind, { backgroundColor: colors.bg.muted }]}>
        <Text variant="caption.strong" color="secondary">
          {card.word}
        </Text>
      </View>
      <View style={styles.cardWords}>
        <Text variant="subheadline.strong" numberOfLines={1}>
          {card.name}
        </Text>
        <Text variant="footnote" color="secondary" numberOfLines={1}>
          {gone ? t`No longer available` : card.detail}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { gap: TILE_GAP, alignItems: "flex-end", maxWidth: "100%" },
  blockThem: { alignItems: "flex-start" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: TILE_GAP, justifyContent: "flex-end" },
  gridThem: { justifyContent: "flex-start" },
  tile: { overflow: "hidden", borderCurve: "continuous" },
  missing: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, padding: 6 },
  card: {
    width: 240,
    maxWidth: "100%",
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 8,
    paddingEnd: 14,
    borderRadius: radius.row + 2,
    borderCurve: "continuous",
  },
  kind: { width: 40, height: 40, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  cardWords: { flex: 1, gap: 1 },
});
