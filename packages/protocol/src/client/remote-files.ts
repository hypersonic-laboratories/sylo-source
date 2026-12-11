// A file of a coding session's folder, shown on the person's device (client protocol, rules 1045, minor 218): `remote_file` asks one linked host for one part of a
// file, and `remote_file_part` carries it. The host reads, confines and masks the file (the device-host spec, rule 116); the server only carries the ask and the part.

/** The minor that added `remote_file` and `remote_file_part` (rule 1045). */
export const REMOTE_FILES_MINOR = 224;

export const REMOTE_FILES_CLIENT_TYPES = ["remote_file"] as const;
export const REMOTE_FILES_SERVER_TYPES = ["remote_file_part"] as const;

/** The bytes in each part but the last, as the host cuts them (the device-host spec, rules 97 and 116): 14250 bytes are 19000 characters in base64url. */
export const REMOTE_FILE_PART_BYTES = 14_250;
/** The most a file holds once the host has masked it, and so the most parts (rule 1045). */
export const MAX_REMOTE_FILE_BYTES = 4_194_304;
export const MAX_REMOTE_FILE_PARTS = Math.ceil(MAX_REMOTE_FILE_BYTES / REMOTE_FILE_PART_BYTES);
/** The longest `data` of one part: a whole part's bytes in base64url. */
export const MAX_REMOTE_FILE_DATA = Math.ceil((REMOTE_FILE_PART_BYTES * 4) / 3);
/** The longest `path` and the longest `name`, in UTF-8 bytes. */
export const MAX_REMOTE_FILE_PATH = 1024;
export const MAX_REMOTE_FILE_NAME = 255;

/** The bytes part `part` of a file of `size` bytes holds: a whole part, or what is left for the last. Undefined for a part the file does not have. */
export function remoteFilePartBytes(size: number, part: number): number | undefined {
  const parts = Math.ceil(size / REMOTE_FILE_PART_BYTES);
  if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(part) || part < 1 || part > parts) {
    return undefined;
  }
  return part < parts ? REMOTE_FILE_PART_BYTES : size - REMOTE_FILE_PART_BYTES * (parts - 1);
}

// `~/a/b` or `/a/b`: no empty, `.` or `..` segment and no control character, so a path names one place before the host resolves links. A file is never `~` itself.
const NO_CONTROL = /^[^\p{Cc}]*$/u;
export function isRemoteFilePath(value: string): boolean {
  if (!value.isWellFormed() || !NO_CONTROL.test(value)) {
    return false;
  }
  const home = value.startsWith("~/");
  if (!home && !value.startsWith("/")) {
    return false;
  }
  return value
    .slice(home ? 2 : 1)
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * A picture of a session's transcript (rule 1083, capability `remote_transcript_pictures`): `remote_picture` names a line of the session's transcript by its raw
 * line number and one of the line's pictures by its place among them, and is answered with the same parts as a file (`remote_file_part`). The host holds the
 * line's pictures (the device-host spec, `code_session_picture`); the server holds no path and no byte.
 */
export const MAX_REMOTE_PICTURE_LINE = 1_000_000;
export const MAX_REMOTE_PICTURES_OF_LINE = 12;

/**
 * A folder of a coding session's folders, listed on the person's device (capability `remote_folder_list`, rule 1101): `remote_folder_open` asks one linked host for the
 * entries of one folder, and `remote_folder` carries them. The host reads, confines and filters the listing (the device-host spec, rule 123); the server only carries
 * the ask and the answer. The ask is `remote_folder_open` because `remote_folder_list` is the answer to `remote_folders`, the folders a run may start in.
 */
export const REMOTE_FOLDER_CLIENT_TYPES = ["remote_folder_open"] as const;
export const REMOTE_FOLDER_SERVER_TYPES = ["remote_folder"] as const;
/** The most entries one `remote_folder` holds: what the edge asks of the host, which can name no more. */
export const MAX_REMOTE_FOLDER_ENTRIES = 200;
/** What an entry is: a folder, a file, a link (named and never followed) or a place macOS guards (named and never looked at). */
/**
 * A bare file name, looked for under a coding session's folders on the person's device (capability `remote_file_find`, rule 1111): `remote_file_find` asks one linked host
 * for the files of that name (the device-host spec, rule 125), newest first, and `remote_file_found` carries their paths, each one the host judged as a read of it.
 */
export const REMOTE_FIND_CLIENT_TYPES = ["remote_file_find"] as const;
export const REMOTE_FIND_SERVER_TYPES = ["remote_file_found"] as const;
/** The most paths one `remote_file_found` holds: what the host names, which can name no more. */
export const MAX_REMOTE_FOUND = 8;
export const remoteFolderEntryKinds = ["folder", "file", "link", "guarded"] as const;
export type RemoteFolderEntryKind = (typeof remoteFolderEntryKinds)[number];
