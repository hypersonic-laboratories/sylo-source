// Pure, no imports: node tests load it by relative path.
/**
 * Where a browser's login page sends someone who has no Sylo on a phone to scan with: the link host's own page (`/p`: the stores, for a phone), and
 * the download page (the desktop app, which signs in with an email and needs no phone). Both are the build's own environment's; a build with no link
 * host (a local one) offers the computer's alone, and one with neither offers nothing, so the page never shows a button with nowhere to go.
 */
export interface GetAppLinks {
  readonly phone?: string | undefined;
  readonly computer?: string | undefined;
}

export function getAppLinks(linkHost: string | undefined, downloadPage: string | undefined): GetAppLinks | undefined {
  const phone = linkHost === undefined || linkHost === "" ? undefined : `https://${linkHost}/p`;
  const computer = downloadPage === undefined || downloadPage === "" ? undefined : downloadPage;
  return phone === undefined && computer === undefined ? undefined : { phone, computer };
}
