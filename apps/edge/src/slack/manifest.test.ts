// The checked-in manifest is what the Slack app is made from, so the guard on what the app is subscribed to lives on it: the app receives direct
// messages and mentions and nothing else, which is what keeps unaddressed channel text from ever reaching us.

import { describe, expect, it } from "vitest";
import manifest from "./manifest.json" with { type: "json" };

describe("the Slack app's manifest", () => {
  it("subscribes to exactly the four events, and never to a channel's or group's messages", () => {
    expect([...manifest.settings.event_subscriptions.bot_events].sort()).toEqual(["app_mention", "app_uninstalled", "message.im", "tokens_revoked"]);
  });
  it("takes Slack's events over HTTP at the edge, not Socket Mode, and installs per workspace", () => {
    expect(manifest.settings.socket_mode_enabled).toBe(false);
    expect(manifest.settings.org_deploy_enabled).toBe(false);
    expect(manifest.settings.token_rotation_enabled).toBe(false);
    expect(manifest.settings.event_subscriptions.request_url).toBe("https://<EDGE>/slack/events");
  });
  it("asks for the scopes of the design and no email scope", () => {
    expect([...manifest.oauth_config.scopes.bot].sort()).toEqual(
      ["app_mentions:read", "channels:history", "chat:write", "chat:write.customize", "groups:history", "im:history", "reactions:write", "users:read"].sort(),
    );
    expect([...manifest.oauth_config.scopes.user].sort()).toEqual(["openid", "profile"]);
  });
});
