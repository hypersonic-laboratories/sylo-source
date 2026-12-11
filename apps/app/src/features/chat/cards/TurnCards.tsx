/**
 * TurnCards: a reply's request and artifact cards, in the order they arrived, under its words
 * (wave 2: after the ledger has folded, one spell at a time). Each kind has its card;
 * this file only dispatches. Cards stack one row gap apart, as the chat's rows do (../row-gap). Besides what Sylo makes and needs: the
 * weather it looked up, and the texts and calls it drafted for your phone (phone/).
 *
 *   <TurnCards turn={turn} name="Sylo" />
 */
import { type ReactNode, use, useRef } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { radius } from "@/design";
import { RevealFocused } from "@/ui/reveal-focused";
import { CardMark } from "../OpenMessageMark";
import { RevealRangeContext } from "../reveal";
import { grew } from "../reveal-range";
import { gapBetween } from "../row-gap";
import type { AssistantItem } from "../store";
import { CodeCard } from "./artifacts/CodeCard";
import { DiffCard } from "./artifacts/DiffCard";
import { DocumentCard } from "./artifacts/DocumentCard";
import { EmailCard } from "./artifacts/EmailCard";
import { InviteCard } from "./artifacts/InviteCard";
import { PictureCard } from "./artifacts/PictureCard";
import { isMakingId } from "./artifacts/picture-making";
import { HandoffCard } from "./browser/HandoffCard";
import { requestCards } from "./browser/standing";
import { CallCard } from "./phone/CallCard";
import { TextCard } from "./phone/TextCard";
import type { ArtifactCardProps, RequestCardProps } from "./props";
import { CardPickerCard } from "./requests/CardPickerCard";
import { ChoiceCard } from "./requests/ChoiceCard";
import { CvcCard } from "./requests/CvcCard";
import { FileCard } from "./requests/FileCard";
import { OtpCard } from "./requests/OtpCard";
import { PayRowCard } from "./requests/PayRowCard";
import { SignInCard } from "./requests/SignInCard";
import { WeatherCard } from "./weather/WeatherCard";

export function TurnCards({ turn, name }: { turn: AssistantItem; name: string }) {
  // a turn's pictures are keyed by their order, so a picture takes the card of the place its step held while it was made (thread-map's `withMaking`): the card
  // stays, and the picture comes in where the dots were. A document and every other card are keyed by their id.
  const pictureKeys = new Map(
    (turn.artifacts ?? [])
      .filter((a) => a.artifact.kind === "picture")
      .sort((x, y) => x.at - y.at)
      .map((a, i) => [a.artifact.id, `p-${i}`]),
  );
  const entries = [
    ...(turn.artifacts ?? []).map((a) => ({
      at: a.at,
      key: pictureKeys.get(a.artifact.id) ?? `a-${a.artifact.id}`,
      node: (
        <CardMark id={isMakingId(a.artifact.id) ? "" : a.artifact.id} corner={radius.card}>
          <ArtifactCard turn={turn} artifact={a.artifact} at={a.at} state={a.state} name={name} />
        </CardMark>
      ),
    })),
    // a browser opened for the person is an offer, not a card (its detail holds the browser)
    ...requestCards(turn.requests).map((r) => ({
      at: r.at,
      key: `r-${r.request.id}`,
      node: (
        <CardMark id={r.request.id}>
          <KeepClear waiting={r.answer === undefined}>
            <RequestCard turn={turn} request={r.request} at={r.at} answer={r.answer} name={name} />
          </KeepClear>
        </CardMark>
      ),
    })),
  ].sort((x, y) => x.at - y.at);
  if (!entries.length) return null;
  return (
    <View style={{ gap: gapBetween("card", "card") }}>
      {entries.map((e) => (
        <View key={e.key}>{e.node}</View>
      ))}
    </View>
  );
}

function ArtifactCard(props: ArtifactCardProps) {
  const a = props.artifact;
  switch (a.kind) {
    case "email":
      return <EmailCard {...props} artifact={a} />;
    case "code":
      return <CodeCard {...props} artifact={a} />;
    case "diff":
      return <DiffCard {...props} artifact={a} />;
    case "document":
      return <DocumentCard {...props} artifact={a} />;
    case "picture":
      return <PictureCard {...props} artifact={a} />;
    case "invite":
      return <InviteCard {...props} artifact={a} />;
    case "weather":
      return <WeatherCard {...props} artifact={a} />;
    case "text":
      return <TextCard {...props} artifact={a} />;
    case "call":
      return <CallCard {...props} artifact={a} />;
  }
}

function RequestCard(props: RequestCardProps) {
  const r = props.request;
  switch (r.kind) {
    case "otp":
      return <OtpCard {...props} request={r} />;
    case "signin":
      return <SignInCard {...props} request={r} />;
    case "card":
      // a real browser task's payment is decided on the pay sheet: its row says where it stands
      return r.live ? <PayRowCard {...props} request={r} /> : <CardPickerCard {...props} request={r} />;
    case "cvc":
      return <CvcCard {...props} request={r} />;
    case "choice":
      return <ChoiceCard {...props} request={r} />;
    case "file":
      return <FileCard {...props} request={r} />;
    case "handoff":
      return <HandoffCard {...props} request={r} />;
  }
}

/**
 * A request card that is waiting keeps its foot above the composer. The composer is an overlay over the list, and a card that asks for more than it did
 * (a code field arriving, an error line) grows into the room under it; without this the new foot, and any field in it, sat covered, and a tap there reached
 * the composer. So when the card grows, and when a field in it takes the focus, the list shows it whole (RevealRangeContext, ./reveal-range.ts). General:
 * every request card, whatever it asks.
 */
function KeepClear({ waiting, children }: { waiting: boolean; children: ReactNode }) {
  const revealRange = use(RevealRangeContext);
  const ref = useRef<View>(null);
  const height = useRef(0);
  const show = () => {
    if (!waiting) return;
    ref.current?.measureInWindow((_x, y, _w, h) => revealRange?.(y, y + h));
  };
  const onLayout = (e: LayoutChangeEvent) => {
    const now = e.nativeEvent.layout.height;
    const grown = grew(height.current, now);
    height.current = now;
    if (grown) show();
  };
  return (
    <RevealFocused.Provider value={show}>
      <View ref={ref} onLayout={onLayout}>
        {children}
      </View>
    </RevealFocused.Provider>
  );
}
