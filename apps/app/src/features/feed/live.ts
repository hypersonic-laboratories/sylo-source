/**
 * A signed-in build's Feed: the posts your Sylo has written for the person, as the session holds them (client protocol rules 326 to 336).
 * The screen asks for the list when it shows and lets it go when it doesn't; the last edition drawn is kept for as long as the chat holds it
 * (./edition.ts), in memory only while the app runs, so a screen that comes back, or a connection that drops and returns, never shows the posts
 * gone and written anew. An update is asked for (silent) when the held edition is due a new one, and whenever the person pulls, and what becomes of
 * a pull is one line over the list. Posts held while the feed cannot be brought up to date say so in one line. Nothing here is a sample.
 */
import type { FeedView } from "@sylo/protocol/client/feed-held";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { setupLine } from "@/core/auth/setup-words";
import type { ChatStore } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { useScreenFocused } from "@/design";
import { useSession } from "@/session/session";
import { briefSentHere } from "./brief-notice";
import { noteEdition, useRestoredEdition } from "./cached";
import { keep, settle, UNHELD } from "./edition";
import { bind, hear, retryFailed, takesPictures } from "./media-store";
import { heardOpen, memory } from "./memory";
import {
  blockOf,
  CONNECT_GRACE_MS,
  DELETE_FAILED,
  deviceBlocked,
  phaseOf,
  RESTORE_FAILED,
  retryable,
  rowOf,
  standingNote,
  stillConnecting,
  updateNotice,
} from "./model";
import { isRefreshing, type PullRun, pullRunWait, type SaidAtEnd, saidAtEnd, startPullRun, stepPullRun } from "./pull-run";
import type { FeedSource } from "./shape";
import { LIKE_FAILED, leftWords, likeRating, litPosts, useFeedThumbs } from "./thumbs";
import { EVERYTHING_NEW, NOTHING_NEW, REFRESH_TIMED_OUT } from "./words";

/** The lines an update's end can be told with (./pull-run.ts `saidAtEnd`). */
const words = (say: SaidAtEnd["say"]): string => (say === "nothing_new" ? NOTHING_NEW() : say === "everything_new" ? EVERYTHING_NEW() : REFRESH_TIMED_OUT());

/** How long a pull may wait for your Sylo's answer before the spinner lets go. */
const PULL_GRACE_MS = 10_000;
/** How long a save of the brief may wait for your Sylo's answer before it counts as not saved. */
const SAVE_GRACE_MS = 15_000;
/** How long the line over the list stays. */
const NOTICE_MS = 8_000;

/**
 * Whether the connection is over for good, as the feed needs to know, as one word: "ended" (a login over, signed out, another address),
 * "setup:<words>" (a phone not set up yet, with what to do: the chat's own words), "outdated" (an app too old to speak), or "".
 */
function linkEnd(chat: ChatStore | undefined): string {
  if (chat === undefined) return "";
  const snap = chat.getSnapshot();
  if (snap.hasEnded === true || snap.status.kind === "wrong_protocol") return "ended";
  if (snap.status.kind === "no_credentials") return snap.status.reason === "signed_out" ? "ended" : `setup:${setupLine(snap.status.reason)}`;
  return snap.isOutdated ? "outdated" : "";
}

/** What the browser says of the device's network: undefined where nothing says (the phones, where the connection's own failures are the word). */
function deviceIsOnline(): boolean | undefined {
  return Platform.OS === "web" && typeof navigator !== "undefined" ? navigator.onLine : undefined;
}

/** The creation time of the newest post a list holds, in ms; 0 for none. A post written after a pull began is later than it. */
function newest(view: Pick<FeedView, "posts"> | undefined): number {
  return (view?.posts ?? []).reduce((at, post) => Math.max(at, Date.parse(post.createdAt) || 0), 0);
}

/** Whether a connection with the feed in this state can be asked for pictures: it is open, and its Sylo speaks the feed. */
function takesPicturesIn(status: FeedView["status"] | undefined): boolean {
  return status !== undefined && status !== "idle" && status !== "offline" && status !== "unavailable";
}

const NO_STORE = (): (() => void) => () => undefined;

/**
 * The line over the list. It fades after `NOTICE_MS`; `retry` offers the one way to ask again, for an update that did not finish.
 */
type Note = { readonly words: string; readonly retry: boolean };
const noteOf = (words: string | null, how: { retry?: true } = {}): Note | null => (words === null ? null : { words, retry: how.retry === true });

export function useLiveFeed(): FeedSource {
  const chat = useSession((s) => s.chat);
  // whose the held edition is: the signed-in account, not the connection (a new connection of the same account, as a token change makes on a
  // phone, keeps what is held and never clears it), and another account never sees it (a dev token names nobody)
  const account = useSession((s) => (s.credential?.kind === "session" ? s.credential.user : "dev"));
  const [held, setHeld] = useState<FeedView | undefined>(() => chat?.feed);
  const [note, setNote] = useState<Note | null>(null);
  const notice = note?.words ?? null;
  const [pulling, setPulling] = useState(false);
  const pulled = useRef<string | undefined>(undefined);
  // The update a pull started, until it has ended: the newest post held when it began (a later one is new), whether one has come, and whether it has been seen going.
  const [pullRun, setPullRun] = useState<PullRun | null>(null);
  // bumped when the clock is what next ends a pull's run (./pull-run.ts): the run is then looked at again
  const [tick, setTick] = useState(0);

  // the posts deleted here and not yet gone from the held list: they leave the screen at once, and come back with Undo or a refusal
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [undoPosts, setUndoPosts] = useState<readonly string[]>([]);
  // the posts that left with a thumbs down: the line with Undo says it heard only when every post it names went that way
  const [thumbsDown, setThumbsDown] = useState<ReadonlySet<string>>(new Set());
  const mine = useSyncExternalStore(useFeedThumbs.subscribe, thumbsNow, thumbsNow);
  // bumped to look at the open update again: the app came to the front, or the edge answered one
  const [front, setFront] = useState(0);
  const ops = useRef(
    new Map<
      string,
      { kind: "delete" | "restore"; post: string } | { kind: "like"; post: string; lit: boolean } | { kind: "brief"; settle: (took: boolean) => void }
    >(),
  );

  useEffect(() => {
    if (chat === undefined) {
      // no connection for now (signed out, or the chat between two connections): the held list is let go with it, but the last edition is not,
      // so it is drawn again at once on the next connection; it goes at Log out (auth/endSession.ts), and another account never sees it
      setHeld(undefined);
      return;
    }
    // The listener comes before the binding: binding asks for the pictures the posts on screen want, and a connection that is not open yet
    // answers each at once, which must be heard (the store then keeps them waiting for the connection, it does not give them up).
    const off = chat.onFeed((event) => {
      if (event.kind === "feed_media") {
        hear(event);
        return;
      }
      takesPictures(takesPicturesIn(chat.feed?.status));
      // the edge's answer to an open update sets when the next may go; the timer below is set again for it
      if (event.kind === "feed_result") {
        const heard = heardOpen(chat, account, event, Date.now());
        if (heard !== undefined) setFront((n) => n + 1);
        // An open the edge started is watched as a pull's is, so an update that comes to nothing new is told over the posts the person is looking at; a run
        // already going (a pull's) is never replaced by it.
        if (heard === "answered" && event.opId === memory.openOp && event.outcome === "done" && event.started === true) {
          setPullRun(
            (going) =>
              going ??
              startPullRun(newest(chat.feed), chat.feed?.generating === true, Date.now(), { silent: true, lastAt: chat.feed?.lastAt, ended: chat.feed?.ended }),
          );
        }
      }
      if (event.kind === "feed_result" && event.opId === pulled.current) {
        pulled.current = undefined;
        setPulling(false);
        setNote(noteOf(updateNotice(event), retryable(event) ? { retry: true } : {}));
        // An update this pull started (or joined: one was already going) is watched until it ends; any other answer ends the pull here.
        const joined = event.outcome === "done" && (event.started !== false || event.why === "running");
        setPullRun(
          joined ? startPullRun(newest(chat.feed), chat.feed?.generating === true, Date.now(), { lastAt: chat.feed?.lastAt, ended: chat.feed?.ended }) : null,
        );
      }
      const op = event.kind === "feed_result" ? ops.current.get(event.opId) : undefined;
      if (event.kind === "feed_result" && op?.kind === "brief") {
        ops.current.delete(event.opId);
        op.settle(event.outcome === "done");
      } else if (event.kind === "feed_result" && op?.kind === "like") {
        ops.current.delete(event.opId);
        // not kept: the thumb goes back as it was, and the person is told
        if (event.outcome !== "done") {
          useFeedThumbs.getState().set(op.post, op.lit);
          setNote(noteOf(LIKE_FAILED()));
        }
      } else if (event.kind === "feed_result" && op !== undefined) {
        ops.current.delete(event.opId);
        if (event.outcome !== "done") {
          // not taken: the post is back where it was, and the person is told
          if (op.kind === "delete") setUndoPosts((u) => u.filter((id) => id !== op.post));
          setHidden((h) => (op.kind === "delete" ? without(h, op.post) : h));
          setNote(noteOf(op.kind === "delete" ? DELETE_FAILED() : RESTORE_FAILED()));
        }
      }
      setHeld(chat.feed);
    });
    const unbind = bind(chat, takesPicturesIn(chat.feed?.status));
    chat.listFeed();
    setHeld(chat.feed);
    return () => {
      off();
      unbind();
      chat.forgetFeed();
    };
  }, [chat, account]);

  // What the screen draws is the held list, or the last edition while that holds nothing yet (./edition.ts); it is kept as it is drawn.
  // A connection that goes and another that comes (a token change, the chat between two) never clears it: with no list held yet the edition
  // stands in for it (`UNHELD`), for the account it is.
  // At a launch the edition comes back from the device's cache (./cached.ts) into the same place, so the first frames draw it; `restored` draws again if that came after.
  const restored = useRestoredEdition();
  const view = useMemo(
    () => (held === undefined && memory.kept === undefined ? held : settle(held ?? UNHELD, memory.kept, account)),
    [held, account, restored],
  );
  useEffect(() => {
    // posts of an account that is not this one go from memory as soon as it is seen (a sign-in that did not pass through Log out)
    if (memory.kept !== undefined && memory.kept.owner !== account) memory.kept = undefined;
    if (chat !== undefined && view !== undefined) {
      memory.kept = keep(memory.kept, account, view);
      noteEdition(memory.kept, view);
    }
  }, [chat, account, view]);

  const status = held?.status;
  const lastAt = held?.lastAt;
  const generating = held?.generating === true;
  const ended = held?.ended;
  // What a pull's update comes to (./pull-run.ts): "Refreshing…" shows until the first new post is held or it ends, and it always ends: posts, nothing new,
  // or a quiet "couldn't finish" with a retry, within the run's limit by the clock.
  const newestHeld = pullRun === null ? 0 : newest(held);
  useEffect(() => {
    if (pullRun === null) return;
    const now = Date.now();
    const fresh = (held?.posts ?? []).filter((post) => (Date.parse(post.createdAt) || 0) > pullRun.since).length;
    const next = stepPullRun(pullRun, { newest: newestHeld, generating, fresh, now, lastAt: held?.lastAt, ended: held?.ended });
    if (next.changed) {
      // An update seen to end with no new post is not always a look that found nothing: the edge does not say whether a model failed, Sparks were
      // short or the run threw, and an empty feed is never "up to date" (rule 330). So the end says "nothing new" only over posts, in a line that fades,
      // and over none a pull says the update did not finish, with a way to ask again; an update the app asked for on opening says nothing but "nothing new".
      const said = saidAtEnd(next, { silent: pullRun.silent === true, posts: held?.posts.length ?? 0 });
      if (said !== null) setNote(noteOf(words(said.say), said.retry ? { retry: true } : {}));
      setPullRun(next.run);
      return;
    }
    const t = setTimeout(() => setTick((n) => n + 1), pullRunWait(pullRun, now) + 1);
    return () => clearTimeout(t);
  }, [pullRun, newestHeld, generating, ended, tick]);

  // a picture that could not be asked for is asked for again once the list is read again
  useEffect(() => {
    if (status === "ready") retryFailed();
  }, [status]);

  // The open update goes whenever the list can be read and the edge has not asked the app to wait. Rule 330: the edge has no schedule, so a phone that
  // keeps the app for days asks on coming back, and the edge decides whether it is time. It is looked at again as the connection returns and as the app
  // comes to the front; an ask the edge held back names its time, and nothing more is asked before it (./edition.ts `openDue`).
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setFront((n) => n + 1);
    });
    return () => sub.remove();
  }, []);
  // A window that stays open with nothing else happening still asks when it falls due: after each look one timer is set for the moment it does
  // (the time the edge named, else a quarter of an hour on), and the Feed tab gaining focus looks too. The timer goes with the screen, a sign-out
  // (which unmounts it) and a change of chat.
  const focused = useScreenFocused();
  useEffect(() => {
    if (chat === undefined || status === undefined || !focused) return;
    void front;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const now = Date.now();
      memory.openAsker.check(chat, { status, lastAt }, now, account);
      const wait = memory.openAsker.dueIn(chat, { status, lastAt }, now, account);
      if (wait !== undefined) timer = setTimeout(look, Math.max(wait, 250));
    };
    look();
    return () => clearTimeout(timer);
  }, [chat, account, status, lastAt, front, focused]);

  // the connection is over for good, or the app is too old (the feed is then not going to come right on its own)
  const end = useSyncExternalStore(
    chat?.subscribe ?? NO_STORE,
    () => linkEnd(chat),
    () => linkEnd(chat),
  );

  useEffect(() => {
    if (note === null) return;
    const t = setTimeout(() => setNote(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [note]);

  useEffect(() => {
    if (!pulling) return;
    const t = setTimeout(() => {
      // no answer in time: the spinner lets go and the person is told, with a retry, where it used to go quiet
      pulled.current = undefined;
      setPulling(false);
      setNote(noteOf(REFRESH_TIMED_OUT(), { retry: true }));
    }, PULL_GRACE_MS);
    return () => clearTimeout(t);
  }, [pulling]);

  const refresh = useCallback(
    (trigger: "open" | "pull") => {
      if (chat === undefined) return;
      const id = newId();
      if (trigger === "pull") {
        pulled.current = id;
        setPulling(true);
        setNote(null);
      }
      chat.refreshFeed(id, trigger);
    },
    [chat],
  );

  const remove = useCallback(
    (post: string) => {
      if (chat === undefined) return;
      const id = newId();
      ops.current.set(id, { kind: "delete", post });
      setHidden((h) => new Set(h).add(post));
      setUndoPosts((u) => [...u, post]);
      setThumbsDown((d) => without(d, post));
      chat.deleteFeedPost(id, post);
    },
    [chat],
  );
  const like = useCallback(
    (post: string) => {
      if (chat === undefined) return;
      const id = newId();
      // lit as the person sees it: their own tap this session, or the thumbs up your Sylo holds on the post
      const held = view?.posts.find((each) => each.id === post)?.rating === "up";
      const lit = litPosts([{ id: post, lit: held }], useFeedThumbs.getState()).has(post);
      ops.current.set(id, { kind: "like", post, lit });
      useFeedThumbs.getState().set(post, !lit);
      chat.rateFeedPost(id, post, likeRating(lit));
    },
    [chat, view],
  );
  // a thumbs down is a delete your Sylo also learns from: the post leaves at once, and Undo puts it back and takes the thumb back with it
  const dislike = useCallback(
    (post: string) => {
      if (chat === undefined) return;
      const id = newId();
      ops.current.set(id, { kind: "delete", post });
      useFeedThumbs.getState().set(post, false);
      setHidden((h) => new Set(h).add(post));
      setUndoPosts((u) => [...u, post]);
      setThumbsDown((d) => new Set(d).add(post));
      chat.rateFeedPost(id, post, "down");
    },
    [chat],
  );
  const rates = chat?.takesFeedRate === true;
  const saveBrief = useCallback(
    (text: string) =>
      new Promise<boolean>((resolve) => {
        if (chat === undefined || !chat.takesFeed) return resolve(false);
        const id = newId();
        const timer = setTimeout(() => {
          ops.current.delete(id);
          resolve(false);
        }, SAVE_GRACE_MS);
        ops.current.set(id, {
          kind: "brief",
          settle: (took) => {
            clearTimeout(timer);
            resolve(took);
          },
        });
        briefSentHere(text);
        chat.setFeedBrief(id, text);
      }),
    [chat],
  );
  const undo = useMemo(
    () =>
      chat === undefined || undoPosts.length === 0
        ? null
        : {
            words: leftWords(
              undoPosts.length,
              undoPosts.every((post) => thumbsDown.has(post)),
            ),
            run: () => {
              for (const post of undoPosts) {
                const id = newId();
                ops.current.set(id, { kind: "restore", post });
                chat.restoreFeedPost(id, post);
              }
              setHidden((h) => new Set([...h].filter((id) => !undoPosts.includes(id))));
              setUndoPosts([]);
            },
            dismiss: () => setUndoPosts([]),
          },
    [chat, undoPosts, thumbsDown],
  );

  const shown = useMemo(() => (view === undefined ? [] : view.posts.filter((p) => !hidden.has(p.id))), [view, hidden]);
  // a connection still being made (a cold open, a slow network) is the loading skeleton, not "You're offline": offline is said only once the
  // device is offline (the browser says so) or the connection has had its grace with nothing (./model.ts `stillConnecting`)
  const unreadable = status === "offline" || status === "locked";
  const [graced, setGraced] = useState(false);
  useEffect(() => {
    if (!unreadable) {
      setGraced(false);
      return;
    }
    const t = setTimeout(() => setGraced(true), CONNECT_GRACE_MS);
    return () => clearTimeout(t);
  }, [unreadable]);
  const [deviceOnline, setDeviceOnline] = useState<boolean | undefined>(() => deviceIsOnline());
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const sync = () => setDeviceOnline(deviceIsOnline());
    globalThis.addEventListener?.("online", sync);
    globalThis.addEventListener?.("offline", sync);
    return () => {
      globalThis.removeEventListener?.("online", sync);
      globalThis.removeEventListener?.("offline", sync);
    };
  }, []);
  const connecting = stillConnecting(deviceOnline, graced ? CONNECT_GRACE_MS : 0);
  const setup = end.startsWith("setup:") ? end.slice("setup:".length) : undefined;
  const block = view === undefined ? undefined : blockOf(view.status, { ended: end === "ended", outdated: end === "outdated", setup });
  const rows = useMemo(() => shown.map(rowOf), [shown]);
  const lit = useMemo(() => litPosts(rows, mine), [rows, mine]);
  return useMemo(
    () => ({
      phase: view === undefined ? "loading" : phaseOf({ ...view, posts: shown }, block, connecting),
      posts: rows,
      generating: view?.generating ?? false,
      more: view?.more ?? false,
      loadingMore: view?.loadingMore ?? false,
      pulling,
      refreshing: pulling || isRefreshing(pullRun),
      notice,
      noticeRetry: note?.retry === true,
      standing: standingNote(block, shown.length > 0, setup),
      blocked: deviceBlocked(block),
      setupWords: setup ?? null,
      brief: view?.brief === undefined ? undefined : { text: view.brief.text, edited: view.brief.edited },
      saveBrief: chat === undefined ? null : saveBrief,
      undo,
      remove,
      liked: lit,
      like: rates ? like : null,
      dislike: rates ? dislike : null,
      loadMore: () => chat?.moreFeed(),
      refresh,
      retry: () => chat?.listFeed(),
    }),
    [chat, view, shown, rows, block, connecting, setup, saveBrief, undo, remove, lit, like, dislike, rates, notice, note?.retry, pulling, pullRun, refresh],
  );
}

const thumbsNow = (): Pick<ReturnType<typeof useFeedThumbs.getState>, "liked" | "unliked"> => useFeedThumbs.getState();

function without(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  next.delete(id);
  return next;
}
