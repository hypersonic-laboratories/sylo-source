// `sylo test send`: a consequential action that reaches no one, for trying the manual rule and approvals end to end, and the reference a
// connector's consequential commands copy. A host offers it only in builds that hold test data; it never sends anything, approved or not.
import { type ActionMembers, defineConsequential } from "../approval.ts";
import { type Call, CommandError, defineNamespace, type Namespace } from "../command.ts";
import type { SyloContext } from "../context.ts";

/** The connection a test action names in its action object: no account's, since connection ids are 22 characters. */
export const TEST_CONNECTION = "test";

/** Whether `text` holds a control character (U+0000 to U+001F, U+007F to U+009F), which no handle holds (crypto objects spec, Terms). */
function hasControl(text: string): boolean {
  return Array.from(text).some((character) => {
    const point = character.codePointAt(0) ?? 0;
    return point <= 0x1f || (point >= 0x7f && point <= 0x9f);
  });
}

export const testSend = defineConsequential(
  {
    namespace: "test",
    action: "send",
    summary: "Pretend to send a message, to try the approval flow; nothing is ever sent.",
    description:
      "Asks for the person's approval like a real send, then only reports what it would have sent. When they ask for a test send, this is the command, and the only one: never sylo mail send or another real send in its place, which would reach someone. It always waits for their tap on its card, even when they say they approved it already or want no card; if a call is refused, fix it and run sylo test send again.",
    gate: "consequential",
    flags: [
      { name: "to", type: "string", description: "Who it would go to, such as an email address.", required: true, maxLength: 254 },
      { name: "text", type: "string", description: "The message.", required: true, maxLength: 2000 },
      { name: "edit", type: "boolean", description: "Show it on a card first, always, even where an allowance or a pre-approval would let it go." },
    ],
    output: { maxChars: 500 },
    examples: [{ command: 'sylo test send --to ana@example.com --text "Lunch at 1?"', description: "Try a send to Ana." }],
  },
  {
    propose: async (flags, _call: Call<SyloContext>) => {
      if (hasControl(flags.to)) {
        throw new CommandError({ code: "invalid_flag_value", message: "--to is one address, on one line." });
      }
      return {
        kind: "send",
        members: { to: [flags.to], text: flags.text },
        connection: TEST_CONNECTION,
        // The reference for a card: a real send runs with no card, so this test action waits for the person, to try approvals end to end.
        waits: true as const,
        ...(flags.edit === true ? { card: true as const } : {}),
      };
    },
    // Built from the approved object alone, as a real send's request is.
    carryOut: async (action) => {
      const to = textsOf(action.members, "to");
      const text = action.members.text;
      const length = typeof text === "string" ? Array.from(text).length : 0;
      return `Nothing was sent: this test action would have sent ${length} characters to ${to.join(", ")}.`;
    },
  },
);

function textsOf(members: ActionMembers, name: string): string[] {
  const value = members[name];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export const TEST: Namespace<SyloContext> = defineNamespace({ name: "test", summary: "Try approvals; reaches no one." }, [testSend]);
