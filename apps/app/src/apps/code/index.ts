/**
 * Remote, the app: your coding sessions on your computers, from any of your devices. The routes (`/code`, `/code/<id>`, `/code/new`, `/code/settings`)
 * mount the layout and the screens; nothing else reaches in (the registry and the record are the core's doors, apps spec rule 3). The sessions are listed in
 * the app's sidebar (the layout provides them, nav/app-sidebar.ts).
 */
export { CodeLayout } from "./CodeApp";
export { CodeScreen, NewScreen } from "./CodeScreen";
export { SettingsScreen } from "./SettingsScreen";
