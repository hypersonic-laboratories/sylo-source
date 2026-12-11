/**
 * Where a group's invite link opens the app (`https://<link host>/g#…`, reserved by the people spec's rule 21): groups are coming, and the
 * screen says so. Nothing after the `#` is read (rule 23).
 */
import { InviteLinkScreen } from "@/features/people/InviteLinkScreen";

export default function GroupInviteLink() {
  return <InviteLinkScreen kind="group" />;
}
