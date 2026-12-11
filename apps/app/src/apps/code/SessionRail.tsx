/** The session rail is a wide window's (./SessionRail.web.tsx): a phone keeps the Background tasks circle and the session's menu. */
import type { FileLinkOpener } from "@/fx/file-link";
import type { Output } from "./rail-state";
import type { CodeTask } from "./source";

export function SessionRail(_props: {
  top: number;
  hostName: string;
  /** How the computer stands when it is away ("Offline", "Asleep", "Not answering"); none while it answers. */
  hostStatus?: string | undefined;
  program: string;
  folder: string;
  model?: string | undefined;
  onModel?: (() => void) | undefined;
  outputs: readonly Output[];
  tasks: readonly CodeTask[];
  openFile: FileLinkOpener;
  onOpenTask: (task?: string) => void;
  onDismiss?: () => void;
}) {
  return null;
}
