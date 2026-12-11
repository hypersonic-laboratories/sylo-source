// The Durable Object's way to the door's poster (spec 3.4): the same install store, link store and token key the edge's door posts with, built from the
// Worker's own secrets, and `deskPoster`, the `postReply` the desk is given. Without the gateway's secrets there is no poster and a post is refused,
// which leaves it owed in the desk's outbox rather than lost.

import type { CompiledModule } from "@sylo/crypto";
import type { SlackBinding, SlackPost, SlackPosted } from "@sylo/slack/contract";
import { readInstallConfig, type SlackEnv } from "./config.ts";
import { backendLinkStore } from "./links.ts";
import { type MirrorDeps, postReply } from "./mirror.ts";
import { backendInstallStore, type SlackBackendEnv, slackBackend } from "./store.ts";

/** What the desk calls on the door: one post for one binding of this Sylo. */
export type SlackPostReply = (binding: SlackBinding, post: SlackPost) => Promise<SlackPosted>;

/** The poster's dependencies from the Worker's secrets, or undefined while the backend, the gateway's key or the install secrets are missing. */
export function mirrorDepsOf(env: SlackBackendEnv & SlackEnv, module: CompiledModule): MirrorDeps | undefined {
  const backend = slackBackend(env, module);
  const install = readInstallConfig(env);
  if (backend === undefined || install === undefined) {
    return undefined;
  }
  return { links: backendLinkStore(backend), installs: { store: backendInstallStore(backend), tokenKey: install.tokenKey } };
}

/** The desk's `postReply`: the door's `postReply(deps, account, binding, post)` for this Sylo's own account. Refuses (so the post stays owed) when it cannot post. */
export function deskPoster(mirror: () => MirrorDeps | undefined, account: () => string | undefined): SlackPostReply {
  return (binding, post) => {
    const deps = mirror();
    const own = account();
    if (deps === undefined || own === undefined) {
      return Promise.reject(new Error("the Slack door is not configured for this Sylo"));
    }
    return postReply(deps, own, binding, post);
  };
}
