/**
 * A page: an encyclopedia article. On the phone (and the web below pages mode) it's
 * src/features/mepedia/PageScreen.tsx; on the wide web, a full article with its masthead and its own
 * Share, History, Edit and Forget: src/features/mepedia/ArticleScreen.tsx.
 *
 * Dev (headless): /mepedia/maya · /mepedia/you · /mepedia/sam (a picture from memory) …
 * · ?open=<line> (that line's receipt) · ?edit=<line> · ?show=1 (sensitive lines shown)
 * · ?sections=all · ?autoplay=forget|page · ?y=<offset>|end · ?rm=1
 * · wide web: ?edit=1 · ?share=1 · ?forget=1 · ?cite=<n> · ?from=<id>
 */
import { ArticleScreen } from "@/features/mepedia/ArticleScreen";
import { PageScreen } from "@/features/mepedia/PageScreen";
import { useWideWeb } from "@/features/mepedia/useWide";

export default function MepediaPage() {
  return useWideWeb() ? <ArticleScreen /> : <PageScreen />;
}
