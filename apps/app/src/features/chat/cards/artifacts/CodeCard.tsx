/**
 * CodeCard: code Sylo wrote, to read and take. It never waits on you, so it has no beam, no
 * answer and no receipt: it's Sylo's work to look at (`shape="card"`, 24).
 *
 *   ╭────────────────────────────────────────╮
 *   │ (</>) A script that renames your        │  Sylo's words; the language and length
 *   │       receipts by date                  │
 *   │       Python · 31 lines                 │
 *   │ ┌─────────────────────────────────────┐ │  the well, 12 from the card's edge (radius 24 − 12)
 *   │ │ rename_receipts.py          ⧉ Copy  │ │  the file's tab; Copy → Copied
 *   │ │  1  #!/usr/bin/env python3          │ │  numbers in a fixed gutter, the code scrolls sideways
 *   │ │  …                                  │ │
 *   │ │ Show all 31 lines                   │ │  folded past 14
 *   │ └─────────────────────────────────────┘ │
 *   │ (✓) Ran in your pod · 0.4 s             │  or (!) Didn’t finish · 0.4 s
 *   │ ┌─────────────────────────────────────┐ │  what it printed, folded past 6
 *   ╰────────────────────────────────────────╯
 *
 * - The file's name lives on the well's tab, where it labels the code (an editor's habit); the head
 *   says the language and the length, so neither line repeats the other.
 * - One element for VoiceOver at the top ("Code, Python, 31 lines"); the code itself stays readable
 *   and selectable inside.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { concentric, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CodeArtifact } from "@/mock/cards/types";
import { Text } from "@/ui";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { CARD_PAD, CardHead } from "../parts";
import type { ArtifactCardProps } from "../props";
import { CodeView, codeLines, MonoBlock } from "./CodeView";
import { lineCount, Mark, seconds, useFresh } from "./kit";
import { LANGUAGE_NAME } from "./syntax";

/** Dev only: headless states open the folds (`code-long`). */
export const codeDev = { live: false, showAll: () => {} };

/** The wells sit 12 pt from the card's edge: more room for code, corners concentric with the card. */
const INSET = 12;
const WELL = concentric(radius.card, INSET);
const NONE = {} as Record<never, ReceiptSpec>;

export function CodeCard({ artifact: code, at }: ArtifactCardProps<CodeArtifact>) {
  useLanguageUpdates();
  const fresh = useFresh(at);
  const [open, setOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const count = codeLines(code.code).length;
  const language = LANGUAGE_NAME[code.language];

  useEffect(() => {
    if (!__DEV__) return;
    codeDev.live = true;
    codeDev.showAll = () => {
      setOpen(true);
      setOutputOpen(true);
    };
    return () => {
      codeDev.live = false;
      codeDev.showAll = () => {};
    };
  });

  return (
    <CardShell<never> outcome={null} receipts={NONE} fresh={fresh} shape="card" accessibilityLabel={t`Code, ${language}, ${{ lineCount: lineCount(count) }}`}>
      <CardHead
        title={code.title}
        glyph={{ ios: "chevron.left.forwardslash.chevron.right", android: "code", web: "code" }}
        detail={t`${language} · ${{ lineCount: lineCount(count) }}`}
      />
      <View style={styles.bleed}>
        <CodeView
          code={code.code}
          language={code.language}
          filename={code.filename}
          label={language}
          corner={WELL}
          open={open}
          onToggle={() => setOpen((o) => !o)}
        />
      </View>
      {code.ran ? (
        <View style={styles.ran}>
          <View
            style={styles.ranLine}
            accessible
            accessibilityLabel={
              code.ran.ok ? t`Ran in your pod in ${{ seconds: seconds(code.ran.ms) }}` : t`Didn’t finish, after ${{ seconds: seconds(code.ran.ms) }}`
            }
          >
            <Mark tone={code.ran.ok ? "done" : "failed"} />
            <Text variant="footnote" color="secondary" style={styles.flex}>
              {/* a no-break space before the dot: at large text "· 0.4 s" never starts a line */}
              {`${code.ran.ok ? t`Ran in your pod` : t`Didn’t finish`}\u00A0· ${seconds(code.ran.ms)}`}
            </Text>
          </View>
          {code.ran.output.length ? (
            <View style={styles.bleed}>
              <MonoBlock lines={code.ran.output} corner={WELL} open={outputOpen} onToggle={() => setOutputOpen((o) => !o)} label={t`What it printed`} />
            </View>
          ) : null}
        </View>
      ) : null}
    </CardShell>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  bleed: { marginHorizontal: INSET - CARD_PAD },
  ran: { gap: 10, marginTop: 2 },
  ranLine: { flexDirection: "row", alignItems: "center", gap: 8 },
});
