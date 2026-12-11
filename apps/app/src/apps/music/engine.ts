/** Music's name for the app's one player: `audioSession()` in `@/audio/session`. Music's plays are counted into its library, set here as the session's sink. */
import { setPlaysSink } from "@/audio/session";
import { music } from "./data/store";

setPlaysSink((ids) => music.played(ids));

export { audioSession as musicEngine, engineMade } from "@/audio/session";
