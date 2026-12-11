/**
 * The kept receipts after one row of the conversation (./kept.ts): what became of the asks answered while this row was the newest. Nothing at all for a
 * row with none, which is nearly every row: one shallow read of the store, no view.
 *
 *   <KeptReceipts after={item.id} />
 */
import { t } from "@lingui/core/macro";
import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Receipt } from "../cards/Receipt";
import { ASK_GAP } from "./AskColumn";
import { type AskPreview, type KeptReceipt, keptAfter, useKept } from "./kept";
import { openPreview } from "./preview";

export const KeptReceipts = memo(function KeptReceipts({ after }: { after: string }) {
  // this row's own, as one string (a primitive, so a change to another row's receipts draws nothing here; a list made each time would draw forever),
  // then read whole from the store only for a row that has some
  const sig = useKept((s) => rowSignature(s.kept, s.live, after));
  // `sig` is what changes when this row's receipts do; the list itself is read from the store
  const here = useMemo(() => (sig === "" ? [] : keptAfter(useKept.getState(), after)), [sig, after]);
  if (here.length === 0) return null;
  return (
    <View style={styles.column}>
      {here.map((k) => (
        <Receipt
          key={k.id}
          mark={k.mark}
          text={k.text}
          {...(k.preview === undefined
            ? {}
            : { onPress: () => openPreview({ preview: k.preview as AskPreview, mark: k.mark, text: k.text, at: k.at }), hint: t`Shows what it was` })}
        />
      ))}
    </View>
  );
});

/** What this row draws, in a word: "" for none (nearly every row), else each receipt's id, mark and words, so the row draws again when one changes. */
function rowSignature(kept: readonly KeptReceipt[], live: ReadonlySet<string>, after: string): string {
  let sig = "";
  for (const k of kept) if (k.after === after && !live.has(k.id)) sig += `${k.id}|${k.mark}|${k.text}\n`;
  return sig;
}

const styles = StyleSheet.create({
  // where the ask's own column stood: the same gap above it and between receipts (./AskColumn.tsx)
  column: { gap: ASK_GAP, paddingTop: ASK_GAP },
});
