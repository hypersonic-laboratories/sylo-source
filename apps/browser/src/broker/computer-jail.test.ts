// The computer's jails as the broker builds them (the browser-box spec, rules 161 and 195, from minor 35): the arguments bubblewrap is given, the
// refusal of a run whose jail was not built, and, where a working bubblewrap is, what a jailed program can reach. POSIX alone, as the box is.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPUTER_JAIL_MINOR, COMPUTER_PART_BYTES, readBoxComputerJobStarted, readBoxComputerRun } from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CallEnded, type RunningCall } from "./calls.ts";
import { Computer } from "./computer.ts";
import {
  bwrapArgv,
  CLOSER,
  HANDSHAKE,
  type Jail,
  type JailPaths,
  jailKey,
  jailOf,
  MAX_KEPT,
  type Mask,
  maskHandles,
  openFolders,
  readTools,
  secretMasks,
} from "./computer-jail.ts";

const POSIX = process.platform !== "win32";
// The masks open what they put back through /proc, which the box has.
const LINUX = process.platform === "linux";

const PATHS: JailPaths = {
  sylo: "/home/neko/Sylo",
  home: "/home/neko",
  scratch: "/tmp/sylo-run-abc123",
  proc: "fresh",
  roots: [{ path: "/usr" }, { path: "/etc" }, { path: "/opt" }, { path: "/bin", link: "usr/bin" }, { path: "/lib", link: "usr/lib" }],
  tools: ["/home/neko/.local/bin", "/home/neko/.gitconfig"],
  workspaceFd: true,
};
const offline = (more: Partial<Jail> = {}): Jail => ({ offline: true, hidden: [], ...more });
const full = (more: Partial<Jail> = {}): Jail => ({ offline: false, hidden: [], ...more });

describe("what a run with the network is not shown of the box user's home", () => {
  it("masks a folder with an empty one and puts its entries back from descriptors, in order, after every other mount, and only in a jail with the network", () => {
    const handle = {} as FileHandle;
    const masks: Mask[] = [
      { path: "/home/neko/.claude", kept: [{ name: "projects", handle }], links: [{ name: "skills", to: "/opt/skills" }] },
      { file: "/home/neko/elsewhere/auth.json" },
      {
        path: "/home/neko/.codex",
        kept: [
          { name: "config.toml", handle },
          { name: "sessions", handle },
        ],
        links: [],
      },
      { path: "/home/neko/profile", kept: [], links: [{ name: "SingletonLock", to: "box-52" }] },
    ];
    const argv = bwrapArgv(full({ folder: "tidepool" }), { ...PATHS, masks });
    expect(mounts(argv)).toEqual([
      ["--dev-bind", "/"],
      ["--tmpfs", "/home/neko/Sylo"],
      ["--bind-fd", "/home/neko/Sylo/tidepool"],
      ["--tmpfs", "/home/neko/.claude"],
      ["--bind-fd", "/home/neko/.claude/projects"],
      ["--symlink", "/home/neko/.claude/skills"],
      ["--tmpfs", "/home/neko/.codex"],
      ["--bind-fd", "/home/neko/.codex/config.toml"],
      ["--bind-fd", "/home/neko/.codex/sessions"],
      ["--tmpfs", "/home/neko/profile"],
      ["--symlink", "/home/neko/profile/SingletonLock"],
      // The empty file over a file last, whatever its place among the masks: no folder's mask is mounted over it.
      ["--ro-bind", "/dev/null"],
    ]);
    // Each entry on the descriptor of its place in `maskHandles`, after the workspace's; nothing put back is bound by a name.
    const words = argv.join(" ");
    expect(words).toContain("--bind-fd 5 /home/neko/.claude/projects --symlink /opt/skills /home/neko/.claude/skills");
    expect(words).toContain("--symlink box-52 /home/neko/profile/SingletonLock --ro-bind /dev/null /home/neko/elsewhere/auth.json --chdir");
    expect(words).toContain("--bind-fd 6 /home/neko/.codex/config.toml --bind-fd 7 /home/neko/.codex/sessions");
    expect(words).toContain("--symlink box-52 /home/neko/profile/SingletonLock");
    expect(maskHandles(masks)).toHaveLength(3);
    expect(argv.filter((word) => word === "--bind" || word === "--bind-try" || word === "--ro-bind")).toEqual(["--ro-bind"]);
    expect(mounts(bwrapArgv(full({ hidden: ["budgetkit"] }), { ...PATHS, masks })).slice(0, 3)).toEqual([
      ["--dev-bind", "/"],
      ["--tmpfs", "/home/neko/Sylo/budgetkit"],
      ["--tmpfs", "/home/neko/.claude"],
    ]);
    const none = bwrapArgv(offline(), { ...PATHS, masks }).join(" ");
    for (const never of [".claude", ".codex", "profile", "auth.json"]) {
      expect(none).not.toContain(never);
    }
  });

  /** A mask as its names, and each entry put back as the inode its descriptor holds. */
  async function named(masks: readonly Mask[]): Promise<unknown[]> {
    const all: unknown[] = [];
    for (const mask of masks) {
      if ("file" in mask) {
        all.push(mask);
        continue;
      }
      const kept: [string, number][] = [];
      for (const each of mask.kept) {
        kept.push([each.name, (await each.handle.stat()).ino]);
      }
      all.push({ path: mask.path, kept, links: mask.links });
    }
    return all;
  }

  async function closed(masks: readonly Mask[]): Promise<void> {
    await Promise.all(maskHandles(masks).map((handle) => handle.close()));
  }

  it.skipIf(!LINUX)(
    "puts back every entry of a sign-in folder but the sign-in, each held open as the file or folder it is, and the profile's three links alone",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sylo-masks-"));
      let masks: Mask[] = [];
      try {
        mkdirSync(join(dir, ".codex", "sessions"), { recursive: true });
        writeFileSync(join(dir, ".codex", "auth.json"), "made-up");
        writeFileSync(join(dir, ".codex", "auth.json.sylo-home-put"), "made-up, being written");
        // The sign-in under another name is the sign-in still.
        linkSync(join(dir, ".codex", "auth.json"), join(dir, ".codex", "copy.json"));
        writeFileSync(join(dir, ".codex", "config.toml"), "");
        symlinkSync("auth.json", join(dir, ".codex", "again"));
        symlinkSync(dir, join(dir, ".codex", "home"));
        // Claude Code's folder holds no sign-in yet: it is left as it is.
        mkdirSync(join(dir, ".claude"));
        writeFileSync(join(dir, ".claude", "settings.json"), "{}");
        mkdirSync(join(dir, ".sylo-code-host", "keys"), { recursive: true });
        mkdirSync(join(dir, "profile", "Default"), { recursive: true });
        writeFileSync(join(dir, "profile", "Local State"), "made-up");
        symlinkSync("elsewhere", join(dir, "profile", "SingletonOther"));
        symlinkSync("box-123", join(dir, "profile", "SingletonLock"));
        symlinkSync("456", join(dir, "profile", "SingletonCookie"));
        const sessions = statSync(join(dir, ".codex", "sessions")).ino;
        masks = await secretMasks(dir);
        expect(await named(masks)).toEqual([
          {
            path: join(dir, ".codex"),
            kept: [
              ["config.toml", statSync(join(dir, ".codex", "config.toml")).ino],
              ["sessions", sessions],
            ],
            links: [
              { name: "again", to: "auth.json" },
              { name: "home", to: dir },
            ],
          },
          { path: join(dir, ".sylo-code-host"), kept: [], links: [] },
          {
            path: join(dir, "profile"),
            kept: [],
            links: [
              { name: "SingletonLock", to: "box-123" },
              { name: "SingletonCookie", to: "456" },
            ],
          },
        ]);
        // The entry swapped for a link to the home after the check: the descriptor is the folder that was checked, by whatever name it goes now.
        renameSync(join(dir, ".codex", "sessions"), join(dir, "moved"));
        symlinkSync(dir, join(dir, ".codex", "sessions"));
        const held = maskHandles(masks)[1];
        expect((await held?.stat())?.ino).toBe(sessions);
        expect(readlinkSync(`/proc/self/fd/${held?.fd}`)).toBe(join(dir, "moved"));
        expect(await secretMasks(join(dir, "nowhere"))).toEqual([]);
      } finally {
        await closed(masks);
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  /** A home with both programs' folders, each with a file of its own to put back. */
  function twoFolders(): string {
    const dir = mkdtempSync(join(tmpdir(), "sylo-masks-"));
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), "{}");
    mkdirSync(join(dir, ".codex", "below"), { recursive: true });
    writeFileSync(join(dir, ".codex", "config.toml"), "");
    return dir;
  }

  /** The masks of `dir` as the mounts bubblewrap is told of, each put-back entry by its place. */
  async function masked(dir: string, sylo?: string): Promise<[string, string][]> {
    const masks = await secretMasks(dir, sylo);
    try {
      return mounts(bwrapArgv(full(), { ...PATHS, home: dir, sylo: sylo ?? join(dir, "Sylo"), masks })).slice(1);
    } finally {
      await closed(masks);
    }
  }

  it.skipIf(!LINUX)("puts back no sign-in that one program's folder holds for the other through a link, and mounts the empty file over it last", async () => {
    const dir = twoFolders();
    try {
      const codex = join(dir, ".codex");
      // Claude Code's folder a link to Codex's: its sign-in is an entry of Codex's folder, as is a copy being written beside it.
      rmSync(join(dir, ".claude"), { recursive: true });
      symlinkSync(codex, join(dir, ".claude"));
      writeFileSync(join(codex, "auth.json"), "made-up");
      writeFileSync(join(codex, ".credentials.json"), "made-up");
      writeFileSync(join(codex, ".credentials.json.new"), "made-up");
      expect(await masked(dir)).toEqual([
        ["--tmpfs", codex],
        ["--bind-fd", join(codex, "below")],
        ["--bind-fd", join(codex, "config.toml")],
        ["--ro-bind", "/dev/null"],
      ]);
      // The link to a folder below Codex's: the entry that holds the sign-in is not put back.
      rmSync(join(dir, ".claude"));
      renameSync(join(codex, ".credentials.json"), join(codex, "below", ".credentials.json"));
      symlinkSync(join(codex, "below"), join(dir, ".claude"));
      expect(await masked(dir)).toEqual([
        ["--tmpfs", codex],
        ["--bind-fd", join(codex, "config.toml")],
        ["--ro-bind", "/dev/null"],
      ]);
      // Without a sign-in of Codex's own its folder is left as it is, and the file is covered where it is.
      rmSync(join(codex, "auth.json"));
      expect(await masked(dir)).toEqual([["--ro-bind", "/dev/null"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!LINUX)("puts back no sign-in of Codex's that Claude Code's folder holds through a link", async () => {
    const dir = twoFolders();
    try {
      const claude = join(dir, ".claude");
      rmSync(join(dir, ".codex"), { recursive: true });
      symlinkSync(claude, join(dir, ".codex"));
      writeFileSync(join(claude, ".credentials.json"), "made-up");
      writeFileSync(join(claude, "auth.json"), "made-up");
      expect(await masked(dir)).toEqual([
        ["--tmpfs", claude],
        ["--bind-fd", join(claude, "settings.json")],
        ["--ro-bind", "/dev/null"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!LINUX)("puts back no entry that is ~/Sylo or holds it", async () => {
    const dir = twoFolders();
    try {
      const codex = join(dir, ".codex");
      writeFileSync(join(codex, "auth.json"), "made-up");
      mkdirSync(join(codex, "below", "s", "kept-apart"), { recursive: true });
      mkdirSync(join(codex, "s"));
      const rest: [string, string][] = [["--bind-fd", join(codex, "config.toml")]];
      expect(await masked(dir, join(codex, "s"))).toEqual([["--tmpfs", codex], ["--bind-fd", join(codex, "below")], ...rest]);
      expect(await masked(dir, join(codex, "below", "s"))).toEqual([["--tmpfs", codex], ...rest, ["--bind-fd", join(codex, "s")]]);
      // By the folder a link names, too.
      symlinkSync(join(codex, "below", "s"), join(dir, "Sylo"));
      expect(await masked(dir, join(dir, "Sylo"))).toEqual([["--tmpfs", codex], ...rest, ["--bind-fd", join(codex, "s")]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!POSIX)("takes a link at ~/Sylo away and makes the folder, what the link named left where it is", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sylo-masks-"));
    try {
      const sylo = join(dir, "Sylo");
      mkdirSync(join(dir, ".codex", "s", "kept-apart"), { recursive: true });
      symlinkSync(join(dir, ".codex", "s"), sylo);
      expect(await openFolders(full({ hidden: ["kept-apart"] }), sylo)).toEqual({});
      expect(lstatSync(sylo).isDirectory()).toBe(true);
      expect(readdirSync(sylo)).toEqual(["kept-apart"]);
      expect(readdirSync(join(dir, ".codex", "s"))).toEqual(["kept-apart"]);
      expect(lstatSync(join(sylo, "kept-apart")).ino).not.toBe(lstatSync(join(dir, ".codex", "s", "kept-apart")).ino);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!POSIX).each(["there already", "missing"])(
    "opens the run's folder in the ~/Sylo it holds, when a program puts a link in ~/Sylo's place meanwhile (the folder %s)",
    async (was) => {
      const dir = mkdtempSync(join(tmpdir(), "sylo-jail-"));
      let workspace: FileHandle | undefined;
      try {
        const sylo = join(dir, "Sylo");
        const [moved, other] = [join(dir, "moved"), join(dir, "other")];
        mkdirSync(was === "missing" ? sylo : join(sylo, "tidepool"), { recursive: true });
        mkdirSync(join(other, "tidepool"), { recursive: true });
        const swap = async (path: string): Promise<void> => {
          if (path === "") {
            renameSync(sylo, moved);
            symlinkSync(other, sylo);
          }
        };
        ({ workspace } = (await openFolders(full({ folder: "tidepool", hidden: ["kept-apart"] }), sylo, swap)) ?? {});
        expect((await workspace?.stat())?.ino).toBe(statSync(join(moved, "tidepool")).ino);
        expect(readdirSync(moved).sort()).toEqual(["kept-apart", "tidepool"]);
        expect(readdirSync(other)).toEqual(["tidepool"]);
      } finally {
        await workspace?.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!POSIX)("refuses a run whose folder is a link or a file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sylo-jail-"));
    try {
      mkdirSync(join(dir, "other"));
      symlinkSync(join(dir, "other"), join(dir, "linked"));
      writeFileSync(join(dir, "file"), "");
      for (const folder of ["linked", "file"]) {
        expect(await openFolders(full({ folder }), dir)).toBeNull();
        expect(await openFolders(full({ hidden: [folder] }), dir)).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!LINUX)("puts back at most so many entries of one folder, the first by name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sylo-masks-"));
    let masks: Mask[] = [];
    try {
      mkdirSync(join(dir, ".codex"));
      writeFileSync(join(dir, ".codex", "auth.json"), "made-up");
      for (let at = 0; at < MAX_KEPT + 5; at++) {
        writeFileSync(join(dir, ".codex", `n${String(at).padStart(4, "0")}`), "");
      }
      masks = await secretMasks(dir);
      const [mask] = masks;
      expect(mask !== undefined && "kept" in mask ? mask.kept.map((each) => each.name) : []).toEqual(
        Array.from({ length: MAX_KEPT }, (_, at) => `n${String(at).padStart(4, "0")}`),
      );
    } finally {
      await closed(masks);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Codex's folder as a link to the home, to ~/Sylo and to Claude Code's folder, each holding a file of the sign-in's name; the profile and the code host's the same.
  it.skipIf(!LINUX).each([".", "Sylo", ".claude"])(
    "follows no link to %s in a folder's place to mask a folder: the sign-in file through it is an empty file, and the home and ~/Sylo stay as the jail made them",
    async (to) => {
      const dir = mkdtempSync(join(tmpdir(), "sylo-masks-"));
      let masks: Mask[] = [];
      try {
        mkdirSync(join(dir, "Sylo", "kept-apart"), { recursive: true });
        mkdirSync(join(dir, ".claude"));
        writeFileSync(join(dir, ".claude", ".credentials.json"), "made-up");
        writeFileSync(join(dir, ".claude", "settings.json"), "{}");
        const target = join(dir, to);
        writeFileSync(join(target, "auth.json"), "");
        for (const name of [".codex", ".sylo-code-host", "profile"]) {
          symlinkSync(target, join(dir, name));
        }
        masks = await secretMasks(dir);
        expect(masks.map((mask) => ("file" in mask ? mask.file : mask.path))).toEqual([join(dir, ".claude"), join(target, "auth.json")]);
        const all = mounts(bwrapArgv(full({ hidden: ["kept-apart"] }), { ...PATHS, home: dir, sylo: join(dir, "Sylo"), masks }));
        expect(all.filter(([flag]) => flag !== "--bind-fd")).toEqual([
          ["--dev-bind", "/"],
          ["--tmpfs", join(dir, "Sylo", "kept-apart")],
          ["--tmpfs", join(dir, ".claude")],
          ["--ro-bind", "/dev/null"],
        ]);
        // What is put back is of Claude Code's own folder alone, and never the file Codex's sign-in would be through the link.
        const back = all.filter(([flag]) => flag === "--bind-fd").map(([, place]) => place);
        expect(back).toEqual([join(dir, ".claude", "settings.json")]);
      } finally {
        await closed(masks);
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

const MOUNTS = new Set(["--bind", "--dev-bind", "--bind-fd", "--ro-bind", "--ro-bind-try", "--tmpfs", "--dir", "--symlink"]);

/** Every mount of the arguments, as [flag, source or folder]; a link is [flag, where it is made]. */
function mounts(argv: readonly string[]): [string, string][] {
  const found: [string, string][] = [];
  argv.forEach((word, at) => {
    if (MOUNTS.has(word)) {
      const place = word === "--symlink" || word === "--bind-fd" ? argv[at + 2] : argv[at + 1];
      found.push([word, place ?? ""]);
    }
  });
  return found;
}

describe("the arguments of a jail (rule 161)", () => {
  it("builds an offline run of ~/Sylo/<folder>: no network, the system read-only and nothing else of the box, the workspace the one place it writes", () => {
    const argv = bwrapArgv(offline({ folder: "tidepool" }), PATHS);
    for (const flag of ["--die-with-parent", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-pid"]) {
      expect(argv, flag).toContain(flag);
    }
    // The root is bubblewrap's own empty one: /home, /var and the rest of the box are not in it. /tmp and /run are the jail's own.
    expect(argv).not.toContain("--bind");
    expect(mounts(argv)).toEqual([
      ["--ro-bind", "/usr"],
      ["--ro-bind", "/etc"],
      ["--ro-bind", "/opt"],
      ["--symlink", "/bin"],
      ["--symlink", "/lib"],
      ["--tmpfs", "/tmp"],
      ["--tmpfs", "/run"],
      ["--dir", "/home/neko"],
      ["--ro-bind-try", "/home/neko/.local/bin"],
      ["--ro-bind-try", "/home/neko/.gitconfig"],
      ["--ro-bind", "/tmp/sylo-run-abc123"],
      ["--bind-fd", "/home/neko/Sylo/tidepool"],
    ]);
    expect(argv.slice(argv.indexOf("--bind-fd"), argv.indexOf("--bind-fd") + 3)).toEqual(["--bind-fd", "4", "/home/neko/Sylo/tidepool"]);
    expect(argv.slice(argv.indexOf("--symlink"), argv.indexOf("--symlink") + 3)).toEqual(["--symlink", "usr/bin", "/bin"]);
    expect(argv.slice(argv.indexOf("--proc"), argv.indexOf("--proc") + 2)).toEqual(["--proc", "/proc"]);
    expect(argv.slice(argv.indexOf("--chdir"), argv.indexOf("--chdir") + 2)).toEqual(["--chdir", "/home/neko/Sylo/tidepool"]);
  });

  it("binds nothing writable but the workspace, and shows nothing of /var, /srv, the profile, the downloads, the kept keys, the X sockets or /run", () => {
    for (const jail of [offline({ folder: "tidepool" }), offline(), offline({ hidden: ["budgetkit"] })]) {
      const argv = bwrapArgv(jail, PATHS);
      const writable = mounts(argv)
        .filter(([flag]) => flag === "--bind" || flag === "--bind-fd")
        .map(([, place]) => place);
      expect(writable).toEqual([jail.folder === undefined ? "/home/neko/Sylo" : `/home/neko/Sylo/${jail.folder}`]);
      const all = argv.join("\n");
      for (const never of ["/home/neko/profile", "box-downloads", ".sylo-kept", "/tmp/.X11-unix", "/run/", "/var", "/srv", "/mnt", "/root"]) {
        expect(all, never).not.toContain(never);
      }
      expect(argv).not.toContain("--share-net");
      // Nothing of / is bound whole, and nothing is shown that the box's root holds besides the entries given.
      expect(mounts(argv).filter(([flag, place]) => flag !== "--tmpfs" && place === "/")).toEqual([]);
    }
  });

  it("builds an offline run of all of ~/Sylo when no folder is named, which is not opened by a name", () => {
    const argv = bwrapArgv(offline(), { ...PATHS, workspaceFd: false });
    expect(mounts(argv).at(-1)).toEqual(["--bind", "/home/neko/Sylo"]);
    expect(argv.slice(argv.indexOf("--chdir"), argv.indexOf("--chdir") + 2)).toEqual(["--chdir", "/home/neko/Sylo"]);
  });

  it("binds a named workspace by the folder the broker opened, never by its name", () => {
    for (const jail of [offline({ folder: "tidepool" }), full({ folder: "tidepool" })]) {
      const argv = bwrapArgv(jail, PATHS);
      expect(argv, JSON.stringify(jail)).toContain("--bind-fd");
      expect(mounts(argv).filter(([flag, place]) => flag === "--bind" && place.endsWith("/tidepool"))).toEqual([]);
    }
  });

  it("gives no /proc of the box's own processes to an offline run: a fresh one, or an empty one where the kernel refuses a fresh one", () => {
    expect(bwrapArgv(offline(), { ...PATHS, proc: "fresh" })).toContain("--proc");
    const empty = bwrapArgv(offline(), { ...PATHS, proc: "tmpfs" });
    expect(empty).not.toContain("--proc");
    expect(mounts(empty)).toContainEqual(["--tmpfs", "/proc"]);
  });

  it("builds a run with the network and one folder: the box as it is, ~/Sylo empty but the folder, no process namespace", () => {
    const argv = bwrapArgv(full({ folder: "tidepool" }), PATHS);
    expect(argv.slice(argv.indexOf("--dev-bind"), argv.indexOf("--dev-bind") + 3)).toEqual(["--dev-bind", "/", "/"]);
    expect(mounts(argv)).toEqual([
      ["--dev-bind", "/"],
      ["--tmpfs", "/home/neko/Sylo"],
      ["--bind-fd", "/home/neko/Sylo/tidepool"],
    ]);
    for (const flag of ["--unshare-net", "--unshare-pid", "--unshare-user", "--unshare-all", "--as-pid-1"]) {
      expect(argv, flag).not.toContain(flag);
    }
    expect(argv.slice(argv.indexOf("--chdir"), argv.indexOf("--chdir") + 2)).toEqual(["--chdir", "/home/neko/Sylo/tidepool"]);
  });

  it("builds a run with the network and folders hidden: an empty folder over each, nothing else changed, no process namespace", () => {
    const argv = bwrapArgv(full({ hidden: ["budgetkit", "other"] }), PATHS);
    expect(mounts(argv)).toEqual([
      ["--dev-bind", "/"],
      ["--tmpfs", "/home/neko/Sylo/budgetkit"],
      ["--tmpfs", "/home/neko/Sylo/other"],
    ]);
    expect(argv).not.toContain("--unshare-pid");
    expect(argv.slice(argv.indexOf("--chdir"), argv.indexOf("--chdir") + 2)).toEqual(["--chdir", "/home/neko/Sylo"]);
  });

  it("also hides the folders named from an offline run of all of ~/Sylo", () => {
    expect(mounts(bwrapArgv(offline({ hidden: ["budgetkit"] }), { ...PATHS, workspaceFd: false })).at(-1)).toEqual(["--tmpfs", "/home/neko/Sylo/budgetkit"]);
  });
});

describe("the jail a call asks for", () => {
  it("is none without offline, folder and hidden", () => {
    expect(jailOf({ language: "shell", seconds: 10 })).toBeUndefined();
    expect(jailKey({})).toBe(jailKey({ language: "shell" }));
  });

  it("is read from the members, the names of hidden split on /, and held to the protocol's patterns again", () => {
    expect(jailOf({ offline: "yes", folder: "tidepool" })).toEqual({ offline: true, folder: "tidepool", hidden: [] });
    expect(jailOf({ hidden: "a/b/a" })).toEqual({ offline: false, hidden: ["a", "b"] });
    for (const bad of [
      { folder: ".." },
      { folder: "a/b" },
      { folder: "" },
      { offline: "no" },
      { hidden: "../x" },
      { hidden: "a//b" },
      { hidden: "a", folder: "a" },
      { hidden: Array.from({ length: 33 }, (_, each) => `f${each}`).join("/") },
    ]) {
      expect(jailOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe.skipIf(!POSIX)("the tools an offline run is shown", () => {
  it("are the folders and file of the home that are what they should be, and none that is a link", async () => {
    const root = mkdtempSync(join(tmpdir(), "sylo-tools-test-"));
    try {
      mkdirSync(join(root, ".local", "bin"), { recursive: true });
      writeFileSync(join(root, ".gitconfig"), "");
      mkdirSync(join(root, "elsewhere"));
      symlinkSync(join(root, "elsewhere"), join(root, ".local", "lib"));
      expect((await readTools(root)).sort()).toEqual([join(root, ".gitconfig"), join(root, ".local", "bin")]);
      // The whole home shown through a link at ~/.local, or the git settings through one, is not shown.
      rmSync(join(root, ".local"), { recursive: true });
      symlinkSync(root, join(root, ".local"));
      rmSync(join(root, ".gitconfig"));
      symlinkSync(join(root, "elsewhere"), join(root, ".gitconfig"));
      expect(await readTools(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!POSIX)("a jailed run's start (rules 161 and 195)", () => {
  let root: string;
  let folder: string;
  let home: string;
  let log: string;
  let marker: string;
  let next = 1;
  let computer: Computer | undefined;

  /** A bubblewrap that writes the arguments it was given and starts what follows `--` the way the real one does. */
  function fakeBwrap(body = ""): string {
    const path = join(root, "bwrap");
    writeFileSync(
      path,
      `#!/bin/sh
printf '%s\\n' "$@" >> '${log}'
[ -e /dev/fd/4 ] && printf 'FD4=%s\\n' "$(ls -diL /dev/fd/4 | cut -d' ' -f1)" >> '${log}'
printf '%s\\n' '--END--' >> '${log}'
${body}
while [ "$1" != "--" ]; do shift; done
shift
exec "$@"
`,
      { mode: 0o755 },
    );
    chmodSync(path, 0o755);
    return path;
  }

  /** The blocks the fake wrote, one for each time it was started: its arguments, and the inode of the folder it was given open as the fifth descriptor. */
  function blocks(): { args: string[]; fd4?: string }[] {
    if (!existsSync(log)) {
      return [];
    }
    return readFileSync(log, "utf8")
      .split("--END--\n")
      .filter((each) => each !== "")
      .map((each) => {
        const lines = each.split("\n").filter((line) => line !== "");
        const fd4 = lines.find((line) => line.startsWith("FD4="))?.slice(4);
        return { args: lines.filter((line) => !line.startsWith("FD4=")), ...(fd4 === undefined ? {} : { fd4 }) };
      })
      .filter((block) => block.args.at(-1) !== "true");
  }

  /** The runs the fake saw, each as its arguments, but for the probes of what the box can jail. */
  function seen(): string[][] {
    return blocks().map((block) => block.args);
  }

  function box(bwrap: string | undefined, more: { jailMs?: number; opened?: () => Promise<void> } = {}): Computer {
    computer = new Computer({
      ...more,
      folder,
      home,
      scratch: root,
      interpreters: { shell: "bash" },
      ...(bwrap === undefined ? {} : { bwrap }),
      received: async () => 0,
      orphans: async () => new Set(),
      boot: "a1b2c3",
    });
    return computer;
  }

  function call(args: Record<string, unknown>, code: string, minor = COMPUTER_JAIL_MINOR): RunningCall {
    const bytes = Buffer.from(code);
    return {
      callId: `c${next++}`,
      op: "computer_run",
      args: { language: "shell", seconds: 10, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url"), ...args },
      deadline: Date.now() + 60_000,
      cancelled: new AbortController().signal,
      connection: 1,
      minor,
    };
  }

  async function ended(promise: Promise<unknown>): Promise<CallEnded> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof CallEnded) {
        return error;
      }
      throw error;
    }
    throw new Error("the call answered");
  }

  const Mark = () => `echo ran > '${marker}'`;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sylo-jail-test-"));
    home = join(root, "home");
    folder = join(home, "Sylo");
    log = join(root, "bwrap.log");
    marker = join(root, "ran");
    mkdirSync(folder, { recursive: true });
  });

  afterEach(() => {
    computer?.stop();
    computer = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it("starts an offline run under bubblewrap in ~/Sylo/<folder>, made when missing, without BROWSER", async () => {
    const text = await box(fakeBwrap()).call(call({ offline: "yes", folder: "tidepool" }, Mark()));
    const ran = readBoxComputerRun(text);
    expect(ran?.exit).toBe(0);
    expect(existsSync(join(folder, "tidepool"))).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe("ran\n");
    const [argv] = seen();
    expect(argv).toContain("--unshare-net");
    expect(argv?.slice(argv.indexOf("--bind-fd"), argv.indexOf("--bind-fd") + 3)).toEqual(["--bind-fd", "4", join(folder, "tidepool")]);
    expect(argv).not.toContain("--bind");
    // The folder bubblewrap is given is the folder that was opened, not a name: the same inode as the folder.
    expect(blocks()[0]?.fd4).toBe(String(statSync(join(folder, "tidepool")).ino));
    // The program is started by the jail's first process, which says so on the fourth descriptor first.
    expect(argv?.slice(argv.indexOf("--"), argv.indexOf("--") + 5)).toEqual(["--", "/bin/sh", "-c", HANDSHAKE, "sh"]);
    expect(argv?.at(-2)).toBe("bash");
  });

  it("binds the folder it opened even when a link to the home is put in its place before bubblewrap starts, and a network run of the folder the same", async () => {
    for (const args of [{ offline: "yes", folder: "tidepool" }, { folder: "tidepool" }]) {
      rmSync(log, { force: true });
      rmSync(join(folder, "tidepool"), { recursive: true, force: true });
      mkdirSync(join(folder, "tidepool"));
      const original = statSync(join(folder, "tidepool")).ino;
      const swapped = box(fakeBwrap(), {
        opened: async () => {
          renameSync(join(folder, "tidepool"), join(folder, "tidepool-original"));
          symlinkSync(home, join(folder, "tidepool"));
        },
      });
      expect(readBoxComputerRun(await swapped.call(call(args, Mark())))?.exit).toBe(0);
      expect(blocks()[0]?.fd4, JSON.stringify(args)).toBe(String(original));
      expect(blocks()[0]?.fd4).not.toBe(String(statSync(home).ino));
      rmSync(join(folder, "tidepool"), { force: true });
      renameSync(join(folder, "tidepool-original"), join(folder, "tidepool"));
      swapped.stop();
    }
  });

  it("gives an offline run no BROWSER, which has nowhere to go: PATH, HOME and LANG", async () => {
    const computer1 = box(fakeBwrap());
    const text = await computer1.call(call({ offline: "yes" }, 'echo "$(printenv BROWSER || echo unset)-$HOME-$LANG"'));
    const ran = readBoxComputerRun(text);
    const part = await computer1.call({ ...call({ part: 1 }, ""), op: "computer_output", args: { part: 1 } });
    expect(ran?.exit).toBe(0);
    expect(Buffer.from(part, "base64url").toString()).toBe(`unset-${home}-C.UTF-8\n`);
  });

  it("starts a run with the network and a folder, or folders hidden, under bubblewrap too, and keeps BROWSER", async () => {
    const computer1 = box(fakeBwrap());
    await computer1.call(call({ folder: "tidepool" }, "echo $BROWSER"));
    await computer1.call(call({ hidden: "budgetkit/other" }, "echo $BROWSER"));
    const [first, second] = seen();
    expect(first?.slice(first.indexOf("--dev-bind"), first.indexOf("--dev-bind") + 3)).toEqual(["--dev-bind", "/", "/"]);
    expect(first).toContain("--tmpfs");
    expect(second).toContain(join(folder, "budgetkit"));
    expect(second).toContain(join(folder, "other"));
    expect(second).not.toContain("--unshare-net");
    expect(existsSync(join(folder, "budgetkit"))).toBe(true);
    const part = await computer1.call({ ...call({}, ""), op: "computer_output", args: { part: 1 } });
    expect(Buffer.from(part, "base64url").toString()).toBe("/usr/local/bin/box-open\n");
  });

  it("starts a job under the same jail", async () => {
    const computer1 = box(fakeBwrap());
    const started = readBoxComputerJobStarted(await computer1.call(call({ offline: "yes", folder: "tidepool", background: "yes" }, `${Mark()}; sleep 1`)));
    expect(started).toBeDefined();
    const [argv] = seen();
    expect(argv).toContain("--unshare-net");
    expect(argv).toContain(join(folder, "tidepool"));
    for (let tries = 0; tries < 40 && !existsSync(marker); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(existsSync(marker)).toBe(true);
  });

  it("starts a run that asks for no jail in the secret-masking jail all the same, never bare (the box's own spawn)", async () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", ".credentials.json"), "made-up");
    mkdirSync(join(home, "profile", "Default"), { recursive: true });
    const computer1 = box(fakeBwrap());
    const text = await computer1.call(call({}, `${Mark()}; env | sort | cut -d= -f1`));
    expect(readBoxComputerRun(text)?.exit).toBe(0);
    const [argv] = seen();
    expect(argv?.slice(0, 4)).toEqual(["--die-with-parent", "--dev-bind", "/", "/"]);
    expect(argv).not.toContain("--unshare-net");
    // Each folder is masked whole: no mount names the sign-in file or an entry of the profile.
    const masked = (argv ?? []).filter((_, at) => argv?.[at - 1] === "--tmpfs");
    expect(masked).toEqual([join(home, ".claude"), join(home, "profile")]);
    expect(argv?.join(" ")).not.toContain(".credentials.json");
    expect(argv?.join(" ")).not.toContain("Default");
    expect(existsSync(marker)).toBe(true);
  });

  it.skipIf(!LINUX)(
    "gives bubblewrap each entry a mask puts back on the descriptor its arguments name: the one it checked, even when the name is a link by then",
    async () => {
      mkdirSync(join(home, ".claude", "projects"), { recursive: true });
      writeFileSync(join(home, ".claude", ".credentials.json"), "made-up");
      writeFileSync(join(home, ".claude", "settings.json"), "{}");
      const checked = [statSync(join(home, ".claude", "projects")).ino, statSync(join(home, ".claude", "settings.json")).ino];
      const held = join(root, "held");
      // The fake swaps the folder for a link to the home, as a process could between the box's check and the mount, then says what each descriptor holds.
      // Only as the run starts: the box tries bubblewrap once before, to learn whether it builds jails.
      const swap = `case " $* " in *" --bind-fd "*) mv '${home}/.claude/projects' '${root}/moved' && ln -s '${home}' '${home}/.claude/projects' ;; esac`;
      const said = `for n in 5 6 7; do [ -e /dev/fd/$n ] && printf '%s=%s\\n' $n "$(ls -diL /dev/fd/$n | cut -d' ' -f1)" >> '${held}'; done`;
      const open = join(root, "open");
      const text = await box(fakeBwrap(`${swap}\n${said}`)).call(call({}, `${Mark()}; ls /proc/$$/fd > '${open}'`));
      expect(readBoxComputerRun(text)?.exit).toBe(0);
      const argv = seen().find((args) => args.includes("--bind-fd"));
      // The fake closes nothing, as a bubblewrap might not: the program still holds neither descriptor.
      const after = argv?.slice(argv.indexOf("--") + 1) ?? [];
      expect(after.slice(0, 10)).toEqual(["/bin/sh", "-c", HANDSHAKE, "sh", "/bin/bash", "-c", CLOSER, "bash", "5", "6"]);
      const numbers = readFileSync(open, "utf8").split("\n");
      expect(numbers).toContain("1");
      expect(numbers).not.toContain("5");
      expect(numbers).not.toContain("6");
      const claude = join(home, ".claude");
      expect(argv?.join(" ")).toContain(`--tmpfs ${claude} --bind-fd 5 ${claude}/projects --bind-fd 6 ${claude}/settings.json`);
      expect(readFileSync(held, "utf8")).toBe(`5=${checked[0]}\n6=${checked[1]}\n`);
    },
  );

  it("starts a plain job in the masking jail too", async () => {
    const computer1 = box(fakeBwrap());
    await computer1.call(call({ background: "yes" }, `${Mark()}`));
    expect(seen()[0]?.slice(0, 4)).toEqual(["--die-with-parent", "--dev-bind", "/", "/"]);
  });

  it("refuses a run when there is no bubblewrap, whichever jail it asked for, and never starts the program", async () => {
    const computer1 = box(join(root, "no-such-bwrap"));
    for (const args of [{ offline: "yes" }, { offline: "yes", folder: "tidepool" }, { folder: "tidepool" }, { hidden: "budgetkit" }]) {
      const refusal = await ended(computer1.call(call(args, Mark())));
      expect([refusal.outcome, refusal.code, refusal.detail], JSON.stringify(args)).toEqual(["refused", "unsupported", "no_jail"]);
      expect(existsSync(marker), JSON.stringify(args)).toBe(false);
    }
    const job = await ended(computer1.call(call({ offline: "yes", background: "yes" }, Mark())));
    expect([job.outcome, job.code, job.detail]).toEqual(["refused", "unsupported", "no_jail"]);
    expect(existsSync(marker)).toBe(false);
    // A run that asks for no jail is refused too: it is never started bare.
    for (const args of [{}, { background: "yes" }]) {
      const refusal = await ended(computer1.call(call(args, Mark())));
      expect([refusal.outcome, refusal.code, refusal.detail], JSON.stringify(args)).toEqual(["refused", "unsupported", "no_jail"]);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a run whose jail bubblewrap could not build, however the program would have ended, and starts no program", async () => {
    const failing = fakeBwrap(`case "$*" in *" sh true") ;; *) echo "bwrap: setting up uid map: Permission denied"; exit 1 ;; esac`);
    const computer1 = box(failing);
    for (const args of [{ offline: "yes", folder: "tidepool" }, { folder: "tidepool" }, { hidden: "budgetkit" }]) {
      const refusal = await ended(computer1.call(call(args, `${Mark()}; exit 0`)));
      expect([refusal.outcome, refusal.code], JSON.stringify(args)).toEqual(["failed", "failed"]);
      expect(existsSync(marker), JSON.stringify(args)).toBe(false);
    }
    const job = await ended(computer1.call(call({ offline: "yes", background: "yes" }, Mark())));
    expect([job.outcome, job.code]).toEqual(["failed", "failed"]);
    expect(existsSync(marker)).toBe(false);
    // Nothing of that run is left to be asked for.
    expect((await ended(computer1.call({ ...call({}, ""), op: "computer_output", args: { part: 1 } }))).code).toBe("not_found");
  });

  it("refuses every call that asks for a jail, unsupported, when one kind of jail cannot start here, however the run asks", async () => {
    // Neither /proc can be built for an offline jail.
    const noProc = box(fakeBwrap(`for word in "$@"; do [ "$word" = "/proc" ] && exit 1; done`));
    // The network kind cannot start: there is no --unshare-net in its arguments.
    const noNetwork = fakeBwrap(`ok=; for word in "$@"; do [ "$word" = "--unshare-net" ] && ok=1; done; [ -z "$ok" ] && exit 1`);
    for (const [name, jailed] of [
      ["no /proc", noProc],
      ["no network jail", box(noNetwork)],
    ] as const) {
      for (const args of [{ offline: "yes" }, { folder: "tidepool" }, { hidden: "budgetkit" }]) {
        const refusal = await ended(jailed.call(call(args, Mark())));
        expect([refusal.outcome, refusal.code, refusal.detail], `${name} ${JSON.stringify(args)}`).toEqual(["refused", "unsupported", "no_jail"]);
      }
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("does not take a probe that could not tell for an answer: that call fails, the next asks again and runs", async () => {
    const slowOnce = fakeBwrap(`[ -e '${join(root, "probed")}' ] || { : > '${join(root, "probed")}'; sleep 3; }`);
    const computer1 = box(slowOnce, { jailMs: 400 });
    const first = await ended(computer1.call(call({ offline: "yes" }, Mark())));
    expect([first.outcome, first.code, first.detail]).toEqual(["failed", "failed", undefined]);
    expect(existsSync(marker)).toBe(false);
    expect(readBoxComputerRun(await computer1.call(call({ offline: "yes" }, Mark())))?.exit).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("does not take a job whose jail is not built in time for started: its call fails and the process is gone", async () => {
    const hangs = fakeBwrap(`case "$*" in *" sh true") ;; *) sleep 30 ;; esac`);
    const computer1 = box(hangs, { jailMs: 400 });
    const refusal = await ended(computer1.call(call({ offline: "yes", background: "yes" }, Mark())));
    expect([refusal.outcome, refusal.code]).toEqual(["failed", "failed"]);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a folder that is a link, or no folder, and a hidden one that is, and starts nothing", async () => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(folder, "linked"));
    writeFileSync(join(folder, "afile"), "x");
    const computer1 = box(fakeBwrap());
    for (const args of [
      { offline: "yes", folder: "linked" },
      { folder: "linked" },
      { offline: "yes", folder: "afile" },
      { hidden: "linked" },
      { hidden: "budgetkit/afile" },
    ]) {
      const refusal = await ended(computer1.call(call(args, Mark())));
      expect([refusal.outcome, refusal.code], JSON.stringify(args)).toEqual(["failed", "failed"]);
    }
    expect(existsSync(marker)).toBe(false);
    expect(seen()).toEqual([]);
  });

  it("refuses a name that fails the pattern even where the protocol's check was not made", async () => {
    const computer1 = box(fakeBwrap());
    for (const args of [{ folder: ".." }, { folder: "a/b" }, { offline: "no" }, { hidden: "../etc" }]) {
      const refusal = await ended(computer1.call(call(args, Mark())));
      expect([refusal.outcome, refusal.code], JSON.stringify(args)).toEqual(["failed", "failed"]);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("takes the parts of one run as one only if every part asks for the same jail", async () => {
    const computer1 = box(fakeBwrap());
    const bytes = Buffer.from(`${Mark()}; echo ${"x".repeat(COMPUTER_PART_BYTES)}`);
    const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
    expect(parts).toBe(2);
    const part = (n: number, args: Record<string, unknown>) => ({
      ...call(args, ""),
      args: {
        language: "shell",
        seconds: 10,
        part: n,
        parts,
        size: bytes.length,
        data: bytes.subarray((n - 1) * COMPUTER_PART_BYTES, n * COMPUTER_PART_BYTES).toString("base64url"),
        ...args,
      },
    });
    await computer1.call(part(1, { offline: "yes" }));
    const refusal = await ended(computer1.call(part(2, {})));
    expect([refusal.outcome, refusal.code]).toEqual(["refused", "out_of_order"]);
    expect(existsSync(marker)).toBe(false);
  });
});

/** A bubblewrap of this machine that builds the offline jail here, found by trying it: where there is none, or none the kernel lets a user use, the tests skip. */
function workingBwrap(): string | undefined {
  if (process.platform !== "linux") {
    return undefined;
  }
  for (const path of ["/usr/local/bin/bwrap", "/usr/bin/bwrap"]) {
    if (existsSync(path)) {
      const tried = spawnSync(path, ["--unshare-net", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--tmpfs", "/tmp", "--", "true"], {
        stdio: "ignore",
      });
      if (tried.status === 0) {
        return path;
      }
    }
  }
  return undefined;
}

const REAL = workingBwrap();

describe.skipIf(REAL === undefined)("a jail by a real bubblewrap (rule 161)", () => {
  let root: string;
  let home: string;
  let folder: string;
  let computer: Computer;
  let server: Server;
  let port: number;
  let next = 1;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "sylo-jail-real-"));
    home = join(root, "home");
    folder = join(home, "Sylo");
    mkdirSync(join(folder, "tidepool"), { recursive: true });
    mkdirSync(join(folder, "budgetkit"), { recursive: true });
    mkdirSync(join(home, "profile"), { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, "profile", "Cookies"), "a-cookie");
    writeFileSync(join(home, "plain.txt"), "a-plain-file");
    writeFileSync(join(folder, "budgetkit", "steered.txt"), "steered");
    writeFileSync(join(folder, "rootfile.txt"), "root");
    writeFileSync(join(home, ".local", "bin", "installed"), "#!/bin/sh\necho installed\n", { mode: 0o755 });
    // The probe closes without reading, so the peer may reset the connection; an unhandled socket error would fail the whole run.
    server = createServer((socket) => {
      socket.on("error", () => {});
      socket.end("hello");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    computer = new Computer({ folder, home, scratch: root, interpreters: { shell: "bash" }, ...(REAL === undefined ? {} : { bwrap: REAL }), boot: "a1b2c3" });
  });

  afterEach(async () => {
    computer.stop();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  async function shell(args: Record<string, unknown>, code: string): Promise<{ exit: number; output: string }> {
    const bytes = Buffer.from(code);
    const text = await computer.call({
      callId: `c${next++}`,
      op: "computer_run",
      args: { language: "shell", seconds: 20, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url"), ...args },
      deadline: Date.now() + 60_000,
      cancelled: new AbortController().signal,
      connection: 1,
      minor: COMPUTER_JAIL_MINOR,
    });
    const ran = readBoxComputerRun(text);
    const output =
      ran === undefined || ran.parts === 0
        ? ""
        : Buffer.from(
            await computer.call({
              callId: `c${next++}`,
              op: "computer_output",
              args: { part: 1 },
              deadline: Date.now() + 60_000,
              cancelled: new AbortController().signal,
              connection: 1,
              minor: 35,
            }),
            "base64url",
          ).toString();
    return { exit: ran?.exit ?? -1, output };
  }

  // stderr is closed, not sent to /dev/null: a run that binds the box's own /dev can be refused that file where /dev is mounted nodev.
  const Connect = () => `(exec 3<>/dev/tcp/127.0.0.1/${port}) 2>&- && echo connected || echo refused`;

  // A run that asks for no jail is still masked over the box user's Chrome profile and sign-in files (rule 161), so the control reads a plain file of the home.
  it("is the control: without a jail the same program reaches the network and the whole home but the masked sign-ins", async () => {
    const out = (await shell({}, `${Connect()}; ls ${home}; cat ${home}/plain.txt; cat ${home}/profile/Cookies 2>&1`)).output;
    expect(out).toContain("connected");
    expect(out).toContain("a-plain-file");
    expect(out).not.toContain("a-cookie");
  });

  it("keeps an offline run from the network, shows it nothing of the home but the bound paths, and no other process", async () => {
    const code = `${Connect()}
echo "home:$(ls -A ${home} | tr '\\n' ' ')"
echo "cookies:$(cat ${home}/profile/Cookies 2>&1 | head -c 20)"
echo "tmp:$(ls -A /tmp | wc -l)"
echo "sees-broker:$([ -e /proc/${process.pid} ] && echo yes || echo no)"
echo "pids:$(ls /proc | grep -c '^[0-9][0-9]*$')"
echo "installed:$(installed 2>&1)"
touch ./made.txt && echo wrote-workspace
echo "sylo:$(ls -A ${folder} 2>&1 | tr '\\n' ' ')"
echo "written-to-usr:$(touch /usr/should-not 2>&1 | head -c 200)"
echo "var:$(ls -d /var /srv /mnt /root 2>&1 | tr '\\n' ' ')"
pwd`;
    const { exit, output } = await shell({ offline: "yes", folder: "tidepool" }, code);
    expect(exit, output).toBe(0);
    expect(output).toContain("refused");
    expect(output).not.toContain("connected");
    expect(output).toContain("home:.local Sylo");
    expect(output).toContain("cookies:cat:");
    expect(output).toContain("sees-broker:no");
    expect(Number(output.split("pids:")[1]?.split("\n")[0])).toBeLessThan(6);
    expect(output).toContain("installed:installed");
    expect(output).toContain("wrote-workspace");
    expect(output).toContain("sylo:tidepool");
    expect(output).not.toContain("budgetkit");
    expect(output).not.toContain("rootfile");
    expect(output).toContain("Read-only file system");
    expect(output).not.toMatch(/var:.*\/var \//);
    expect(output).toContain("No such file");
    expect(output.trim().endsWith(join(folder, "tidepool"))).toBe(true);
    expect(readFileSync(join(folder, "tidepool", "made.txt"), "utf8")).toBe("");
    // What an offline run wrote in its home or /tmp is gone with it.
    expect(existsSync(join(home, "newfile"))).toBe(false);
  });

  it("binds the folder it opened, not the link put in its place before bubblewrap starts: the home stays out of an offline run", async () => {
    writeFileSync(join(folder, "tidepool", "mine.txt"), "mine");
    const swapping = new Computer({
      folder,
      home,
      scratch: root,
      interpreters: { shell: "bash" },
      ...(REAL === undefined ? {} : { bwrap: REAL }),
      boot: "a1b2c3",
      opened: async () => {
        renameSync(join(folder, "tidepool"), join(folder, "tidepool-original"));
        symlinkSync(home, join(folder, "tidepool"));
      },
    });
    try {
      const bytes = Buffer.from("ls -A . | tr '\\n' ' '; echo; cat ../../profile/Cookies 2>/dev/null | head -c 40");
      const text = await swapping.call({
        callId: "c900",
        op: "computer_run",
        args: { language: "shell", seconds: 20, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url"), offline: "yes", folder: "tidepool" },
        deadline: Date.now() + 60_000,
        cancelled: new AbortController().signal,
        connection: 1,
        minor: COMPUTER_JAIL_MINOR,
      });
      const ran = readBoxComputerRun(text);
      const output = Buffer.from(
        await swapping.call({
          callId: "c901",
          op: "computer_output",
          args: { part: 1 },
          deadline: Date.now() + 60_000,
          cancelled: new AbortController().signal,
          connection: 1,
          minor: 35,
        }),
        "base64url",
      ).toString();
      expect(ran?.exit, output).toBe(0);
      expect(output).toContain("mine.txt");
      expect(output).not.toContain("profile");
      expect(output).not.toContain("a-cookie");
    } finally {
      swapping.stop();
    }
  });

  it("keeps an offline run of all of ~/Sylo from the folders hidden from it", async () => {
    const { output } = await shell({ offline: "yes", hidden: "budgetkit" }, `ls -A ${folder} | tr '\\n' ' '; ls -A ${folder}/budgetkit | wc -l`);
    expect(output).toContain("rootfile.txt");
    expect(output).toContain("tidepool");
    expect(output.trim().endsWith("0")).toBe(true);
  });

  it("shows a run with the network and one folder only that folder of ~/Sylo, and the network and home as they are", async () => {
    const { exit, output } = await shell(
      { folder: "tidepool" },
      `${Connect()}; ls -A ${folder} | tr '\\n' ' '; echo; cat ${home}/plain.txt; cat ${home}/profile/Cookies 2>&1; touch ${folder}/stray; pwd`,
    );
    expect(exit, output).toBe(0);
    expect(output).toContain("connected");
    expect(output).toContain("a-plain-file");
    expect(output).not.toContain("a-cookie");
    expect(output).not.toContain("budgetkit");
    expect(output).not.toContain("rootfile");
    expect(output.trim().endsWith(join(folder, "tidepool"))).toBe(true);
    // A file made in the hidden-over ~/Sylo lands in memory, not in the person's files.
    expect(existsSync(join(folder, "stray"))).toBe(false);
  });

  it("shows a run with the network and hidden folders everything of ~/Sylo but them", async () => {
    const { exit, output } = await shell({ hidden: "budgetkit" }, `${Connect()}; ls -A ${folder} | tr '\\n' ' '; ls -A ${folder}/budgetkit | wc -l`);
    expect(exit, output).toBe(0);
    expect(output).toContain("connected");
    expect(output).toContain("rootfile.txt");
    expect(output).toContain("tidepool");
    expect(output).not.toContain("steered.txt");
    expect(output.trim().endsWith("0")).toBe(true);
  });
});

describe("the probe server of the real-jail tests", () => {
  it("survives a client that resets the connection", async () => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.end("hello");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const errors: Error[] = [];
    const onUncaught = (e: Error) => errors.push(e);
    process.on("uncaughtException", onUncaught);
    const client = connect(port, "127.0.0.1");
    client.on("error", () => {});
    await new Promise((resolve) => client.once("connect", resolve));
    client.resetAndDestroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.off("uncaughtException", onUncaught);
    await new Promise((resolve) => server.close(resolve));
    expect(errors).toEqual([]);
  });
});
