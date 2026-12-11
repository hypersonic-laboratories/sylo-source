# A PDF's and an Office file's words are shown as written

- **PR:** #4166
- **Rules:** 116 (item 3) amended in place, and the `preview_content` row of the Operations table; no new rule number, op, frame or code. Follows `display-as-written`, which left these two as masked.

A preview is handed to the person's own device and never reaches a model or your Sylo, so the words of a PDF or an Office file are now as written, like a text file's: no secret is looked for in them, none is masked and none holds a PDF back from being sent as it is. What is still done is what the host cannot vouch for: a PDF it did not understand is handed out as its page text (now unmasked), pictures are stripped as before, and an Office file's pictures, unread parts, thumbnail and macros are left out.

- A secret in a PDF the host understood to the end: the PDF as it is (was: its masked page text).
- A secret in a PDF's page text that was handed out as text, and in an Office file's XML, text, JSON or CSV parts: as written (was: `[secret]`).
- At the edge: unchanged, and now stricter. What your Sylo reads from the person's words (a folder's name, the first line of a host answer in the op ledger) goes through the full credential mask (`maskCredentials` in `apps/edge/src/credential-mask.ts`: private keys, known token prefixes, long hex and base64 runs, bearer values, card numbers, one-time codes), the same coverage as the host's rule 13, and no longer through the debug-trace scrubber alone.

Vectors: `preview_content` cases `preview-content-pdf-secret-is-page-text`, `-pdf-token-wrapped-over-lines`, `-docx-token-split-over-runs-by-a-comment`, `-pdf-a-font-with-differences-is-read-as-the-viewer-reads-it`, `-pdf-token-drawn-right-half-first`, `-pdf-token-wrapped-in-a-column`, `-pdf-token-split-by-a-kerning-gap` and `-pdf-after-leading-junk-is-a-pdf` now expect the words as written.
