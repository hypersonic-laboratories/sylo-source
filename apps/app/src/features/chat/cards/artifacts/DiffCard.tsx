/**
 * DiffCard: a fix Sylo proposes, as the change itself, file by file, with the tests it ran; it
 * waits on your yes to apply. KyKu had nothing here: a fix went through a generic approval of
 * "Key: value" rows. Here you read the lines that change before anything does.
 *
 *   ╭────────────────────────────────────────╮  panel 28, the needs-you comet while it waits
 *   │ (🔧) Fix the off-by-one in paginate()   │
 *   │      sylo-web · fix/paginate            │
 *   │ 2 files                       +6 −3     │  tabular, the real minus (U+2212)
 *   │ (✓) Tests pass · 48 of 48    bun test   │  or (!) 46 of 48 pass: honest, never blocking
 *   │ ┌─────────────────────────────────────┐ │  each file: a box 12 from the card's edge (28 − 12)
 *   │ │ ▤ src/paginate.ts            +2 −2  │ │  directory tertiary, file name primary
 *   │ │ @@ -9,11 +9,11 @@ export function …  │ │
 *   │ │  11 11   const current = …          │ │  old · new · sign in a fixed gutter
 *   │ │  12    − const start = current * …  │ │  removed: dangerSubtle row, − in dangerText
 *   │ │     12 + const start = (current − 1)…│ │  added: successSubtle row, + in successText
 *   │ └─────────────────────────────────────┘ │  the code scrolls sideways per file
 *   │ Show all changes · 2 files              │  folded: the first file's first hunk
 *   │ [        Apply to fix/paginate        ] │  commit; Undo for 6 s (30 s with VoiceOver)
 *   │ [              Not now                ] │
 *   ╰────────────────────────────────────────╯
 *
 * - The sign carries the meaning, never the colour alone: `+`, `−` and a blank, and each
 *   row says "Added line 12: …" to VoiceOver.
 * - The rows sit on bg.surface (not the sunken well): there the syntax colours, the signs and the
 *   tertiary numbers all hold 4.5:1 on the tinted rows in both themes. Lowest pairs, measured:
 *   light removed row (dangerSubtle) number 4.51 · comment and numbers 4.54 · string 4.56 · − 4.75;
 *   light added row (successSubtle) number 4.94 · + 5.00; dark rows comment and numbers 4.97+ ·
 *   − 5.46 · + 6.56. (On the sunken well a removed row's − falls to 4.26: hence the surface.)
 * - Gutter and code are separate columns of single-line mono rows with the same metrics, so they stay
 *   level at every text size; the numbers are padded in mono, so the gutter needs no measuring.
 * - Applied: "Applied to fix/paginate · Undo", then "Applied to fix/paginate · 2 files" when the
 *   window closes (this card's timer; the store goes on at the same moment). Undo brings it back.
 */

import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { type Colors, concentric, radius, useTheme } from "@/design";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { DiffArtifact, DiffFile, DiffHunk, DiffLine } from "@/mock/cards/types";
import { Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { useChat } from "../../store";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CARD_PAD, CardHead } from "../parts";
import { type ArtifactCardProps, undoWindowMs } from "../props";
import { Mark, More, undoAction, useFresh, useMovingLight, useUndoOpen } from "./kit";
import { tokenColor, tokenizeLines } from "./syntax";

/** Dev only: headless scripts drive the card's real paths (`diff-all`, `autoplay-diff`). */
export const diffDev = { live: false, showAll: () => {}, apply: () => {} };

type Outcome = "applied-undo" | "applied" | "declined";

const INSET = 12;
const BOX = concentric(radius.panel, INSET);
const MINUS = "−";

/** Lines added and removed, in a file or a whole fix. */
function counts(files: DiffFile[]) {
  let add = 0;
  let del = 0;
  for (const f of files)
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l.kind === "add") add++;
        else if (l.kind === "del") del++;
      }
  return { add, del };
}

const files = (n: number) => plural(n, { one: "# file", other: "# files" });

export function DiffCard({ turn, artifact: diff, at, state }: ArtifactCardProps<DiffArtifact>) {
  useLanguageUpdates();
  const fresh = useFresh(at);
  const undoOpen = useUndoOpen(state);
  const moving = useMovingLight(turn, diff.id);
  const [open, setOpen] = useState(false);

  const branch = diff.branch ?? diff.repo ?? t`your code`;
  const total = counts(diff.files);
  const tests = diff.tests;
  const passing = !tests || tests.passed === tests.total;
  const outcome: Outcome | null = !state
    ? null
    : state.status === "declined"
      ? "declined"
      : state.status === "applied"
        ? undoOpen
          ? "applied-undo"
          : "applied"
        : null;
  const receipts: Record<Outcome, ReceiptSpec> = {
    "applied-undo": { mark: "done", text: t`Applied to ${branch}`, actions: [undoAction(turn.id, diff.id, t`Takes the change back off the branch`)] },
    applied: { mark: "done", text: t`Applied to ${branch} · ${{ files: files(diff.files.length) }}` },
    declined: { mark: "neutral", text: t`You said not now. Nothing changed.` },
  };

  const apply = () => useChat.getState().settle(turn.id, diff.id, { status: "applied", undoUntil: Date.now() + undoWindowMs() });
  const decline = () => useChat.getState().settle(turn.id, diff.id, { status: "declined" });

  useEffect(() => {
    if (!__DEV__) return;
    diffDev.live = true;
    diffDev.showAll = () => setOpen(true);
    diffDev.apply = apply;
    return () => {
      diffDev.live = false;
      diffDev.showAll = diffDev.apply = () => {};
    };
  });

  // folded: the first file's first hunk; everything else is one tap away
  const shown = open ? diff.files : diff.files.slice(0, 1).map((f) => ({ ...f, hunks: f.hunks.slice(0, 1) }));
  const folds = diff.files.length > 1 || diff.files.some((f) => f.hunks.length > 1);
  const spokenTests = tests
    ? passing
      ? t`Tests pass, ${{ passed: tests.passed }} of ${{ total: tests.total }}`
      : t`${{ passed: tests.passed }} of ${{ total: tests.total }} tests pass`
    : "";

  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={{ active: !state, moving }}
      shape="panel"
      accessibilityLabel={t`Fix to apply to ${branch}: ${{ title: diff.title }}. ${{ files: files(diff.files.length) }}, ${{ add: total.add }} lines added, ${{ del: total.del }} removed. ${spokenTests}`}
    >
      <CardHead
        title={diff.title}
        glyph={{ ios: "wrench.and.screwdriver", android: "build", web: "build" }}
        detail={[diff.repo, diff.branch].filter(Boolean).join(" · ")}
      />

      <Summary fileCount={diff.files.length} add={total.add} del={total.del} tests={tests} passing={passing} />

      <View style={styles.boxes}>
        {shown.map((f) => (
          <FileBox key={f.path} file={f} />
        ))}
      </View>
      {folds ? (
        <More open={open} label={t`Show all changes · ${{ files: files(diff.files.length) }}`} onPress={() => setOpen((o) => !o)} style={styles.more} />
      ) : null}

      <Actions
        primary={{ label: t`Apply to ${branch}`, onPress: apply, haptic: "commit", hint: t`You can undo for a few seconds` }}
        notNow={decline}
        notNowHint={t`Nothing changes`}
      />
    </CardShell>
  );
}

/** "2 files · +6 −3", then the tests: what changes and whether it holds, before the lines themselves. */
function Summary({ fileCount, add, del, tests, passing }: { fileCount: number; add: number; del: number; tests: DiffArtifact["tests"]; passing: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.summary, { borderColor: colors.separator }]}>
      <View style={styles.row} accessible accessibilityLabel={t`${{ files: files(fileCount) }}, ${add} lines added, ${del} removed`}>
        <Text variant="subheadline" style={styles.flex}>
          {t`${{ files: files(fileCount) }} changed`}
        </Text>
        <Counts add={add} del={del} variant="subheadline" />
      </View>
      {tests ? (
        <View
          style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator }]}
          accessible
          accessibilityLabel={`${passing ? t`Tests pass, ${{ passed: tests.passed }} of ${{ total: tests.total }}` : t`${{ passed: tests.passed }} of ${{ total: tests.total }} tests pass`}, ${t`run with ${{ command: tests.command }}`}`}
        >
          <Mark tone={passing ? "done" : "failed"} />
          <Text variant="subheadline" style={[styles.flex, styles.tabular]}>
            {passing
              ? t`Tests pass · ${{ passed: tests.passed }} of ${{ total: tests.total }}`
              : t`${{ passed: tests.passed }} of ${{ total: tests.total }} pass`}
          </Text>
          <Text variant="mono.small" color="tertiary">
            {tests.command}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** "+4 −1": the counts in their colours, the signs carrying the meaning. */
function Counts({ add, del, variant = "footnote" }: { add: number; del: number; variant?: "footnote" | "subheadline" }) {
  const { colors } = useTheme();
  return (
    <Text variant={variant} style={styles.tabular}>
      <Text variant={variant} style={[styles.tabular, styles.strong, { color: colors.status.successText }]}>{`+${add}`}</Text>{" "}
      <Text variant={variant} style={[styles.tabular, styles.strong, { color: colors.status.dangerText }]}>{`${MINUS}${del}`}</Text>
    </Text>
  );
}

type Row = { kind: DiffLine["kind"] | "hunk"; text: string; old?: number; now?: number };

/** One hunk as rows with their old and new line numbers (context counts in both, a change in one). */
function rowsOf(hunk: DiffHunk): Row[] {
  let o = hunk.oldStart;
  let n = hunk.newStart;
  const rows: Row[] = [{ kind: "hunk", text: hunk.header }];
  for (const l of hunk.lines) {
    if (l.kind === "ctx") rows.push({ kind: "ctx", text: l.text, old: o++, now: n++ });
    else if (l.kind === "del") rows.push({ kind: "del", text: l.text, old: o++ });
    else rows.push({ kind: "add", text: l.text, now: n++ });
  }
  return rows;
}

const tint = (colors: Colors, kind: Row["kind"]) =>
  kind === "add" ? colors.status.successSubtle : kind === "del" ? colors.status.dangerSubtle : "transparent";

/**
 * One file: its header, then its hunks in a fixed gutter and a sideways-scrolling column of code.
 * At accessibility text sizes (fontScale ≥ 1.6) the gutter would eat the code's room (at the largest
 * size it took 219 of 346 pt), so the numbers and the sign ride at the start of each row instead and
 * scroll with it: the whole width is the code's.
 */
export function FileBox({ file, total }: { file: DiffFile; total?: { add: number; del: number } }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const inline = fontScale >= 1.6;
  const [w, setW] = useState(0);
  // a page that shows only the first hunks still counts every changed line in the header
  const { add, del } = total ?? counts([file]);
  const slash = file.path.lastIndexOf("/");
  const dir = file.path.slice(0, slash + 1);
  const name = file.path.slice(slash + 1);
  const rows = file.hunks.flatMap(rowsOf);
  const digits = String(Math.max(...rows.map((r) => Math.max(r.old ?? 0, r.now ?? 0)))).length;
  const pad = (n?: number) => (n === undefined ? "" : String(n)).padStart(digits, " ");
  // the code's colours: each line tokenized on its own (a hunk has no context to carry a comment across)
  const tokens = rows.map((r) => (r.kind === "hunk" ? null : (tokenizeLines(r.text || " ", file.language)[0] ?? [])));

  // old · new · sign, in mono (padded, so every row's gutter is the same width without measuring)
  const gutter = (r: Row) => (
    <>
      <Text variant="mono.small" color="tertiary">{`${pad(r.old)} ${pad(r.now)} `}</Text>
      <Text
        variant="mono.small"
        style={[styles.strong, { color: r.kind === "add" ? colors.status.successText : r.kind === "del" ? colors.status.dangerText : colors.text.tertiary }]}
      >
        {r.kind === "add" ? "+" : r.kind === "del" ? MINUS : " "}
      </Text>
    </>
  );
  const code = (r: Row, i: number) => (
    <>
      {(tokens[i] ?? []).map((tok, k) =>
        tok.t === "plain" ? (
          tok.s
        ) : (
          <Text key={k} variant="mono.small" style={{ color: tokenColor(colors, tok.t), fontStyle: tok.t === "comment" ? "italic" : "normal" }}>
            {tok.s}
          </Text>
        ),
      )}
      {r.text ? "" : " "}
    </>
  );
  const spoken = (r: Row) => {
    const text = r.text.trim();
    if (r.kind === "add") return text ? t`Added line ${{ now: r.now ?? "" }}: ${text}` : t`Added line ${{ now: r.now ?? "" }}: blank`;
    if (r.kind === "del") return text ? t`Removed line ${{ old: r.old ?? "" }}: ${text}` : t`Removed line ${{ old: r.old ?? "" }}: blank`;
    return text ? t`Line ${{ now: r.now ?? "" }}: ${text}` : t`Line ${{ now: r.now ?? "" }}: blank`;
  };

  return (
    <View style={[styles.box, { borderColor: colors.border.subtle }]}>
      <View
        style={[styles.fileHead, { backgroundColor: colors.bg.sunken }]}
        accessible
        accessibilityLabel={t`${{ path: file.path }}: ${add} lines added, ${del} removed`}
      >
        <SymbolView
          name={{ ios: "doc.text", android: "description", web: "description" }}
          size={13}
          tintColor={colors.text.secondary}
          style={styles.fileGlyph}
        />
        <Text variant="footnote" numberOfLines={1} ellipsizeMode="head" style={styles.flex}>
          <Text variant="footnote" color="tertiary">
            {dir}
          </Text>
          <Text variant="footnote" style={styles.strong}>
            {name}
          </Text>
        </Text>
        <Counts add={add} del={del} />
      </View>
      <View style={styles.rows}>
        {/* the gutter, the same metrics as the code rows, so every row stays level */}
        {inline ? null : (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {rows.map((r, i) => (
              <View key={i} style={[r.kind === "hunk" ? styles.hunkRow : styles.line, { backgroundColor: tint(colors, r.kind) }]}>
                <Text variant="mono.small" color="tertiary" style={styles.gutterText}>
                  {r.kind === "hunk" ? " " : gutter(r)}
                </Text>
              </View>
            ))}
          </View>
        )}
        <SidewaysScroll showsHorizontalScrollIndicator={false} style={styles.flex} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
          <View style={{ minWidth: w }}>
            {rows.map((r, i) =>
              r.kind === "hunk" ? (
                <View key={i} style={styles.hunkRow}>
                  <Text
                    variant="mono.small"
                    color="tertiary"
                    style={[styles.codeText, inline ? styles.inlineStart : null]}
                    accessibilityLabel={t`Changes near line ${{ line: rows[i + 1]?.now ?? rows[i + 1]?.old ?? "" }}`}
                  >
                    {r.text}
                  </Text>
                </View>
              ) : (
                <View key={i} style={[styles.line, { backgroundColor: tint(colors, r.kind) }]} accessible accessibilityLabel={spoken(r)}>
                  <Text variant="mono.small" style={[styles.codeText, inline ? styles.inlineStart : null]}>
                    {inline ? gutter(r) : null}
                    {inline ? " " : null}
                    {code(r, i)}
                  </Text>
                </View>
              ),
            )}
          </View>
        </SidewaysScroll>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  summary: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingVertical: 8 },
  boxes: { gap: 10, marginHorizontal: INSET - CARD_PAD },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: BOX, borderCurve: "continuous", overflow: "hidden" },
  fileHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingHorizontal: 12 },
  fileGlyph: { width: 13, height: 13 },
  rows: { flexDirection: "row", paddingBottom: 6 },
  hunkRow: { paddingTop: 8, paddingBottom: 4 },
  line: { paddingVertical: 1 },
  gutterText: { paddingStart: 10, paddingEnd: 8 },
  codeText: { paddingEnd: 14 },
  inlineStart: { paddingStart: 10 },
  more: { marginTop: -4 },
});
