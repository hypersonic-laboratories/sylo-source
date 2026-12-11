//! A picture of a browser tab's page as it is now, for the panel to show in the page's place while a menu of the app covers it (the page is a web
//! view drawn over the app, so it steps aside then; the picture keeps it in sight, as the browser in the person's other app does). macOS asks WebKit
//! for a snapshot (`takeSnapshotWithConfiguration:completionHandler:`) and sends it as a JPEG's data address; elsewhere there is none, and the panel
//! shows the empty frame as before.

use tauri::Webview;

/// How long a snapshot may take before the panel goes on without one.
#[cfg(target_os = "macos")]
const WAIT: std::time::Duration = std::time::Duration::from_millis(1500);

/// `bytes` as base64 (the data address's body).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk.first().copied().unwrap_or(0), chunk.get(1).copied().unwrap_or(0), chunk.get(2).copied().unwrap_or(0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18u32, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(char::from(TABLE.get(usize::try_from((n >> shift) & 63).unwrap_or(0)).copied().unwrap_or(b'A')));
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code, reason = "WebKit's snapshot and AppKit's image encoding are Objective-C calls; each has its SAFETY comment")]
pub(crate) async fn take(view: &Webview) -> Option<String> {
    use std::sync::{Mutex, PoisonError, mpsc};

    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use objc2_web_kit::WKWebView;

    let (send, receive) = mpsc::channel::<Option<Vec<u8>>>();
    let send = Mutex::new(Some(send));
    view.with_webview(move |platform| {
        let pointer = platform.inner().cast::<WKWebView>();
        if pointer.is_null() {
            return;
        }
        // SAFETY: wry's WKWebView for this tab, alive for this call, which Tauri makes on the main thread.
        let web = unsafe { &*pointer };
        let done = block2::RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
            let jpeg = if image.is_null() {
                None
            } else {
                // SAFETY: WebKit hands a valid NSImage for the length of the completion handler.
                let image = unsafe { &*image };
                // SAFETY: AppKit's own encoding of an image it made: TIFF data, a bitmap of it, that bitmap as JPEG.
                unsafe {
                    image
                        .TIFFRepresentation()
                        .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                        .and_then(|bitmap| bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &NSDictionary::new()))
                }
                .map(|data| data.to_vec())
            };
            if let Some(send) = send.lock().unwrap_or_else(PoisonError::into_inner).take() {
                let _ = send.send(jpeg);
            }
        });
        // SAFETY: on the main thread, with no configuration (the visible page at its own size) and a handler WebKit calls once.
        unsafe { web.takeSnapshotWithConfiguration_completionHandler(None, &done) };
    })
    .ok()?;
    let bytes = tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(WAIT).ok().flatten()).await.ok()??;
    Some(format!("data:image/jpeg;base64,{}", base64(&bytes)))
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn take(_view: &Webview) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::base64;

    #[test]
    fn encodes_base64_with_its_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }
}
