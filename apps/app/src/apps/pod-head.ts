/**
 * What an installed skill or soul says of itself, read from its own files (the manifest's description and its can and cannot lines), once the registry's row for it is known. Undefined
 * while the files come or when they do not: the page then says only what the registry does.
 */
import { manifestSchema } from "@sylo/bundle/manifest";
import { useEffect, useState } from "react";
import { useSession } from "@/session/session";
import { fetchPodBundle, type PodTransport } from "./pod";

export interface BundleHead {
  readonly description: string;
  readonly can: readonly string[];
  readonly cannot: readonly string[];
}

type Frame = { readonly items: readonly { readonly id: string; readonly hash: string }[] };
type Chat = PodTransport & { readonly bundles?: Frame | undefined; onBundles(listener: (frame: Frame) => void): () => void };

export function useBundleHead(id: string): BundleHead | undefined {
  const chat = useSession((s) => s.chat) as unknown as Chat | undefined;
  // the registry's frame, followed: a new version of the item has a new hash and so new words
  const [frame, setFrame] = useState(chat?.bundles);
  useEffect(() => {
    setFrame(chat?.bundles);
    return chat?.onBundles(setFrame);
  }, [chat]);
  const hash = frame?.items.find((item) => item.id === id)?.hash;
  const [head, setHead] = useState<BundleHead | undefined>(undefined);
  useEffect(() => {
    if (chat === undefined || hash === undefined) return undefined;
    let live = true;
    void fetchPodBundle(chat, { id, hash }).then((got) => {
      const bytes = "files" in got ? got.files["sylo.json"] : undefined;
      if (!live || bytes === undefined) return;
      try {
        const read = manifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        if (read.success) setHead({ description: read.data.description, can: read.data.can, cannot: read.data.cannot });
      } catch {
        // files that do not read leave the page with the registry's words
      }
    });
    return () => {
      live = false;
    };
  }, [chat, id, hash]);
  return head;
}
