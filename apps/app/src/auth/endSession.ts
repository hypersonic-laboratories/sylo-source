/**
 * End the session on this device: the backend is told (when it can be), the credential, your Sylo's profile
 * and the phone check are forgotten, and every local store that held the person's things is cleared. Then
 * Arrival replaces the app. One function for Log out, Delete account and the phone check's Sign out, so they
 * cannot drift apart; and for the sign-outs after a removed device's keys are erased (`endErasedSession`) and after the account's
 * deletion (`endDeletedSession`).
 */

import { type Href, router } from "expo-router";
import { useLocalPlaces } from "@/apps/record";
import { forgetPersonsDetail } from "@/core/diagnostics/forget-person";
import { useStorage } from "@/core/files/storage";
import { setGuest } from "@/core/guest";
import { wipeNoticeKeys } from "@/core/notifications/push-module";
import { deviceStore } from "@/core/platform/storage";
import { forgetMadePictures } from "@/features/chat/cards/artifacts/picture-cache";
import { forgetActiveChat, useHistory } from "@/features/chat/history";
import { endLive } from "@/features/chat/live-chat";
import { liveDetailReceipts } from "@/features/chat/noted/detail-receipts-link";
import { liveReceipts } from "@/features/chat/noted/live-link";
import { livePageReceipts } from "@/features/chat/noted/page-receipts-link";
import { liveTodoReceipts } from "@/features/chat/noted/todo-receipts-link";
import { useChat } from "@/features/chat/store";
import { forgetLocalIdeas } from "@/features/ideas/live-store";
import { forgetDriveView } from "@/features/library/drive-view";
import { useLibrary } from "@/features/library/store";
import { forgetThumbs } from "@/features/library/thumb/thumbs";
import { forgetGraphView } from "@/features/mepedia/graph/use-graph-view";
import { liveKeeping } from "@/features/mepedia/keeping/live-link";
import { liveNoted, liveWritten } from "@/features/mepedia/noted/live-link";
import { resetPictures } from "@/features/mepedia/pictures";
import { forgetMutes } from "@/features/people/mutes";
import { forgetTermsAsked } from "@/features/people/terms";
import { useSideChats } from "@/features/sidechats/store";
import { useJournalItems } from "@/features/sylo/journal/items/store";
import { useJournal } from "@/features/sylo/journal/store";
import { retireKeyPage } from "@/features/web-device/use-key-page";
import { resumePlace } from "@/nav/resume-place";
import { signedOutRoute, useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { shell } from "@/state/shell";
import { forgetFeedEdition } from "../features/feed/memory";
import { forgetConfirmation } from "../features/settings/model-chatgpt";
import { forgetModel } from "../features/settings/model-store";
import { usePlanStore } from "../features/settings/sparks";
import { useUsageStore } from "../features/settings/sparks-usage";
import { forgetTabPreload } from "../nav/tab-preload";

import { forgetServerProfile } from "./profile";

export async function endSession({ navigate = true, again = false }: { remote?: boolean; navigate?: boolean; again?: boolean } = {}) {
  // an iPhone's notice keys go first, whichever way the session ends (Log out, the account deleted, the keys erased once another device
  // removed this one): the notification extension opens nothing of this account's from now on, even where no keeper is left to wipe them, as
  // when the account is gone and the backend no longer says the device is its (core/notifications/notice-keys.ts; never throws, nothing on the
  // web or Android)
  wipeNoticeKeys();
  // every way out of a session, on the web: this computer's device on the key page is retired first, while the login that frames it still stands
  // (it wipes at once and sends the retire on; 3 s at most, never throws, nothing where there is no key page: features/web-device)
  await retireKeyPage();
  // `again`: the session was over already and the person is only sent back to sign in, so what waits to be sent to their contacts stays (core/chats)
  useSession.getState().signOut({ again });
  // the next sign-in is told again whether it is a guest's (core/guest.ts); until its welcome it is not
  setGuest(false);
  // whoever opens the app next starts at its entry, not where this person was (nav/resume-place.ts)
  resumePlace.forget();
  endLive();
  // what Chat's receipts hold of the person's notes goes now, not when the app has next drawn: the words before a change among them
  liveReceipts.unlink();
  // and so does the person's setting for what their Sylo keeps, the topics they leave out among it
  liveKeeping.unlink();
  // and so do Mepedia's notes, the words held for a put-back and any filing still waiting on its pace (features/mepedia/noted/live-link)
  liveNoted.unlink();
  livePageReceipts.unlink();
  liveDetailReceipts.unlink();
  // and the drafts of the person's own page edits, held in memory until saved or discarded (features/mepedia/pages/articles)
  liveWritten.letGo();
  // and the cards for the to-dos and reminders the server saved (features/chat/noted/todo-receipts-link)
  liveTodoReceipts.unlink();
  // and the pictures they gave their pages, kept on this device
  resetPictures();
  // and the ones their Sylo made, held for the cards that draw them
  forgetMadePictures();
  // and the small pictures made of their files and pages
  forgetThumbs();
  forgetServerProfile();
  useChat.getState().reset();
  useSideChats.getState().reset();
  // what this device did to the person's ideas and could still take back with Undo (an Undo here would go to the next person's Sylo)
  forgetLocalIdeas();
  // the person's Library and what their storage read: the Undo of a delete (an Undo or its timer would go to the next person's Sylo), the deletes still
  // pending, the files listed and the bytes in use. A chat's notes on files and the saved line are held by the chat and the dock, which go with it.
  useLibrary.getState().reset();
  useStorage.getState().clear();
  // and the plan and week of Sparks their Sylo said: the next person's are unread until their own Sylo says them, never shown as theirs before
  usePlanStore.getState().reset();
  useUsageStore.getState().reset();
  // and the days of the journal their Sylo kept (the next person's opens from nothing, not over these)
  useJournal.getState().reset();
  // and the items and periods the new Journal view read (it too opens from nothing for the next person)
  useJournalItems.getState().reset();
  // the person's feed in memory: the last edition and its brief, and what was asked of which chat (features/feed/memory)
  forgetFeedEdition();
  useHistory.getState().clear();
  forgetActiveChat();
  // the places this device kept for the apps while the person's Sylo took none: the next person's Sylo is not sent them (apps/record)
  useLocalPlaces.getState().set(undefined);
  // and the bar's last known state, the order and badges the next launch would draw first (core/cache/shell-snapshot)
  shell.adopt(undefined);
  // and the view their Mepedia graph opened in, which their account keeps (the next person's opens in their own)
  forgetGraphView();
  // and the Drive's grid or list, kept the same way
  forgetDriveView();
  // the words in this device's diagnostic log, and the switch that let them in, are this person's
  forgetPersonsDetail();
  // the name and look go with the session: the next person on this device starts clean
  useOnboarding.getState().reset();
  // and whose alerts they turned off, and whether the updated Terms were asked of them this run (features/people)
  forgetMutes();
  forgetTermsAsked();
  // the model names this device kept (which providers' lists it looked at), on the device and in memory
  forgetModel();
  // and the one-time note that their ChatGPT plan pays: the next person is told it too
  void forgetConfirmation(deviceStore());
  // the next session's tabs are preloaded again (nav/TabScreens)
  forgetTabPreload();
  if (navigate) router.replace(signedOutRoute() as Href);
}

/**
 * A device another one removed has erased its keys here, once the person said so (core/devices): they're signed out as Log out does, so
 * the next account on this device starts clean, never with the last one's name and creature. The route gate takes them to the start.
 */
export function endErasedSession(): Promise<void> {
  return endSession({ navigate: false });
}

/**
 * The account is gone (its purge, after another device's Delete or the person's own) and this account's keys are erased here (core/deletion):
 * the person is signed out as Log out does, so whoever signs in next finds nothing of theirs, no chats, history or Undo of their ideas. The
 * route gate takes them to the start; the session tells them, once, that their account was deleted.
 */
export function endDeletedSession(): Promise<void> {
  return endSession({ navigate: false });
}
