/**
 * Export (web): a real `.md` file. Phones that can share files (Safari on iOS, Chrome on Android) get
 * their share sheet with the file; everywhere else the file downloads. Same API as share.ts.
 */
export type ShareResult = "shared" | "downloaded" | "dismissed";

export async function shareMarkdown(text: string, file: string): Promise<ShareResult> {
  const doc = new File([text], file, { type: "text/markdown;charset=utf-8" });
  // why only coarse pointers: desktop Chrome and Edge also have navigator.share, but a desktop share
  // sheet is the wrong answer to "export"; there a download is
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && typeof navigator.canShare === "function" && navigator.canShare({ files: [doc] })) {
    try {
      await navigator.share({ files: [doc], title: file });
      return "shared";
    } catch (e) {
      // the person closed the sheet: nothing to do. Anything else falls through to a download
      if (e instanceof DOMException && e.name === "AbortError") return "dismissed";
    }
  }
  const url = URL.createObjectURL(doc);
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "downloaded";
}
