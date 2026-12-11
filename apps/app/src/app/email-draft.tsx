import { lateScreen } from "@/lazy/screen";
import { onOwnSky } from "@/ui/OwnSky";

// full screen over the app on an iPhone: on the sky or a picture it draws its own under it (ui/OwnSky.tsx)
export default onOwnSky(lateScreen("email-draft"), "email-draft-sky");
