//! Installed apps as the system shows them: the name it gives an app, and its icon, 64 points square, drawn at twice that for Retina screens
//! and sent to the page as a PNG `data:` address. Only an app that declares exactly the bundle id asked for counts as installed.

#![allow(unsafe_code)]

use std::collections::HashMap;
use std::ffi::c_char;
use std::ptr;
use std::sync::{Arc, Mutex, PoisonError};

use objc2::encode::{Encode, Encoding};
use objc2::msg_send;
use objc2::rc::{Allocated, Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject};
use objc2_app_kit::{NSImage, NSWorkspace};
use objc2_foundation::{NSData, NSDictionary, NSFileManager, NSString};
use tauri::AppHandle;

use super::super::commands::App;

const POINTS: f64 = 64.0;
const PIXELS: isize = 128;
// The longest name a confirmation shows for an app.
const MAX_NAME: usize = 64;
// AppKit's NSCompositingOperationSourceOver and NSBitmapImageFileTypePNG.
const SOURCE_OVER: usize = 2;
const PNG: usize = 4;

#[repr(C)]
#[derive(Clone, Copy)]
#[allow(dead_code, reason = "AppKit reads the fields")]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
#[allow(dead_code, reason = "AppKit reads the fields")]
struct Size {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
#[allow(dead_code, reason = "AppKit reads the fields")]
struct Rect {
    origin: Point,
    size: Size,
}

// SAFETY: laid out as CGPoint is on 64-bit macOS, two doubles, under its encoding.
unsafe impl Encode for Point {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

// SAFETY: laid out as CGSize is on 64-bit macOS, two doubles, under its encoding.
unsafe impl Encode for Size {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

// SAFETY: laid out as CGRect is on 64-bit macOS, a CGPoint then a CGSize, under its encoding.
unsafe impl Encode for Rect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
}

/// Each app's name and icon, or `None` for one that isn't installed, read on the main thread. `cache` keeps them by the app's path.
pub fn apps(handle: &AppHandle, apps: &[String], cache: &Arc<Mutex<HashMap<String, App>>>) -> Vec<Option<App>> {
    let ids = apps.to_vec();
    let cache = Arc::clone(cache);
    super::on_main(handle, move |_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let files = NSFileManager::defaultManager();
        Some(ids.iter().map(|id| app(&workspace, &files, id, &cache)).collect())
    })
    .unwrap_or_else(|| vec![None; apps.len()])
}

fn app(workspace: &NSWorkspace, files: &NSFileManager, id: &str, cache: &Mutex<HashMap<String, App>>) -> Option<App> {
    let url = workspace.URLForApplicationWithBundleIdentifier(&NSString::from_str(id))?;
    // The system finds an app by its id loosely; the settings compare ids exactly.
    if super::picker::bundle_id(&url)? != id {
        return None;
    }
    let path = url.path()?;
    let key = path.to_string();
    if let Some(found) = cache.lock().unwrap_or_else(PoisonError::into_inner).get(&key) {
        return Some(found.clone());
    }
    let found = App { name: name(&files.displayNameAtPath(&path).to_string())?, icon: png(&workspace.iconForFile(&path)).map(|png| data_address(&png)) };
    cache.lock().unwrap_or_else(PoisonError::into_inner).insert(key, found.clone());
    Some(found)
}

/// The name Finder shows for the folder at `path`, such as a disk's own name, for a confirmation to say how much a broad folder covers.
pub fn folder(path: &str) -> Option<String> {
    autoreleasepool(|_| name(&NSFileManager::defaultManager().displayNameAtPath(&NSString::from_str(path)).to_string()))
}

// The name Finder shows, without ".app", on one line and not too long for a confirmation.
fn name(shown: &str) -> Option<String> {
    let shown = shown.strip_suffix(".app").unwrap_or(shown);
    let name: String = shown.chars().map(|char| if char.is_control() { ' ' } else { char }).take(MAX_NAME).collect();
    Some(name.trim().to_owned()).filter(|name| !name.is_empty())
}

// Draws `image` into a bitmap of PIXELS square, 64 points, and gives it as a PNG.
fn png(image: &NSImage) -> Option<Vec<u8>> {
    let reps = AnyClass::get(c"NSBitmapImageRep")?;
    let contexts = AnyClass::get(c"NSGraphicsContext")?;
    let space = NSString::from_str("NSDeviceRGBColorSpace");
    let none = NSDictionary::<NSString, AnyObject>::new();
    let bounds = Rect { origin: Point { x: 0.0, y: 0.0 }, size: Size { width: POINTS, height: POINTS } };
    // AppKit's NSZeroRect, which draws the whole image.
    let whole = Rect { origin: Point { x: 0.0, y: 0.0 }, size: Size { width: 0.0, height: 0.0 } };
    // SAFETY: each message is sent to a class or an object of that class, with its arguments' types as AppKit declares them; the bitmap
    // allocates its own pixels (no planes passed), and the graphics state saved here is restored before the block ends.
    unsafe {
        let rep: Allocated<AnyObject> = msg_send![reps, alloc];
        let rep: Option<Retained<AnyObject>> = msg_send![
            rep,
            initWithBitmapDataPlanes: ptr::null_mut::<*mut c_char>(),
            pixelsWide: PIXELS,
            pixelsHigh: PIXELS,
            bitsPerSample: 8isize,
            samplesPerPixel: 4isize,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: &*space,
            bytesPerRow: 0isize,
            bitsPerPixel: 0isize
        ];
        let rep = rep?;
        let _: () = msg_send![&rep, setSize: bounds.size];
        let context: Option<Retained<AnyObject>> = msg_send![contexts, graphicsContextWithBitmapImageRep: &*rep];
        let context = context?;
        let _: () = msg_send![contexts, saveGraphicsState];
        let _: () = msg_send![contexts, setCurrentContext: &*context];
        let _: () = msg_send![image, drawInRect: bounds, fromRect: whole, operation: SOURCE_OVER, fraction: 1.0f64];
        let _: () = msg_send![&context, flushGraphics];
        let _: () = msg_send![contexts, restoreGraphicsState];
        let data: Option<Retained<NSData>> = msg_send![&rep, representationUsingType: PNG, properties: &*none];
        data.map(|data| data.to_vec())
    }
}

fn data_address(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", base64(png))
}

// Standard base64 with padding (RFC 4648, section 4), as a `data:` address takes it.
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let group = chunk.iter().enumerate().fold(0u32, |group, (index, byte)| group | (u32::from(*byte) << (16 - 8 * index)));
        for index in 0..4 {
            if index <= chunk.len() {
                text.push(char::from(ALPHABET[(group >> (18 - 6 * index)) as usize & 63]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSFileManager, NSString};

    use super::{app, base64, folder, name, png};

    #[test]
    fn an_app_by_its_exact_id_with_a_64_point_icon() {
        let workspace = NSWorkspace::sharedWorkspace();
        let files = NSFileManager::defaultManager();
        let cache = Mutex::new(HashMap::new());
        let finder = app(&workspace, &files, "com.apple.finder", &cache).expect("Finder is installed");
        assert_eq!(finder.name, "Finder");
        assert_eq!(app(&workspace, &files, "COM.APPLE.FINDER", &cache), None, "only the exact id");
        assert_eq!(app(&workspace, &files, "com.example.not-installed", &cache), None);
        let icon = png(&workspace.iconForFile(&NSString::from_str("/System/Library/CoreServices/Finder.app"))).expect("an icon");
        assert_eq!(&icon[..8], b"\x89PNG\r\n\x1a\n");
        // The header's width and height: 128 pixels, 64 points at twice the density.
        assert_eq!((&icon[16..20], &icon[20..24]), (&128u32.to_be_bytes()[..], &128u32.to_be_bytes()[..]));
        assert!(finder.icon.is_some_and(|icon| icon.starts_with("data:image/png;base64,iVBORw0KGgo")));
    }

    #[test]
    fn a_folder_by_the_name_finder_shows() {
        assert!(folder("/Applications").is_some_and(|name| !name.is_empty() && !name.contains('/')));
        assert!(folder("/Volumes").is_some_and(|name| !name.contains('/')));
    }

    #[test]
    fn base64_as_rfc_4648_gives_it() {
        for (bytes, text) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(base64(bytes.as_bytes()), text, "{bytes}");
        }
        assert_eq!(base64(&[0xff, 0xfe, 0x00]), "//4A");
    }

    #[test]
    fn names_on_one_line() {
        assert_eq!(name("Mail.app").as_deref(), Some("Mail"));
        assert_eq!(name("Notes").as_deref(), Some("Notes"));
        assert_eq!(name("Two\nLines").as_deref(), Some("Two Lines"));
        assert_eq!(name(" .app").as_deref(), None);
        assert_eq!(name(&"x".repeat(100)).map(|name| name.len()), Some(64));
    }
}
