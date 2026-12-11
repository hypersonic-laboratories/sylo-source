import { createElement } from "react";
import { View } from "react-native";

/**
 * The browser's own PDF viewer, filling the preview (an object URL of the staged file). It is an `object` of the type PDF, not a frame: a frame loads
 * whatever the address is, and a name that lied about its file would load as a page of this origin; an `object` of this type draws a PDF or nothing.
 */
export function PdfView({ uri, name }: { uri: string; name: string; onFail?: (message: string) => void }) {
  return (
    <View style={{ flex: 1 }}>
      {createElement("object", {
        data: uri,
        type: "application/pdf",
        title: name,
        "aria-label": name,
        style: { border: 0, width: "100%", height: "100%", flex: 1 },
      })}
    </View>
  );
}
