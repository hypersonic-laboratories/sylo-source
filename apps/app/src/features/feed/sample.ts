/**
 * The Feed for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1): the samples (./sample-store.ts) through the same interface a signed-in build's
 * posts come through (./shape.ts). Nothing here is reachable from a signed-in build (./source.ts picks by `MOCK`).
 */
import { useEffect, useMemo } from "react";

import { seedSamplePictures } from "./sample-pictures";
import { useFeedSamples } from "./sample-store";
import type { FeedSource } from "./shape";
import { leftWords, useFeedThumbs } from "./thumbs";
import { REFRESH_TIMED_OUT } from "./words";

const NOTICE_MS = 8_000;

export function useSampleFeed(): FeedSource {
  const s = useFeedSamples();
  const liked = useFeedThumbs((t) => t.liked);
  useEffect(seedSamplePictures, []);
  const { notice, clearNotice } = s;
  useEffect(() => {
    if (notice === null) return;
    const t = setTimeout(clearNotice, NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice, clearNotice]);
  return useMemo(
    () => ({
      phase: s.phase,
      posts: s.posts,
      generating: s.generating,
      more: false,
      loadingMore: false,
      pulling: s.pulling,
      refreshing: s.pulling && s.generating,
      notice: s.notice,
      noticeRetry: s.notice === REFRESH_TIMED_OUT(),
      standing: s.standing,
      blocked: s.blocked,
      setupWords: null,
      brief: s.brief,
      saveBrief: (text) => {
        useFeedSamples.getState().setBrief(text);
        return Promise.resolve(true);
      },
      undo:
        s.deleted.length > 0
          ? {
              words: leftWords(s.deleted.length, s.disliked),
              run: () => useFeedSamples.getState().undelete(),
              dismiss: () => useFeedSamples.getState().dismissUndo(),
            }
          : null,
      remove: (post) => useFeedSamples.getState().remove(post),
      liked,
      like: (post) => useFeedThumbs.getState().set(post, !useFeedThumbs.getState().liked.has(post)),
      dislike: (post) => {
        useFeedThumbs.getState().set(post, false);
        useFeedSamples.getState().dislike(post);
      },
      loadMore: () => undefined,
      refresh: (trigger) => useFeedSamples.getState().refresh(trigger),
      retry: () => useFeedSamples.getState().load("default"),
    }),
    [s.phase, s.posts, s.generating, s.pulling, s.notice, s.standing, s.blocked, s.brief, s.deleted, s.disliked, liked],
  );
}
