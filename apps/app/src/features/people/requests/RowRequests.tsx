/**
 * The request and question cards beside one row of the main chat (the people spec, rule 69), drawn inside the row's own cell: under it, or over the first row. Each
 * card reads its own state, so a streamed word, a scroll or another card changing draws none of them again, and a row with none is one look at the places.
 *
 *   <RowRequests row={item.id} at="below" />
 */
import { memo, use, useCallback } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { CardAct } from "@/core/people/requests-client";
import { layout, radius } from "@/design";
import { ASK_GAP } from "@/features/chat/asks/AskColumn";
import { CardMark } from "@/features/chat/OpenMessageMark";
import { useChatMax } from "@/features/chat/useChatColumn";
import { useSession } from "@/session/session";
import { RequestCard } from "./RequestCard";
import { RESTING } from "./request-acts";
import type { RequestDeck } from "./request-deck";
import { openRequestSheet } from "./request-menu";
import { markOf } from "./request-open";
import { CardPlacesContext } from "./request-places.context";
import { pressAct } from "./request-say";
import { requestView } from "./request-view";

export const RowRequests = memo(function RowRequests({ row, at }: { row: string; at: "above" | "below" }) {
  const ids = use(CardPlacesContext)[at].get(row);
  return ids === undefined ? null : <Cards ids={ids} style={at === "above" ? styles.above : styles.below} />;
});

/** The cards of a main chat that has no message yet: in the empty chat's place, from the top. `top` is the header's height. */
export function LoneRequests({ ids, top }: { ids: readonly string[]; top: number }) {
  const maxWidth = useChatMax();
  return (
    <ScrollView style={styles.fill} contentContainerStyle={[styles.lone, { paddingTop: top }]} keyboardShouldPersistTaps="handled">
      <View style={[styles.column, { maxWidth }]}>
        <Cards ids={ids} style={styles.below} />
      </View>
    </ScrollView>
  );
}

function Cards({ ids, style }: { ids: readonly string[]; style: object }) {
  const deck = useSession((s) => s.requests);
  if (deck === undefined) return null;
  return (
    <View style={style}>
      {ids.map((id) => (
        <LiveCard key={id} deck={deck} id={id} />
      ))}
    </View>
  );
}

const LiveCard = memo(function LiveCard({ deck, id }: { deck: RequestDeck; id: string }) {
  const card = useStore(deck.state, (s) => s.cards.get(id));
  const contact = useStore(deck.state, (s) => (card === undefined ? undefined : s.contacts.get(card.account)));
  const doing = useStore(deck.acts, (s) => s.doing.get(id) ?? RESTING);
  // draws the card once more as it runs out by this device's clock, with no frame to say so
  useStore(deck.state, (s) => card?.exp !== undefined && s.ranOut >= card.exp);
  const { step, draft } = deck.acts.getState();
  const onStep = useCallback((next: Parameters<typeof step>[1]) => step(id, next), [step, id]);
  const onDraft = useCallback((text: string) => draft(id, text), [draft, id]);
  const onMenu = useCallback(() => openRequestSheet({ id, kind: "menu" }), [id]);
  const onAct = useCallback(
    async (what: CardAct) => {
      if (!(await pressAct(deck, id, what)) && deck.acts.getState().doing.get(id)?.problem === "terms_required") {
        openRequestSheet({ id, kind: "terms" });
      }
    },
    [id, deck],
  );
  if (card === undefined) return null;
  const now = Date.now();
  return (
    <CardMark id={markOf(id)} corner={radius.card}>
      <RequestCard
        view={requestView(card, contact, now)}
        doing={doing}
        now={now}
        onStep={onStep}
        onDraft={onDraft}
        onAct={(what) => void onAct(what)}
        onMenu={onMenu}
      />
    </CardMark>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // the gap the asks and their receipts keep in the conversation
  below: { gap: ASK_GAP, paddingTop: ASK_GAP },
  above: { gap: ASK_GAP, paddingBottom: ASK_GAP },
  lone: { paddingHorizontal: layout.gutter.compact, paddingBottom: ASK_GAP, alignItems: "center" },
  column: { width: "100%" },
});
