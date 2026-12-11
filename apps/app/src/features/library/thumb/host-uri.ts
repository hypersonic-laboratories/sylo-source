import { base64 } from "../../../ui/pageDocument";

import { type ThumbJob, thumbHostDocument } from "./host";

/** The native thumbnailer host as a data: address (UTF-8, base64): a document of an opaque origin, with its one job in it. */
export function thumbHostUri(job: ThumbJob): string {
  return `data:text/html;charset=utf-8;base64,${base64(new TextEncoder().encode(thumbHostDocument(job)))}`;
}
