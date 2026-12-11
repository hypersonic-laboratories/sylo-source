/**
 * Audio of a file preview, on every platform: the app's one audio session plays it (audio), so closing the preview leaves it playing under the global
 * player. A Drive file is played by its id; a file this device holds, by the bytes it holds. It does not start by itself.
 */
import { useCallback } from "react";

import { attachmentItem, driveItem, heldPreviews } from "@/audio/items";
import { SessionAudioBody } from "@/audio/SessionAudioBody";

export function AudioBody({
  name,
  size,
  fileId,
  source,
  onFail,
}: {
  name: string;
  size: number;
  fileId?: string;
  source?: unknown;
  onFail: (words: string) => void;
}) {
  const id = fileId ?? `preview:${name}:${size}`;
  const load = useCallback(async () => {
    if (fileId !== undefined) return driveItem({ id: fileId, name, sizeBytes: size, origin: { app: "drive", href: `/file/${encodeURIComponent(fileId)}` } });
    if (source === undefined) return undefined;
    heldPreviews.set(id, source);
    return attachmentItem({ id, name, sizeBytes: size, origin: { app: "chat", href: "/chat" } });
  }, [fileId, id, name, size, source]);
  return <SessionAudioBody name={name} id={fileId === undefined ? `attachment:${id}` : `file:${fileId}`} load={load} onFail={onFail} />;
}
