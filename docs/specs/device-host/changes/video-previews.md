# A video a link names plays in the viewer

- **PR:** this one
- **Rules:** 116 amended in place for what a file's bytes may be; no new rule number, op, frame, capability or media type.

A preview's judgement (rule 116) decides what a file is from its bytes. An MP4, M4V or MOV (an `ftyp` box after the size) or a WebM (the EBML header), under a name that says the same container, is now a fourth kind of what is handed out, whole and as written: no viewer draws it from anything but its bytes, and nothing here reads inside one to mask it (a preview is shown as written, rule 121). A video under another name, or words under a video's name, is not one (words are handed out under a name that says text, as for a PDF).

- The size, the folders, the secret stores, the open file's identity and the one-at-a-time whole read are unchanged: a video is `too_large` past 64 MiB on the data plane, and past 4 MiB on the tool plane, which an older host still answers `not_previewable`.
- The wire's media types are closed, so the blob's `data_ok` for a video names none (`mediaType` is optional there). A device that draws by the file's name reads it as it reads any answer without one.
