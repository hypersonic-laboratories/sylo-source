/** The Hub's name as its page's large title, on a phone and on a wide window alike. The research preview tag is its apps' (./preview-tag.tsx), not the Hub's. */
import { T } from "./look";

export function HubTitle({ title }: { title: string }) {
  return (
    <T kind="large" accessibilityRole="header">
      {title}
    </T>
  );
}
