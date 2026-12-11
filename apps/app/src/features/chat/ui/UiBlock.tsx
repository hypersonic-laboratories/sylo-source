/**
 * UiBlock: a `sylo-ui` block in one of Sylo's replies, drawn with the app's own components (client protocol, rules 265 to 276). The block
 * is data: it is read with the protocol's strict reading (./blocks `readBlock`), never trusted to have been repaired, and nothing in it
 * runs. Its look is generated UI's own (./parts): flat, calm, never a verified card's.
 *
 *   <UiBlock body={span.body} open={span.open} blockKey={`${messageId}:0`} />
 *
 * STREAMING. While the block is open it is read again at most once every 80 ms. The root comes first, so the block's shell lays out as soon
 * as it arrives: each child whose statement isn't whole yet stands as a skeleton in the shape it is starting to be (a table's rows, a
 * row of tiles), and becomes its component the moment its line ends, with a 150 ms fade, never letter by letter. The block only grows
 * downward; skeletons are a little shorter than what replaces them, and the turn holds its height while it is the chat's end (Messages),
 * so the transcript's follow (./follow) sees steady growth and never a jump. Reduce Motion: components appear without the fade.
 * The committed message replaces what the stream built (rule 22): a block the loop repaired is drawn as repaired.
 *
 * A child that didn't pass reads as its plain words; a block with no root to draw reads as text whole. Every tap is one of four
 * (./blocks `tapFor`, ./act): send the words shown, draft into the composer, open a page or a thing on this device, or ask before a link.
 */

import { t } from "@lingui/core/macro";
import { slugify } from "@sylo/mepedia/address";
import { allowCardOf, type UiAction, type UiNode, type UiReading } from "@sylo/protocol/client/ui";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { usePages } from "@/features/mepedia/pages/use-pages";
import { UiAddCard } from "@/features/settings/custom/AddCard";
import { addCardProposal } from "@/features/settings/custom/custom-connectors";
import { useThingsSource } from "@/features/things/source";
import { useLanguageUpdates } from "@/i18n/Provider";
import { UiAllowApp, UiConnect, UiConnectApp, UiImport, UiPlaceAsk } from "../onboarding/OnboardingCards";
import { UiPermissionAsk } from "../permission/PermissionCard";
import { useChat } from "../store";
import { openConfirmed, runTap } from "./act";
import {
  choiceKey,
  type DeviceTargets,
  mapsUrl,
  nestedIndex,
  pageIdFor,
  pendingShapes,
  readAgainIn,
  readBlock,
  type ShapeName,
  shapeOf,
  type Tap,
  tapFor,
  tapHint,
} from "./blocks";
import { ConfirmLink } from "./ConfirmLink";
import { echoedKey } from "./echo";
import { Arrive, FallbackText, PendingShape, STACK_GAP } from "./parts";
import { picksOf } from "./picks";
import { useSpent } from "./state";
import { choiceState, tapOnce } from "./tap";
import { UiBrief } from "./UiBrief";
import { UiFlight, UiLink, UiPlace } from "./UiCards";
import { type Choice, type ChoiceState, UiButtons, UiOptions } from "./UiChoices";
import { UiHeadsUp } from "./UiHeadsUp";
import { UiChecklist, UiTimeline } from "./UiLists";
import { UiMap } from "./UiMap";
import { UiChart, UiStats } from "./UiNumbers";
import { UiPicks } from "./UiPicks";
import { UiQuote } from "./UiQuote";
import { UiTable } from "./UiTable";

export type UiBlockProps = {
  /** The lines between the block's fences. */
  body: string;
  /** Its closing fence hasn't come yet: the block is still being written. */
  open: boolean;
  /** Its message's id and its place in it: what a sent choice and a ticked item are kept by. */
  blockKey: string;
  /** Its message is still being written: a `Map` draws no pin until the committed message brings the ones code placed. */
  streaming?: boolean;
};

export function UiBlock({ body, open, blockKey, streaming = false }: UiBlockProps) {
  useLanguageUpdates();
  const reading = useReading(body, open);
  const [asking, setAsking] = useState<string | null>(null);
  // whether the block was being written when it first showed: only then do its components arrive with a fade
  const [streamedAtMount] = useState(open);
  const ask = (url: string) => setAsking(url);
  const confirm = asking ? <ConfirmLink url={asking} onOpen={() => openConfirmed(asking)} onClose={() => setAsking(null)} /> : null;
  if (reading.kind === "waiting") {
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t`Laying it out`} accessibilityState={{ busy: true }}>
        <PendingShape shape={pendingShapes(body)[0]} />
      </View>
    );
  }
  if (reading.kind === "text") return <FallbackText text={reading.text} />;
  const children = reading.root.children;
  const shapes = open ? pendingShapes(body) : [];
  const needsTargets = children.some(opensOnDevice);
  const stack = (targets: DeviceTargets | undefined) => (
    <View style={styles.stack} accessibilityState={open ? { busy: true } : undefined}>
      {children.map((node, i) =>
        node.type === "Pending" ? (
          <PendingShape key={`${i}p`} shape={shapeOf(shapes, children, i) as ShapeName | undefined} />
        ) : sharesCard(children, i) ? null : (
          <Arrive key={`${i}c`} animate={streamedAtMount}>
            <Child node={node} chart={chartAfter(children, i)} index={i} blockKey={blockKey} targets={targets} ask={ask} streaming={open || streaming} />
          </Arrive>
        ),
      )}
    </View>
  );
  return (
    <>
      {needsTargets ? <WithTargets>{stack}</WithTargets> : stack(undefined)}
      {confirm}
    </>
  );
}

/**
 * The block read now, and again at most every 80 ms while it is written. A block that closes is read at once: the last read is the
 * committed text's.
 */
function useReading(body: string, open: boolean): UiReading {
  const [state, setState] = useState(() => ({ body, open, reading: readBlock(body, open) }));
  const lastAt = useRef(0);
  const current = state.body === body && state.open === open;
  useEffect(() => {
    if (current) return;
    const read = () => {
      lastAt.current = Date.now();
      setState({ body, open, reading: readBlock(body, open) });
    };
    if (!open) return read();
    const t = setTimeout(read, readAgainIn(lastAt.current, Date.now()));
    return () => clearTimeout(t);
  }, [body, open, current]);
  // a closed block never shows a stale read for a frame
  return !open && !current ? readBlock(body, open) : state.reading;
}

/** Whether a child has a tap that opens something on this device: only then are the device's pages and things looked at. */
function opensOnDevice(node: UiNode): boolean {
  const opens = (action: UiAction) => action.kind === "open";
  if (node.type === "Options") return node.options.some((o) => opens(o.action));
  if (node.type === "Buttons") return node.buttons.some((b) => opens(b.action));
  if (node.type === "Quote") return node.action !== undefined && opens(node.action);
  return false;
}

/** The pages and things this device holds, for `@Open` (its hooks run only for a block that opens one). */
function WithTargets({ children }: { children: (targets: DeviceTargets) => ReactNode }) {
  const mepedia = useMepediaSource();
  const { pages } = usePages(mepedia.pages);
  const { things } = useThingsSource();
  const targets: DeviceTargets = {
    pageId: (address) => pageIdFor(address, pages, slugify),
    hasThing: (id) => things.some((thing) => thing.id === id),
  };
  return children(targets);
}

type ChildProps = {
  node: Exclude<UiNode, { type: "Pending" }>;
  /** A `Chart` right after a `Stats`: drawn in the numbers' card, under them (./UiNumbers). */
  chart?: ChartNode;
  index: number;
  blockKey: string;
  targets: DeviceTargets | undefined;
  ask: (url: string) => void;
  streaming: boolean;
};

type ChartNode = Extract<UiNode, { type: "Chart" }>;

/** The chart that shares a `Stats` card: the `Chart` right after it, when there is one. */
const chartAfter = (nodes: readonly UiNode[], i: number): ChartNode | undefined => {
  const next = nodes[i + 1];
  return nodes[i]?.type === "Stats" && next?.type === "Chart" ? next : undefined;
};
/** A `Chart` right after a `Stats` is drawn in the numbers' card (`chartAfter`), not on its own. */
const sharesCard = (nodes: readonly UiNode[], i: number): boolean => i > 0 && nodes[i]?.type === "Chart" && nodes[i - 1]?.type === "Stats";

/** One child of the root. Kept while its node reads the same, so a block streaming below it never redraws it. */
const Child = memo(
  function Child({ node, chart, index, blockKey, targets, ask, streaming }: ChildProps) {
    switch (node.type) {
      case "Table":
        return <UiTable header={node.header} rows={node.rows} caption={node.caption} />;
      case "Options":
        return (
          <Choices
            blockKey={blockKey}
            index={index}
            targets={targets}
            ask={ask}
            items={node.options.map((o) => ({ title: o.title, detail: o.detail, action: o.action }))}
          >
            {(choices, stateOf, onTap) => <UiOptions choices={choices} stateOf={stateOf} onTap={onTap} />}
          </Choices>
        );
      case "Buttons":
        return (
          <Choices blockKey={blockKey} index={index} targets={targets} ask={ask} items={node.buttons.map((b) => ({ title: b.label, action: b.action }))}>
            {(choices, stateOf, onTap) => <UiButtons choices={choices} stateOf={stateOf} onTap={onTap} />}
          </Choices>
        );
      case "Place":
        return (
          <UiPlace
            name={node.name}
            address={node.address}
            note={node.note}
            onMaps={() => runTap(tapFor({ kind: "open_url", url: mapsUrl(node.name, node.address, Platform.OS), host: "" }), ask)}
          />
        );
      case "Map":
        return <UiMap node={node} blockKey={`${blockKey}:${index}`} streaming={streaming} ask={ask} />;
      case "Flight":
        return (
          <UiFlight
            airline={node.airline}
            number={node.number}
            from={node.from}
            to={node.to}
            departs={node.departs}
            arrives={node.arrives}
            price={node.price}
          />
        );
      case "Fares":
      case "Stays": {
        const picks = picksOf(node, index);
        return (
          <Choices blockKey={blockKey} index={index} targets={targets} ask={ask} items={picks.items}>
            {(choices, stateOf, onTap) => <UiPicks picks={picks} choices={choices} stateOf={stateOf} onTap={onTap} />}
          </Choices>
        );
      }
      case "Checklist":
        return <UiChecklist blockKey={`${blockKey}:${index}`} title={node.title} items={node.items} />;
      case "Timeline":
        return <UiTimeline steps={node.steps} />;
      case "Stats":
        return <UiStats stats={node.stats} chart={chart} />;
      case "Chart":
        return <UiChart kind={node.kind} labels={node.labels} values={node.values} title={node.title} />;
      case "Link":
        return (
          <UiLink
            url={node.url}
            host={node.host}
            title={node.title}
            summary={node.summary}
            onOpen={() => runTap(tapFor({ kind: "open_url", url: node.url, host: node.host }), ask)}
          />
        );
      // a written piece whole on one card; its action opens or edits, the same taps as a block's choices (./blocks `tapFor`)
      case "Quote": {
        const { action } = node;
        return (
          <UiQuote
            kind={node.kind}
            body={node.body}
            fields={node.fields}
            action={action}
            onAction={() => (action === undefined ? undefined : runTap(tapFor(action, targets), ask))}
          />
        );
      }
      // the guided start's cards: their words and taps are the app's, and their state the server's marker (../onboarding); the block names the card
      case "Connect": {
        // an Add card (a proposed custom server) is a Connect card named for its proposal
        const proposal = addCardProposal(node.provider);
        // a card that turns a connected app's level on is a Connect card named allow-, the app and the level
        const allow = allowCardOf(node.provider);
        if (allow !== undefined) return <UiAllowApp provider={allow.app} level={allow.level} />;
        // the person's email is the guided start's card, driven by its marker; any other app is a card of its own, driven by what this device holds of it
        return proposal !== undefined ? (
          <UiAddCard proposalId={proposal} />
        ) : node.provider === "email" ? (
          <UiConnect />
        ) : (
          <UiConnectApp provider={node.provider} />
        );
      }
      case "Import":
        // the card finds its own message in the thread by the block's key (`${messageId}:${n}`): the paste after it is what it stands on
        return <UiImport cardId={blockKey.slice(0, blockKey.lastIndexOf(":"))} />;
      case "PlaceAsk":
        return <UiPlaceAsk />;
      case "PermissionAsk":
        return <UiPermissionAsk what={node.what} />;
      case "Brief":
        return <UiBrief brief={node.brief} blockKey={`${blockKey}:${index}`} />;
      case "HeadsUp":
        // each item is its own pair of choices: a tap on one spends that item alone
        return (
          <UiHeadsUp
            items={node.items}
            acts={(item, i, render) => (
              <Choices
                blockKey={`${blockKey}#${i}`}
                index={index}
                targets={targets}
                ask={ask}
                items={[
                  { title: item.act.label, action: item.act.action },
                  { title: item.later.label, action: item.later.action },
                ]}
              >
                {render}
              </Choices>
            )}
          />
        );
      case "Text":
        return <FallbackText text={node.text} />;
      case "Stack":
        // the grammar keeps a Stack to the root; one that stands as a child is drawn as its children, one under another
        return (
          <View style={styles.stack}>
            {node.children.map((each, j) =>
              each.type === "Pending" ? (
                <PendingShape key={j} shape={undefined} />
              ) : sharesCard(node.children, j) ? null : (
                <Child
                  key={j}
                  node={each}
                  chart={chartAfter(node.children, j)}
                  index={nestedIndex(index, j)}
                  blockKey={blockKey}
                  targets={targets}
                  ask={ask}
                  streaming={streaming}
                />
              ),
            )}
          </View>
        );
    }
  },
  (a, b) =>
    a.index === b.index &&
    a.blockKey === b.blockKey &&
    a.targets === b.targets &&
    a.streaming === b.streaming &&
    JSON.stringify(a.node) === JSON.stringify(b.node) &&
    JSON.stringify(a.chart) === JSON.stringify(b.chart),
);

/**
 * A row of choices and its block's one send: each choice's tap (./blocks `tapFor`), its state (sent, passed over, not on this device, or
 * open), and what a tap does. A send spends the block (./state); a draft, a page or a link doesn't.
 */
function Choices({
  blockKey,
  index,
  targets,
  ask,
  items,
  children,
}: {
  blockKey: string;
  index: number;
  targets: DeviceTargets | undefined;
  ask: (url: string) => void;
  items: { title: string; detail?: string; action: UiAction }[];
  children: (choices: Choice[], stateOf: (c: Choice) => ChoiceState, onTap: (c: Choice) => void) => ReactNode;
}) {
  const choices: Choice[] = items.map((item, i) => {
    const tap: Tap = tapFor(item.action, targets);
    return { key: choiceKey(index, i), title: item.title, ...(item.detail ? { detail: item.detail } : null), tap, hint: tapHint(tap) };
  });
  // spent on this device now, or sent before (the pick is in the thread): a reload or a second device shows the same pick, the rest passed over
  const sent = useChat((s) =>
    echoedKey(
      s.items,
      blockKey,
      choices.map((c) => ({ key: c.key, send: c.tap.kind === "send" ? c.tap.text : undefined })),
    ),
  );
  const spentBy = useSpent(blockKey) ?? sent;
  const stateOf = (c: Choice): ChoiceState => choiceState(spentBy, c);
  const onTap = (c: Choice) => void tapOnce(blockKey, c, stateOf(c), (tap) => runTap(tap, ask, blockKey));
  return children(choices, stateOf, onTap);
}

const styles = StyleSheet.create({
  stack: { gap: STACK_GAP, alignSelf: "stretch" },
});
