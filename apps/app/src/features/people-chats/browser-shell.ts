/**
 * Whether this build is a browser's web app, whose shell stands a chat with people in Chat's main column as the desktop window's does (the browser plan's
 * decision 4; ./desk-pane.ts). Never on a phone: browser-shell.web.ts is the web build's. The desktop window is a web build too, and says so itself
 * (nav/desktop `DESKTOP`).
 */
export const BROWSER_SHELL: boolean = false;
