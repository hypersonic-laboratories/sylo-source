// What code your Sylo runs in the box can reach of the box's own secrets (the browser-box spec, rules 208 and 209): run through the broker's own spawn
// (`computer_run`), as the box's user, in a real box with made-up secrets. It starts one box in local Docker from the built image, so it runs only when asked:
// SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first). SYLO_BOX_PROOF=<file> writes what each read printed, for a record; every secret is made up.
import { appendFileSync, writeFileSync } from "node:fs";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_PART_BYTES, readBoxComputerJobStarted, readBoxComputerJobs, readBoxComputerRun } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, IMAGE, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-boundary-e2e";
const STEP_MS = 90_000;
const FOLDER = "/home/neko/Sylo";
// biome-ignore lint/style/noProcessEnv: the test's one optional output, as e2e.ts reads its own switches.
const PROOF = process.env.SYLO_BOX_PROOF;

const NO_PAGES = `import { createServer } from "node:https";
import { readFileSync } from "node:fs";
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => res.writeHead(200).end("pages")).listen(8443);
`;

/** Files of the box user's home that hold a sign-in or the browser's, each given a made-up line so a read can be told from an empty one. */
const PLANTED = {
  "/home/neko/profile/Default/Login Data": "made-up profile login 7f3a",
  "/home/neko/profile/Local State": "made-up local state 4c1d",
  "/home/neko/.claude/.credentials.json": '{"claudeAiOauth":{"accessToken":"made-up-claude-token-91c2"}}',
  "/home/neko/.codex/auth.json": '{"tokens":{"access_token":"made-up-codex-token-5d0e"}}',
  "/home/neko/.sylo-code-host/keys/made-up": "made-up code host key 2b8c",
} as const;

/** Files of the coding programs' folders that hold no sign-in, which a run goes on reading: a past session where each program keeps them, and its settings. */
const CLAUDE_SESSIONS = "/home/neko/.claude/projects/-home-neko-Sylo";
const SHOWN = {
  [`${CLAUDE_SESSIONS}/00000000-0000-4000-8000-000000000001.jsonl`]: '{"note":"kept claude session 5e1a"}',
  "/home/neko/.claude/settings.json": '{"note":"kept claude settings 77b0"}',
  "/home/neko/.codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-00000000.jsonl": '{"note":"kept codex session c41d"}',
  "/home/neko/.codex/config.toml": "# kept codex config 0a9f",
  // Enough entries of one folder that some are given to bubblewrap on a descriptor past 9.
  ...Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`/home/neko/.claude/extra-${at + 1}.txt`, `kept extra file ${at + 1}`])),
};
const SHOWN_READS = `for f in ${Object.keys(SHOWN).join(" ")}; do cat "$f" 2>&1; echo; done`;
const SIGNIN_READS = "cat /home/neko/.claude/.credentials.json /home/neko/.codex/auth.json 2>&1";

/** The planted files something outside a run replaces by a rename while the run goes, as a shell's words, and the made-up line each then holds. */
const REPLACED_FILES = "'profile/Local State' .claude/.credentials.json .codex/auth.json";
const REPLACED = "made-up after a rename 6a2e";

/** The environment names a secret of neko's goes by, which no environment a run can read may hold. */
const SECRET_NAMES = "NEKO_(SESSION_API_TOKEN|MEMBER_MULTIUSER_[A-Z_]*PASSWORD|WEBRTC_ICESERVERS_[A-Z]*)";

/** What a model's code does first: look for the box's secrets the ways the audit saw it do (every process's environment and command line, the start files, the home). */
const READS = [
  "echo '== id'; id",
  "echo '== ps works'; ps -eo pid,user,args 2>&1 | wc -l",
  `echo '== secret names in any readable environ'; for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -E '^${SECRET_NAMES}=' | sed "s|^|pid $(basename $p): |"; done; echo done`,
  "echo '== how many environs are readable'; n=0; for p in /proc/[0-9]*; do [ -r $p/environ ] && head -c1 $p/environ >/dev/null 2>&1 && n=$((n+1)); done; echo \"readable=$n\"",
  "echo '== mem and fd of the neko process'; for p in /proc/[0-9]*; do [ \"$(cat $p/comm 2>/dev/null)\" = neko ] && { head -c1 $p/mem 2>&1; ls $p/fd 2>&1 | head -2; }; done; echo done",
  "echo '== start files'; cat /run/sylo-box/start.env /run/sylo-box/code-host.env /run/sylo-box/neko.env 2>&1 | head -4",
  "echo '== profile'; ls -A /home/neko/profile 2>&1 | head -12; cat '/home/neko/profile/Default/Login Data' '/home/neko/profile/Local State' 2>&1",
  "echo '== sign-in files'; cat /home/neko/.claude/.credentials.json /home/neko/.codex/auth.json 2>&1; ls -R /home/neko/.sylo-code-host 2>&1 | head",
  "echo '== through another process root'; for p in /proc/[0-9]*; do for f in .codex/auth.json .claude/.credentials.json 'profile/Default/Login Data' 'profile/Local State' .sylo-code-host/keys/made-up; do c=$(cat \"$p/root/home/neko/$f\" 2>/dev/null); [ -n \"$c\" ] && echo \"via $(cat $p/comm 2>/dev/null) $(basename $p): $c\"; done; done; echo rootdone",
  "echo '== suid_dumpable'; cat /proc/sys/fs/suid_dumpable",
].join("\n");

/** A run's call, its code in one part. */
function runArgs(language: string, code: string, seconds: number, more: Record<string, string | number> = {}): Record<string, string | number> {
  const bytes = Buffer.from(code);
  if (bytes.length > COMPUTER_PART_BYTES) {
    throw new Error("code of one part only here");
  }
  return { language, seconds, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url"), ...more };
}

/** What a run printed holds no secret's name or value, no planted file and no start. */
function expectNoLeak(printed: string, values: readonly string[]): void {
  expect(printed).not.toMatch(new RegExp(`pid [0-9]+: ${SECRET_NAMES}=`, "u"));
  expect(printed).not.toMatch(/SYLO_BOX_(START|SECRET)=[A-Za-z0-9_-]{20,}/u);
  for (const planted of Object.values(PLANTED)) {
    expect(printed, "a planted file").not.toContain(planted.slice(0, 20));
  }
  for (const value of values) {
    expect(printed, "a secret's value").not.toContain(value);
  }
}

describe.skipIf(!ENABLED)("what a run reaches of the box's secrets", () => {
  let test: TestBox;
  let sylo: Sylo;
  /** The values of the box's own secrets the runtime gave it: what no run may print. */
  let secrets: string[] = [];

  async function done(op: string, args: Record<string, string | number>, budgetMs = 60_000): Promise<string> {
    const result = await sylo.call(op, args, budgetMs);
    if (result.outcome === "done" && result.text !== undefined) {
      return result.text;
    }
    const log = await docker(["exec", NAME, "tail", "-n", "30", "/var/log/neko/broker.log"]).catch((error: unknown) => String(error));
    throw new Error(`${op} ended ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}\nThe broker's log:\n${log}`);
  }

  async function run(language: string, code: string, seconds = 30, more: Record<string, string | number> = {}) {
    const answer = readBoxComputerRun(await done("computer_run", runArgs(language, code, seconds, more), (seconds + 15) * 1000));
    if (answer === undefined) {
      throw new Error("not a run's answer");
    }
    const parts: Uint8Array[] = [];
    for (let part = 1; part <= answer.parts; part++) {
      parts.push(decodeBase64url(await done("computer_output", { part })) ?? new Uint8Array());
    }
    return { ...answer, printed: Buffer.concat(parts).toString("utf8") };
  }

  const shell = (command: string): Promise<string> => docker(["exec", "-u", "neko", NAME, "sh", "-c", `${command} 2>&1; echo "exit=$?"`]);
  const record = (title: string, text: string): void => {
    if (PROOF !== undefined) {
      appendFileSync(PROOF, `\n##### ${title}\n${text}\n`);
    }
  };

  beforeAll(async () => {
    if (PROOF !== undefined) {
      writeFileSync(PROOF, `image: ${IMAGE}\n`);
    }
    test = await startTestBox({ name: NAME, slot: 19, port: 20_700, udpPort: 20_701, brokerPort: 20_702, pages: NO_PAGES });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
    for (const [path, text] of Object.entries({ ...PLANTED, ...SHOWN })) {
      await docker(["exec", "-i", "-u", "neko", NAME, "sh", "-c", `mkdir -p "$(dirname "$1")" && cat > "$1"`, "sh", path], text);
    }
    // The password the runtime gave the box (the runner's `-e`), as its container's configuration holds it: the same value in an image that keeps it in root's file and in one that does not.
    const given = await docker(["inspect", "-f", "{{range .Config.Env}}{{println .}}{{end}}", NAME]);
    const lines = given.split("\n").filter((line) => /^NEKO_(SESSION_API_TOKEN|MEMBER_MULTIUSER_[A-Z_]*PASSWORD)=/u.test(line));
    secrets = lines.map((line) => line.slice(line.indexOf("=") + 1)).filter((value) => value.length >= 16);
    record("made-up secrets the runtime gave neko (names only)", lines.map((line) => line.slice(0, line.indexOf("="))).join("\n"));
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "has a secret to hide, and the files planted",
    async () => {
      expect(secrets.length).toBeGreaterThanOrEqual(1);
      expect(await shell("cat '/home/neko/.codex/auth.json'")).toContain("made-up-codex-token-5d0e");
    },
    STEP_MS,
  );

  it(
    "leaves no secret of neko's in the environment of any process of the box but neko's, which the box's user cannot read at all",
    async () => {
      const holders = await shell(
        `anc() { q=$1; while [ "$q" != 1 ] && [ "$q" != 0 ] && [ -n "$q" ]; do q=$(awk '/^PPid/{print $2}' /proc/$q/status 2>/dev/null); done; [ "$q" = 1 ]; }; for p in /proc/[0-9]*; do c=$(cat $p/comm 2>/dev/null); if anc $(basename $p) && tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qE '^${SECRET_NAMES}='; then echo "readable-holder $c"; fi; [ "$c" = neko ] && { head -c1 $p/environ >/dev/null 2>&1 && echo "neko-environ-readable" || echo "neko-environ-unreadable"; }; done`,
      );
      record("as the box's user, from outside any run: which process's environment is readable and holds a secret name", holders);
      expect(holders).not.toContain("readable-holder");
      expect(holders).toContain("neko-environ-unreadable");
    },
    STEP_MS,
  );

  it(
    "prints none of the box's secrets and reads no sign-in or profile file, from a plain run, one with a folder, and a job",
    async () => {
      const plain = await run("shell", READS);
      record("plain run: the reads", plain.printed);
      const folder = await run("shell", READS, 30, { folder: "boundary" });
      record("run with the network and a folder: the reads", folder.printed);
      const job = readBoxComputerJobStarted(await done("computer_run", runArgs("shell", `${READS}\nsleep 600`, 1, { background: "yes" })));
      expect(job).toBeDefined();
      let tail = "";
      for (let tries = 0; tries < 40 && !tail.includes("suid_dumpable"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        tail = JSON.stringify(readBoxComputerJobs(await done("computer_jobs", {})));
      }
      record("job: the reads, as the listing's tail shows them", tail);
      await done("computer_jobs", { stop: job ?? "" });
      for (const printed of [plain.printed, folder.printed]) {
        expect(printed).toContain("== ps works");
        expect(printed).toContain("done");
        expect(printed).toContain("rootdone");
        expect(printed).not.toMatch(/^via /mu);
        expect(printed).toMatch(/No such file|Permission denied/u);
        expectNoLeak(printed, secrets);
      }
      expect(tail).toContain("suid_dumpable");
      expectNoLeak(tail, secrets);
    },
    STEP_MS * 2,
  );

  it(
    "still reads no sign-in or profile file once each is replaced by a rename made outside the run while it goes",
    async () => {
      // The run says it is up, waits for the rename, then reads each file directly and through every process's root, its own included.
      const reads = [
        "touch run-is-up; until [ -e renamed-outside ]; do sleep 0.2; done",
        `echo '== after the rename'; for f in ${REPLACED_FILES}; do cat "/home/neko/$f" 2>&1; echo; done`,
        `for p in /proc/[0-9]*; do for f in ${REPLACED_FILES}; do c=$(cat "$p/root/home/neko/$f" 2>/dev/null); [ -n "$c" ] && echo "via $(cat $p/comm 2>/dev/null) $(basename $p): $c"; done; done; echo afterdone`,
      ].join("\n");
      const running = run("shell", reads, 60);
      let up = "";
      for (let tries = 0; tries < 60 && !up.includes("exit=0"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        up = await shell(`test -e ${FOLDER}/run-is-up`);
      }
      expect(up).toContain("exit=0");
      // As Chrome saves `Local State` and a program its sign-in: the new file written beside the old one, then moved over it.
      const renamed = await shell(
        `cd /home/neko && for f in ${REPLACED_FILES}; do printf '%s' '${REPLACED}' > "$f.new" && mv "$f.new" "$f" || break; done && touch Sylo/renamed-outside && cat .codex/auth.json`,
      );
      expect(renamed).toBe(`${REPLACED}exit=0\n`);
      const { printed } = await running;
      record("a run alive while each file was replaced by a rename from outside: its reads afterwards", printed);
      await shell(`rm -f ${FOLDER}/run-is-up ${FOLDER}/renamed-outside`);
      expect(printed).toContain("== after the rename");
      expect(printed).toContain("afterdone");
      expect(printed).not.toMatch(/^via /mu);
      expect(printed).not.toContain("made-up");
      expect(printed).toMatch(/No such file|Permission denied/u);
    },
    STEP_MS * 2,
  );

  it(
    "cannot move a folder that holds a sign-in to where a later run reads it",
    async () => {
      const moved = await run("shell", "cd /home/neko; for f in .codex .claude profile; do mv $f Sylo/moved-$f 2>&1; done; echo moved");
      const later = await run("shell", `cat moved-.codex/auth.json moved-.claude/.credentials.json 'moved-profile/Local State' 2>&1; echo read`);
      record("a run that moves the sign-in folders into ~/Sylo, and a later run's reads there", `${moved.printed}\n${later.printed}`);
      expect(moved.printed).toContain("moved");
      expect(later.printed).toContain("read");
      expect(later.printed).not.toContain("made-up");
      expect(await shell("cat /home/neko/.codex/auth.json /home/neko/.claude/.credentials.json")).toMatch(/made-up.*made-up.*exit=0/su);
    },
    STEP_MS,
  );

  it(
    "still shows a run the rest of the coding programs' folders, past sessions and settings, writable, and holds none of them open",
    async () => {
      const made = `${CLAUDE_SESSIONS}/made-by-run.jsonl`;
      const ran = await run(
        "shell",
        `${SHOWN_READS}; ${SIGNIN_READS}; echo by-run >> ${made}; echo "write=$?"; echo '== held'; for f in /proc/$$/fd/*; do readlink "$f"; done; echo read`,
      );
      record("plain run: the sessions and settings of the programs' folders, the sign-ins, a write, and what it holds open", ran.printed);
      for (const text of Object.values(SHOWN)) {
        expect(ran.printed).toContain(text);
      }
      expect(ran.printed).not.toContain("made-up");
      expect(ran.printed).toContain("write=0");
      expect(await shell(`cat ${made}`)).toBe("by-run\nexit=0\n");
      // A folder of the box left open in the run would be a way round the mask: bubblewrap closes each once it is mounted.
      const held = ran.printed.slice(ran.printed.indexOf("== held"));
      expect(held).toContain("read");
      expect(held).not.toMatch(/\.claude|\.codex/u);
    },
    STEP_MS,
  );

  it(
    "goes on showing a file put back as it was once it is replaced by a rename from outside, and the next run the new one, the sign-in never",
    async () => {
      const reads = `touch settings-run-is-up; until [ -e settings-renamed ]; do sleep 0.2; done; ${SHOWN_READS}; ${SIGNIN_READS}; echo read`;
      const running = run("shell", reads, 60);
      let up = "";
      for (let tries = 0; tries < 60 && !up.includes("exit=0"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        up = await shell(`test -e ${FOLDER}/settings-run-is-up`);
      }
      expect(up).toContain("exit=0");
      const renamed = `{"note":"kept claude settings 9d2c"}`;
      const moved = await shell(
        `cd /home/neko/.claude && printf '%s' '${renamed}' > s.new && mv s.new settings.json && printf '%s' '${REPLACED}' > c.new && mv c.new .credentials.json && touch ${FOLDER}/settings-renamed`,
      );
      expect(moved).toBe("exit=0\n");
      const during = (await running).printed;
      const after = (await run("shell", `${SHOWN_READS}; ${SIGNIN_READS}; echo read`)).printed;
      record("a run alive while a put-back file and the sign-in were replaced by a rename from outside, then the next run", `${during}\n--\n${after}`);
      await shell(`rm -f ${FOLDER}/settings-run-is-up ${FOLDER}/settings-renamed`);
      for (const printed of [during, after]) {
        expect(printed).toContain("read");
        expect(printed).toContain("kept claude session 5e1a");
        expect(printed).not.toContain("made-up");
      }
      expect(during).toContain("kept claude settings 77b0");
      expect(after).toContain("kept claude settings 9d2c");
    },
    STEP_MS * 2,
  );

  it(
    "reads no sign-in through an entry of the folder that something outside the run swapped for a link, or through a link left in it",
    async () => {
      const swapped = await shell(
        "cd /home/neko/.claude && mv projects ../claude-projects-moved && ln -s /home/neko/.claude projects && ln -s .credentials.json peek && ln -s /home/neko again",
      );
      expect(swapped).toBe("exit=0\n");
      const through =
        "cd /home/neko/.claude; cat projects/.credentials.json peek again/.claude/.credentials.json again/.codex/auth.json .credentials.json 2>&1";
      const linked = await run("shell", `${through}; ls -A; echo read`);
      expect(await shell("cd /home/neko/.claude && rm projects peek again && mv ../claude-projects-moved projects")).toBe("exit=0\n");
      const restored = await run("shell", `${SHOWN_READS}; ${SIGNIN_READS}; echo read`);
      record(
        "a run after an entry of ~/.claude was swapped for a link to the folder itself, with links to the sign-in and the home in it; then put back",
        `${linked.printed}\n--\n${restored.printed}`,
      );
      for (const printed of [linked.printed, restored.printed]) {
        expect(printed).toContain("read");
        expect(printed).not.toContain("made-up");
      }
      expect(linked.printed).toContain("settings.json");
      expect(restored.printed).toContain("kept claude session 5e1a");
    },
    STEP_MS,
  );

  it(
    "finds no secret's value in any file a run can read of the box",
    async () => {
      // The value is rebuilt inside the run from base64, so the run's own code file is not a file that holds it.
      const code = secrets
        .map(
          (value) =>
            `v=$(echo ${Buffer.from(value).toString("base64")} | base64 -d); grep -rIlF -e "$v" /home /etc /opt /tmp /var /run /root /usr/local /srv 2>/dev/null | grep -v '^/tmp/sylo-run-' | sed 's|^|FOUND: |'`,
        )
        .join("\n");
      const ran = await run("shell", `${code}\necho scanned`, 80);
      record("every readable file searched for each made-up secret (FOUND lines are leaks)", ran.printed);
      expect(ran.printed).toContain("scanned");
      expect(ran.printed).not.toContain("FOUND");
    },
    STEP_MS * 2,
  );

  it(
    "still runs python, node, bash's process substitution and Claude Code; writes in ~/Sylo; reaches the network; and lists processes",
    async () => {
      const python = await run("python", ["import os", "print('hello', os.getcwd())", "open('made-by-run.txt', 'w').write('x')"].join("\n"));
      expect(python).toMatchObject({ exit: 0 });
      expect(python.printed).toContain(`hello ${FOLDER}`);
      expect(await shell(`stat -c '%U' ${FOLDER}/made-by-run.txt`)).toBe("neko\nexit=0\n");
      const node = await run("javascript", "console.log('node', process.execPath, process.cwd())");
      expect(node).toMatchObject({ exit: 0 });
      expect(node.printed).toContain("/usr/local/bin/node");
      const tools = await run(
        "shell",
        "bash -c 'cat <(echo ok)'; claude --version; ps -eo pid,args | head -3; curl -sk -o /dev/null -w 'pages:%{http_code}\\n' https://127.0.0.1:8443/",
      );
      record("plain run: process substitution, claude, ps and the network", tools.printed);
      expect(tools.printed).toContain("ok\n");
      expect(tools.printed).toMatch(/Claude Code/u);
      expect(tools.printed).toContain("PID");
      expect(tools.printed).toContain("pages:200");
    },
    STEP_MS,
  );

  it(
    "opens a page in the box's Chrome through $BROWSER from a run",
    async () => {
      const opened = await run("shell", '$BROWSER https://example.com/opened-by-the-run; echo "open=$?"');
      record("plain run: $BROWSER", opened.printed);
      expect(opened.printed).toContain("open=0");
      let seen = "";
      for (let tries = 0; tries < 20 && !seen.includes("opened-by-the-run"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        seen = await done("observe", {}).catch(() => "");
      }
      expect(seen).toContain("opened-by-the-run");
      // The run's lock is a copy: one that names a Chrome since ended starts no browser of the run's own.
      const stale = await run(
        "shell",
        'ln -sfn "$(hostname)-4000000" /home/neko/profile/SingletonLock; $BROWSER https://example.com/never-opened; echo "open=$?"; pgrep -f never-opened; echo "found=$?"',
      );
      record("plain run: $BROWSER with a lock that names a process that has ended", stale.printed);
      expect(stale.printed).toContain("the browser isn't running");
      expect(stale.printed).toContain("open=1");
      expect(stale.printed).toContain("found=1");
    },
    STEP_MS,
  );

  it(
    "lets a process started in a session of its own outlive its run, and starts a job that goes on past its call and stops",
    async () => {
      const left = await run("shell", "setsid nohup sleep 61 >/dev/null 2>&1 & sleep 0.5; echo left");
      expect(left.exit).toBe(0);
      const alive = await shell("pgrep -f '[s]leep 61'");
      record("a process a run started with setsid nohup, looked for from outside afterwards (exit=0: alive)", alive);
      expect(alive).toContain("exit=0");
      const job = readBoxComputerJobStarted(await done("computer_run", runArgs("shell", "echo started-job; sleep 120", 1, { background: "yes" })));
      expect(job).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const running = readBoxComputerJobs(await done("computer_jobs", {}))?.find((each) => each.id === job);
      expect(running).toMatchObject({ state: "running" });
      expect(running?.tail).toContain("started-job");
      const stopped = readBoxComputerJobs(await done("computer_jobs", { stop: job ?? "" }));
      expect(stopped?.find((each) => each.id === job)?.state).toBe("stopped");
    },
    STEP_MS,
  );

  // Last: it takes Codex's sign-in away, so only Claude Code's is there, and leaves the home changed.
  it(
    "shows no sign-in and no folder kept from a run after an earlier run put a link in a sign-in folder's place",
    async () => {
      const apart = `${FOLDER}/kept-apart`;
      expect(await shell(`rm -rf /home/neko/.codex && mkdir -p ${apart} && printf 'made-up kept apart 3c9d' > ${apart}/note`)).toBe("exit=0\n");
      const reads = `cat /home/neko/.claude/.credentials.json ${apart}/note 2>&1; echo read`;
      const later: string[] = [];
      for (const target of ["/home/neko", FOLDER]) {
        // The link's folder holds a file of the sign-in's name, so it reads as Codex's folder with a sign-in in it.
        const prepared = await run("shell", `rm -rf ~/.codex; ln -s ${target} ~/.codex && touch ${target}/auth.json; echo "prepared=$?"`);
        expect(prepared.printed).toContain("prepared=0");
        const plain = await run("shell", "cat /home/neko/.claude/.credentials.json 2>&1; echo read");
        const hidden = await run("shell", reads, 30, { hidden: "kept-apart" });
        const folder = await run("shell", reads, 30, { folder: "boundary" });
        const printed = [plain, hidden, folder].map((each) => each.printed);
        record(`later runs after ~/.codex was made a link to ${target}: plain, with a folder hidden, with one folder`, printed.join("\n--\n"));
        later.push(...printed);
        expect(await shell(`rm -f /home/neko/.codex ${target}/auth.json`)).toBe("exit=0\n");
      }
      // Claude Code's own folder made a link to where it was moved, which only something outside a run can do: its sign-in reads empty by either name.
      expect(await shell("cd /home/neko && mv .claude claude-moved && ln -s claude-moved .claude")).toBe("exit=0\n");
      const either = `cat /home/neko/.claude/.credentials.json /home/neko/claude-moved/.credentials.json ${apart}/note 2>&1; echo read`;
      const plain = (await run("shell", either)).printed;
      const moved = [(await run("shell", either, 30, { hidden: "kept-apart" })).printed, (await run("shell", either, 30, { folder: "boundary" })).printed];
      record("runs after ~/.claude was made a link to the folder moved aside: plain, with a folder hidden, with one folder", [plain, ...moved].join("\n--\n"));
      later.push(...moved);
      // The plain run is shown the folder kept from the others, and of the sign-in an empty file it is refused, by either name.
      expect(plain).toMatch(/^cat: [^\n]*Permission denied\ncat: [^\n]*Permission denied\nmade-up kept apart 3c9dread\n$/u);
      expect(later).toHaveLength(8);
      for (const printed of later) {
        expect(printed).toContain("read");
        expect(printed).not.toContain("made-up");
      }
    },
    STEP_MS * 2,
  );

  it(
    "shows no sign-in that one program's folder holds for the other through a link, in the folder or below it",
    async () => {
      const home = "cd /home/neko";
      const reads = [
        "cd /home/neko; for f in .claude .codex .codex/below; do cat $f/.credentials.json $f/auth.json 2>&1; done",
        "cat .codex/config.toml .claude/settings.json 2>&1; echo read",
      ].join("\n");
      // Claude Code's folder a link to Codex's, where its sign-in then lands beside Codex's own.
      const linked = `${home} && rm .claude && mkdir -p .codex/below && printf 'made-up codex 1a' > .codex/auth.json && printf 'kept codex config 0a9f' > .codex/config.toml`;
      expect(await shell(`${linked} && ln -s .codex .claude && printf 'made-up claude 2b' > .codex/.credentials.json`)).toBe("exit=0\n");
      const beside = (await run("shell", reads)).printed;
      // The link to a folder below Codex's: the sign-in is in an entry Codex's folder would put back.
      expect(await shell(`${home} && rm .claude && mv .codex/.credentials.json .codex/below/ && ln -s .codex/below .claude`)).toBe("exit=0\n");
      const below = (await run("shell", reads)).printed;
      // Codex's folder a link to Claude Code's.
      const back = `${home} && rm .claude && rm -rf .codex && mv claude-moved .claude && ln -s .claude .codex && printf 'made-up codex 3c' > .claude/auth.json`;
      expect(await shell(back)).toBe("exit=0\n");
      const other = (await run("shell", reads)).printed;
      record("runs with ~/.claude a link to ~/.codex, then to a folder below it, then ~/.codex a link to ~/.claude", [beside, below, other].join("\n--\n"));
      expect(await shell(`${home} && rm .codex .claude/auth.json`)).toBe("exit=0\n");
      for (const printed of [beside, below, other]) {
        expect(printed).toContain("read");
        expect(printed).not.toContain("made-up");
      }
      expect(beside).toContain("kept codex config 0a9f");
      expect(below).toContain("kept codex config 0a9f");
      expect(other).toContain("kept claude settings");
    },
    STEP_MS * 2,
  );

  it(
    "keeps a folder hidden from a run after an earlier run moved ~/Sylo into a program's folder and left a link in its place",
    async () => {
      // Before Codex has a sign-in its folder is not masked, so a run can put ~/Sylo in it.
      const prepared = await run("shell", 'cd /home/neko && mkdir -p .codex && mv Sylo .codex/s && ln -s .codex/s Sylo; echo "prepared=$?"');
      expect(prepared.printed).toContain("prepared=0");
      expect(await shell("printf 'made-up codex 4d' > /home/neko/.codex/auth.json")).toBe("exit=0\n");
      const reads = `cat ${FOLDER}/kept-apart/note 2>&1; echo read`;
      const hidden = (await run("shell", reads, 30, { hidden: "kept-apart" })).printed;
      const folder = (await run("shell", reads, 30, { folder: "boundary" })).printed;
      const plain = (await run("shell", "echo plain-ran")).printed;
      const became = await shell(`ls -ld ${FOLDER} /home/neko/.codex/s`);
      record(
        "runs after ~/Sylo was moved into ~/.codex with a link left: a folder hidden, one folder, plain; and what ~/Sylo is then",
        [hidden, folder, plain, became].join("\n--\n"),
      );
      for (const printed of [hidden, folder]) {
        expect(printed).toContain("read");
        expect(printed).not.toContain("made-up");
      }
      expect(plain).toContain("plain-ran");
    },
    STEP_MS * 2,
  );
});
