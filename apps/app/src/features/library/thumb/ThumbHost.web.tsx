/**
 * The thumbnailer's hidden host in a browser: a one-pixel invisible frame at /thumb-frame (apps/app/public/thumb-frame.html, served with its own policy
 * as a header: sandboxed to an opaque origin, nothing from the network, no frames), mounted only while a page is being drawn. The page is handed to it in
 * one message and only parsed and drawn there (./host.ts): none of its scripts run. It answers with ONE message, a small JPEG address; a message from
 * any other window, or after the first, is dropped. The desktop app has the same host: its build holds the page too (public/thumb-frame.html), Tauri serves
 * it to the frame as /thumb-frame, and its policy (apps/desktop/src-tauri/tauri.conf.json) lets the app frame it (`frame-src 'self'`).
 */
import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { thumbAnswer } from "./answer";
import { jobSource, THUMB_TIMEOUT_MS, type ThumbKind } from "./host";
import { createHostHealth } from "./host-health";
import { HOST_LOST } from "./service";
import { setPageRenderer } from "./thumbs";

/** Where the host page is served, beside the app. */
export const THUMB_HOST_PATH = "/thumb-frame";

type Job = { id: string; kind: ThumbKind; source: string; done: (uri: string | undefined | typeof HOST_LOST) => void };

export function ThumbHost() {
  const [job, setJob] = useState<Job | undefined>();
  const current = useRef<Job | undefined>(undefined);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const health = useRef(createHostHealth(Date.now));

  const finish = useCallback((uri: string | undefined | typeof HOST_LOST) => {
    const open = current.current;
    if (open === undefined) return;
    current.current = undefined;
    setJob(undefined);
    open.done(uri);
  }, []);

  useEffect(() => {
    return setPageRenderer(
      (source, id, kind = "page") =>
        new Promise((done) => {
          if (current.current !== undefined) return done(undefined);
          if (!health.current.ready()) return done(HOST_LOST);
          const next = { id, kind, source, done };
          current.current = next;
          setJob(next);
        }),
    );
  }, []);

  useEffect(() => {
    if (job === undefined) return;
    // a frame that never answers is a host that was lost (the next job gets a new frame, as every job does): asked again later, not given up on
    const timer = setTimeout(() => {
      health.current.lost();
      finish(HOST_LOST);
    }, THUMB_TIMEOUT_MS + 3_000);
    const hear = (event: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (win == null || event.source !== win) return;
      const data = event.data as { ready?: unknown } | null;
      if (data !== null && typeof data === "object" && data.ready === true) {
        win.postMessage({ id: job.id, kind: job.kind, source: jobSource(job.kind, job.source) }, "*");
        return;
      }
      const answer = thumbAnswer(event.data, job.id);
      if (answer === null) return;
      health.current.alive();
      finish(answer.uri);
    };
    window.addEventListener("message", hear);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("message", hear);
    };
  }, [job, finish]);

  if (job === undefined) return null;
  return (
    <View pointerEvents="none" style={styles.hidden} aria-hidden>
      {createElement("iframe", {
        key: job.id,
        ref: frame,
        src: THUMB_HOST_PATH,
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        title: "",
        tabIndex: -1,
        "aria-hidden": true,
        style: { border: 0, width: 1, height: 1 },
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", left: 0, bottom: 0 },
});
