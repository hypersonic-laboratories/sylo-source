/** The Code composer's own "+" is a wide window's (./CodePlus.web.tsx): a phone keeps the chat's "+" and its sheet. */
import type { AttachRoute } from "@/features/chat/attachments/state";
import type { SlashCommand } from "./slash-commands";

export interface CodePlusProps {
  route: AttachRoute | undefined;
  folders?: () => Promise<readonly string[]>;
  commands: readonly SlashCommand[];
  field: { current: unknown };
}

export function CodePlus(_props: CodePlusProps) {
  return null;
}
