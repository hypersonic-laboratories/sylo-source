// The link store over the backend (rule 219): the edge's side of `slack_links`, through the gateway's own service key like the install store. The only
// way from a Slack identity to an account is `find`, which asks the backend for the row of exactly this workspace and this Slack user.

import type { SlackBackend } from "./store.ts";

/** The account a link names, as the backend's link row holds it. */
export interface LinkedAccount {
  /** The account id: base64url of 32 bytes, the Sylo's own name is `<account>.main`. */
  readonly account: string;
  readonly slackName: string;
}

/** What the Slack half of a link holds: what Slack's verified ID token said. */
export interface SlackHalf {
  readonly teamId: string;
  readonly slackUser: string;
  readonly slackName: string;
  readonly teamName: string;
}

export interface LinkStore {
  /** The link of this workspace's Slack user, while there is one. Never by anything but the composite key. */
  find(teamId: string, slackUser: string): Promise<LinkedAccount | undefined>;
  /** The label of the account a live state is for (and only that), or undefined when the state is spent, expired or burned. */
  label(stateHash: string): Promise<string | undefined>;
  /** Checks the one-time code typed on the start page: `ok`, `wrong` (counted, five burn the state), or `gone` (spent, expired, burned or unknown). */
  verify(stateHash: string, code: string): Promise<"ok" | "wrong" | "gone">;
  /** Stores the Slack half under a link state's hash: true once, for a state that is live and has no half. */
  putHalf(stateHash: string, half: SlackHalf): Promise<boolean>;
  /** Deletes every link of one workspace and no other's. */
  removeTeam(teamId: string): Promise<void>;
}

const ACCOUNT = /^[A-Za-z0-9_-]{43}$/u;

/** The `LinkStore` over the backend's Slack link routes. */
export function backendLinkStore(backend: SlackBackend): LinkStore {
  return {
    async find(teamId, slackUser) {
      const { link } = await backend.call("GET", `/v1/slack/links/${teamId}/${slackUser}`);
      if (typeof link !== "object" || link === null) {
        return undefined;
      }
      const { account, slack_name: slackName } = link as Record<string, unknown>;
      return typeof account === "string" && ACCOUNT.test(account) && typeof slackName === "string" ? { account, slackName } : undefined;
    },
    async label(stateHash) {
      const { label } = await backend.call("GET", `/v1/slack/link-states/${stateHash}`);
      return typeof label === "string" && label.length <= 320 ? label : undefined;
    },
    async verify(stateHash, code) {
      const answer = await backend.call("POST", `/v1/slack/link-states/${stateHash}/verify`, { code });
      if (answer.verified === true) {
        return "ok";
      }
      return answer.burned === true ? "gone" : "wrong";
    },
    async putHalf(stateHash, half) {
      const answer = await backend.call("PUT", `/v1/slack/link-states/${stateHash}/half`, {
        team_id: half.teamId,
        slack_user_id: half.slackUser,
        slack_name: half.slackName,
        team_name: half.teamName,
      });
      return answer.stored === true;
    },
    async removeTeam(teamId) {
      await backend.call("DELETE", `/v1/slack/links/${teamId}`);
    },
  };
}
