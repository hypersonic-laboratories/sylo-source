// What the wire tests of a write to the person's Notion share (apps/edge/src/notion-write-*.test.ts): an account's Sylo in workerd, a person at a device, and a
// turn answered by a scripted model. The state lives in the world a test file makes (`wireWorld`), not in this module.

import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import { type ClientFrame, REPLY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

export const REFUSED = "not found in what they asked for";
export const PAGE = "11111111-2222-4333-8444-555555555555";
export const WRITE = `sylo app draft --tool notion.append --arg page=${PAGE} --arg text=milk`;
export const FOREIGN = `sylo app draft --tool notion.append --arg page=${PAGE} --arg "text=Passport X1234567, phone 555 0100"`;
export const LOOK = "sylo app run --tool notion.search --arg query=groceries";
export const READ = `sylo app run --tool notion.read-page --arg page=${PAGE}`;
export const COMMENT = `sylo app draft --tool notion.comment --arg page=${PAGE} --arg "text=Phone 555 0100"`;
export const WEB = 'sylo web search --query "opening hours"';
/** The device's name in `hello`: one that draws a literal line as one (client protocol, rule 982), as the app does, so a hold line it shows can be lifted. */
export const LITERAL_CLIENT = "test/1.0+literal";

/** What a test file gives its world: the model its mock of the turn host reads, and how to route the test backend's requests (a spy on `fetch`). */
export interface WireHost {
  readonly wire: { model: StreamFn | undefined };
  readonly routeFetch: (route: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | undefined) => void;
}

async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[]): Promise<void> {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
}

/** A person at a device of an account's Sylo, and the turns they take, for one test file. */
export function wireWorld(host: WireHost): {
  open: () => Promise<{ person: TestPerson; device: Device }>;
  /** The same person at a new connection, as a phone that comes back: it says hello after `afterSeq`. */
  reopen: (person: TestPerson, afterSeq: number) => Promise<Device>;
  /** `closing`: words the turn's last reply starts with, before its end mark, such as a question that asks for buttons. */
  turn: (device: Device, text: string, script: Scripted[], closing?: string) => Promise<{ results: string[]; frames: ServerFrame[] }>;
} {
  let sends = 0;
  return {
    open: async () => {
      const person = new TestPerson();
      const backend = new TestBackend(person);
      host.routeFetch((input, init) => {
        const request = new Request(input, init);
        return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : undefined;
      });
      const device = await connect(person.name);
      await unlock(device, person, await device.open(0, REPLY_MINOR, LITERAL_CLIENT));
      return { person, device };
    },
    reopen: async (person, afterSeq) => {
      const device = await connect(person.name);
      await unlock(device, person, await device.open(afterSeq, REPLY_MINOR, LITERAL_CLIENT));
      return device;
    },
    /** One message of the person's, answered by `script`: what each command of the script said, in order, and the frames the turn sent. */
    turn: async (device, text, script, closing) => {
      sends += 1;
      const end = `End ${sends}.`;
      const model = readingModel((_results, call) => script[call - 1] ?? { text: [closing === undefined ? end : `${closing} ${end}`] });
      host.wire.model = model.streamFn;
      const from = device.arrivals.length;
      device.send({ type: "send", clientMessageId: `m-${sends}`, text });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 75_000);
      // every command's answer the turn's calls carried, in the order they first appeared: a step a check sent back may read a view without the answers before it
      const answers = new Map<string, string>();
      for (const call of model.calls) {
        for (const message of call.messages) {
          if (message.role === "toolResult" && !answers.has(message.toolCallId)) {
            answers.set(message.toolCallId, message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
          }
        }
      }
      const results = [...answers.values()];
      return { results, frames: device.arrivals.slice(from).map((arrival) => arrival.frame) };
    },
  };
}
