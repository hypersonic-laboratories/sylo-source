/** Music's name for the app's one player: `audioSession()` in `@/audio/session`. Music's plays are counted into its library and its songs' covers shown, both set here. */
import { setPlaysSink, setSongCovers } from "@/audio/session";
import { covers } from "./covers";
import { music } from "./data/store";

setPlaysSink((ids) => music.played(ids));
setSongCovers(covers);

export { audioSession as musicEngine, engineMade } from "@/audio/session";
