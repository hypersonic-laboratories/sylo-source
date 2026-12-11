# The host on Windows reads the text in a picture of a window, and shows the window around a click in its Ask

- **PR:** (this change)
- **Rules:** the "Other platforms" extension point's Windows entry: the sentence on `look` with `ocr` says how a PC reads the text in a picture of the window, what it never pictures and the one line a look ends with when no picture could be had for a standing reason; the sentence on its Ask says it shows the part of the window around a click; the list of what asks nobody gains Windows' own text recognition; the `look` row, rule 14, rule 33 and the entry's list of ops are unchanged; no new rule number, op, code, detail, frame member or vector, no client protocol minor
- **Deep-gated:** yes

The Windows host listed `look` before this change, and answered `failed` to one with `ocr`; its Ask showed no picture of the window around a click. From this change a PC reads the text in a picture of the window with Windows' own text recognition, on the PC, and its Ask shows the part of the window around a click. Nothing changes on a Mac: every rule, result and vector that names no PC reads as before.

**The picture.** It is the window's own drawing, asked of the system for that window alone, never a copy of the screen, so nothing of another window is in it, whether the window is in front or under others. It is held in memory, written to no file, log or frame, and gone before the answer leaves. None is taken of a minimized window, a window that asks the system to keep it out of captures or a window input may not reach, or while the screen is locked. Like UI Automation, `SendInput` and `PrintWindow`, text recognition asks nobody: Sylo's own settings stay the only consent.

**The text.** Each password field the look listed is painted over before the text is read, so a value rule 14 never reads is not read from the picture either. The language the text is read in is the first of the person's languages Windows can read, else any it can. The lines come in the same words, order, limits and masks as a Mac's, each with its place in the window points of that look, so `click` with `x` and `y` at a line's place lands on it.

**When no picture can be had.** Where the window is minimized, keeps itself out of captures or drew nothing, or the PC has no language to read with, the look is `done` with its elements and one line saying which: `No picture of the window was taken: it is minimized.`, `No picture of the window was taken: it keeps itself out of pictures, or drew nothing for one.` or `No text was read from a picture of the window: this computer has no language installed for reading text in pictures.` Where none can be had for any other reason, the look is `failed`, as on a Mac; a look stopped while it takes or reads the picture is `cancelled`, `paused` or `budget`, as any op is.

**The Ask.** For a click it shows the part of the window around where the click lands, with a ring on the spot, from the same kind of picture, held by the Ask until it closes and never kept or sent. It is shown only while the Ask itself is kept out of captures, as the part can hold what the screen does not show; with no picture, the Ask still shows.

**No vector.** `decide` is not involved: what a PC pictures, reads and shows is decided on the PC, after the policy.
