// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/style/noNestedTernary: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: a test rig, not product code
// The scripted model of the real-edge rig, loaded by model-stub.mjs. Two kinds of request reach it, told apart by the system prompt:
//  - the chat turn: the person's last words are `RIG open <url>` (a waiting task: `sylo task start --open --in chrome --url <url>`, the owner's
//    "open this and wait for me") or `RIG drive <url>` (a driven task: `sylo task start --browser --in chrome ... --brief "RIGTASK <url>"`);
//  - the browser run of a driven task: it sits in `sylo browser wait --seconds 30` calls, so the task is busy on the person's
//    Chrome for as long as the rig wants (RIG_WAITS of them, 40 by default), and ends with a plain reply.
// Everything else (titles, notes, a request with no command tool) gets undefined, which is the stub's default reply.
// What it keys on is what a loop edit does not move: the command tool is the one whose schema takes a `command` (its name is read, not assumed), the person's words are the
// last user message that opens with the rig's own `RIG <verb> ` (the loop writes its own state block and notes as user messages after it, and prefixes nothing before it),
// and a browser run is told by the `RIGTASK`/`RIGEND`/... word in its brief, not by the wording of its prompt. A request that carries one of those words and that none of
// the branches below answers is not left to the default reply: respond() returns `{ miss }`, the stub records it, and the rig fails there with "stub did not match".
import fs from "node:fs";

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part?.text ?? "").join(" ") : "");
const WAITS = Number(process.env.RIG_WAITS ?? 40);
const LOG = process.env.RIG_MODEL_LOG;
const note = (entry) => {
  if (LOG === undefined) {
    return;
  }
  try {
    fs.appendFileSync(LOG, `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`);
  } catch {
    // the log is evidence, not a dependency
  }
};
let commandToolName = "sylo";
const call = (command) => ({ toolCalls: [{ name: commandToolName, arguments: { command } }] });
const miss = (what, messages) => ({ miss: `${what} (the request: ${messages.map((message) => `${message.role}:${textOf(message.content).slice(0, 90).replace(/\s+/g, " ")}`).join(" | ").slice(0, 700)})` });

/** The tool the model runs commands with: the one whose arguments are a `command`, whatever it is called. */
function commandTool(tools) {
  const named = (tools ?? []).map((tool) => tool?.function ?? tool).filter((fn) => fn?.parameters?.properties?.command !== undefined);
  return named.find((fn) => fn.name === "sylo")?.name ?? named[0]?.name;
}

const WAIT_S = 14;
/** The latest tool result's text. */
const lastResult = (messages) => textOf([...messages].reverse().find((message) => message.role === "tool")?.content);
/** The tabs a result lists (`  t2 (this one) ...` or `  t1 "Title" url`), in order, with whether each is the current one and the rest of its line. */
const tabsIn = (text) => text.split("\n").map((line) => /^ {2}(t[1-9][0-9]*)( \(this one\))?( .*)?$/.exec(line)).filter(Boolean).map((found) => ({ id: found[1], current: found[2] !== undefined, rest: found[3] ?? "" }));
function jackStep(org, results, messages) {
  const at = (path) => org.replace(/\/org\?/, `/${path}?`);
  const text = lastResult(messages);
  const refOf = (role, name) => new RegExp(`\\be([1-9][0-9]*) ${role} "${name}"`).exec(text)?.[1];
  const say = (stage, kind, command, extra = {}) => {
    note({ key: `jack:${stage}:${kind}`, results });
    return { ...call(command), ...extra };
  };
  const wait = (stage, kind) => say(stage, `wait:${kind}`, `sylo browser wait --seconds ${WAIT_S}`);
  switch (results) {
    case 0: return say(0, "open:org", `sylo browser open --url "${org}" --new --in chrome`);
    case 1: return wait(1, "org");
    case 2: {
      const ref = refOf("link", "People");
      return ref === undefined ? miss("RIGJACK: no People link on the org page", messages) : say(2, "click:people", `sylo browser click --ref e${ref}`);
    }
    case 3: return wait(3, "people");
    case 4: {
      const ref = refOf("button", "Invite user");
      return ref === undefined ? miss("RIGJACK: no Invite user button on the People page", messages) : say(4, "click:invite", `sylo browser click --ref e${ref}`);
    }
    case 5: return wait(5, "people");
    case 6: return say(6, "tab:new", `sylo browser tabs --new --url "${at("licensing")}" --in chrome`);
    case 7: return wait(7, "licensing");
    case 8: return say(8, "tabs:list", "sylo browser tabs");
    case 9: {
      const tabs = tabsIn(text);
      const first = tabs.find((tab) => !tab.current && /Acme (people|org)/.test(tab.rest)) ?? tabs[0];
      return first === undefined ? miss("RIGJACK: no tab to close in the tab list", messages) : say(9, "tab:close", `sylo browser tabs --close ${first.id}`);
    }
    case 10: return say(10, "tabs:list", "sylo browser tabs");
    case 11: {
      // the task's own page, not the window's blank tab that is listed first: the view follows whichever tab the task switches to, and this one has the page the moment looks at
      const left = tabsIn(text).find((tab) => /licensing/.test(tab.rest)) ?? tabsIn(text)[0];
      return left === undefined ? miss("RIGJACK: no tab left to switch to", messages) : say(11, "tab:switch", `sylo browser tabs --switch ${left.id}`);
    }
    case 12: return wait(12, "licensing");
    // the model thinks for 14 s before its next call; the rig closes the task's window in that time, so the edge finds the window lost on this call
    case 13: return say(13, "lose:licensing", "sylo browser observe", { delayMs: 14_000 });
    case 14: return wait(14, "licensing");
    case 15: return wait(15, "licensing");
    default:
      note({ key: "jack:done", results });
      return { text: "Finished the rig task." };
  }
}

const SENTINEL = /^RIG ([a-z0-9]+)\b/;
/** What the person said in a message: the edge puts "[from: Sylo app on their phone] " before it (sent-from), and the rig's sentinel follows that. */
const wordsOf = (message) => textOf(message.content).trim().replace(/^\[from: [^\]]*\]\s*/, "");
const BRIEF_WORD = /\bRIG(?:TASK|END|TABS|SIGNIN|SLOW|JACK)\s/;

export function respond(body) {
  // the judge of a press (the edge asks the model before a click goes, rule 85): a press of what opens or moves a page commits nothing ("no no no"); a press that sends an invite or
  // cancels a plan sends (and the request did not ask), so it is held for the person ("no yes no"), as a real judge holds it
  const judging = textOf((body.messages ?? []).find((message) => message.role === "system")?.content);
  if (judging.startsWith("You check one press a helper is about to make")) {
    const asked = textOf((body.messages ?? []).find((message) => message.role === "user")?.content);
    const sends = /named "(Send invite|Cancel plan)"/.test(asked);
    note({ key: "press-judged", sends });
    return { text: sends ? "no yes no" : "no no no" };
  }
  const tool = commandTool(body.tools);
  if (tool === undefined) {
    return undefined;
  }
  commandToolName = tool;
  const messages = body.messages ?? [];
  const system = textOf(messages.find((message) => message.role === "system")?.content);
  const results = messages.filter((message) => message.role === "tool").length;
  if (/RIGJACK\s/.test(messages.map((message) => textOf(message.content)).join("\n"))) {
    note({ key: "jack:shape", results, shape: messages.map((message) => (message.role === "tool" ? "T" : message.role === "assistant" ? (message.tool_calls?.length ? `A${message.tool_calls.length}` : "a") : message.role === "user" ? "u" : "s")).join(""), calls: messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []).map((each) => String(each?.function?.arguments ?? "").slice(0, 120)) : [])), last: textOf(messages.filter((message) => message.role === "tool").at(-1)?.content).slice(0, 300) });
  }
  const told = messages.filter((message) => message.role === "system" || message.role === "user").map((message) => textOf(message.content)).join("\n");
  if (/working on one task in a browser/i.test(system) || BRIEF_WORD.test(told)) {
    const brief = messages.filter((message) => message.role !== "system").map((message) => textOf(message.content)).join("\n");
    const ending = /RIGEND\s+(\S+)/.exec(brief)?.[1];
    if (ending !== undefined) {
      // a driven task that ends by itself: it opens its page, thinks for 30 s (the model's own time, no call to the Chrome, so a link that is down then does not hold
      // the task), and finishes (the rig's task-end cases)
      if (results === 0) {
        note({ key: "browser-open", results });
        return call(`sylo browser open --url "${ending}" --new --in chrome`);
      }
      note({ key: "browser-done", results });
      return { text: "Finished the rig task.", delayMs: 30_000 };
    }
    const tabs = /RIGTABS\s+(\S+)\s+(\S+)/.exec(brief);
    if (tabs !== null) {
      // a driven task that has two pages open in its window: the second is the window's current tab, then it sits in waits
      if (results <= 1) {
        note({ key: "browser-open", results });
        return call(`sylo browser open --url "${tabs[results + 1]}" --new --in chrome`);
      }
      if (results <= WAITS) {
        note({ key: "browser-wait", results });
        return call("sylo browser wait --seconds 30");
      }
      note({ key: "browser-done", results });
      return { text: "Finished the rig task." };
    }
    // a sign-in task (handover-cases.ts): opens the page only the person acts on and does what a model does that is told the truth about it, or not. If the look says only the person
    // can act there it hands the page over at once (`sylo task ask --takeover`), with no press; a model that was not told tries to press, as the reported task's did, and asks after
    // three refusals. After the hand-over any request is its resume: it looks at the page once and ends.
    const signin = /RIGSIGNIN\s+(\S+)/.exec(brief)?.[1];
    if (signin !== undefined) {
      const calls = messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []).map((each) => String(each?.function?.arguments ?? "")) : []));
      const presses = calls.filter((each) => /sylo browser (click|type|press|key|fill)/.test(each)).length;
      const asked = calls.some((each) => /sylo task ask/.test(each));
      const lastTool = textOf([...messages].reverse().find((message) => message.role === "tool")?.content);
      if (results === 0) {
        note({ key: "signin-open", results });
        return call(`sylo browser open --url "${signin}" --new --in chrome`);
      }
      if (asked) {
        const looks = calls.filter((each) => /sylo browser observe/.test(each)).length;
        const answer = textOf(messages.at(-1)?.content).replace(/\s+/g, " ").slice(0, 300);
        note({ key: "signin-resumed", presses, looks, answer });
        return looks === 0 ? call("sylo browser observe") : { text: "Signed in." };
      }
      if (/sylo task ask --takeover/.test(lastTool) || presses >= 3) {
        note({ key: "signin-hand-over", presses, told: /sylo task ask --takeover/.test(lastTool) });
        return call('sylo task ask --takeover --question "Please choose your account on this page. I cannot press anything on a sign-in page, so I will wait for you."');
      }
      note({ key: "signin-press", presses });
      return call("sylo browser click --ref e1");
    }
    // The reported multi-page task (case 31): an org page, then People, its Invite dialog, a second tab for Licensing, the first tab closed, tabs switched, and a window that is lost (the rig closes it
    // while the model "thinks" 14 s) and reopened by the edge. Each action is followed by a 14 s wait on the page, the rig's moments for Watch and Take control.
    const jack = /RIGJACK\s+(\S+)/.exec(brief)?.[1];
    if (jack !== undefined) {
      // when the person hands the browser back the loop writes its own call (`sylo card outcome`: "the person handed the browser back") and its result into the chat; they are not
      // the script's steps, so they are left out of its count
      const injected = new Set(messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []).filter((each) => /sylo card outcome/.test(String(each?.function?.arguments ?? ""))).map((each) => each.id) : [])));
      const own = messages.filter((message) => !(message.role === "tool" && injected.has(message.tool_call_id)) && !(message.role === "assistant" && (message.tool_calls ?? []).some((each) => injected.has(each.id))));
      return jackStep(jack, own.filter((message) => message.role === "tool").length, own);
    }
    const slow = /RIGSLOW\s+(\S+)\s+(\S+)(\s+nav)?/.exec(brief);
    if (slow !== null) {
      // a driven task whose second command opens a page that is slow to answer (a login page behind a challenge), so the task is inside a long open while the person asks to watch
      if (results === 0) {
        note({ key: "browser-open", results });
        return call(`sylo browser open --url "${slow[1]}" --new --in chrome`);
      }
      if (results === 1) {
        note({ key: "browser-open-slow", results });
        // (`nav`: the page is opened in the tab the task already has, so the page it was on stays in front until the new one commits)
        return call(`sylo browser open --url "${slow[2]}" ${slow[3] === undefined ? "--new " : ""}--in chrome`);
      }
      if (results <= WAITS) {
        note({ key: "browser-wait", results });
        return call("sylo browser wait --seconds 30");
      }
      note({ key: "browser-done", results });
      return { text: "Finished the rig task." };
    }
    const url = /RIGTASK\s+(\S+)/.exec(brief)?.[1];
    if (url === undefined) {
      note({ key: "browser-run-no-brief", results, shape: messages.map((message) => `${message.role}:${textOf(message.content).slice(0, 160).replace(/\s+/g, " ")}`) });
      return miss("a browser run whose brief has no RIGTASK, RIGEND, RIGTABS, RIGSIGNIN or RIGSLOW word the script knows", messages);
    }
    // a driven task has no tab yet: its first command opens its page in a new tab of the person's Chrome (the extension makes the task's window for it),
    // and then it sits in waits, busy on that Chrome for as long as the rig wants
    if (results === 0) {
      note({ key: "browser-open", results });
      return call(`sylo browser open --url "${url}" --new --in chrome`);
    }
    if (results <= WAITS) {
      note({ key: "browser-wait", results });
      return call("sylo browser wait --seconds 30");
    }
    note({ key: "browser-done", results });
    return { text: "Finished the rig task." };
  }
  // The chat turn. The person's words are the last user message that opens with the rig's sentinel; what the loop wrote after it (the state block, a note) is not them.
  const at = messages.findLastIndex((message) => message.role === "user" && SENTINEL.test(wordsOf(message)));
  if (at < 0) {
    const stray = messages.findLast((message) => message.role === "user" && /\bRIG [a-z0-9]+\s+https?:/.test(textOf(message.content)));
    return stray === undefined ? undefined : miss("the person's RIG message is in the request but does not open it (the script looks for a user message that starts with it)", messages);
  }
  const after = messages.slice(at + 1);
  if (after.some((message) => message.role === "assistant" && (message.tool_calls ?? []).length === 0)) {
    // the turn that message started has ended: this request is a later turn, of someone else's words
    return undefined;
  }
  const said = wordsOf(messages[at]);
  // three driven tasks started by one message, one after the other inside one turn: `RIG drive3 <url> <url> <url>`
  const drive3 = /^RIG drive3 (\S+) (\S+) (\S+)/.exec(said);
  if (drive3 !== null) {
    const started = after.filter((message) => message.role === "tool").length;
    if (started < 3) {
      note({ key: "chat-drive", started });
      return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Rig task ${started + 1}" --brief "RIGTASK ${drive3[started + 1]}"`);
    }
    note({ key: "chat-tool-result" });
    return { text: "Done." };
  }
  if (after.some((message) => message.role === "tool")) {
    note({ key: "chat-tool-result" });
    return { text: "Done." };
  }
  const open = /^RIG open (\S+)/.exec(said);
  if (open !== null) {
    note({ key: "chat-open" });
    return call(`sylo task start --open --in chrome --title "Waiting" --url "${open[1]}"`);
  }
  const driveEnd = /^RIG driveend (\S+)/.exec(said);
  if (driveEnd !== null) {
    note({ key: "chat-drive" });
    return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Rig task" --brief "RIGEND ${driveEnd[1]}"`);
  }
  const driveTabs = /^RIG drivetabs (\S+) (\S+)/.exec(said);
  if (driveTabs !== null) {
    note({ key: "chat-drive" });
    return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Rig task" --brief "RIGTABS ${driveTabs[1]} ${driveTabs[2]}"`);
  }
  const signinChat = /^RIG signin (\S+)/.exec(said);
  if (signinChat !== null) {
    note({ key: "chat-signin" });
    return call(`sylo task start --browser --in chrome --emoji "🔑" --title "Signing in" --brief "RIGSIGNIN ${signinChat[1]}"`);
  }
  const driveSlow = /^RIG driveslow(nav)? (\S+) (\S+)/.exec(said);
  if (driveSlow !== null) {
    note({ key: "chat-drive" });
    return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Rig task" --brief "RIGSLOW ${driveSlow[2]} ${driveSlow[3]}${driveSlow[1] === undefined ? "" : " nav"}"`);
  }
  const jackChat = /^RIG jack (\S+)/.exec(said);
  if (jackChat !== null) {
    note({ key: "chat-drive" });
    return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Org task" --brief "RIGJACK ${jackChat[1]}"`);
  }
  const drive = /^RIG drive (\S+)/.exec(said);
  if (drive !== null) {
    note({ key: "chat-drive" });
    return call(`sylo task start --browser --in chrome --emoji "🔎" --title "Rig task" --brief "RIGTASK ${drive[1]}"`);
  }
  return miss(`the rig has no script for "${said.slice(0, 60)}"`, messages);
}
