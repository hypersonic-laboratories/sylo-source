// The fixed scripts of a task's lane (the commands spec, rules 122 and 124): a task that names a git repo with `--in` works in its own copy of it, and
// `sylo computer land` puts its commits back by fast-forward. These are Sylo's own programs, never the model's: pure builders of Python source that
// the edge sends to the box, so a node test can run each with real git in a temporary ~/Sylo, with the working directory the jail gives it.
//
// Two kinds, and the difference is the point (the design's N2):
// - A ROOT script runs offline in ~/Sylo itself, where a lane's and a repo's folders both sit. It runs no git and nothing from the data it copies, and it
//   follows no link (`/bin/cp -a`, `O_NOFOLLOW` at every part of a path), so what a lane planted in its `.git` is only ever moved as bytes. It is sent as
//   `isolated(...)`: python without the user's site, `PYTHON*` or the working directory, so nothing a networked run planted in the box user's home runs in it.
// - A FOLDER script runs offline in the one folder whose `.git` it reads, a lane or the repo, so a hook or a setting there runs inside that folder's own
//   jail and nowhere else.
// Every script prints one line `SYLO-LANE {json}` as its last word, which the edge reads; the model never sees it.
import { COMPUTER_FOLDER_NAME } from "./ops.ts";

/** The most a repo's copy and a bundle moved between folders may hold: 512 MiB. */
export const LANE_MAX_BYTES = 512 * 1024 * 1024;

/** The seconds a script gives git: under the 120 a box step gets, so a slow fetch answers with the script's own status rather than being cut off without one. */
export const GIT_SECONDS = 110;

/** The marker a script's last line starts with. */
export const LANE_MARKER = "SYLO-LANE ";

/** A lane's folder name: the repo's, `.lane-` and eight hexadecimal digits. */
export const LANE_NAME = /^[A-Za-z0-9._-]{1,66}\.lane-[0-9a-f]{8}$/;

/** The longest repo name that has a lane: its lane's name still fits `COMPUTER_FOLDER_NAME`. */
export const LANE_REPO_MAX = 66;

/** Whether `name` is a folder a lane is kept in (any task's). */
export const isLaneName = (name: string): boolean => LANE_NAME.test(name);

/** Whether a repo named `name` can have a lane: a folder name, short enough, and not itself a lane. */
export const laneable = (name: string): boolean => COMPUTER_FOLDER_NAME.test(name) && name.length <= LANE_REPO_MAX && !isLaneName(name);

/** A 40 or 64 digit commit id, which a script prints and the edge reads. */
export const COMMIT_ID = /^[0-9a-f]{40,64}$/;

/** What a script said: one status word, and for some a commit id or whether a missing repo was missing. */
export interface LaneStatus {
  readonly status: string;
  readonly sha?: string;
  readonly missing?: boolean;
}

/** The last `SYLO-LANE` line of what a script printed, read; undefined when it said none or one that is not a status. */
export function readLaneStatus(output: string): LaneStatus | undefined {
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith(LANE_MARKER));
  const last = lines.at(-1);
  if (last === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(last.slice(LANE_MARKER.length));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return undefined;
    }
    const { status, sha, missing } = value as Record<string, unknown>;
    if (typeof status !== "string" || !/^[a-z_]{1,24}$/.test(status)) {
      return undefined;
    }
    if (sha !== undefined && (typeof sha !== "string" || !COMMIT_ID.test(sha))) {
      return undefined;
    }
    return { status, ...(sha === undefined ? {} : { sha }), ...(missing === true ? { missing: true } : {}) };
  } catch {
    return undefined;
  }
}

/** The one interpreter a root script runs under: isolated (`-I`: no `PYTHON*` variables, no user site, no working directory on the path) and without `site` (`-S`). */
export const ROOT_PYTHON = "/usr/bin/python3 -I -S";

const ROOT_END = "SYLO_LANE_PROGRAM";

/**
 * A root script as the shell command the box runs it by (`language: "shell"`): `exec` of the isolated interpreter reading the program from a quoted here
 * document, so the program is never a file the working directory or the interpreter's own path could replace, and no start-up file of the box user's runs.
 */
export function isolated(program: string): string {
  if (program.split("\n").includes(ROOT_END)) {
    throw new RangeError("not a program");
  }
  return `exec ${ROOT_PYTHON} - <<'${ROOT_END}'\n${program}\n${ROOT_END}\n`;
}

/** A folder name as a Python string literal: checked against the folder pattern, and written as JSON, whose strings Python reads as they are. */
function literal(name: string): string {
  if (!COMPUTER_FOLDER_NAME.test(name)) {
    throw new RangeError("not a folder name");
  }
  return JSON.stringify(name);
}

function lane(name: string): string {
  if (!isLaneName(name)) {
    throw new RangeError("not a lane name");
  }
  return JSON.stringify(name);
}

/**
 * First lines of every script: the directory the code is in and the working directory are not looked in for a module (a planted `json.py` in ~/Sylo or in a
 * lane runs nothing), then the standard modules, and the one way a status is printed.
 */
const HEAD = `import sys
sys.path[:] = [p for p in sys.path if p not in ("", ".")]
import json, os, stat
sys.path[:] = [p for p in sys.path if p != os.getcwd()]
MARK = "SYLO-LANE "
LIMIT = ${LANE_MAX_BYTES}


def say(status, **more):
    print(MARK + json.dumps(dict(status=status, **more)), flush=True)
    sys.exit(0)


def look(path):
    try:
        return os.lstat(path)
    except FileNotFoundError:
        return None
`;

/** The same, for a script that runs git: the one place git is run, with no prompt and no editor, and a time. */
const GIT = `import subprocess

GIT_SECONDS = ${GIT_SECONDS}


def git(*args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_EDITOR="true", GIT_PAGER="cat", GIT_OPTIONAL_LOCKS="0")
    return subprocess.run(["git", *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=GIT_SECONDS, env=env)
`;

/**
 * ROOT, offline in ~/Sylo: makes the copy of `repo` that is the task's lane `folder`. The repo must be a real folder with a real `.git` folder and under
 * 512 MiB. Says `made`; `have` (the lane is there, and `known`: the edge's record has it); `taken` (a folder of that name is there and the record has none);
 * `no_repo` (with `missing` when nothing is at the name); `too_large`. The copy is made beside the lane and moved into place, so a lane is never half there.
 */
export function openScript(repo: string, folder: string, known: boolean): string {
  return `${HEAD}import shutil, subprocess

REPO = ${literal(repo)}
LANE = ${lane(folder)}
KNOWN = ${known ? "True" : "False"}

have = look(LANE)
if have is not None:
    say("have" if KNOWN and stat.S_ISDIR(have.st_mode) else "taken")
root = look(REPO)
if root is None:
    say("no_repo", missing=True)
if not stat.S_ISDIR(root.st_mode):
    say("no_repo")
inside = look(os.path.join(REPO, ".git"))
if inside is None or not stat.S_ISDIR(inside.st_mode):
    say("no_repo")
total = 0
for here, dirs, files in os.walk(REPO, followlinks=False):
    for name in dirs + files:
        try:
            total += os.lstat(os.path.join(here, name)).st_size
        except OSError:
            pass
    if total > LIMIT:
        say("too_large")
PART = LANE + ".part"


def clear():
    old = look(PART)
    if old is not None:
        shutil.rmtree(PART) if stat.S_ISDIR(old.st_mode) else os.unlink(PART)


clear()
for flags in (["--reflink=auto"], []):
    run = subprocess.run(["/bin/cp", "-a", *flags, "--", REPO, PART], stdin=subprocess.DEVNULL, capture_output=True, timeout=110)
    if run.returncode == 0:
        break
    clear()
else:
    say("error")
try:
    os.rename(PART, LANE)
except OSError:
    clear()
    say("taken")
say("made")
`;
}

/**
 * ROOT, offline in ~/Sylo: moves one bundle file from `.git/<from file>` of the folder `from` to `.git/<to file>` of the folder `to`. Every part of both
 * paths is opened without following a link, from the folder before it; the source must be a regular file of at most 512 MiB; the destination is unlinked and
 * made again, never written through a link, and, once all of it is there, the source is unlinked: a bundle is a hand-over, not a file kept in a repo's `.git`.
 * Says `copied` or `refused`. It runs no git and reads nothing of the bundle.
 */
export function carryScript(from: { readonly folder: string; readonly file: string }, to: { readonly folder: string; readonly file: string }): string {
  return `${HEAD}
SRC = [${literal(from.folder)}, ".git", ${literal(from.file)}]
DST = [${literal(to.folder)}, ".git", ${literal(to.file)}]
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def parent(parts):
    # The folder that holds the last part, opened one part at a time, none of them a link.
    fd = os.open(".", DIR)
    for name in parts[:-1]:
        nxt = os.open(name, DIR, dir_fd=fd)
        os.close(fd)
        fd = nxt
    return fd


try:
    sdir = parent(SRC)
    ddir = parent(DST)
    src = os.open(SRC[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=sdir)
    info = os.fstat(src)
    if not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT:
        say("refused")
    try:
        os.unlink(DST[-1], dir_fd=ddir)
    except FileNotFoundError:
        pass
    out = os.open(DST[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=ddir)
    moved = 0
    while True:
        chunk = os.read(src, 1 << 20)
        if not chunk:
            break
        moved += len(chunk)
        if moved > LIMIT:
            os.close(out)
            os.unlink(DST[-1], dir_fd=ddir)
            say("refused")
        while chunk:
            chunk = chunk[os.write(out, chunk):]
    os.close(out)
    os.unlink(SRC[-1], dir_fd=sdir)
except OSError:
    say("refused")
say("copied")
`;
}

/**
 * FOLDER, offline in the lane: says `dirty` when a tracked file has changes not committed, `nothing` when there is no commit to land, and otherwise writes
 * `.git/sylo-out.bundle` of HEAD and says `ready` with HEAD's id.
 */
export function outScript(): string {
  return `${HEAD}${GIT}
status = git("status", "--porcelain", "--untracked-files=no")
if status.returncode != 0:
    say("error")
if status.stdout.strip():
    say("dirty")
head = git("rev-parse", "--verify", "-q", "HEAD")
if head.returncode != 0:
    say("nothing")
made = git("bundle", "create", ".git/sylo-out.bundle", "HEAD")
if made.returncode != 0:
    say("error")
say("ready", sha=head.stdout.strip())
`;
}

/**
 * FOLDER, offline in the repo: takes the lane's bundle in as branch `sylo/<lane>` (every object checked) and moves the repo's branch to it, by
 * fast-forward only. Says `repo_dirty` when a tracked file has changes not committed; `landed` with the repo's new id; `behind` when the repo has
 * commits the lane lacks, after writing `.git/sylo-base.bundle` of the repo's HEAD. The repo is never moved any other way.
 */
export function landScript(folder: string): string {
  return `${HEAD}${GIT}
LANE = ${lane(folder)}
BRANCH = "refs/heads/sylo/" + LANE
BUNDLE = ".git/sylo-in.bundle"


def tidy():
    try:
        os.unlink(BUNDLE)
    except OSError:
        pass


status = git("status", "--porcelain", "--untracked-files=no")
if status.returncode != 0:
    tidy()
    say("error")
if status.stdout.strip():
    tidy()
    say("repo_dirty")
# The repo's own settings name where its hooks are; none of them runs here, only the bundle's objects come in and the branch moves.
NOHOOKS = ("-c", "core.hooksPath=/dev/null")
got = git(*NOHOOKS, "-c", "transfer.fsckObjects=true", "fetch", "-q", BUNDLE, "+HEAD:" + BRANCH)
tidy()
if got.returncode != 0:
    say("error")
merged = git(*NOHOOKS, "merge", "--ff-only", "-q", BRANCH)
if merged.returncode == 0:
    say("landed", sha=git("rev-parse", "HEAD").stdout.strip())
if git("merge-base", "--is-ancestor", "HEAD", BRANCH).returncode != 1:
    say("error")
if git("bundle", "create", ".git/sylo-base.bundle", "HEAD").returncode != 0:
    say("error")
say("behind")
`;
}

/**
 * FOLDER, offline in the lane: takes the repo's latest in as branch `sylo/base` from `.git/sylo-base.bundle` (every object checked), so the task
 * merges or rebases onto it there. Says `fetched`.
 */
export function baseScript(): string {
  return `${HEAD}${GIT}
BUNDLE = ".git/sylo-base.bundle"
got = git("-c", "transfer.fsckObjects=true", "fetch", "-q", "--update-head-ok", BUNDLE, "+HEAD:refs/heads/sylo/base")
try:
    os.unlink(BUNDLE)
except OSError:
    pass
if got.returncode != 0:
    say("error")
say("fetched")
`;
}

/** The lane's bundle and the repo's, by name: the files a land moves between `.git` folders. */
export const BUNDLES = Object.freeze({ out: "sylo-out.bundle", in: "sylo-in.bundle", base: "sylo-base.bundle" });
