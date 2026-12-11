// The person's own birthday from their Personal Info, for the one place outside Settings that draws it: their own Mepedia page, whose box takes it from
// here and not from a fact (client protocol, rule 832). Reads the list once when nothing has read it yet; none while it is out or cannot be read.
import { useEffect } from "react";

import { ownBirthday } from "./model";
import { useDetails } from "./store";

export function useOwnBirthday(): string | undefined {
  const details = useDetails((state) => state.details);
  const status = useDetails((state) => state.status);
  useEffect(() => {
    if (status === "idle") void useDetails.getState().load();
  }, [status]);
  return ownBirthday(details);
}
