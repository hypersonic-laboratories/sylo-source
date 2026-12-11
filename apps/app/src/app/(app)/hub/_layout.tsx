import { lateScreen } from "@/lazy/screen";

// a link straight to a page (/hub/page?id=…) still lands with the Hub's home beneath it, so Back never leaves the app
export const unstable_settings = { anchor: "index" };

export default lateScreen("(app)/hub/_layout");
