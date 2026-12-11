// Which Sylo messages get the quiet note under an end message (./ForgottenLater draws it): the message names its import (`message.source`, capability
// `import_status`), and the note is that import's own status word. Nothing here reads a message id, a run id or a tag: an id says nothing of an import.

/** The note under the end message of the import `source`, if it has been forgotten: the server's `status.later` for it. Nothing for a message that ends no import. */
export function forgottenLaterNote(source: string | undefined, later: (source: string) => string | undefined): string | undefined {
  return source === undefined ? undefined : later(source);
}
