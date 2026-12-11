// A log line's `event` member is always the event's name: log queries and every reader of the lines find an event by it.
import { isDiagnosticsFieldValue } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { idsField, type LogFields, logEvent, logLine } from "./log.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("log lines", () => {
  it("writes the event's name first, then its fields in the order given", () => {
    expect(logLine("home.tunnel", { step: "open", minor: 26, ok: true, code: undefined })).toBe('{"event":"home.tunnel","step":"open","minor":26,"ok":true}');
  });

  it("refuses a field named event in the type", () => {
    // @ts-expect-error a field named `event` would replace the event's name
    const line = logLine("home.channel", { event: "open" });
    expect(JSON.parse(line).event).toBe("home.channel");
  });

  it("keeps the name when a field named event gets past the type, and writes the field as event_field", () => {
    const fields = { event: "state", state: "online" } as unknown as LogFields;
    expect(logLine("home.tunnel", fields)).toBe('{"event":"home.tunnel","state":"online","event_field":"state"}');
  });

  it("logs one line for each event, as logLine writes it", () => {
    const written = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logEvent("home.move", { step: "ready", parts: 3 });
    logEvent("home.move", { event: "moving" } as unknown as LogFields);
    expect(written.mock.calls).toEqual([['{"event":"home.move","step":"ready","parts":3}'], ['{"event":"home.move","event_field":"moving"}']]);
  });
});

describe("note ids on a log line", () => {
  // Breaks if the ids are logged in a shape the record can't keep (a comma list, an empty string, past 64 characters): the record and Workers Logs would then differ.
  it("are numbers apart by spaces, as many whole ones as 64 characters hold, and no field when there are none", () => {
    expect(idsField([])).toEqual({});
    expect(idsField([45, 112, 43])).toEqual({ ids: "45 112 43" });
    const many = Array.from({ length: 40 }, (_, at) => 1000 + at);
    const field = idsField(many).ids ?? "";
    expect(field.length).toBeLessThanOrEqual(64);
    expect(field.split(" ")).toEqual(many.slice(0, 13).map(String));
    expect(isDiagnosticsFieldValue(field)).toBe(true);
  });
});
