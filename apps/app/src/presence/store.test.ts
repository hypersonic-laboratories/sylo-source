import { describe, expect, it } from "vitest";
import { usePresence } from "./store";

describe("the presence snapshot", () => {
  it("stays the same object when a patch changes nothing, so nothing that shows it renders again", () => {
    usePresence.getState().setSnapshot({ agentName: "Sylo", activity: { label: "Reading example.com", reading: true }, repliedAt: 5 });
    const before = usePresence.getState().snapshot;
    usePresence.getState().setSnapshot({ agentName: "Sylo", activity: { label: "Reading example.com", reading: true }, repliedAt: 5 });
    expect(usePresence.getState().snapshot).toBe(before);
  });

  it("takes a patch that changes something, nested or not", () => {
    usePresence.getState().setSnapshot({ activity: { label: "Reading example.com", reading: true }, repliedAt: 5 });
    const before = usePresence.getState().snapshot;
    usePresence.getState().setSnapshot({ activity: { label: "Reading example.com", reading: false } });
    expect(usePresence.getState().snapshot).not.toBe(before);
    expect(usePresence.getState().snapshot.activity).toEqual({ label: "Reading example.com", reading: false });
    usePresence.getState().setSnapshot({ repliedAt: 6, activity: null });
    expect(usePresence.getState().snapshot).toMatchObject({ repliedAt: 6, activity: null });
  });
});
