# A video's length on its thumbnail

- **PR:** #5224
- **Rules:** none; capability `drive_media` (`CAPS`), no new minor and no new rule number; amends rules 1002 to 1005 in place; not deep-gated

The device that uploads a video makes its thumbnail (one frame) and reads its length; the Sylo has no decoder and never parses the video. On a connection that said `drive_media`:

- `library_thumb_put` may carry `ms`, the video's length in milliseconds (an integer, 1 to 86,400,000). The object keeps it, unread, in the file record's `thumb` member beside the picture's blob, and checks only that range. A connection that did not say the capability is refused a put carrying `ms` as `invalid_frame`.
- A file's `thumb` reference (in `file` and `files_page`) carries `ms` when the stored thumbnail has one. A connection that did not say the capability is sent the reference without it, as it always was.
- `ms` is display data made by a device, like the picture itself: never read by a command or the model, and never logged. A later put of the same contents at the same or a lower renderer changes nothing (rule 1004), `ms` included.
