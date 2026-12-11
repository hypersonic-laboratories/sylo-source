/** Dev only (`?fixture=<scenario>_v2`): a scripted Mac for the data plane, with a thread long enough to scroll, a tool run, a picture and a file. */
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { transportChanged } from "./transport";
import type { Block } from "./wire";

// a 160x100 dusk picture (sky, sun, hills: a flat tile cannot pass for it), drawn inline (the allowlisted form)
export const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAADzElEQVR42u3cWU9TQQDF8fNx/CR8BB/UuEajxjUaJRo1EjUaNRo1ZS9bgbJD2WQVBMQNd3EXxQ13cdcXbVLT1NvettzOzJ07PcnveZgz/4QH0oLfvgVkMPzyLSSD4advERkMP/IXk8HwPX8JGQzfCpaRwfC1YDkZDF8KVpDB8LlwJRkMs4WryGCYLVpNBsOnojVkMHwsWksGw4fidWQwvC9eTwbDu5KN5MCfwQ3pcP2eeFuyidKXZtd4bl0Yb0o2Uzocp42l/tp4XbqFkhOSNpbKy2OmdCslIbxuhLL7Y8a/jexIqvuvsZIJeOXfTgmljjSdm0KqExSswEt/LsXLqOtcSsseghdlO8hCcN1UjaVuwfOynRRLfNo0Msubg2fluyhKbt2kjSUtwnT5boqSXte+saRFeFq+hyIU1bVvLGMUnlTspQjXA8sYhamKPApTWte+sfBdmKrcR2Gq69o0Fr4Ljyv3U5gmgYXvwqPKA+TC72f739Jip+Fh1UFyp65NY7HT8KDqEGkVWOw03A8cJq0Ci52Ge4EjpFVgsdNwN3CUtAosdhruVB8jrQKLnYbJ6uOkVWCx0zBZc4L0Cix0Gm7XnCStAoudhls1p0irwGKn4Watj7QKLHYabtTmk1Z/ixY7DdeDhRSmSWDhu3AtWERhmgQWvgtXg8UUpsknOoTvwpW6Uopw/TNZMkZhos5PEa4HljEKE/XlFOXi56IlLcLl+gqKcvGbDZIW4VJ9JcVy5btJ8ubgYkOALBR/u1DqFlxoqKZ4yr4fLHsIzjfWUkIKvuGvYAXGG4NkR+r/6FAzAeca6ygJSXWV3R9jTQ2UnPC6Ki+P0aZGSoeQtOqvjdHmZkqf87QuXRgjzS2UUE7eUseiXV1fgbPNrRSVSVQ77i7CcEuIZHRNSP00DLW0Zy1lXeMp24gzrZ3ZxsWuFgrGYrC1K3vok9ZC3mQMtHYbT9uuFjK2o7+tx2BeSRtL7Augr63XSF5MayHkHdAX6jeMAWn/y5zZayB6UG9owNMM62rh+FlgOagnNOg5ZqfNsA4SHnS6fcgTsiet4zpIflZ3+7CesjOtgzpI56CujhFNMOpc62BOZ3V2jLqCFR3XgbOzOjrGUpo3P2eu4g8x4N0dvEOGPzH2AZHhWe2d4xYO9ghf6NGuwt8hnANa7TGgtG7vAD33eK60tu8A/Sdpnlnzd4An9miY2SvvAG9N0qG0t94BHp3kSmYvvgO8u0dZaU+/AwzYI6m0Ge8Ak/YIKW3YC8DIrsTADEwMTAxMDEwMTAxMDMzAxMDEwKSTvwR0NTo8yHaYAAAAAElFTkSuQmCC";

const TEXTS = [
  "Found it. `flushQueue` sends a row before the cache has opened, so the first frame after a cold start is empty. I moved the read ahead of the send and added a test that fails without it.",
  "Two things changed:\n\n- the list keeps the rows it had while a page lands above\n- a send is written to the outbox before its frame goes\n\nBoth have guards.",
  "Done. The thread now opens from what the last visit kept, and the Mac only adds what is new.",
];

export function devBlocks(count = 36, bySylo = false, invisible = false): Block[] {
  const out: Block[] = [];
  for (let n = 0; n < count; n++) {
    const user = n % 2 === 0;
    out.push(
      blockN(
        n,
        user
          ? {
              text:
                n === 0
                  ? "Fix the empty first frame after a cold start"
                  : `Next: ${["add a test", "check the web build", "run the checks", "show me the diff"][n % 4]}`,
            }
          : { text: TEXTS[n % TEXTS.length] },
      ),
    );
    if (!user && n % 6 === 1)
      out.push(
        blockN(n, {
          id: `t${n}#1`,
          order: `2026-11-11T10:00:${String(n % 60).padStart(2, "0")}Z#u${String(n).padStart(6, "0")}#1`,
          role: "assistant",
          kind: "tool_use",
          text: undefined,
          tool: { name: "Bash", id: `tool${n}`, input: { command: "pnpm test:changed" } },
        }),
      );
  }
  const at = count + 1;
  out.push(blockN(at, { role: "user", text: "Here is the screen", id: `i${at}#0`, kind: "image", image: { mediaType: "image/png", dataUrl: PNG } }));
  // an image read: the tool result holds the picture, drawn under the turn's steps
  out.push(
    blockN(at, {
      id: `rt${at}#0`,
      order: `2026-11-11T10:00:${String(at % 60).padStart(2, "0")}Z#u${String(at).padStart(6, "0")}#1`,
      role: "assistant",
      kind: "tool_use",
      text: undefined,
      tool: { name: "Read", id: "toolpic", input: { file_path: "/work/screens/home.png" } },
    }),
    blockN(at, {
      id: `rr${at}#0`,
      order: `2026-11-11T10:00:${String(at % 60).padStart(2, "0")}Z#u${String(at).padStart(6, "0")}#2`,
      role: "user",
      kind: "tool_result",
      text: undefined,
      result: { toolUseId: "toolpic", images: [{ mediaType: "image/png", dataUrl: PNG }] },
    }),
  );
  out.push(blockN(at + 1, { role: "assistant", text: "Got it. The spacing under the header is 8 pt short; see [notes.md](docs/notes.md)." }));
  out.push(blockN(at + 2, { role: "user", id: `p${at}#0`, from: "docs-session", text: "The notes page is ready for you to read: docs/notes.md, section 2." }));
  if (bySylo) {
    out.push(blockN(at + 4, { role: "user", text: "[From your Sylo] Tell it to run the tests again once the fix is in", by: "sylo" }));
    out.push(blockN(at + 5, { role: "assistant", text: "Understood. Running them after the fix." }));
    out.push(blockN(at + 6, { role: "user", text: "[From your Sylo] Also check the replay path, my notes say it double sends after a restore", by: "sylo" }));
  }
  if (invisible) {
    out.push(blockN(at + 8, { role: "user", text: "Did the tests pass?" }));
    out.push(blockN(at + 9, { role: "assistant", text: "\u200b" }));
    out.push(blockN(at + 10, { role: "assistant", text: "\u200b \u2060" }));
    out.push(blockN(at + 11, { role: "assistant", text: "All 212 pass." }));
  }
  return out;
}

/** A reply with the shape of one that stuck (a paragraph, a three-column table, two paragraphs; about 560 characters), in made-up words. */
export const TABLE_REPLY = [
  "Here is where each one stands after the last pass, with the numbers from this morning's run and the lanes that moved overnight.",
  "",
  "| Lane | Status | Next |",
  "| --- | --- | --- |",
  "| Arena | green on all six | publish the board |",
  "| Skills | two failing evals | rerun after the fix |",
  "| Harness | waiting on review | merge when it is cleared |",
  "",
  "The two Skills failures are the same timeout in the grader, so one change should clear both of them.",
  "",
  "Nothing else needs you right now; I will say when the board is up and the rerun is done, in about an hour.",
].join("\n");

/**
 * `_bubble`: once a session opens, the person asks, the reply above arrives while the session still works (so it is drawn as being written), stays so for
 * `hold` ms, and a short reply settles it.
 */
export function streamThenSettle(mac: FakeMac, { start = 1500, hold = 10_000 } = {}): void {
  const send = mac.link.send;
  let armed = false;
  mac.link.send = (frame) => {
    const ok = send(frame);
    if (!armed && frame.type === "data_open" && (frame as { kind?: string }).kind === "remote_session") {
      armed = true;
      const n = mac.blocks.length + 100;
      // after every block the thread holds: its order sorts last
      const later = (i: number, over: Partial<Block>) => blockN(n + i, { order: `2026-11-11T11:00:0${i}Z#u${n + i}#0`, ...over });
      setTimeout(() => {
        mac.push(later(0, { role: "user", text: "Where are the lanes?" }), { state: "working", title: "Fixture" });
        mac.push(later(1, { role: "assistant", text: TABLE_REPLY }), { state: "working", title: "Fixture" });
        setTimeout(() => mac.push(later(3, { role: "assistant", text: "Nothing new for you." }), { state: "idle", title: "Fixture" }), hold);
      }, start);
    }
    return ok;
  };
}

/**
 * `_peers`: a short thread two other sessions wrote into while the person and the program talked: three of their messages in a row (the first a long report),
 * then the person's own words, then one more alone.
 */
export function peerBlocks(): Block[] {
  const peer = (n: number, from: string, text: string) => blockN(n, { role: "user", id: `p${n}#0`, from, text });
  return [
    blockN(0, { text: "Port the streamed cities scene to the new loader and tell me when a frame is under 8 ms." }),
    blockN(1, { text: "On it. I asked the scene session for its spec and the build session for a timing run, and I will say when both are back." }),
    blockN(1, {
      id: "t1#1",
      order: "2026-11-11T10:00:01Z#u000001#1",
      role: "assistant",
      kind: "tool_use",
      text: undefined,
      tool: { name: "Bash", id: "tool1", input: { command: "pnpm bench:scene streamed-cities" } },
    }),
    peer(
      2,
      "Release coordinator",
      "Scene lead here: the spec is written.\n\n**Open questions**\n\n- which level of detail the far ring uses\n- whether the loader keeps the old cache\n\nReply with a pick for each and I will start the build. The full text is in `docs/scene/streamed-cities.md`, sections 2 and 3.",
    ),
    peer(3, "Release coordinator", "One of the two is settled: the far ring uses level 2. Only the cache question is left."),
    peer(
      4,
      "Scene Port (streamed cities)",
      "Timing run finished: 7.4 ms median and 9.1 ms at the 95th percentile on the test route. The table is in `docs/perf/streamed-cities.md`.",
    ),
    blockN(5, { text: "Both are back. A frame takes 7.4 ms at the median, under your 8 ms; the slowest twentieth take 9.1 ms, so the far ring still spikes." }),
    blockN(6, { text: "Good. Ask them to fix the spikes before we merge." }),
    blockN(7, { text: "Asked. I will hold the merge until it is back." }),
    peer(8, "Scene Port (streamed cities)", "The slowest twentieth now take 7.9 ms, after capping the far ring's draw calls. Ready to merge."),
    blockN(9, { text: "The spikes are gone: 7.9 ms at the 95th percentile. Merging." }),
  ];
}

export function devMac({
  bubble = false,
  tasks = 0,
  bySylo = false,
  invisible = false,
  peers = false,
}: {
  bubble?: boolean;
  tasks?: number;
  bySylo?: boolean;
  invisible?: boolean;
  peers?: boolean;
} = {}): FakeMac {
  const running = Array.from({ length: tasks }, (_, i) => ({
    id: `task${i + 1}`,
    kind: "shell" as const,
    state: "running" as const,
    text: `Background task ${i + 1}`,
  }));
  const mac = createFakeMac({
    blocks: peers ? peerBlocks() : devBlocks(36, bySylo, invisible),
    state: { state: "idle", title: "Fixture", ...(tasks > 0 ? { tasks: running } : {}) },
  });
  if (bubble) streamThenSettle(mac);
  // dev only: a browser session can drop and bring back the scripted link, or hold its answers, to look at what the thread draws meanwhile
  Reflect.set(globalThis, "__devMac", mac);
  Reflect.set(globalThis, "__devLink", {
    drop: () => {
      mac.link.setUp(false);
      transportChanged({ speaks: false });
    },
    back: () => {
      mac.link.reconnect();
      transportChanged({ speaks: true });
    },
  });
  return mac;
}
