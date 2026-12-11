// Who receives what (./disclosure), held to what "What Sylo keeps" tells the person: its page says the topics on the Leave out list
// are sent to the model with their Sylo's instructions, and that who gets them is listed in Settings. So the list must list it,
// on the recipient that gets what their Sylo reads, in words that say they are sent.
import { describe, expect, it } from "vitest";

import { keepingView } from "../mepedia/keeping/view";
import { AI_RECIPIENTS } from "./disclosure";

describe("who gets the topics a person leaves out", () => {
  it("is listed where the page of the setting says it is: on the recipient that gets the facts your Sylo reads", () => {
    const page = keepingView({ status: "ready", shown: { setting: { remember: true, say: true, leaveOut: ["health"] } } }, { name: "Sylo" });
    expect(page.disclosure?.line).toBe("These topics are sent to the model Sylo uses.");
    const told = AI_RECIPIENTS.filter((recipient) => recipient.fromKeeping !== undefined);
    // one recipient: the one your Sylo's prompts go to, which is the one that gets the facts it reads
    expect(told).toHaveLength(1);
    expect(told[0]?.fromNotes).toBeDefined();
    expect(told[0]?.receivesWhatYouWrite).toBe(true);
    const line = told[0]?.fromKeeping ?? "";
    // it says they are sent, to everyone it is shown to ("if you list topics": it shows whether or not the person has)
    expect(line).toMatch(/^If you list topics for Sylo to leave out of its facts, it gets those topics too: they are sent with Sylo’s instructions\.$/);
    expect(line).not.toMatch(/\bnot sent\b|\bnever\b|\bstay(?:s)? on\b|\bprivate\b|\bonly on this device\b/i);
  });
});

describe("who is listed for the store review", () => {
  const ids = AI_RECIPIENTS.map((recipient) => recipient.id);

  it("names Groq for voice messages and Composio for connected accounts, and the video maker", () => {
    expect(ids).toEqual(expect.arrayContaining(["openrouter", "minimax", "groq", "composio"]));
    expect(AI_RECIPIENTS.find((r) => r.id === "groq")?.what).toMatch(/voice messages/);
    expect(AI_RECIPIENTS.find((r) => r.id === "composio")?.what).toMatch(/Gmail/);
  });

  it("says nothing of a phone-number check: the app has no phone sign-in, and Firebase only carries notifications", () => {
    expect(JSON.stringify(AI_RECIPIENTS)).not.toMatch(/phone number|code by text/i);
    expect(AI_RECIPIENTS.find((r) => r.id === "firebase")?.what).toMatch(/notifications/);
  });

  it("uses plain words: no agent, assistant, bot or em dash", () => {
    for (const recipient of AI_RECIPIENTS) {
      const words = [recipient.name, recipient.what, recipient.onYourMac, recipient.fromAccounts, recipient.fromNotes, recipient.fromKeeping].join(" ");
      expect(words).not.toMatch(/\b(?:agents?|assistants?|bots?)\b|—/i);
    }
  });
});
