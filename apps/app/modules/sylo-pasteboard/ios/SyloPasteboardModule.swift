// A secret (a card number) put on the pasteboard so it ends there: UIPasteboard's own expiration date removes it after `seconds` even when Sylo
// is suspended or closed, and `localOnly` keeps it off Universal Clipboard, so no other device of the person's receives it. expo-clipboard has
// neither option. JavaScript passes the text and the time; nothing is kept here.
import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

public final class SyloPasteboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SyloPasteboard")

    // Replaces the pasteboard's items with `text` alone, local to this phone, expiring `seconds` from now.
    AsyncFunction("setSecret") { (text: String, seconds: Double) in
      let expires = Date().addingTimeInterval(max(1, seconds))
      UIPasteboard.general.setItems(
        [[UTType.plainText.identifier: text]],
        options: [.localOnly: true, .expirationDate: expires]
      )
    }.runOnQueue(.main)

    // Empties the pasteboard.
    AsyncFunction("clear") {
      UIPasteboard.general.items = []
    }.runOnQueue(.main)
  }
}
