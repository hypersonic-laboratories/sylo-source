"use dom";
/**
 * The GPU graph's page: one full-size element that the stage (./stage) fills. On the phones Expo runs this file inside a web view (the video
 * card is reached through the page), and on the web and desktop it is an ordinary component in the app's own page. Either way what comes in
 * is plain data, so the heavy part (the graph, as numbers) is pulled through `getLoad` once per change and never sits in a prop.
 *
 *   <GpuGraphDom loadKey="…" getLoad={…} ink={…} selected={-1} reduced={false} active press={…} />
 */
import type { DOMProps } from "expo/dom";
import { useEffect, useRef } from "react";

import type { GpuLoad } from "./model";
import { type GpuInk, GpuStage } from "./stage";

export type GpuGraphDomProps = {
  /** Changes when the graph to draw changes; `getLoad` is asked for it then. */
  loadKey: string;
  getLoad: () => Promise<GpuLoad>;
  ink: GpuInk;
  /** The picked node, -1 for none. */
  selected: number;
  reduced: boolean;
  /** The screen is in front. */
  active: boolean;
  /** A tap: the node index, -1 for the empty stage. */
  press: (i: number) => Promise<void> | void;
  /** A haptic the phone gives. */
  haptic: (kind: "arm" | "commit") => Promise<void> | void;
  /** The first graph is on the video card. */
  ready: () => Promise<void> | void;
  /** The video card could not start the graph. */
  failed: (why: string) => Promise<void> | void;
  /** What the page fills: the web view's whole page (a phone), or the element it is placed in (the web). */
  fill: "viewport" | "parent";
  /** How the web view is laid out (Expo's; not read on the web). */
  dom?: DOMProps;
};

export default function GpuGraphDom(props: GpuGraphDomProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const stage = useRef<GpuStage | null>(null);
  const hands = useRef(props);
  hands.current = props;
  const ready = useRef(false);

  // the stage lives as long as the page
  useEffect(() => {
    const el = host.current;
    if (el === null) return;
    const s = new GpuStage(el, {
      press: (i) => void hands.current.press(i),
      haptic: (k) => void hands.current.haptic(k),
    });
    stage.current = s;
    // on the web the stage is in the app's own page: the page's tests and rigs read node places from it
    if (hands.current.fill === "parent") (window as { __gpuStage?: GpuStage }).__gpuStage = s;
    let gone = false;
    s.start().then(
      () => {
        if (gone) return;
        ready.current = true;
        s.pick(hands.current.selected);
        s.setActive(hands.current.active);
        void load();
      },
      (e: unknown) => {
        if (!gone) void hands.current.failed(e instanceof Error ? e.message : "start");
      },
    );
    const ro = new ResizeObserver(() => s.measure());
    ro.observe(el);
    return () => {
      gone = true;
      ready.current = false;
      ro.disconnect();
      s.stop();
      stage.current = null;
    };
  }, []);

  // what is drawn: asked for when its key changes (and once the stage is up)
  const asked = useRef("");
  const load = async () => {
    const s = stage.current;
    const key = hands.current.loadKey;
    if (s === null || !ready.current || key === "" || asked.current === key) return;
    asked.current = key;
    try {
      const data = await hands.current.getLoad();
      if (stage.current === s && hands.current.loadKey === key) {
        s.set(data, hands.current.ink, { reduced: hands.current.reduced });
        void hands.current.ready();
      } else if (stage.current === s) {
        asked.current = "";
        void load();
      }
    } catch {
      asked.current = "";
    }
  };
  useEffect(() => {
    void load();
  }, [props.loadKey]);

  useEffect(() => {
    stage.current?.pick(props.selected);
  }, [props.selected]);
  useEffect(() => {
    stage.current?.setActive(props.active);
  }, [props.active]);

  return (
    <div
      ref={host}
      style={{
        width: props.fill === "viewport" ? "100vw" : "100%",
        height: props.fill === "viewport" ? "100vh" : "100%",
        overflow: "hidden",
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        background: props.ink.bg,
      }}
    />
  );
}
