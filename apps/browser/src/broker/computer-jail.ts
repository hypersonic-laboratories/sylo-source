// The computer's jails (the browser-box spec, rule 161, from minor 35): a run the edge asked to jail is started under bubblewrap, and when the jail
// cannot be built the run is refused, never started without it. The edge decides which kind of run each is; this file is only how the box carries
// the decision out. Nothing here reads a page or touches Chrome, and it logs nothing (rule 61).
import { type ChildProcess, spawn } from "node:child_process";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, mkdir, open, readdir, readlink, realpath, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { COMPUTER_FOLDER_NAME, COMPUTER_HIDDEN_LIST, MAX_COMPUTER_HIDDEN } from "@sylo/protocol/box/ops";
import { HeldFolder } from "./computer-folder.ts";

/** Codex's bubblewrap build, the one bwrap in the box (the Dockerfile fails the image build if there is another), root's and not the box user's to change. */
export const BWRAP = "/usr/local/bin/bwrap";

/** How long the box waits for bubblewrap to say whether it could build a jail before it takes it as not built. */
export const PROBE_MS = 10_000;

/** A jail the edge asked for (rule 161). */
export interface Jail {
  /** No network, and none of the box user's home but the workspace and the read-only tools. */
  readonly offline: boolean;
  /** The one folder of ~/Sylo the run works in; with `offline` the only one it sees, with the network the only one it sees of ~/Sylo. All of ~/Sylo without. */
  readonly folder?: string;
  /** Folders of ~/Sylo a run never sees (a run with the network; an offline run of all of ~/Sylo too). */
  readonly hidden: readonly string[];
}

/** The jail of a run that asks for none: the network, all of ~/Sylo, and the masks of `secretMasks`. */
export const PLAIN_JAIL: Jail = { offline: false, hidden: [] };

/** The folders `hidden` names, once each; `null` past the pattern or the most one run names. */
function hiddenNames(hidden: unknown): string[] | null {
  if (typeof hidden !== "string" || !COMPUTER_HIDDEN_LIST.test(hidden)) {
    return null;
  }
  const names = [...new Set(hidden.split("/"))];
  return names.length > MAX_COMPUTER_HIDDEN ? null : names;
}

/** The jail a `computer_run` asks for, `undefined` when it asks for none; `null` when what it names is no jail the box can build (never run). */
export function jailOf(args: Readonly<Record<string, unknown>>): Jail | undefined | null {
  const { offline, folder, hidden } = args;
  if (offline === undefined && folder === undefined && hidden === undefined) {
    return undefined;
  }
  const named = typeof folder === "string" && COMPUTER_FOLDER_NAME.test(folder) ? folder : undefined;
  const names = hidden === undefined ? [] : hiddenNames(hidden);
  // A folder that is named and hidden at once is no jail either.
  if (
    (offline !== undefined && offline !== "yes") ||
    (folder !== undefined && named === undefined) ||
    names === null ||
    (named !== undefined && names.includes(named))
  ) {
    return null;
  }
  return { offline: offline === "yes", ...(named === undefined ? {} : { folder: named }), hidden: names };
}

/** The jail's members as one string, so the parts of one run can be told to agree. */
export function jailKey(args: Readonly<Record<string, unknown>>): string {
  return JSON.stringify([args.offline ?? null, args.folder ?? null, args.hidden ?? null]);
}

/** Where /proc stands in an offline jail: a fresh one of the jail's own where the kernel allows it, else an empty one, so no other process is ever readable. */
export type ProcMode = "fresh" | "tmpfs";

/** An entry of the box's root that an offline run is shown: a folder bound read-only, or a link (`/bin` to `usr/bin`) made as it is. */
export interface Root {
  readonly path: string;
  readonly link?: string;
}

/** An entry of a masked folder put back in it: the file or folder itself, held open by the broker, never a name bubblewrap looks up. */
export interface Kept {
  readonly name: string;
  readonly handle: FileHandle;
}

/**
 * What a run with the network is shown in place of something of the box user's home that holds a sign-in: a folder as an empty folder of memory with
 * only `kept` and `links` put back in it, or (`file`) one file as an empty file.
 */
export type Mask =
  | {
      /** The folder: a name of `SECRET_HOME_FOLDERS` or the profile's, straight under the home, and a folder itself. */
      readonly path: string;
      readonly kept: readonly Kept[];
      /** Links made again in the empty folder, each pointing where the folder's own did at the run's start. */
      readonly links: readonly { readonly name: string; readonly to: string }[];
    }
  | { readonly file: string };

/**
 * The folders of the box user's home that hold the coding programs' sign-ins and the code host's keys. `secret` is the file that holds the sign-in:
 * the folder is masked when that file exists, and every other entry is put back but those whose name starts with the file's, which is how a copy
 * being written beside it is named. Without `secret` the folder is masked when it exists, and nothing of it is shown.
 */
export const SECRET_HOME_FOLDERS: readonly { readonly folder: string; readonly secret?: string }[] = [
  { folder: ".claude", secret: ".credentials.json" },
  { folder: ".codex", secret: "auth.json" },
  { folder: ".sylo-code-host" },
];

/** The Chrome profile's folder in the box user's home. Chrome's hand-over between instances (`box-open`) needs its three `Singleton` links, and nothing else of it is shown. */
export const PROFILE_FOLDER = "profile";
const PROFILE_LINKS = ["SingletonLock", "SingletonCookie", "SingletonSocket"] as const;

/** The most entries of one folder that are put back, by name: each is a descriptor the run's process is started with. The rest are not shown. */
export const MAX_KEPT = 128;

/** A file or folder opened as it is: a link at the name is refused, and nothing that is neither (a pipe, a socket) is waited on. */
const NO_LINK_ENTRY = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * What a run is not shown, by what exists now: the sign-in files of `SECRET_HOME_FOLDERS`, the code host's folder and the Chrome profile (cookies,
 * saved logins, local storage: the profile's own files, which the browser's user could always read). Nothing is masked that is not there. The
 * profile's links are copies: a Chrome started again while a run goes is not the one they name (`box-open` then says so). The caller closes every
 * `handle` once the run's process has them (`maskHandles`).
 *
 * A sign-in is masked by a mount over its whole folder, never over the file. A mount lives on its mountpoint's directory entry, and Linux detaches
 * it when that entry is unlinked or renamed over from another mount namespace, so a mount over a file is gone the moment the box saves the file by
 * write-then-rename (as Chrome saves `Local State`), and the run then reads the new file. Entries replaced inside a masked folder touch no mountpoint.
 *
 * What a mask puts back is never looked up by name when it is mounted. The folder is opened here without following a link, its entries are listed
 * and opened through that descriptor (`/proc/self/fd/<n>/<name>` is the entry `<name>` of the folder the descriptor holds, wherever that folder's own
 * name points by then, and `O_NOFOLLOW` refuses a link at the last name: what `openat` does), and bubblewrap binds each from its descriptor. So the
 * thing bound is the file or folder that was checked: a real one, of the folder's own device. Neither a link an earlier run left, nor an entry or
 * the folder swapped for a link between the check and the mount, can make a mask show anything else. Should the folder's own name be a link by the
 * time bubblewrap mounts the empty folder, that lands elsewhere and still shows only these entries. A link inside the folder is made again as a
 * link, which is words, read in the run's own view.
 *
 * Nothing put back is, or holds, what the jail hides (`guarded`): any program's sign-in file, wherever a link in a folder's or a file's place
 * leads to it, another program's folder included, or ~/Sylo (`sylo`), where the hidden folders and the workspace's jail are. And no entry is put
 * back whose name starts with any sign-in file's.
 *
 * A link in a sign-in folder's place is not followed to mask a folder (its target is a run's to choose, the home and ~/Sylo included): the sign-in
 * file reached through it is covered by an empty file, which can show nothing, and which a rename over the file does take away. Those are mounted
 * after every folder's mask (`maskArgs`), so none is under one.
 */
export async function secretMasks(home: string, sylo?: string): Promise<Mask[]> {
  const secrets = SECRET_HOME_FOLDERS.flatMap(({ folder, secret }) => (secret === undefined ? [] : [{ name: secret, path: join(home, folder, secret) }]));
  const hides: Hides = {
    names: secrets.map((each) => each.name),
    ids: await guarded([...secrets.map((each) => each.path), ...(sylo === undefined ? [] : [sylo])]),
  };
  const masks: (Mask | undefined)[] = [];
  for (const { folder, secret } of SECRET_HOME_FOLDERS) {
    masks.push(await homeMask(join(home, folder), secret, hides));
  }
  const profile = join(home, PROFILE_FOLDER);
  if ((await lstat(profile).catch(() => undefined))?.isDirectory() === true) {
    masks.push({ path: profile, kept: [], links: await linksOf(profile, PROFILE_LINKS) });
  }
  return masks.filter((mask) => mask !== undefined);
}

/** What no mask puts back: an entry whose name starts with one of `names`, and a file or folder that is one of `ids` (`guarded`). */
interface Hides {
  readonly names: readonly string[];
  readonly ids: ReadonlySet<string>;
}

const idOf = (of: Stats): string => `${of.dev}:${of.ino}`;

/**
 * Each of `paths` as the file or folder it leads to through any link, and every folder above that one, by device and inode: a folder put back
 * that is one of these would hold the path. One that is not there leads to nothing.
 */
async function guarded(paths: readonly string[]): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const path of paths) {
    let at = await realpath(path).catch(() => undefined);
    while (at !== undefined) {
      const found = await lstat(at).catch(() => undefined);
      if (found !== undefined) {
        ids.add(idOf(found));
      }
      at = dirname(at) === at ? undefined : dirname(at);
    }
  }
  return ids;
}

/** The mask of one of `SECRET_HOME_FOLDERS` at `path`, when there is something there to mask. */
async function homeMask(path: string, secret: string | undefined, hides: Hides): Promise<Mask | undefined> {
  const stat = await lstat(path).catch(() => undefined);
  if (stat?.isDirectory() === true) {
    return secret === undefined ? { path, kept: [], links: [] } : folderMask(path, secret, hides);
  }
  if (stat?.isSymbolicLink() !== true || secret === undefined) {
    return undefined;
  }
  // The file by its own path, no link in it: where bubblewrap puts the empty file is then not the link's to say.
  const file = await realpath(join(path, secret)).catch(() => undefined);
  return file !== undefined && (await lstat(file).catch(() => undefined))?.isFile() === true ? { file } : undefined;
}

/** The links among `names` in `folder`, each with where it points. */
async function linksOf(folder: string, names: readonly string[]): Promise<{ name: string; to: string }[]> {
  const links: { name: string; to: string }[] = [];
  for (const name of names) {
    const to = await readlink(`${folder}/${name}`).catch(() => undefined);
    if (to !== undefined) {
      links.push({ name, to });
    }
  }
  return links;
}

/**
 * The mask of the program's folder at `path`, with every entry but the sign-in's put back; `undefined` when the folder holds no sign-in yet (it is
 * left as it is, so a run can still make the sign-in there).
 */
async function folderMask(path: string, secret: string, hides: Hides): Promise<Mask | undefined> {
  // A folder that cannot be opened or read as one is masked whole: nothing is put back of what was not checked.
  const empty: Mask = { path, kept: [], links: [] };
  const folder = await open(path, NO_LINK).catch(() => undefined);
  if (folder === undefined) {
    return empty;
  }
  const kept: Kept[] = [];
  try {
    const inside = `/proc/self/fd/${folder.fd}`;
    const [own, signin, entries] = await Promise.all([
      folder.stat(),
      lstat(`${inside}/${secret}`).catch(() => undefined),
      readdir(inside, { withFileTypes: true }),
    ]);
    if (signin === undefined) {
      return undefined;
    }
    // Each name once, in an order that does not depend on the folder's.
    const types = new Map(entries.map((entry) => [entry.name, entry.isSymbolicLink()]));
    const shown = [...types.keys()]
      .filter((name) => !hides.names.some((each) => name.startsWith(each)))
      .sort()
      .slice(0, MAX_KEPT);
    for (const name of shown.filter((each) => types.get(each) === false)) {
      const handle = await openEntry(`${inside}/${name}`, own, hides.ids);
      if (handle !== undefined) {
        kept.push({ name, handle });
      }
    }
    return {
      path,
      kept,
      links: await linksOf(
        inside,
        shown.filter((each) => types.get(each) === true),
      ),
    };
  } catch {
    await Promise.all(kept.map((each) => each.handle.close().catch(() => undefined)));
    return empty;
  } finally {
    await folder.close().catch(() => undefined);
  }
}

/** The entry at `path` held open, when it is a file or folder itself, of the folder's own device (`own`), and none of `hidden` (`guarded`). */
async function openEntry(path: string, own: Stats, hidden: ReadonlySet<string>): Promise<FileHandle | undefined> {
  const handle = await open(path, NO_LINK_ENTRY).catch(() => undefined);
  const held = await handle?.stat().catch(() => undefined);
  if (held !== undefined && (held.isFile() || held.isDirectory()) && held.dev === own.dev && !hidden.has(idOf(held))) {
    return handle;
  }
  await handle?.close().catch(() => undefined);
  return undefined;
}

/** The entries the masks put back, in the order bubblewrap is told of them: the run's process is given each on a descriptor, from `MASK_FD` on. */
export function maskHandles(masks: readonly Mask[]): FileHandle[] {
  return masks.flatMap((mask) => ("file" in mask ? [] : mask.kept.map((each) => each.handle)));
}

/** The descriptor the workspace's folder is passed on: the fifth of the process, after its standard three and the handshake's. */
export const WORKSPACE_FD = 4;

/** The first descriptor an entry a mask puts back is passed on (`maskHandles`), after the workspace's. */
export const MASK_FD = 5;

export interface JailPaths {
  /** `~/Sylo`. */
  readonly sylo: string;
  /** The box user's home. */
  readonly home: string;
  /** The folder the run's code file is in, which the run can read and nothing else of /tmp. */
  readonly scratch: string;
  readonly proc: ProcMode;
  /** What an offline run is shown of the box's root (`readRoots`). */
  readonly roots: readonly Root[];
  /** The tools of the box user's home an offline run is shown, read-only (`readTools`). */
  readonly tools: readonly string[];
  /** Whether the workspace folder is passed open on `WORKSPACE_FD`, so bubblewrap binds that folder and not whatever its name points to when it looks (`openFolders`). */
  readonly workspaceFd?: boolean;
  /** What a run with the network is not shown (`secretMasks`). */
  readonly masks?: readonly Mask[];
}

/** What an offline run still reads of the box user's home: the tools they installed and their git settings, never written. */
const HOME_TOOLS = [
  { path: ".local/bin", folder: true },
  { path: ".local/lib", folder: true },
  { path: ".gitconfig", folder: false },
] as const;

/** The entries of the box's root an offline run is shown (rule 161): the system's programs, libraries and settings, and nothing else of `/`. */
const ROOT_ENTRIES = ["usr", "etc", "opt", "bin", "sbin", "lib", "lib32", "lib64", "libx32"] as const;

/** The entries of `/` the box has among `ROOT_ENTRIES`, a link by what it points to. */
export async function readRoots(): Promise<Root[]> {
  const found: Root[] = [];
  for (const name of ROOT_ENTRIES) {
    const path = `/${name}`;
    const stat = await lstat(path).catch(() => undefined);
    if (stat?.isSymbolicLink() === true) {
      const link = await readlink(path).catch(() => undefined);
      if (link !== undefined) {
        found.push({ path, link });
      }
    } else if (stat?.isDirectory() === true) {
      found.push({ path });
    }
  }
  return found;
}

/** The tools of `home` an offline run is shown: those that are the folder or file they should be, none through a link (a link would show what it points to). */
export async function readTools(home: string): Promise<string[]> {
  const local = await lstat(join(home, ".local")).catch(() => undefined);
  const found: string[] = [];
  for (const tool of HOME_TOOLS) {
    const inLocal = tool.path.startsWith(".local/");
    const stat = await lstat(join(home, tool.path)).catch(() => undefined);
    if (stat === undefined || stat.isSymbolicLink() || (tool.folder ? !stat.isDirectory() : !stat.isFile())) {
      continue;
    }
    if (!inLocal || (local?.isDirectory() === true && !local.isSymbolicLink())) {
      found.push(join(home, tool.path));
    }
  }
  return found;
}

/** What every offline jail starts with (rule 161): no network, other processes or IPC, the system read-only, `/tmp` and `/run` the jail's own, and `/proc` as `proc` says. */
function offlineBase(roots: readonly Root[], proc: ProcMode): string[] {
  const argv = ["--die-with-parent", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-pid"];
  for (const root of roots) {
    argv.push(...(root.link === undefined ? ["--ro-bind", root.path, root.path] : ["--symlink", root.link, root.path]));
  }
  argv.push("--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/run", ...(proc === "fresh" ? ["--proc", "/proc"] : ["--tmpfs", "/proc"]));
  return argv;
}

/**
 * Bubblewrap's arguments for the masks: an empty folder over each folder, then each entry put back from the descriptor it is passed on (`MASK_FD`
 * on, in `maskHandles`' order), writable as it was, and the links made again; then, after every folder, an empty file over each file, so that no
 * folder's mask is mounted over one.
 */
function maskArgs(masks: readonly Mask[]): string[] {
  let fd = MASK_FD;
  const folders = masks.flatMap((mask) =>
    "file" in mask
      ? []
      : [
          "--tmpfs",
          mask.path,
          ...mask.kept.flatMap((each) => ["--bind-fd", String(fd++), join(mask.path, each.name)]),
          ...mask.links.flatMap((link) => ["--symlink", link.to, join(mask.path, link.name)]),
        ],
  );
  return [...folders, ...masks.flatMap((mask) => ("file" in mask ? ["--ro-bind", "/dev/null", mask.file] : []))];
}

/**
 * The bubblewrap arguments before `--` for a jail (rule 161). Mounts are made in the order given, each source being a path of the box as it is outside:
 * - offline: nothing of the network or other processes; the box's root is bubblewrap's own empty one with only the system's `/usr`, `/etc` and `/opt`
 *   (and the links to `/usr`) put in read-only, so `/home`, `/var` and everything else of the box is not there at all; `/tmp` and `/run` are empty folders
 *   of memory (no X socket, no broker socket); the home is an empty folder with only the tools put back read-only, the code file's folder read-only, and
 *   the workspace read-write;
 * - with the network: the box as it is (`--dev-bind / /`), but ~/Sylo shows only the workspace, or every folder named hidden is an empty one. No process
 *   namespace, so rule 161's check for a process a run left behind still sees them.
 * A workspace named by `folder` is bound from the folder the broker opened (`--bind-fd`), so a link put in its place after the check changes nothing.
 */
export function bwrapArgv(jail: Jail, paths: JailPaths): string[] {
  const workspace = jail.folder === undefined ? paths.sylo : join(paths.sylo, jail.folder);
  const bindWorkspace =
    paths.workspaceFd === true && jail.folder !== undefined ? ["--bind-fd", String(WORKSPACE_FD), workspace] : ["--bind", workspace, workspace];
  const argv: string[] = [];
  if (jail.offline) {
    argv.push(...offlineBase(paths.roots, paths.proc), "--dir", paths.home);
    for (const tool of paths.tools) {
      argv.push("--ro-bind-try", tool, tool);
    }
    argv.push("--ro-bind", paths.scratch, paths.scratch, ...bindWorkspace);
  } else {
    argv.push("--die-with-parent", "--dev-bind", "/", "/");
    if (jail.folder !== undefined) {
      argv.push("--tmpfs", paths.sylo, ...bindWorkspace);
    }
  }
  if (!jail.offline || jail.folder === undefined) {
    for (const name of jail.hidden) {
      argv.push("--tmpfs", join(paths.sylo, name));
    }
  }
  if (!jail.offline) {
    // Another process's /proc entry stays as it is: what keeps a run from reading a secret holder's environment is that the holder is not dumpable
    // (image/box-start.sh, neko's binary) and holds none that is not, so the masks are only the folders the box's own user keeps a sign-in in.
    // They come last, so no bind of the jail is mounted over one.
    argv.push(...maskArgs(paths.masks ?? []));
  }
  argv.push("--chdir", workspace);
  return argv;
}

/** A folder opened as it is, never through a link: bubblewrap is given this one, not a name that may point somewhere else by then. */
const NO_LINK = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/**
 * Makes the workspace and the hidden folders exist and opens each of them without following a link, which a link or a file at the name refuses (`null`):
 * a name that is a link is no jail the box builds. The workspace is kept open for the spawn (`WORKSPACE_FD`) and closed by the caller; a hidden folder is
 * only checked, and made when it is missing so a program that makes it while a run goes cannot have it shown. All of them are reached through ~/Sylo
 * itself, held open (`HeldFolder`): a program that puts a link in its place after that chooses no folder the run is given.
 *
 * ~/Sylo is a folder at its own name: a link a program left there is taken away and a folder made, as one is when ~/Sylo was moved away. Every
 * mount of a jail is made at a path under that name, so through a link each would land where the link says, which is a run's to choose: in a
 * program's folder, whose mask would put it back over the hidden folders, or on the home, where the workspace's bind would cover a mask.
 *
 * `held` is a test's hook, called once ~/Sylo is held.
 */
export async function openFolders(jail: Jail, sylo: string, held?: (path: string) => Promise<void>): Promise<{ readonly workspace?: FileHandle } | null> {
  if ((await lstat(sylo).catch(() => undefined))?.isSymbolicLink() === true) {
    await unlink(sylo);
  }
  await mkdir(sylo, { recursive: true });
  let home: HeldFolder | undefined;
  let workspace: FileHandle | undefined;
  try {
    home = await HeldFolder.open(sylo);
    await held?.("");
    for (const name of [...(jail.folder === undefined ? [] : [jail.folder]), ...jail.hidden]) {
      const place = home.at(name);
      let handle = await open(place, NO_LINK).catch(() => undefined);
      if (handle === undefined) {
        await mkdir(place).catch(() => undefined);
        handle = await open(place, NO_LINK).catch(() => undefined);
      }
      if (
        handle === undefined ||
        !(await handle.stat().then(
          (stat) => stat.isDirectory(),
          () => false,
        ))
      ) {
        await handle?.close().catch(() => undefined);
        await workspace?.close().catch(() => undefined);
        return null;
      }
      if (name === jail.folder) {
        workspace = handle;
      } else {
        await handle.close().catch(() => undefined);
      }
    }
  } catch {
    await workspace?.close().catch(() => undefined);
    return null;
  } finally {
    await home?.close();
  }
  return workspace === undefined ? {} : { workspace };
}

/** How a probe of bubblewrap ended: it started the jail's first process, it could not, or the box cannot say (a timeout, a process it could not start). */
type Probe = "yes" | "no" | "unknown";

/** Runs `bwrap` with `args` and the jail's first process on `true`, the way a run is started. */
function probe(bwrap: string, args: readonly string[], ms: number): Promise<Probe> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(bwrap, [...args, "--", "/bin/sh", "-c", HANDSHAKE, "sh", "true"], {
        env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
        stdio: ["ignore", "ignore", "ignore", "pipe"],
      });
    } catch {
      resolve("unknown");
      return;
    }
    const built = builtJail(child);
    let settled = false;
    const done = (answer: Probe): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(answer);
      }
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done("unknown");
    }, ms);
    child.once("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ENOENT" || error.code === "EACCES" || error.code === "ENOEXEC" ? "no" : "unknown"),
    );
    child.once("exit", (code) => {
      void built.then((started) => done(code === 0 && started ? "yes" : "no"));
    });
  });
}

/** Whether the box can build jails at all, and with what (rule 161). */
export type Capability =
  | { readonly jails: true; readonly proc: ProcMode; readonly roots: readonly Root[] }
  /** `definitive`: bubblewrap said it cannot, which holds for as long as the box does. Otherwise the box could not tell (a probe that timed out), and asks again. */
  | { readonly jails: false; readonly definitive: boolean };

/**
 * Whether both kinds of jail start here, found by trying each with the jail's first process, as a run is started: the box's kernel and its container decide
 * (Cloudflare refuses a fresh /proc in a user namespace, as the Dockerfile's words for Codex's bubblewrap say; a host may refuse user namespaces). Of the two
 * /proc an offline jail can have, the fresh one is tried first. A box that cannot build both is one that jails nothing (`jails: false`), and says so for what
 * it is told, not for what a run's own files make it: the probe holds no folder of ~/Sylo.
 */
export async function capability(bwrap: string, ms = PROBE_MS): Promise<Capability> {
  const roots = await readRoots();
  const unknown: Capability = { jails: false, definitive: false };
  const fresh = await probe(bwrap, offlineBase(roots, "fresh"), ms);
  if (fresh === "unknown") {
    return unknown;
  }
  const empty = fresh === "yes" ? "yes" : await probe(bwrap, offlineBase(roots, "tmpfs"), ms);
  const network = empty === "unknown" ? "unknown" : await probe(bwrap, ["--die-with-parent", "--dev-bind", "/", "/"], ms);
  if (empty === "unknown" || network === "unknown") {
    return unknown;
  }
  // Bubblewrap answered every probe: it can build the offline jail with one of the two /procs and the network kind, or it cannot, and will not.
  return empty === "yes" && network === "yes" ? { jails: true, proc: fresh === "yes" ? "fresh" : "tmpfs", roots } : { jails: false, definitive: true };
}

/** Whether a jail with the network and the secret masks can be built here (`bwrap --dev-bind / /`, which every run is started under), found by trying it. */
export async function maskCapability(bwrap: string, ms = PROBE_MS): Promise<"yes" | "no" | "unknown"> {
  return probe(bwrap, ["--die-with-parent", "--dev-bind", "/", "/"], ms);
}

/** Whether `promise` is true within `ms`; false if it is not or the time runs out first. */
export function within(promise: Promise<boolean>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void promise.then((answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
  });
}

/**
 * What the jail's first process runs before it starts the program (rule 161): it says one byte on the descriptor the box holds the other end of, then closes it (and the workspace's folder, passed on the next descriptor;
 * what the masks put back, passed on those after it, is closed by `CLOSER`) and starts the program with the arguments that follow. The byte is sent from inside the jail, once bubblewrap has built all of it and started it: bubblewrap's
 * own status (`--json-status-fd`) says `child-pid` before the network and the mounts are set up, so a jail that then failed would look built. A jail that is
 * not built never gets to send it, so a run is never taken for one that ran when it did not.
 */
export const HANDSHAKE = 'printf s >&3 && exec 3>&- 4>&- && exec "$@"';

/**
 * What runs between the handshake and the program when the masks put entries back: it closes the descriptors from its first argument to its second,
 * then starts the program. Bubblewrap closes each once it is mounted; this does not rest on that, since a folder of the box left open in the run would
 * be a way round its mask. bash, as the shell's `n>&-` takes one digit.
 */
export const CLOSER = 'for ((n = $1; n <= $2; n++)); do exec {n}>&-; done; shift 2; exec "$@"';

/** The descriptor the handshake is sent on: the fourth of the process, after its standard three. */
export const HANDSHAKE_FD = 3;

/** The word the handshake sends. */
const STARTED = "s";

/**
 * Whether the jail was built and its first process started: its handshake (`HANDSHAKE`) came on the descriptor `HANDSHAKE_FD`, which closes without it when
 * bubblewrap failed, or was not there to run. The program is never started in a jail that failed; this is the only word that tells one from a program that
 * ended with a failure of its own.
 */
export function builtJail(child: ChildProcess): Promise<boolean> {
  const handshake = child.stdio[HANDSHAKE_FD];
  if (handshake === null || handshake === undefined || !("on" in handshake)) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    handshake.once("data", (chunk: Buffer | string) => resolve(chunk.toString("utf8") === STARTED));
    handshake.once("close", () => resolve(false));
    handshake.once("error", () => resolve(false));
  });
}
