/** The words Music says of a refusal, in the person's language. Functions, so they are read when drawn. */
import { plural, t } from "@lingui/core/macro";
import { MAX_PLAYLIST_TRACKS, MAX_PLAYLISTS, MAX_TRACKS, MUSIC_TAKES_PER_DAY, type MusicLimit, type MusicResultCode } from "@sylo/protocol/client/music";
import type { DriveCode } from "@/core/files/files";
import { driveFullTitle, storageWords } from "@/core/files/storage-words";

export type Doing = "add" | "make" | "edit";

/** A refusal as the app holds it: its code, and for a `limit_reached` which limit refused it (absent from an older server). */
export interface Refusal {
  readonly code: MusicResultCode | "offline" | "too_big";
  readonly limit?: MusicLimit | undefined;
}

/** The words of a refused limit: one sentence for each, chosen by the limit and nothing else (an exhaustive switch, so a new limit without words does not compile). */
export function limitWords(limit: MusicLimit): string {
  const perDay = MUSIC_TAKES_PER_DAY;
  const most = MAX_TRACKS.toLocaleString("en-US");
  switch (limit) {
    case "takes_day":
      return t`You have used today’s ${perDay} takes. Try again tomorrow.`;
    case "sparks_week":
      return t`Your Sparks for this week are used up. Songs work again when they refill.`;
    case "account_day":
      return t`Your Sylo has reached today’s limit. Try again tomorrow.`;
    case "library_full":
      return t`Your Music holds ${most} songs for now.`;
    case "storage_full":
      return storageWords("drive_full") ?? driveFullTitle();
    case "in_flight":
      return t`Your Sylo is already making a song. Try again when it is done.`;
    case "playlists_full": {
      const playlists = MAX_PLAYLISTS;
      return t`Your Music holds ${playlists} playlists for now.`;
    }
    case "playlist_songs": {
      const songs = MAX_PLAYLIST_TRACKS.toLocaleString("en-US");
      return t`A playlist holds ${songs} songs.`;
    }
    default:
      return limit satisfies never;
  }
}

/** What a failed take says of itself: a limit it ran into, with which, or that it could not be made. */
export function takeRefusal(take: { readonly code?: string | undefined; readonly limit?: MusicLimit | undefined } | undefined): Refusal {
  return take?.code === "limit_reached" ? { code: "limit_reached", limit: take.limit } : { code: "unavailable" };
}

export function refusalWords(refusal: Refusal, doing: Doing): string {
  switch (refusal.code) {
    case "limit_reached":
      return refusal.limit === undefined ? t`Your Sylo can’t do that right now. Try again later.` : limitWords(refusal.limit);
    case "too_big":
      return t`This song is bigger than Sylo keeps for now (10 MB).`;
    case "busy":
      return t`Your Sylo is busy with another song. Try again in a moment.`;
    case "no_keys":
      return t`Unlock Sylo on this device to use Music.`;
    case "not_found":
      return t`That song is not in your Music any more.`;
    case "changed":
      return t`Your Music changed while you were looking. It is read again.`;
    case "invalid":
      return doing === "make" ? t`Sylo can’t make a song from that. Change the words and try again.` : t`That didn’t work. Try again.`;
    default:
      return t`Your Sylo can’t be reached right now. Try again in a moment.`;
  }
}

export const songCount = (n: number): string => plural(n, { one: "# song", other: "# songs" });
export const albumCount = (n: number): string => plural(n, { one: "# album", other: "# albums" });

/** Why a song from this device was not added, in its own words: only a connection that is not there says "can't be reached". */
export function deviceWhyWords(why: DriveCode | MusicResultCode | "offline" | "unreadable" | "no_connection"): string {
  switch (why) {
    case "unreadable":
      return t`Couldn’t read that song.`;
    case "no_connection":
      return t`You’re offline. Connect to the internet and try again.`;
    case "too_large":
      return refusalWords({ code: "too_big" }, "add");
    case "full":
    case "limit_reached":
      return storageWords("drive_full") ?? refusalWords({ code: "offline" }, "add");
    case "no_keys":
      return refusalWords({ code: "no_keys" }, "add");
    case "unavailable":
    case "unsupported":
    case "offline":
      return refusalWords({ code: "offline" }, "add");
    default:
      return refusalWords({ code: why === "device_required" ? "invalid" : why }, "add");
  }
}

/** The line after an add from this device that did not take everything: how many went in, then why the rest did not. */
export function deviceAddWords(added: number, why: DriveCode | MusicResultCode | "offline" | "unreadable" | "no_connection"): string {
  const reason = deviceWhyWords(why);
  return added > 0 ? t`${songCount(added)} added. ${reason}` : reason;
}

/** The line after an add where some picked songs were already in Music: those were not sent again. */
export function alreadyWords(added: number, already: number): string {
  const held = plural(already, { one: "# song was already in your Music.", other: "# songs were already in your Music." });
  return added > 0 ? t`${songCount(added)} added. ${held}` : held;
}

/** What the library says when it did not load, by the reason the desk gave: a browser whose grant opens no Music is told so, a locked device to unlock, anything else is a read to try again. */
export function loadWords(why: MusicResultCode | undefined, isCompanion: boolean): string {
  if (why === "no_keys") {
    return isCompanion
      ? t`Music isn’t open in this browser. Log in again from your phone, or open Sylo on your phone or computer.`
      : t`Unlock Sylo on this device to use Music.`;
  }
  return t`Your music didn’t load.`;
}

/** Whether a Try again is offered: not for `no_keys`, which a retry is refused the same way (the device's read is asked again by itself when its keys arrive). */
export const retries = (why: MusicResultCode | undefined): boolean => why !== "no_keys";
