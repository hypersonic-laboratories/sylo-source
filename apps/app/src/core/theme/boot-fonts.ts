/** The app's entry (index.ts) imports this first: the web's Inter is one family with real weights from the first frame (core/theme/inter-faces.ts). A no-op on the phones. */
import { INTER_FILES } from "./fonts.ts";
import { registerWebInter } from "./web-fonts.ts";

void registerWebInter(INTER_FILES);
