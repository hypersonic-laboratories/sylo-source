/**
 * Music's name for the app's one player: `audioSession()` in `@/audio/session`. Music's plays are counted into its library, its songs' covers shown, and a song that left the library
 * taken out of the queue, all set here.
 */
import { audioSession, engineMade, setPlaysSink, setSongCovers } from "@/audio/session";
import { covers } from "./covers";
import { music, useMusic } from "./data/store";
import { onSongsGone } from "./left";

setPlaysSink((ids) => music.played(ids));
setSongCovers(covers);
onSongsGone(useMusic, (isGone) => {
  if (engineMade()) {
    audioSession().leave(isGone);
  }
});

export { audioSession as musicEngine, engineMade } from "@/audio/session";
