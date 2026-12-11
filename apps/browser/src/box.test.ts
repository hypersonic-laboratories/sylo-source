import { readFileSync } from "node:fs";
import * as spec from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import {
  BOX_PATH,
  BOX_PORT,
  BOX_SUBPROTOCOL,
  boxEnv,
  DEFAULT_IMAGE,
  DEFAULT_NAME,
  envFileText,
  findLanAddress,
  forceRemove,
  newPasswords,
  newStart,
  parseChromeVersion,
  parseStatusLine,
  resolveBox,
  runArgs,
  SECCOMP_PROFILE,
  SECRET_ENV,
  START_ENV,
  startOf,
} from "./box.ts";
import { parseBoxArgs, statusText, UsageError } from "./main.ts";

const PASSWORDS = { admin: "admin-password" };
const START = { start: "AAAAAAAAAAAAAAAAAAAAAA", secret: "s".repeat(43) };

describe("the runner's copy of the spec's names", () => {
  it("is the spec's", () => {
    expect([BOX_PORT, BOX_PATH, BOX_SUBPROTOCOL, START_ENV, SECRET_ENV]).toEqual([
      spec.BOX_PORT,
      spec.BOX_PATH,
      spec.BOX_SUBPROTOCOL,
      spec.START_ENV,
      spec.SECRET_ENV,
    ]);
  });
});

describe("a local box's docker run", () => {
  it("runs under the box's own AppArmor profile, never unconfined, only on a host that has AppArmor", () => {
    const box = resolveBox({ timeZone: "UTC" });
    expect(runArgs(box, "box.env", true).join(" ")).toContain("--security-opt apparmor=sylo-box");
    expect(runArgs(box, "box.env", true).join(" ")).not.toContain("unconfined");
    expect(runArgs(box, "box.env").join(" ")).not.toContain("apparmor");
  });

  it("keeps every socket-family deny of Docker's own profile: the jail needs none of them, and AF_ALG and AF_VSOCK stay shut", () => {
    const profile = readFileSync(new URL("../apparmor.profile", import.meta.url), "utf8");
    for (const family of ["ax25", "ipx", "appletalk", "netrom", "rose", "econet", "atmsvc", "irda", "wanpipe", "isdn", "caif", "alg", "vsock"]) {
      expect(profile, family).toMatch(new RegExp(`^\\s*deny network ${family},$`, "m"));
    }
  });

  it("runs under Containers' limits, not privileged, with Chrome's sandbox allowed by the profile", () => {
    const args = runArgs(resolveBox({ timeZone: "UTC" }), "box.env");
    expect(args.slice(0, 4)).toEqual(["run", "--detach", "--name", DEFAULT_NAME]);
    expect(args).toContain("--ipc=none");
    expect(args.join(" ")).toContain("--cpus 2 --memory 6g");
    expect(args.join(" ")).toContain(`--security-opt seccomp=${SECCOMP_PROFILE}`);
    expect(args.at(-1)).toBe(DEFAULT_IMAGE);
    for (const loosened of ["--privileged", "--cap-add", "--shm-size", "--network", "unconfined", "--volume", "--mount"]) {
      expect(args.join(" ")).not.toContain(loosened);
    }
  });

  it("carries a CI run's label when given one, and none otherwise", () => {
    expect(runArgs(resolveBox({ label: "sylo.ci.run=7" }), "box.env").join(" ")).toContain("--label sylo.ci.run=7");
    expect(runArgs(resolveBox(), "box.env")).not.toContain("--label");
  });

  it("publishes neko's page, its video port and the broker on this machine only, and passes the passwords in a file", () => {
    const args = runArgs(resolveBox({ port: 8781, udpPort: 52010, brokerPort: 8791 }), "box.env");
    const published = args.flatMap((arg, at) => (args[at - 1] === "--publish" ? [arg] : []));
    expect(published).toEqual(["127.0.0.1:8781:8080/tcp", "127.0.0.1:52010:52010/udp", "127.0.0.1:8791:8790/tcp"]);
    expect(args.join(" ")).toContain("--env-file box.env");
    expect(args.join(" ")).not.toContain("--env ");
  });

  it("publishes neko on every interface for a phone on the network, and advertises that address, but the broker on this machine only", () => {
    const box = resolveBox({ lanAddress: "192.0.2.10" });
    expect(runArgs(box, "box.env").filter((arg) => arg.startsWith("0.0.0.0:"))).toEqual(["0.0.0.0:8780:8080/tcp", "0.0.0.0:52000:52000/udp"]);
    expect(runArgs(box, "box.env")).toContain("127.0.0.1:8790:8790/tcp");
    expect(boxEnv(box, PASSWORDS).NEKO_WEBRTC_NAT1TO1).toBe("192.0.2.10");
  });

  it("runs Chrome without its sandbox only when asked, and then under Docker's own default profile", () => {
    const box = resolveBox({ sandbox: false });
    expect(runArgs(box, "box.env").join(" ")).not.toContain("seccomp");
    expect(boxEnv(box, PASSWORDS).CHROME_SANDBOX).toBe("0");
    expect(boxEnv(resolveBox(), PASSWORDS).CHROME_SANDBOX).toBe("1");
  });

  it("has the box take the recognisers' test-mode twins only when a recurring check asks, under the name the broker reads", () => {
    expect(spec.SANDBOX_RECOGNISERS_ENV).toBe("SYLO_BOX_SANDBOX_RECOGNISERS");
    expect(boxEnv(resolveBox(), PASSWORDS)[spec.SANDBOX_RECOGNISERS_ENV]).toBeUndefined();
    expect(boxEnv(resolveBox({ sandboxRecognisers: true }), PASSWORDS)[spec.SANDBOX_RECOGNISERS_ENV]).toBe("1");
  });

  it("refuses a name or port Docker would misread", () => {
    expect(() => resolveBox({ name: "--rm" })).toThrow("isn't a container name");
    expect(() => resolveBox({ port: 0 })).toThrow("port 0 isn't a port");
    expect(() => resolveBox({ udpPort: 70_000 })).toThrow("udpPort 70000 isn't a port");
    expect(() => resolveBox({ brokerPort: -1 })).toThrow("brokerPort -1 isn't a port");
    expect(() => resolveBox({ network: { name: "--privileged", address: "192.0.2.2" } })).toThrow("isn't a network");
    expect(() => resolveBox({ network: { name: "e2e", address: "not-an-ip" } })).toThrow("isn't a network");
    expect(() => resolveBox({ hosts: { "Shop.example.com": "192.0.2.2" } })).toThrow("isn't a name and an address");
    expect(() => resolveBox({ hosts: { "shop.example.com": "::1" } })).toThrow("isn't a name and an address");
  });

  it("joins a network of its own at the address given, with the names given in its hosts file, when asked", () => {
    const box = resolveBox({
      network: { name: "sylo-e2e", address: "192.0.2.2" },
      hosts: { "shop.example.com": "192.0.2.2", "loop.example.com": "127.0.0.1" },
    });
    const args = runArgs(box, "box.env");
    expect(args.join(" ")).toContain("--network sylo-e2e --ip 192.0.2.2 --add-host shop.example.com:192.0.2.2 --add-host loop.example.com:127.0.0.1 --publish");
    expect(runArgs(resolveBox(), "box.env").join(" ")).not.toMatch(/--network|--add-host/);
  });
});

describe("a local box's environment", () => {
  it("gives the broker its start, neko its login with control and its one UDP port at loopback, and the box this machine's time zone", () => {
    expect(boxEnv(resolveBox({ udpPort: 52010 }), PASSWORDS, START)).toEqual({
      SYLO_BOX_START: START.start,
      SYLO_BOX_SECRET: START.secret,
      NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: "admin-password",
      SYLO_BOX_NEKO_BIND: ":8080",
      NEKO_WEBRTC_UDPMUX: "52010",
      NEKO_WEBRTC_NAT1TO1: "127.0.0.1",
      TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
      CHROME_SANDBOX: "1",
    });
  });

  it("passes TURN servers and more Chrome switches when given", () => {
    const backend = [{ urls: ["turns:turn.example.com:443?transport=tcp"], username: "u", credential: "c" }];
    const frontend = [{ urls: ["stun:stun.example.com:3478"] }];
    const env = boxEnv(resolveBox({ iceServers: { backend, frontend }, chromeFlags: "--lang=de", timeZone: "Europe/Berlin" }), PASSWORDS);
    expect(env.NEKO_WEBRTC_ICESERVERS_BACKEND).toBe(JSON.stringify(backend));
    expect(env.NEKO_WEBRTC_ICESERVERS_FRONTEND).toBe(JSON.stringify(frontend));
    expect(env.CHROME_START_URL).toBeUndefined();
    expect(env.CHROME_EXTRA_FLAGS).toBe("--lang=de");
    expect(env.TZ).toBe("Europe/Berlin");
  });

  it("writes Docker's env file a line a variable, refusing a value that would break into two", () => {
    expect(envFileText({ A: "1", B: '{"x": [1]}' })).toBe('A=1\nB={"x": [1]}\n');
    expect(() => envFileText({ A: "1\nB=2" })).toThrow("A holds a line break");
  });

  it("makes a new random password and start each time, or takes the start given", () => {
    const [first, second] = [newPasswords(), newPasswords()];
    expect(first.admin).toMatch(/^[\w-]{24}$/);
    expect(first.admin).not.toBe(second.admin);
    const start = newStart();
    expect(start.start).toMatch(/^[\w-]{22}$/);
    expect(start.secret).toMatch(/^[\w-]{43}$/);
    expect(newStart().secret).not.toBe(start.secret);
    expect(startOf(START)).toEqual(START);
    expect(() => startOf({ start: START.start })).toThrow("a start needs both");
    expect(() => startOf({ ...START, secret: "short" })).toThrow("a start needs both");
  });
});

describe("a local box's status", () => {
  it("reads Docker's state, health and Chrome's sandbox from the inspect line", () => {
    expect(parseStatusLine("running|healthy|\n")).toEqual({ state: "running", health: "healthy", sandbox: true });
    expect(parseStatusLine("exited||off")).toEqual({ state: "exited", health: undefined, sandbox: false });
    expect(() => parseStatusLine("sideways||")).toThrow("docker reported the box as sideways");
  });

  it("reads Chrome's version as its program prints it, the box having no DevTools port to ask", () => {
    expect(parseChromeVersion("Google Chrome 141.0.7390.54 \n")).toBe("141.0.7390.54");
    expect(parseChromeVersion("chrome: not found\n")).toBeUndefined();
  });

  it("says what a person needs: the state, neko's address and Chrome", () => {
    expect(statusText({ name: "b", state: "absent", health: undefined, url: undefined, chrome: undefined, sandbox: undefined })).toBe("Box b: none\n");
    expect(statusText({ name: "b", state: "running", health: "healthy", url: "http://localhost:8780", chrome: "155.0.1", sandbox: true })).toBe(
      "Box b: running, healthy\nneko: http://localhost:8780\nChrome 155.0.1, its sandbox on\n",
    );
  });
});

describe("this machine's network address", () => {
  const external = (address: string) => ({ address, family: "IPv4" as const, internal: false, netmask: "", mac: "", cidr: null });
  const loopback = { ...external("127.0.0.1"), internal: true };

  it("is a private IPv4 address on a physical interface, never Docker's, WSL's or loopback", () => {
    expect(
      findLanAddress({
        lo: [loopback],
        "vEthernet (WSL)": [external("172.20.0.1")],
        docker0: [external("172.17.0.1")],
        "Wi-Fi": [external("192.168.1.20")],
      }),
    ).toBe("192.168.1.20");
    expect(findLanAddress({ lo: [loopback] })).toBeUndefined();
  });
});

describe("the box command line", () => {
  it("starts a box with the API's defaults for what isn't given", () => {
    expect(parseBoxArgs(["start"])).toEqual({ kind: "start", build: true, options: {} });
    expect(parseBoxArgs(["start", "--no-build", "--no-sandbox", "--port", "8781", "--broker-port", "8791", "--time-zone", "UTC", "--name", "two"])).toEqual({
      kind: "start",
      build: false,
      options: { name: "two", port: 8781, brokerPort: 8791, sandbox: false, timeZone: "UTC" },
    });
  });

  it("finds this machine's network address for --lan, or takes one", () => {
    expect(parseBoxArgs(["start", "--lan"], () => "192.0.2.7")).toMatchObject({ options: { lanAddress: "192.0.2.7" } });
    expect(parseBoxArgs(["start", "--lan-address", "192.0.2.8"], () => undefined)).toMatchObject({ options: { lanAddress: "192.0.2.8" } });
    expect(() => parseBoxArgs(["start", "--lan"], () => undefined)).toThrow(UsageError);
  });

  it("builds, stops and reports a box by name, and refuses what it doesn't know", () => {
    expect(parseBoxArgs(["build", "--image", "box:test"])).toEqual({ kind: "build", image: "box:test" });
    expect(parseBoxArgs(["stop", "--name", "two"])).toEqual({ kind: "stop", name: "two" });
    expect(parseBoxArgs(["status"])).toEqual({ kind: "status", name: undefined });
    expect(parseBoxArgs([])).toEqual({ kind: "help" });
    expect(() => parseBoxArgs(["restart"])).toThrow("unknown command restart");
    expect(() => parseBoxArgs(["start", "--port", "80a"])).toThrow("--port takes a port, not 80a");
    expect(() => parseBoxArgs(["start", "--devtools"])).toThrow();
  });
});

describe("forceRemove", () => {
  const ok = { code: 0, stdout: "", stderr: "" };
  const noExitEvent = {
    code: 1,
    stdout: "",
    stderr: 'Error response from daemon: cannot remove container "box": could not kill container: tried to kill container, but did not receive an exit event',
  };
  const stillThere = { code: 0, stdout: "abc\n", stderr: "" };
  const noSuch = { code: 1, stdout: "", stderr: "Error: No such container: box" };

  function fake(replies: { rm: (typeof ok)[]; inspect: (typeof ok)[] }) {
    const calls: string[] = [];
    const run = async (args: readonly string[]) => {
      calls.push(args[1] ?? "");
      const reply = (args[1] === "rm" ? replies.rm : replies.inspect).shift();
      if (reply === undefined) {
        throw new Error(`unexpected docker ${args.join(" ")}`);
      }
      return reply;
    };
    return { run, calls };
  }
  const noWait = async () => undefined;

  it("tries again when dockerd gave up waiting for the kill, and succeeds", async () => {
    const { run, calls } = fake({ rm: [noExitEvent, ok], inspect: [stillThere] });
    await forceRemove("box", run, noWait);
    expect(calls).toEqual(["rm", "inspect", "rm"]);
  });

  it("is done when the failed remove left no container", async () => {
    const { run, calls } = fake({ rm: [noExitEvent], inspect: [noSuch] });
    await forceRemove("box", run, noWait);
    expect(calls).toEqual(["rm", "inspect"]);
  });

  it("fails with Docker's words after its attempts", async () => {
    const { run } = fake({ rm: [noExitEvent, noExitEvent, noExitEvent, noExitEvent], inspect: [stillThere, stillThere, stillThere, stillThere] });
    await expect(forceRemove("box", run, noWait)).rejects.toThrow(/did not receive an exit event/);
  });
});
