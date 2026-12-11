// A page measured in real time, for a test whose page holds a sandboxed frame (ui/headlessChrome.ts measureLive runs this and reads what it prints).
// Chrome's `--dump-dom --virtual-time-budget` does not move a sandboxed frame's own timers on every build, so the page here is opened over the DevTools
// protocol and read when it has written its answer (the text of <pre id="out">), or when the time is up.
//   node live-dump.mjs <chrome> <page.html> <wait ms> <json array of Chrome's launch flags>
import { spawn } from "node:child_process";

const [chrome, page, waitMs, flagsJson] = process.argv.slice(2);
// Chrome runs as its own process group, so the whole tree (its renderer, GPU and utility helpers) can be ended together: ending only the main process
// leaves the helpers writing into the profile folder, and the test's removal of that folder then fails with ENOTEMPTY.
const child = spawn(chrome, [...JSON.parse(flagsJson), "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"], detached: true });
const groupAlive = () => {
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
};
let finishing = false;
const done = async (text) => {
  if (finishing) {
    return;
  }
  finishing = true;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  // returns only once the tree is gone (the profile is then quiet), for at most 5 s
  for (let waited = 0; groupAlive() && waited < 5_000; waited += 50) {
    await new Promise((ok) => setTimeout(ok, 50));
  }
  process.stdout.write(text ?? "");
  process.exit(0);
};
const giveUp = setTimeout(() => done(""), Number(waitMs) + 20_000);
giveUp.unref();

// biome-ignore lint/security/noSecrets: a DOM expression, not a secret.
const READ = 'document.getElementById("out")?.textContent ?? "null"';
let log = "";
child.stderr.on("data", (chunk) => {
  log += chunk;
  const found = /DevTools listening on (ws:\/\/\S+)/u.exec(log);
  // biome-ignore lint/suspicious/noUnnecessaryConditions: exec gives null until the line has arrived
  if (found) {
    child.stderr.removeAllListeners("data");
    void read(found[1]).then(done, () => done(""));
  }
});

async function read(endpoint) {
  const socket = new WebSocket(endpoint);
  await new Promise((ok, no) => {
    socket.onopen = ok;
    socket.onerror = no;
  });
  let next = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const m = JSON.parse(String(event.data));
    waiting.get(m.id)?.(m.result);
  };
  const send = (method, params, session) =>
    new Promise((ok) => {
      waiting.set(++next, ok);
      socket.send(JSON.stringify({ id: next, method, params, sessionId: session }));
    });
  const { targetId } = await send("Target.createTarget", { url: `file://${page}` });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const until = Date.now() + Number(waitMs);
  for (;;) {
    await new Promise((ok) => setTimeout(ok, 250));
    const answer = await send("Runtime.evaluate", { expression: READ, returnByValue: true }, sessionId);
    const text = typeof answer?.result?.value === "string" ? answer.result.value : "";
    if ((text !== "" && text !== "null") || Date.now() > until) {
      return text;
    }
  }
}
