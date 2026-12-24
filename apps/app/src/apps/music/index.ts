/**
 * Music, the app: the person's own songs, playlists and favourites, and songs your Sylo makes from words. The routes (`/music`, `/music/album/<key>`,
 * `/music/artist/<name>`, `/music/playlist/<id>`, `/music/now`, and the sheets `make`, `add` and `song/<id>`) mount these; nothing else reaches in (the
 * registry and the record are the core's doors, apps spec rule 3).
 */
export { AddSheet } from "./AddSheet";
export { useMusicCoversSeed } from "./dev-covers";
export { useMusicDevSeed } from "./dev-seed";
export { LibraryScreen } from "./LibraryScreen";
export { ListScreen } from "./ListScreen";
export { MakeSheet } from "./MakeSheet";
export { MusicLayout } from "./MusicApp";
export { NowPlayingScreen } from "./NowPlayingScreen";
export { SongSheet } from "./SongSheet";
