/**
 * The desktop app's update, as Settings words it: nothing while there is none to speak of, a quiet row while the new build downloads (with how
 * far), and "Update ready" with Restart once it is on this computer. Nothing restarts without the person pressing it, and a press while the
 * Mac's hands are working waits for them. A Linux .deb belongs to the system's package manager, so it is only told that a new version is
 * ready, with one button to the download page, and that the AppImage updates itself. A Mac running Sylo from its DMG or Downloads is asked to
 * move it to Applications first. An update that stopped short says why, in a line.
 */
import { t } from "@lingui/core/macro";
import type { UpdateStatus } from "@/core/desktop/hands-commands";
import { FAILED_LINE, finishing, PROBLEM_ACTION, PROBLEM_LINE } from "../../core/desktop/update.ts";

export const UPDATE = {
  get readyTitle() {
    return t`Update ready`;
  },
  get downloadingTitle() {
    return t`Updating Sylo`;
  },
  get downloadingLine() {
    return t`Downloading a new version in the background.`;
  },
  get waitingLine() {
    return t`Sylo restarts when your Mac is done.`;
  },
  get finishingLine() {
    return `${finishing()}.`;
  },
  get restartingTitle() {
    return t`Restarting Sylo`;
  },
  get restartingLine() {
    return t`Sylo opens again on the new version in a moment.`;
  },
  get nothingTitle() {
    return t`Already up to date`;
  },
  get nothingLine() {
    return t`There was nothing new to install.`;
  },
  get gettingLine() {
    return t`Getting the newest version…`;
  },
  get restart() {
    return t`Restart`;
  },
  get restartHint() {
    return t`Opens Sylo again on the new version`;
  },
  get failed() {
    return t`Couldn’t restart just now. Try again.`;
  },
  get packageTitle() {
    return t`A new version is ready`;
  },
  get download() {
    return t`Download`;
  },
  get downloadHint() {
    return t`Opens Sylo’s download page in your browser`;
  },
  get downloadFailed() {
    return t`Couldn’t open the download page just now. Try again.`;
  },
  get stoppedTitle() {
    return t`Couldn’t update`;
  },
  get moveTitle() {
    return t`Move Sylo to Applications`;
  },
  get moveLine() {
    return t`Sylo can’t update itself from where it is.`;
  },
  get move() {
    return t`Move`;
  },
  get moveHint() {
    return t`Copies Sylo to Applications and opens it there`;
  },
  get moveFailed() {
    return t`Couldn’t move Sylo. Drag it to Applications.`;
  },
  get check() {
    return t`Check for updates`;
  },
};

/** How often Settings asks the app while it is open: the app itself checks every few hours, so this only catches a download finishing. */
export const UPDATE_ASK_MS = 30_000;

export type UpdateRowAction = "restart" | "download" | "move";

export interface UpdateRowView {
  readonly title: string;
  readonly line: string;
  /** Something is under way (the download, or a restart waiting for the Mac): no button. */
  readonly downloading: boolean;
  /** The row's one button, or none. */
  readonly action: UpdateRowAction | undefined;
}

/** The row for an update status, or null where there is nothing to show: no feed in this build, or nothing newer (unless a press just found that). */
export function updateRowView(status: UpdateStatus | undefined, failed: boolean, nothing = false): UpdateRowView | null {
  if (nothing && status?.state === "current") {
    return { title: UPDATE.nothingTitle, line: UPDATE.nothingLine, downloading: false, action: undefined };
  }
  if (status === undefined || status.state === "current") {
    return null;
  }
  switch (status.state) {
    case "downloading": {
      const { version, percent } = status;
      return {
        title: UPDATE.downloadingTitle,
        line: percent === undefined ? UPDATE.downloadingLine : t`Downloading Sylo ${version} · ${percent}%`,
        downloading: true,
        action: undefined,
      };
    }
    case "available": {
      const { version } = status;
      return {
        title: UPDATE.packageTitle,
        line: failed ? UPDATE.downloadFailed : t`Version ${version} is out. The AppImage version of Sylo updates itself.`,
        downloading: false,
        action: "download",
      };
    }
    case "waiting":
      return { title: UPDATE.readyTitle, line: status.on === "sylo" ? UPDATE.finishingLine : UPDATE.waitingLine, downloading: true, action: undefined };
    case "restarting":
      return { title: UPDATE.restartingTitle, line: UPDATE.restartingLine, downloading: true, action: undefined };
    case "failed":
      return { title: UPDATE.stoppedTitle, line: FAILED_LINE[status.code], downloading: false, action: undefined };
    case "move":
      return { title: UPDATE.moveTitle, line: failed ? UPDATE.moveFailed : UPDATE.moveLine, downloading: false, action: "move" };
    default: {
      // a Restart that couldn't put the build in place says why, and offers what can be done instead
      if (status.problem !== undefined) {
        return { title: UPDATE.stoppedTitle, line: PROBLEM_LINE[status.problem], downloading: false, action: PROBLEM_ACTION[status.problem] };
      }
      const { version } = status;
      return {
        title: UPDATE.readyTitle,
        line: failed ? UPDATE.failed : t`Version ${version} is downloaded. Restart Sylo to start using it.`,
        downloading: false,
        action: "restart",
      };
    }
  }
}
