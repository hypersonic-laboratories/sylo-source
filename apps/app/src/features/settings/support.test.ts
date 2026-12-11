// Feedback and reports: each goes to the backend as an issue through the session's report sender, and the moment the backend takes one is
// felt and said, and so is a send that failed. The sender, the platform and the picked files are stood in for.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FeedbackSent, IssueReport } from "../../core/feedback/feedback";

const fake = vi.hoisted(() => ({
  answer: { ok: true, id: "r".repeat(22), at: 1 } as FeedbackSent | Promise<never>,
  sent: [] as IssueReport[],
  files: new Map<string, Uint8Array>(),
  haptics: [] as string[],
  said: [] as { message: string; assertive: boolean }[],
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/feedback/feedback", async () => await import("../../core/feedback/feedback"));
vi.mock("@/core/feedback/use-feedback", () => ({ imageBytes: async (uri: string) => fake.files.get(uri) ?? new Uint8Array() }));
vi.mock("@/session/session", () => ({
  useSession: {
    getState: () => ({
      feedback: {
        reportIssue: async (issue: IssueReport) => {
          fake.sent.push(issue);
          return fake.answer;
        },
      },
    }),
  },
}));
vi.mock("@/release", () => ({ RELEASE: { settings: { reportDiagnostics: false } } }));
vi.mock("@/design", () => ({
  haptic: (token: string) => fake.haptics.push(token),
  announce: (message: string, { assertive = false }: { assertive?: boolean } = {}) => fake.said.push({ message, assertive }),
}));

const { oneScreenshot, screenshotNotImage, useSupport } = await import("./support");

/** Settles the stood-in sender's answer and what runs on it. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);

beforeEach(() => {
  fake.answer = { ok: true, id: "r".repeat(22), at: 1 };
  fake.sent = [];
  fake.files = new Map();
  fake.haptics = [];
  fake.said = [];
  useSupport.getState().resetFeedback();
  useSupport.getState().resetReport();
});

describe("sending feedback and reports", () => {
  it("marks the moment feedback arrives: the thanks, a success haptic and the words", async () => {
    useSupport.getState().setFeedback({ topic: "idea", text: "More hedgehogs" });
    expect(useSupport.getState().submitFeedback()).toBeNull();
    expect(fake.haptics).toEqual([]);
    await settle();
    expect(useSupport.getState().sentFeedback?.text).toBe("More hedgehogs");
    expect(fake.sent).toEqual([{ text: "More hedgehogs", category: "feedback-idea" }]);
    expect(fake.haptics).toEqual(["success"]);
    expect(fake.said).toEqual([{ message: "Your feedback was sent.", assertive: false }]);
  });

  it("says a report was sent, in its own words, as an issue under its category", async () => {
    useSupport.getState().setReport({ text: "The list jumped", category: "chat" });
    expect(useSupport.getState().submitReport("/chat")).toBe(true);
    await settle();
    expect(fake.sent).toEqual([{ text: "The list jumped", category: "chat" }]);
    expect(useSupport.getState().sentReport?.text).toBe("The list jumped");
    expect(fake.said).toEqual([{ message: "Your report was sent.", assertive: false }]);
  });

  it("sends the one screenshot attached, and says why when there's more, or it's no picture", async () => {
    fake.files.set("file:///shot.png", PNG);
    useSupport.getState().setReport({ text: "The list jumped" });
    useSupport.getState().addAttachments([{ id: "a", uri: "file:///shot.png", name: "Screenshot", kind: "image" }]);
    useSupport.getState().submitReport("/chat");
    await settle();
    expect(fake.sent).toEqual([{ text: "The list jumped", category: "other", screenshot: PNG }]);

    useSupport.getState().resetReport();
    useSupport.getState().setReport({ text: "Again" });
    useSupport.getState().addAttachments([
      { id: "a", uri: "file:///shot.png", name: "Screenshot", kind: "image" },
      { id: "b", uri: "file:///clip.mov", name: "Video", kind: "video" },
    ]);
    useSupport.getState().submitReport("/chat");
    await settle();
    expect(useSupport.getState().sendError).toBe(oneScreenshot());

    useSupport.getState().resetReport();
    fake.files.set("file:///shot.gif", new TextEncoder().encode("GIF89a"));
    useSupport.getState().setReport({ text: "Once more" });
    useSupport.getState().addAttachments([{ id: "c", uri: "file:///shot.gif", name: "Screenshot", kind: "image" }]);
    useSupport.getState().submitReport("/chat");
    await settle();
    expect(useSupport.getState().sendError).toBe(screenshotNotImage());
    expect(fake.sent).toHaveLength(1);
  });

  it("a failed send is felt and said at once, in the words under the form", async () => {
    fake.answer = { ok: false, reason: "network" };
    useSupport.getState().setReport({ text: "The list jumped" });
    useSupport.getState().submitReport("/chat");
    await settle();
    const { sendError, sentReport } = useSupport.getState();
    expect(sentReport).toBeNull();
    expect(sendError).toBe("Can’t reach Sylo. Check your connection and try again.");
    expect(fake.haptics).toEqual(["error"]);
    expect(fake.said).toEqual([{ message: sendError, assertive: true }]);
  });

  it("says when the day's reports are used up, and when a send failed", async () => {
    fake.answer = { ok: false, reason: "limited" };
    useSupport.getState().setFeedback({ topic: "idea", text: "More hedgehogs" });
    useSupport.getState().submitFeedback();
    await settle();
    expect(useSupport.getState().sendError).toBe("You’ve sent a lot of reports today. Try again tomorrow.");
    fake.answer = { ok: false, reason: "failed" };
    useSupport.getState().submitFeedback();
    await settle();
    expect(useSupport.getState().sendError).toBe("That didn’t send. Try again in a moment.");
    expect(useSupport.getState().sentFeedback).toBeNull();
  });
});
