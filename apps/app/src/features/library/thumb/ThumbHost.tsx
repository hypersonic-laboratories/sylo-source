/**
 * The thumbnailer's hidden host on iOS and Android: a one-pixel, invisible native web view that is mounted only while a page is being drawn. Its document
 * is ours (./host.ts), with the one page in it as data: the page's markup is parsed and drawn to a small picture and never given to a live frame, so none of
 * its scripts run. The view's message bridge is ours to hear and the document posts ONE message, a small JPEG address; anything else, from a frame that is
 * not the document's own or after the first, is dropped. A build without the native view has no renderer, and a page keeps its designed face.
 *
 * The view is made once for a run of jobs and kept for a few seconds after the last (making a native web view is most of what a thumbnail costs on a phone;
 * drawing is a few tens of milliseconds): each job is the next document loaded into it, and it goes when the queue has stayed empty.
 *
 * A view can die under a job (its content process ends: a picture too big for the phone's memory, the system reclaiming it). Expo's view answers the
 * platform that it is handled, so the app lives on, and tells us: the view is made again at once (a new `key`) and the job is told the host was lost, which
 * the service asks again later, not that its page can not be drawn (./host-health.ts). A view that never answers is the same after THUMB_TIMEOUT_MS + 3 s. A
 * new view that is lost on its first job too is given a rest, and jobs in that time are answered at once instead of each waiting out the 15 s.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { NativeWebView, pageFrameAvailable } from "@/ui/WebPageFrame";
import { thumbAnswer } from "./answer";
import { THUMB_TIMEOUT_MS, type ThumbKind } from "./host";
import { createHostHealth } from "./host-health";
import { thumbHostUri } from "./host-uri";
import { HOST_LOST } from "./service";
import { setPageRenderer } from "./thumbs";

type Job = { id: string; kind: ThumbKind; source: string; done: (uri: string | undefined | typeof HOST_LOST) => void };

/** How long the view is kept after its last job: a queue of tiles is one run, a Library opened again later is another. */
const WARM_MS = 4_000;
/** What the view holds between jobs: nothing, with no script. */
const BLANK = "about:blank";

export function ThumbHost() {
  const [job, setJob] = useState<Job | undefined>();
  const [warm, setWarm] = useState(false);
  const [viewKey, setViewKey] = useState(0);
  const health = useRef(createHostHealth(Date.now));
  const current = useRef<Job | undefined>(undefined);
  const cool = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const finish = useCallback((uri: string | undefined | typeof HOST_LOST) => {
    const open = current.current;
    if (open === undefined) return;
    current.current = undefined;
    setJob(undefined);
    // the view stays for the next job of the run, and goes when none comes
    if (cool.current !== undefined) clearTimeout(cool.current);
    cool.current = setTimeout(() => setWarm(false), WARM_MS);
    open.done(uri);
  }, []);

  /** The view died or never answered: a new one for the next job, and this job is told the host was lost. */
  const lose = useCallback(() => {
    // a view that dies between jobs costs nothing: it is made again, and no job was lost with it
    if (current.current !== undefined) health.current.lost();
    setViewKey((key) => key + 1);
    finish(HOST_LOST);
  }, [finish]);

  useEffect(
    () => () => {
      if (cool.current !== undefined) clearTimeout(cool.current);
    },
    [],
  );

  useEffect(() => {
    if (!pageFrameAvailable) return;
    return setPageRenderer(
      (source, id, kind = "page") =>
        new Promise((done) => {
          // one at a time (the service sends one): a second is answered as not drawn
          if (current.current !== undefined) return done(undefined);
          // a host that has just lost a new view too is given a rest: no job waits for it
          if (!health.current.ready()) return done(HOST_LOST);
          const next = { id, kind, source, done };
          current.current = next;
          if (cool.current !== undefined) clearTimeout(cool.current);
          cool.current = undefined;
          setWarm(true);
          setJob(next);
        }),
    );
  }, []);

  // a document that never answers does not hold the next page up
  useEffect(() => {
    if (job === undefined) return;
    const timer = setTimeout(lose, THUMB_TIMEOUT_MS + 3_000);
    return () => clearTimeout(timer);
  }, [job, lose]);

  if (!warm || NativeWebView === null) return null;
  return (
    <View pointerEvents="none" style={styles.hidden} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <NativeWebView
        key={viewKey}
        source={{ uri: job === undefined ? BLANK : thumbHostUri(job) }}
        injectedJavaScriptObject="{}"
        useExpoModulesBridge={false}
        mediaPlaybackRequiresUserAction
        onMessage={(event) => {
          if (job === undefined) return;
          const uri = thumbAnswer(event.nativeEvent.data, job.id);
          if (uri === null) return;
          health.current.alive();
          finish(uri.uri);
        }}
        onRenderProcessGone={lose}
        onContentProcessDidTerminate={lose}
        style={styles.view}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", start: 0, bottom: 0 },
  view: { width: 1, height: 1 },
});
