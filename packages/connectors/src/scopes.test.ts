import { describe, expect, it } from "vitest";
import { permissionLevels } from "./definition.ts";
import { composioScopesSettingName } from "./entry.ts";
import { CONNECTORS } from "./providers.ts";
import { ENFORCED, grantProbe, judgeGrant, levelScopes, SCOPED, type ScopedGrant, scopeSetId, scopesHold, UNSCOPED } from "./scopes.ts";

const COMPOSIO = [...CONNECTORS.values()].filter((entry) => entry.composio !== undefined);

/**
 * What a read scope looks like, as a positive rule so that a scope nobody thought of (`incoming-webhook`, `commands`, `admin`, `workflow.steps:execute`) fails
 * closed: Slack's end `:read` or `:history`, or are `search:read.*` and `users:read.email`; Google's are the sign-in ones or end `.readonly`; Graph's are the sign-in ones, `offline_access`
 * and `*.Read`.
 */
const READ_ONLY = new Set(["openid", "email", "profile", "offline_access", "https://www.googleapis.com/auth/userinfo.email"]);
const READS = /(:read|:history|\.readonly|\.Read)$|:read\.[a-z]+$/u;
const isReadScope = (scope: string): boolean => READ_ONLY.has(scope) || READS.test(scope);

/** A scope that lets the holder change something, in any of the providers' spellings: what an act level's extra scopes are. */
const WRITES = /(^|[:._/-])(write|send|compose|modify|manage|delete|share|post|edit|insert)([:._/-]|$)|readwrite|\.events$|\.file$|^chat:|^users:write/iu;

describe("what a level of a Composio connection asks the provider for", () => {
  it("has a table, or a reason it has none, for every connector bound to Composio, and nothing else", () => {
    expect(COMPOSIO.length).toBeGreaterThan(10);
    for (const entry of COMPOSIO) {
      expect(Object.hasOwn(SCOPED, entry.id) !== Object.hasOwn(UNSCOPED, entry.id), `${entry.id} is in exactly one of SCOPED and UNSCOPED`).toBe(true);
    }
    const ids = new Set(COMPOSIO.map((entry) => entry.id));
    for (const id of [...Object.keys(SCOPED), ...Object.keys(UNSCOPED), ...ENFORCED]) {
      expect(ids.has(id), `${id} is a connector bound to Composio`).toBe(true);
    }
    for (const id of ENFORCED) {
      expect(Object.hasOwn(SCOPED, id), `${id} is enforced, so it has a table`).toBe(true);
    }
  });

  it("gives every level a binding offers its scopes, and no level it does not", () => {
    for (const entry of COMPOSIO) {
      const grant = SCOPED[entry.id];
      if (grant === undefined || entry.composio === undefined) {
        continue;
      }
      for (const level of permissionLevels) {
        const offered = entry.composio.levels.includes(level);
        expect(levelScopes(entry.id, level) !== undefined, `${entry.id} at ${level}`).toBe(offered);
      }
    }
  });

  it("asks for nothing that writes at read", () => {
    for (const [id, grant] of Object.entries(SCOPED)) {
      const read = grant.levels.read;
      expect(read, `${id} has a read level`).toBeDefined();
      expect(
        read?.filter((scope) => !isReadScope(scope)),
        `${id} read asks for a scope that is not a read scope`,
      ).toEqual([]);
    }
  });

  it("asks for everything of the level below at each level, and for more", () => {
    for (const [id, grant] of Object.entries(SCOPED)) {
      const sets = permissionLevels.flatMap((level) => {
        const scopes = grant.levels[level];
        return scopes === undefined ? [] : [{ level, scopes }];
      });
      for (const [at, { level, scopes }] of sets.entries()) {
        expect(new Set(scopes).size, `${id} at ${level} repeats a scope`).toBe(scopes.length);
        const below = sets[at - 1];
        if (below === undefined) {
          continue;
        }
        expect(scopes, `${id} at ${level} keeps what ${below.level} asks`).toEqual(expect.arrayContaining([...below.scopes]));
        expect(scopes.length, `${id} at ${level} asks for more than ${below.level}`).toBeGreaterThan(below.scopes.length);
      }
    }
  });

  it("tells a read scope from every other by the positive rule, so an unknown scope is refused", () => {
    for (const scope of ["channels:read", "im:history", "search:read.users", "https://www.googleapis.com/auth/gmail.readonly", "Mail.Read", "offline_access"]) {
      expect(isReadScope(scope), scope).toBe(true);
    }
    for (const scope of [
      "chat:write",
      "incoming-webhook",
      "commands",
      "admin",
      "workflow.steps:execute",
      "users:write",
      "Mail.ReadWrite",
      "https://mail.google.com/",
      "search:write",
    ]) {
      expect(isReadScope(scope), scope).toBe(false);
    }
  });

  it("asks Slack for user scopes that read, and for the four conversation lists the curated channel search needs", () => {
    const grant: ScopedGrant | undefined = SCOPED.slack;
    expect(grant?.field).toBe("user_scopes");
    expect(Object.keys(grant?.levels ?? {})).toEqual(["read", "act"]);
    for (const needed of ["channels:read", "groups:read", "im:read", "mpim:read"]) {
      expect(levelScopes("slack", "read")).toContain(needed);
    }
    // the scopes the owner's test found in Slack's authorize request under a sheet that said Read
    for (const wide of [
      "chat:write",
      "channels:write",
      "groups:write",
      "im:write",
      "files:write",
      "reactions:write",
      "users:write",
      "users.profile:write",
      "reminders:write",
      "calls:write",
    ]) {
      expect(levelScopes("slack", "read")).not.toContain(wide);
    }
  });

  it("holds back only the enforced connectors: every other one is offered at every level its binding has, with no var", () => {
    for (const entry of COMPOSIO) {
      for (const level of entry.composio?.levels ?? []) {
        expect(scopesHold(entry.id, level, undefined), `${entry.id} at ${level}`).toBe(!ENFORCED.has(entry.id));
      }
    }
  });

  it("gives Slack's act level the read scopes and then the ones that write, and every one it may ask for", () => {
    const read = levelScopes("slack", "read") ?? [];
    const act = levelScopes("slack", "act") ?? [];
    expect(act).toEqual(expect.arrayContaining([...read]));
    expect(act.filter((scope) => !read.includes(scope)).every((scope) => WRITES.test(scope) || scope === "remote_files:share")).toBe(true);
    for (const needed of ["chat:write", "channels:write", "reactions:write"]) {
      expect(act).toContain(needed);
    }
    // Composio's managed Slack app lists 47 user scopes in all, which is what the act level carries
    expect(act).toHaveLength(47);
  });

  it("judges a provider's own answer to a probe of the grant: within the level's table, wider than it, or unread", () => {
    const read = levelScopes("slack", "read") ?? [];
    const act = levelScopes("slack", "act") ?? [];
    const answer = (scopes: readonly string[] | undefined, body = '{"ok":true}', status = 200, truncated = false) => ({
      status,
      headers: scopes === undefined ? {} : { "x-oauth-scopes": scopes.join(", ") },
      text: body,
      truncated,
    });
    expect(grantProbe("slack")?.url).toBe("https://slack.com/api/auth.test");
    expect(grantProbe("gmail")).toBeUndefined();
    expect(judgeGrant("slack", "read", answer(read))).toBe("within");
    expect(judgeGrant("slack", "read", answer(read.slice(0, 3)))).toBe("within");
    expect(judgeGrant("slack", "read", answer([...read, "chat:write"]))).toBe("wide");
    expect(judgeGrant("slack", "read", answer(act))).toBe("wide");
    expect(judgeGrant("slack", "act", answer(act))).toBe("within");
    expect(judgeGrant("slack", "act", answer(read))).toBe("within");
    expect(judgeGrant("slack", "read", answer(read, '{"ok":true,"bot_id":"B1"}'))).toBe("bot");
    // the provider answered about the grant and states no scopes: a failed call, or a call that went through with no list
    for (const unread of [
      answer(undefined),
      answer([]),
      { ...answer(read), headers: { "x-oauth-scopes": " , , " } },
      answer(read, '{"ok":false,"error":"token_revoked"}'),
    ]) {
      expect(judgeGrant("slack", "read", unread)).toBe("unread");
    }
    // no usable answer, which says nothing of the grant: not a 200, truncated, not JSON, not the provider's object, or `ok` not said
    for (const unasked of [
      answer(read, "not json"),
      answer(read, "[]"),
      answer(read, "{}"),
      answer(read, '{"ok":"true"}'),
      answer(read, '{"ok":true}', 500),
      answer(read, '{"ok":true}', 429),
      answer(read, '{"ok":true}', 200, true),
    ]) {
      expect(judgeGrant("slack", "read", unasked)).toBe("unasked");
    }
    // a connector that is not held to a table has no probe, so nothing of it is judged
    expect(judgeGrant("gmail", "read", answer(["anything"]))).toBe("unasked");
    expect(judgeGrant("slack", "draft", answer(read))).toBe("unasked");
  });

  it("fingerprints a set of scopes whatever its order, and tells different sets apart", () => {
    expect(scopeSetId(["b", "a"])).toBe(scopeSetId(["a", "b", "a"]));
    expect(scopeSetId(["a", "b"])).not.toBe(scopeSetId(["a"]));
    expect(scopeSetId(["a"])).toMatch(/^[0-9a-f]{16}$/u);
    for (const [id, grant] of Object.entries(SCOPED)) {
      const prints = permissionLevels.flatMap((level) => (grant.levels[level] === undefined ? [] : [scopeSetId(grant.levels[level] ?? [])]));
      expect(new Set(prints).size, `${id}'s levels each have their own fingerprint`).toBe(prints.length);
    }
  });

  it("holds an enforced connector's level to the fingerprint, and another to nothing", () => {
    const right = scopeSetId(levelScopes("slack", "read") ?? []);
    expect(scopesHold("slack", "read", right)).toBe(true);
    expect(scopesHold("slack", "read", undefined)).toBe(false);
    expect(scopesHold("slack", "read", scopeSetId(["chat:write"]))).toBe(false);
    // each level holds to its own set: the read config cannot stand in for the act level, nor the reverse
    const act = scopeSetId(levelScopes("slack", "act") ?? []);
    expect(scopesHold("slack", "act", act)).toBe(true);
    expect(scopesHold("slack", "act", right)).toBe(false);
    expect(scopesHold("slack", "read", act)).toBe(false);
    expect(scopesHold("slack", "draft", right)).toBe(false);
    expect(scopesHold("notion", "read", undefined)).toBe(true);
    expect(composioScopesSettingName("slack", "read")).toBe("COMPOSIO_SCOPES_SLACK_READ");
    expect(composioScopesSettingName("google-calendar", "act")).toBe("COMPOSIO_SCOPES_GOOGLE_CALENDAR_ACT");
  });
});
