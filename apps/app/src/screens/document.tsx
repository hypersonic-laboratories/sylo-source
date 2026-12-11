/** A document Sylo wrote, to read: src/features/chat/cards/artifacts/DocumentScreen.tsx. */
import { DocumentScreen } from "@/features/chat/cards/artifacts/DocumentScreen";
import { WindowTop } from "@/nav/WindowTop";
import { onOwnSky } from "@/ui/OwnSky";

// a transparent modal over the app on the web (a phone's browser, a window too narrow to dock it): on the sky or a picture it draws its own under it
export default onOwnSky(DocumentRoute, "document-sky", { web: true });

function DocumentRoute() {
  return (
    <WindowTop>
      <DocumentScreen />
    </WindowTop>
  );
}
