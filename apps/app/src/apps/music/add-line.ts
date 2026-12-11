/** The line the add sheet shows, with what made it: a line made by the connection goes when the connection is back, any other stays until the next try. */
export type LineCause = "offline" | "no_connection" | "unavailable" | "too_big" | "limit_reached" | "progress" | "other";

export interface Line {
  readonly text: string;
  readonly cause: LineCause;
}

const CONNECTION: readonly LineCause[] = ["offline", "no_connection", "unavailable"];

/** The cause of a refusal code or a song's failure; a code that says nothing of the link or a cap is `other`. */
export function causeOf(code: string): LineCause {
  switch (code) {
    case "offline":
    case "no_connection":
    case "unavailable":
    case "limit_reached":
      return code;
    case "too_large":
    case "too_big":
      return "too_big";
    default:
      return "other";
  }
}

/** Whether `line` is cleared now: its cause is the connection and Music and Files can be reached again. */
export const clears = (line: Line, linkUp: boolean): boolean => linkUp && CONNECTION.includes(line.cause);
