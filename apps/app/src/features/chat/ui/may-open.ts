/** Whether a link is one a coding session's words may open (./AskBeforeOpening): any http or https address, localhost, an IP address, a port and a query included. */
export function mayOpen(href: string): boolean {
  return /^https?:\/\//i.test(href);
}
