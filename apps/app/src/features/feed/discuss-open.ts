/** "Discuss" on a post: Chat comes forward with a message about it waiting in the composer, and the post over the composer as what it is about. Nothing is sent. */

import { t } from "@lingui/core/macro";
import { openInChat } from "@/features/things/handoff";

/** What Discuss puts in the composer: a plain message the person can send as it is or carry on from. The post itself is the reference over it. */
export const DISCUSS_DRAFT = () => t`I'd like to talk about this post.`;

export function discussPost(title: string) {
  openInChat(DISCUSS_DRAFT(), { kind: "post", label: title });
}
