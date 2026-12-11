/**
 * Save to Drive, from Chat (a card's "Save to Drive"). What Sylo made in a turn (a
 * document, a script, an email that went) goes into your Library as something you kept, with where it
 * came from: the turn in your chat (its id, so the item links back to the conversation while it's
 * here), the words of yours that started it, and Sylo's reply.
 *
 *   keepFromChat(turnId, artifactId)   // true when it went in; false when it was already there, or
 *                                      // isn't something the Library keeps (a fix, an invite, a draft)
 *   useKeptFromChat(artifactId)        // whether it's in your Library now (the card's button says so)
 *
 * Wired by the lead into Chat's cards.
 */
import { documentName, SVG_MEDIA } from "@/core/files/kind";
import { useChat } from "@/features/chat/store";
import { clockNow } from "@/features/things/time";
import type { ArtifactState, ChatArtifact } from "@/mock/cards/types";

import { documentPdf } from "./files";
import { useLibrary } from "./store";
import { photoOfPicture } from "./stored";
import type { LibraryItem, LibrarySource } from "./types";

/** The Library's id for something kept from a chat card (one per card: keeping it twice is once). */
export const keptId = (artifactId: string) => `kept-${artifactId}`;

const bytesOf = (s: string) => new TextEncoder().encode(s).length;

function fromArtifact(a: ChatArtifact, state: ArtifactState | undefined, source: LibrarySource, at: number, words?: string): LibraryItem | null {
  const base = { id: keptId(a.id), by: "you" as const, addedAt: at, source };
  switch (a.kind) {
    case "document": {
      // a document's words are fetched when it is opened, so the reader hands them over; a card that holds them says them itself
      const body = a.body ?? words ?? a.excerpt;
      return {
        ...base,
        kind: "document",
        title: a.title,
        // its size is the PDF's that Save to Files would write (the file Drive holds for it); a web page is its own .html file
        file:
          a.format === "HTML"
            ? { name: `${a.title}.html`, mime: "text/html", path: `Drive/documents/${a.title}.html`, bytes: bytesOf(body) }
            : a.format === "SVG"
              ? { name: documentName(a.title, "svg"), mime: SVG_MEDIA, path: `Drive/documents/${documentName(a.title, "svg")}`, bytes: bytesOf(body) }
              : { name: `${a.title}.pdf`, mime: "application/pdf", path: `Drive/documents/${a.title}.pdf`, bytes: documentPdf(a.title, body).length },
        // a drawing is a file here, drawn as an image from the words it holds
        document:
          a.format === "SVG"
            ? { format: "File", label: "SVG", pages: 0, excerpt: a.excerpt, body }
            : { format: a.format, pages: a.pages, excerpt: a.excerpt, body },
      };
    }
    case "picture":
      // the WebP stays with your Sylo: the photo is drawn from it by id, and is the one the Library lists once it is kept
      return photoOfPicture({ id: a.id, title: a.title, width: a.width, height: a.height, bytes: a.bytes ?? 0, at, kept: true }, source);
    case "code": {
      const name = a.filename ?? `${a.title}.txt`;
      return {
        ...base,
        kind: "document",
        title: a.title,
        file: { name, mime: "text/plain", path: `Drive/documents/${name}`, bytes: bytesOf(a.code) },
        document: {
          format: "Code",
          pages: a.code.replace(/\n+$/, "").split("\n").length,
          excerpt: a.code.split("\n").slice(0, 6).join("\n"),
          body: a.code,
          language: a.language,
        },
      };
    }
    case "email":
      // an email kept here went out; a draft waits on its card in Chat, never here
      if (state?.status !== "sent") return null;
      return {
        ...base,
        kind: "email",
        title: a.subject,
        file: {
          name: `${a.subject.replace(/[:/\\]/g, "")}.eml`,
          mime: "message/rfc822",
          path: `Drive/documents/${a.subject.replace(/[:/\\]/g, "")}.eml`,
          bytes: bytesOf(a.body) + 1_200,
        },
        email: { from: a.from, to: a.to, cc: a.cc, subject: a.subject, body: a.body, sentAt: state.at, attachments: a.attachments },
      };
    default:
      // a fix, an invite, the weather, a text or a call: things that happened, not files to keep
      return null;
  }
}

export function keepFromChat(turnId: string, artifactId: string, words?: string): boolean {
  const items = useChat.getState().items;
  const at = items.findIndex((it) => it.id === turnId);
  const turn = items[at];
  if (!turn || turn.kind !== "assistant") return false;
  const entry = turn.artifacts?.find((x) => x.artifact.id === artifactId);
  if (!entry) return false;
  // your words: the nearest message of yours above the turn that answered it
  const asked = items
    .slice(0, at)
    .reverse()
    .find((it) => it.kind === "user");
  const source: LibrarySource = { kind: "chat", at: entry.at, quote: asked?.kind === "user" ? asked.text : "", reply: turn.text || undefined, turnId };
  const item = fromArtifact(entry.artifact, entry.state, source, clockNow(), words);
  if (!item || useLibrary.getState().items.some((i) => i.id === item.id)) return false;
  useLibrary.getState().keep(item);
  return true;
}

export function useKeptFromChat(artifactId: string): boolean {
  return useLibrary((s) => s.items.some((i) => i.id === keptId(artifactId)));
}
