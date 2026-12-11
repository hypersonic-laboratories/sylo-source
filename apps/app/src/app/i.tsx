/**
 * Where a person's invite link opens the app (`https://<link host>/i#…`, the people spec, rules 21 and 22). The link was read before the router
 * saw it (+native-intent.ts) and its fragment dropped: the screen says what it read as, that invites are coming, and offers a paste.
 */
import { InviteLinkScreen } from "@/features/people/InviteLinkScreen";

export default function PersonInviteLink() {
  return <InviteLinkScreen kind="person" />;
}
