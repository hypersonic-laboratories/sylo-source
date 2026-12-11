(() => {
  ObjC.import("Foundation");
  ObjC.import("PDFKit");

  // NSUTF8StringEncoding, and the most characters of a document's text handed back: more than any result holds.
  const utf8 = 4;
  const most = 200000;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };

  // The text of the PDF at the path the host gives, read by PDFKit on this device. A file PDFKit can't open, or one locked with a password,
  // gives no text: the person opens that one themselves.
  const read = (path) => {
    const document = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(path));
    if (document.isNil() || document.isLocked) {
      return { no: "unreadable" };
    }
    const text = document.string;
    return { ok: text.isNil() ? "" : text.js.slice(0, most) };
  };

  try {
    return JSON.stringify(read(input().path));
  } catch {
    return JSON.stringify({ no: "failed" });
  }
})();
