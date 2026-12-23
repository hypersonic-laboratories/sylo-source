import { t } from "@lingui/core/macro";
import { inDesktopWindow } from "@/core/companion/web-login";
import type { ServerProblem } from "@/core/server/speaks";

// The words of "Use your own server", the check and the stop screen, in one place. "Server" is the plain word here: the people who reach these
// screens read the self-hosting docs first. Elsewhere in the app it is not said. The being is "your Sylo" throughout. A sentence that names the
// device says "this phone" on a phone and "this computer" in the desktop window, each a whole sentence of its own; a browser tab shows none.
export const SERVER_WORDS = {
  get eyebrow() {
    return t`Your server`;
  },
  get title() {
    return t`Use your own server`;
  },
  get lede() {
    return t`Type the address your server gave you when it started. Your Sylo will live on your server.`;
  },
  get field() {
    return t`Server address`;
  },
  get placeholder() {
    return t`sylo.example.com`;
  },
  get go() {
    return t`Continue`;
  },
  checking(address: string) {
    return t`Checking ${address}`;
  },
  get invalid() {
    return t`That doesn’t look like a server address.`;
  },
  problem(problem: ServerProblem): string {
    switch (problem) {
      case "unreachable":
        return t`Can’t reach this address`;
      case "busy":
        return t`This server is busy right now. Try again in a moment.`;
      case "newer_app":
        return t`This server needs a newer app`;
      case "newer_server":
        return t`This server needs updating`;
      case "other_apps":
        return t`This server is set up for Sylo’s test apps`;
      case "no_core":
        return t`This app can’t check a server yet. Update the app.`;
      default:
        return t`This address doesn’t answer as a Sylo server`;
    }
  },
  get checkTitle() {
    return t`Is this your server?`;
  },
  get checkLede() {
    return t`Your server shows the same code when it starts. Check that all four groups match.`;
  },
  get address() {
    return t`Address`;
  },
  /** The label of a server's fingerprint: its own message, as "Code" alone is a sign-in code's (인증 번호 in Korean). */
  get fingerprint() {
    return t({ message: "Code", context: "a server's fingerprint, in four groups" });
  },
  get before() {
    return t`This address showed a different server before.`;
  },
  get use() {
    return t`Use this server`;
  },
  get changedTitle() {
    return t`This server isn’t the one you set up`;
  },
  get setUp() {
    return inDesktopWindow() ? t`This computer set up` : t`This phone set up`;
  },
  get nowShows() {
    return t`The server at this address now shows`;
  },
  get nothingSent() {
    return t`Nothing was sent to it.`;
  },
  get again() {
    return t`Try again`;
  },
  get leave() {
    return t`Leave this server`;
  },
  get change() {
    return t`Change`;
  },
  get changeTitle() {
    return t`Your server’s new address`;
  },
  get changeLede() {
    return t`Type the address your server is at now. It must be the same server: its code doesn’t change.`;
  },
  get leaveHint() {
    return inDesktopWindow()
      ? t`Signs this computer in to Sylo again, as it was before you chose a server`
      : t`Signs this phone in to Sylo again, as it was before you chose a server`;
  },
  get printedCode() {
    return t`Your server wrote a code in its log`;
  },
  get printedHint() {
    return t`Look in your server’s output for the 8‑letter code.`;
  },
  get printedField() {
    return t`Code from your server’s log, 8 letters`;
  },
  get printedResting() {
    return t`It shows a moment after you continue.`;
  },
  get printedPrivacy() {
    return t`Your server writes a code in its log. No password needed.`;
  },
  label(address: string, group: string) {
    return t`Your server, ${address}, code starting ${group}`;
  },
  get entry() {
    return t`Use your own server`;
  },
  get podTitle() {
    return t`On your server`;
  },
  get podLine() {
    return t`Your Sylo lives on the server you run, and keeps everything there.`;
  },
  get release() {
    return t`Release`;
  },
  get noPush() {
    return inDesktopWindow()
      ? t`Your server can’t notify this computer yet. Open the app to see what’s new.`
      : t`Your server can’t notify this phone yet. Open the app to see what’s new.`;
  },
  /** Why a leave stopped: nothing more was erased and the device stays with the server. */
  /**
   * `where`: the sign-in screen, where the server can be signed in to and the lock-out finished; the stop screen, where another key answers
   * at the address and nothing there can be finished.
   */
  leaveStopped(why: "rotation" | "failed", where: "sign-in" | "stop") {
    const computer = inDesktopWindow();
    if (why !== "rotation") {
      return computer
        ? t`This computer couldn’t leave your server. Nothing was erased. Try again.`
        : t`This phone couldn’t leave your server. Nothing was erased. Try again.`;
    }
    if (where === "sign-in") {
      return computer
        ? t`This computer started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. Sign in to your server to finish, then leave.`
        : t`This phone started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. Sign in to your server to finish, then leave.`;
    }
    return computer
      ? t`This computer started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. That can’t finish while this address answers as another server: leaving anyway removes this computer’s keys.`
      : t`This phone started locking out your other devices and hasn’t finished, so it keeps its keys and stays with this server. That can’t finish while this address answers as another server: leaving anyway removes this phone’s keys.`;
  },
  get leaveStoppedTitle() {
    return t`Still on your server`;
  },
  /** The second, deliberate way out, offered only where a leave stopped. */
  get anywayOffer() {
    return t`Leave anyway`;
  },
  get anywayTitle() {
    return t`Leave your server anyway?`;
  },
  get anywayKeys() {
    return inDesktopWindow()
      ? t`This computer’s keys for your server are removed from this computer. They can’t be brought back here.`
      : t`This phone’s keys for your server are removed from this phone. They can’t be brought back here.`;
  },
  get anywayAccount() {
    return inDesktopWindow()
      ? t`Your account stays on your server. To use it from this computer again, you’ll need your recovery words, or another of your devices signed in to it.`
      : t`Your account stays on your server. To use it from this phone again, you’ll need your recovery words, or another of your devices signed in to it.`;
  },
  /**
   * Only where the leave stopped on a key rotation this device hadn't seen through, by what its kept key says of itself (this-device.ts
   * `RotationStake`). The danger is only if its head had reached the server, which the device can't tell until it has seen it there.
   */
  anywayRotation(stake: "typed" | "new_words" | "no_wrap" | "unknown") {
    switch (stake) {
      case "typed":
        return inDesktopWindow()
          ? t`This computer was partway through locking out your other devices. If that had already reached your server, your account opens again only with the recovery words you typed for it.`
          : t`This phone was partway through locking out your other devices. If that had already reached your server, your account opens again only with the recovery words you typed for it.`;
      case "new_words":
        return inDesktopWindow()
          ? t`This computer was partway through locking out your other devices, and the new recovery words it made were never shown to you. If that had already reached your server, your account can’t be opened again, from any device.`
          : t`This phone was partway through locking out your other devices, and the new recovery words it made were never shown to you. If that had already reached your server, your account can’t be opened again, from any device.`;
      case "no_wrap":
        return inDesktopWindow()
          ? t`This computer was partway through locking out your other devices, on an account with no recovery words. If that had already reached your server, your account can’t be opened again, from any device.`
          : t`This phone was partway through locking out your other devices, on an account with no recovery words. If that had already reached your server, your account can’t be opened again, from any device.`;
      default:
        return inDesktopWindow()
          ? t`This computer was partway through locking out your other devices. If that had already reached your server and its recovery words weren’t saved, your account can’t be opened again, from any device.`
          : t`This phone was partway through locking out your other devices. If that had already reached your server and its recovery words weren’t saved, your account can’t be opened again, from any device.`;
    }
  },
  /**
   * The confirmation's sentences: the keys, the account, and a kept key rotation's stake wherever one is kept, whatever stopped the leave (a
   * later device may keep one after an earlier one stopped it).
   */
  anywayLines(stake: "none" | "typed" | "new_words" | "no_wrap" | "unknown"): readonly string[] {
    return [SERVER_WORDS.anywayKeys, SERVER_WORDS.anywayAccount, ...(stake === "none" ? [] : [SERVER_WORDS.anywayRotation(stake)])];
  },
  get anywayGo() {
    return t`Leave anyway`;
  },
  get anywayFailed() {
    return inDesktopWindow() ? t`This computer couldn’t finish leaving your server. Try again.` : t`This phone couldn’t finish leaving your server. Try again.`;
  },
  get leaveTitle() {
    return t`Leave this server?`;
  },
  get leaveWarning() {
    return inDesktopWindow()
      ? t`This computer forgets your server and its sign-in here. Your Sylo stays on the server, and you can set it up on this computer again.`
      : t`This phone forgets your server and its sign-in here. Your Sylo stays on the server, and you can set it up on this phone again.`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get leaveConfirm() {
    return t`Leave`;
  },
};
