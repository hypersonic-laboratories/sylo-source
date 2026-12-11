(() => {
  ObjC.import("Foundation");
  ObjC.import("Vision");

  // NSUTF8StringEncoding, and VNRequestTextRecognitionLevelAccurate.
  const utf8 = 4;
  const accurate = 0;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };

  // The bridge gives a whole number as text.
  const count = (items) => Number(items.count);

  // Each line the system's text recognition finds in the picture, with its box as parts of the picture from its bottom left corner.
  const recognize = (path) => {
    const request = $.VNRecognizeTextRequest.alloc.init;
    request.setRecognitionLevel(accurate);
    request.setUsesLanguageCorrection(true);
    const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(path), $.NSDictionary.dictionary);
    if (!handler.performRequestsError($.NSArray.arrayWithObject(request), null)) {
      return { no: "failed" };
    }
    const found = request.results;
    const lines = [];
    for (let at = 0; !found.isNil() && at < count(found); at += 1) {
      const seen = found.objectAtIndex(at);
      const best = seen.topCandidates(1);
      if (count(best) > 0) {
        const box = seen.boundingBox;
        lines.push({ text: best.objectAtIndex(0).string.js, x: box.origin.x, y: box.origin.y, width: box.size.width, height: box.size.height });
      }
    }
    return { ok: lines };
  };

  try {
    return JSON.stringify(recognize(input().path));
  } catch {
    return JSON.stringify({ no: "failed" });
  }
})();
