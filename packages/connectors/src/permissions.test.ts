// A connection's permissions beyond the spec's vectors: the classes a connector offers through each backend, a Composio grant covering a level
// whose auth config is its own, the device's fields read back as the check reads them, and a tool call held to the classes allowed.
import { describe, expect, test } from "vitest";
import { ComposioConnection, type ComposioService } from "./composio.ts";
import { checkConnector } from "./entry.ts";
import {
  allowedClasses,
  changePermissions,
  checkPermissionsAction,
  classTitle,
  coveredClasses,
  offeredClasses,
  PERMISSIONS_ACTION_VERSION,
  permissionsActionFields,
  permits,
} from "./permissions.ts";
import { connectorFor } from "./providers.ts";
import { FAKE_CONNECTOR } from "./testing.ts";

describe("the classes of a connection", () => {
  test("are its definition's levels for a native connection, and its binding's for a Composio one", () => {
    expect(offeredClasses(FAKE_CONNECTOR, "native")).toEqual(["read", "draft", "act"]);
    const calendar = connectorFor("google-calendar");
    expect(calendar === undefined ? [] : offeredClasses(calendar, "composio")).toEqual(["read", "act"]);
    expect(calendar === undefined ? ["none"] : offeredClasses(calendar, "native")).toEqual(["read", "act"]);
  });

  test("a Composio grant covers a level above its own when that level's auth config is the grant's", () => {
    const config = { read: "ac_1", draft: "ac_1", act: "ac_2" } as const;
    expect(coveredClasses(["read", "draft", "act"], "read", (cls) => config[cls] === "ac_1")).toEqual(["read", "draft"]);
    expect(coveredClasses(["read", "draft", "act"], "draft")).toEqual(["read", "draft"]);
  });

  test("a call goes through only for a class both allowed and covered", () => {
    const allowed = allowedClasses(["read", "draft", "act"], "draft", { allow: ["read", "act"], version: 4 });
    expect(allowed).toEqual({ allow: ["read", "act"], version: 4 });
    const covered = coveredClasses(["read", "draft", "act"], "draft");
    expect(["read", "draft", "act"].map((cls) => permits(allowed, covered, cls as "read" | "draft" | "act"))).toEqual([true, false, false]);
  });
});

describe("a change of permissions", () => {
  test("keeps the classes it doesn't touch when it lowers, and needs no approval", () => {
    const allowed = { allow: ["read", "draft"] as const, version: 2 };
    expect(changePermissions({ offered: ["read", "draft"], allowed, covered: ["read"], wanted: ["draft"], from: 2, signed: false })).toEqual({
      ok: true,
      raised: [],
      next: { allow: ["draft"], version: 3 },
    });
  });

  test("names what the device built for it, and nothing else", () => {
    const fields = permissionsActionFields(["read", "draft", "act"], ["read", "act"], 3, (cls) => `Can ${cls}`);
    const object = {
      kind: "app",
      connection: "conn-1",
      run: "perm-1",
      app: "gmail",
      tool: "gmail.permissions",
      version: PERMISSIONS_ACTION_VERSION,
      fields,
    };
    const input = {
      connector: "gmail",
      connection: "conn-1",
      request: "perm-1",
      offered: ["read", "draft", "act"] as const,
      wanted: ["read", "act"] as const,
      from: 3,
    };
    expect(checkPermissionsAction(object, input)).toBe(true);
    expect(
      checkPermissionsAction({ ...object, fields: fields.map((field) => ({ ...field, value: field.value === true ? "true" : field.value })) }, input),
    ).toBe(false);
    expect(checkPermissionsAction({ ...object, fields: [...fields].reverse() }, input)).toBe(false);
    expect(checkPermissionsAction({ ...object, connection: "conn-2" }, input)).toBe(false);
    expect(checkPermissionsAction(object, { ...input, from: 2 })).toBe(false);
  });
});

describe("an entry", () => {
  test("may not name a tool `<id>.permissions`, which a change of permissions is approved under", () => {
    const binding = FAKE_CONNECTOR.composio;
    const tools = [{ name: `${FAKE_CONNECTOR.id}.permissions`, tool: "EXAMPLE_TOOL", class: "read", output: "example-mail.list@1" }];
    const entry = { id: FAKE_CONNECTOR.id, name: FAKE_CONNECTOR.name, serves: FAKE_CONNECTOR.serves, composio: { ...binding, via: { kind: "tools", tools } } };
    expect(checkConnector(entry, [])).toEqual({ ok: false, code: "invalid_connector" });
  });
});

describe("a tool call", () => {
  test("runs only a tool of a class the connection allows, whatever its level says", async () => {
    const todoist = connectorFor("todoist");
    const binding = todoist?.composio;
    if (binding === undefined) {
      throw new Error("no Todoist binding");
    }
    const executed: string[] = [];
    const service: ComposioService = {
      proxy: () => Promise.reject(new Error("no proxy here")),
      execute: async (call) => {
        executed.push(call.tool);
        return { successful: true, data: {}, error: undefined };
      },
    };
    const view = { id: "conn-1", provider: "todoist", label: "Todoist", level: "act" as const, allow: ["read", "act"] as const };
    const account = { account: "ca_1", user: "user-1", auth: "ac_1" };
    const connection = new ComposioConnection(view, binding, account, service);
    const signal = new AbortController().signal;
    await connection.tool({ name: "todoist.tasks", version: binding.version, arguments: {} }, signal);
    await expect(connection.tool({ name: "todoist.add-task", version: binding.version, arguments: {} }, signal)).rejects.toMatchObject({
      code: "internal_error",
    });
    expect(executed).toEqual(["TODOIST_GET_ALL_TASKS"]);
  });
});

describe("a class's switch title", () => {
  test("names the switch as the Permissions panel does, by what the connector serves", () => {
    expect((["read", "draft", "act"] as const).map((cls) => classTitle(["mail"], cls))).toEqual(["Read your mail", "Write drafts", "Send email"]);
    expect(classTitle(["mail", "calendar"], "act")).toBe("Send email and add events");
    expect(classTitle(["calendar"], "act")).toBe("Add and change events");
    expect(classTitle([], "draft")).toBe("Add and change things");
    expect(classTitle([], "act")).toBe("Act for you");
  });
});
