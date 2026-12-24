//! The Mac's keys: P-256 keys in the Secure Enclave, through Security.framework, as the iPhone's key module makes them
//! (`modules/sylo-keys/ios`), in the data-protection Keychain under this build's own access group, so a staging build's and a production
//! build's never meet. A background key is usable after the first unlock with no prompt; a biometric key is bound to the current Touch ID
//! set; a passcode key opens with Touch ID or the Mac's password; a vault key answers ECDH. Blobs are generic-password items, this Mac only
//! and never synchronized, so neither iCloud Keychain nor Migration Assistant carries them.
//!
//! The check is the system's own sheet, over the window, with the page's words: an `LAContext` with the prompt as its reason, which a hold
//! evaluates once for an approval's two signatures. A Mac without a Secure Enclave keeps the same items as software keys in the Keychain
//! (its device marked `soft`), with the Mac's password as the check. A build without the entitlement for the data-protection Keychain (one
//! signed without a provisioning profile: ad hoc, Apple Development, CI's) can't keep items there at all: it keeps software keys in files
//! (`soft`), checks the person with `LAContext`'s password-or-Touch ID policy, and its device is marked `dev`, which production refuses.
//!
//! Each declaration below is as Security.framework's SecItem.h, SecKey.h, SecAccessControl.h and SecBase.h, and LocalAuthentication's
//! LAContext.h, LAError.h and LAPublicDefines.h give it; the tests check the Objective-C messages against the runtime's own signatures.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::path::PathBuf;
use std::ptr::{self, NonNull};
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFData;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::error::{CFError, CFErrorRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2_foundation::{NSError, NSString};
use zeroize::Zeroizing;

use super::moving::Moving;
use super::soft::{Presence, SoftKeys};
use super::{Biometrics, Checked, Level, Made, Purpose, Refusal, Store};

type OsStatus = i32;
type SecRef = *const c_void;
type CFAllocatorRef = *const c_void;
type CFIndex = isize;
type CFTypeID = usize;

// SAFETY: Security's declarations, as SecItem.h, SecKey.h, SecAccessControl.h, SecBase.h and SecCode.h give them. Every function named `*Create*` or
// `*Copy*` gives a reference the caller owns (the create rule); the constants are CFStrings Security keeps for the process's life.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecClass: CFStringRef;
    static kSecClassKey: CFStringRef;
    static kSecClassGenericPassword: CFStringRef;
    static kSecAttrApplicationTag: CFStringRef;
    static kSecAttrKeyType: CFStringRef;
    static kSecAttrKeyTypeECSECPrimeRandom: CFStringRef;
    static kSecAttrKeyClass: CFStringRef;
    static kSecAttrKeyClassPrivate: CFStringRef;
    static kSecAttrKeyClassPublic: CFStringRef;
    static kSecAttrKeySizeInBits: CFStringRef;
    static kSecAttrTokenID: CFStringRef;
    static kSecAttrTokenIDSecureEnclave: CFStringRef;
    static kSecAttrIsPermanent: CFStringRef;
    static kSecAttrAccessControl: CFStringRef;
    static kSecAttrLabel: CFStringRef;
    static kSecAttrService: CFStringRef;
    static kSecAttrAccount: CFStringRef;
    static kSecAttrAccessible: CFStringRef;
    static kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: CFStringRef;
    static kSecAttrAccessibleWhenUnlockedThisDeviceOnly: CFStringRef;
    static kSecAttrSynchronizable: CFStringRef;
    static kSecPrivateKeyAttrs: CFStringRef;
    static kSecReturnRef: CFStringRef;
    static kSecReturnData: CFStringRef;
    static kSecReturnAttributes: CFStringRef;
    static kSecMatchLimit: CFStringRef;
    static kSecMatchLimitOne: CFStringRef;
    static kSecUseAuthenticationContext: CFStringRef;
    static kSecUseDataProtectionKeychain: CFStringRef;
    static kSecValueData: CFStringRef;
    static kSecKeyAlgorithmECDSASignatureMessageX962SHA256: CFStringRef;
    static kSecKeyAlgorithmECDHKeyExchangeStandard: CFStringRef;
    fn SecItemCopyMatching(query: CFDictionaryRef, result: *mut CFTypeRef) -> OsStatus;
    fn SecItemAdd(attributes: CFDictionaryRef, result: *mut CFTypeRef) -> OsStatus;
    fn SecItemUpdate(query: CFDictionaryRef, attributes: CFDictionaryRef) -> OsStatus;
    fn SecItemDelete(query: CFDictionaryRef) -> OsStatus;
    fn SecKeyCreateRandomKey(parameters: CFDictionaryRef, error: *mut CFErrorRef) -> SecRef;
    fn SecKeyCopyPublicKey(key: SecRef) -> SecRef;
    fn SecKeyCopyExternalRepresentation(key: SecRef, error: *mut CFErrorRef) -> CFTypeRef;
    fn SecKeyCreateSignature(key: SecRef, algorithm: CFStringRef, data: CFTypeRef, error: *mut CFErrorRef) -> CFTypeRef;
    fn SecKeyCreateWithData(data: CFTypeRef, attributes: CFDictionaryRef, error: *mut CFErrorRef) -> SecRef;
    fn SecKeyCopyKeyExchangeResult(key: SecRef, algorithm: CFStringRef, public: SecRef, parameters: CFDictionaryRef, error: *mut CFErrorRef) -> CFTypeRef;
    fn SecKeyGetTypeID() -> CFTypeID;
    fn SecAccessControlCreateWithFlags(allocator: CFAllocatorRef, protection: CFTypeRef, flags: usize, error: *mut CFErrorRef) -> SecRef;
    fn SecAccessControlGetTypeID() -> CFTypeID;
    static kSecCodeInfoTeamIdentifier: CFStringRef;
    fn SecCodeCopySelf(flags: u32, code: *mut SecRef) -> OsStatus;
    fn SecCodeCopyStaticCode(code: SecRef, flags: u32, static_code: *mut SecRef) -> OsStatus;
    fn SecCodeCopySigningInformation(code: SecRef, flags: u32, information: *mut CFDictionaryRef) -> OsStatus;
}

// SAFETY: CoreFoundation's own, as CFBase.h gives it.
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFGetTypeID(object: CFTypeRef) -> CFTypeID;
}

// SAFETY: LocalAuthentication's, as LAError.h gives it: the error domain of its errors, an NSString kept for the process's life. Naming it
// links the framework, whose class LAContext the messages below reach.
#[link(name = "LocalAuthentication", kind = "framework")]
unsafe extern "C" {
    static LAErrorDomain: *const AnyObject;
}

// SecBase.h's statuses.
const ERR_SEC_SUCCESS: OsStatus = 0;
const ERR_SEC_USER_CANCELED: OsStatus = -128;
const ERR_SEC_AUTH_FAILED: OsStatus = -25_293;
const ERR_SEC_DUPLICATE_ITEM: OsStatus = -25_299;
const ERR_SEC_ITEM_NOT_FOUND: OsStatus = -25_300;
const ERR_SEC_INTERACTION_NOT_ALLOWED: OsStatus = -25_308;
// SecAccessControl.h's flags (a CFOptionFlags, an unsigned long).
const USER_PRESENCE: usize = 1 << 0;
const BIOMETRY_CURRENT_SET: usize = 1 << 3;
const PRIVATE_KEY_USAGE: usize = 1 << 30;
// LAPublicDefines.h: the policies (LAPolicy, an NSInteger), the key-signing operation (LAAccessControlOperation) and the errors' codes.
const POLICY_BIOMETRICS: isize = 1;
const POLICY_OWNER: isize = 2;
const OPERATION_USE_KEY_SIGN: isize = 3;
const LA_AUTHENTICATION_FAILED: isize = -1;
const LA_USER_CANCEL: isize = -2;
const LA_USER_FALLBACK: isize = -3;
const LA_SYSTEM_CANCEL: isize = -4;
const LA_PASSCODE_NOT_SET: isize = -5;
const LA_BIOMETRY_NOT_AVAILABLE: isize = -6;
const LA_BIOMETRY_NOT_ENROLLED: isize = -7;
const LA_BIOMETRY_LOCKOUT: isize = -8;
const LA_APP_CANCEL: isize = -9;
const LA_NOT_INTERACTIVE: isize = -1004;
// SecCode.h's kSecCSSigningInformation: the signing information, the team among it.
const SIGNING_INFORMATION: u32 = 1 << 1;
/// A `SecAccessControlRef` as the Objective-C runtime encodes it (`^{__SecAccessControl=}`), for the one message that takes one.
#[repr(transparent)]
#[derive(Clone, Copy)]
struct AccessControlRef(*const c_void);

// SAFETY: a pointer to the opaque struct `__SecAccessControl`, which is how SecAccessControl.h declares the type and the runtime encodes it.
unsafe impl objc2::encode::Encode for AccessControlRef {
    const ENCODING: objc2::encode::Encoding = objc2::encode::Encoding::Pointer(&objc2::encode::Encoding::Struct("__SecAccessControl", &[]));
}

/// How long a check waits for the person before giving up on them.
const CHECK_WAIT: Duration = Duration::from_secs(300);

/// A CFString Security exports.
fn constant(name: CFStringRef) -> CFType {
    // SAFETY: the constant is a CFString the framework keeps for the process's life; wrapping under the get rule retains it once more.
    unsafe { CFString::wrap_under_get_rule(name) }.as_CFType()
}

fn yes() -> CFType {
    CFBoolean::true_value().as_CFType()
}

fn no() -> CFType {
    CFBoolean::false_value().as_CFType()
}

/// Security's attribute constants and their values.
type Attributes = CFDictionary<CFType, CFType>;

/// A dictionary of Security's attribute constants and their values.
fn dictionary(pairs: &[(CFStringRef, CFType)]) -> Attributes {
    let pairs: Vec<(CFType, CFType)> = pairs.iter().map(|(name, value)| (constant(*name), value.clone())).collect();
    CFDictionary::from_CFType_pairs(&pairs)
}

/// The value a dictionary Security gave holds under one of its constants, retained for the caller.
fn member(dictionary: &CFDictionary, name: CFStringRef) -> Option<CFType> {
    let value = dictionary.find(name.cast::<c_void>())?;
    // SAFETY: a value the dictionary holds, live while it is; wrapping under the get rule retains it for the caller.
    Some(unsafe { CFType::wrap_under_get_rule(*value) })
}

/// A reference a create or copy function gave, owned so it is released; `None` for null.
fn owned(reference: *const c_void) -> Option<CFType> {
    // SAFETY: a create or copy function's result is the caller's (the create rule), and it is wrapped once.
    (!reference.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(reference) })
}

/// The status a CFError carries, when a call gave one: Security's errors are in NSOSStatusErrorDomain with the status as their code, and
/// LocalAuthentication's are its own codes.
fn error_of(error: CFErrorRef) -> Refusal {
    if error.is_null() {
        return Refusal::failed("no_error");
    }
    // SAFETY: a call that fails gives an error the caller owns, wrapped once here.
    let error = unsafe { CFError::wrap_under_create_rule(error) };
    let domain = error.domain().to_string();
    refusal(&domain, error.code())
}

/// Whether `domain` is LocalAuthentication's error domain, as the framework names it.
fn is_local_authentication(domain: &str) -> bool {
    // SAFETY: LAErrorDomain is an NSString the framework keeps for the process's life, only read here.
    let named = unsafe { LAErrorDomain.cast::<NSString>().as_ref() }.map(NSString::to_string);
    named.as_deref().unwrap_or("com.apple.LocalAuthentication") == domain
}

fn refusal(domain: &str, code: CFIndex) -> Refusal {
    if is_local_authentication(domain) {
        return match code {
            LA_USER_CANCEL | LA_APP_CANCEL | LA_SYSTEM_CANCEL | LA_USER_FALLBACK => Refusal::Cancelled,
            LA_BIOMETRY_NOT_AVAILABLE | LA_BIOMETRY_NOT_ENROLLED | LA_BIOMETRY_LOCKOUT | LA_PASSCODE_NOT_SET | LA_NOT_INTERACTIVE => Refusal::Unavailable,
            LA_AUTHENTICATION_FAILED => Refusal::failed("la:-1"),
            other => Refusal::failed(format!("la:{other}")),
        };
    }
    match i32::try_from(code).unwrap_or(i32::MIN) {
        ERR_SEC_USER_CANCELED => Refusal::Cancelled,
        ERR_SEC_ITEM_NOT_FOUND => Refusal::Invalidated,
        ERR_SEC_AUTH_FAILED | ERR_SEC_INTERACTION_NOT_ALLOWED => Refusal::Unavailable,
        status => Refusal::failed(format!("sec:{status}")),
    }
}

/// The reason the Mac's sheet shows, which macOS sets after "Sylo is trying to": the page's prompt with its first letter in lower case.
pub fn reason(prompt: &str) -> String {
    let mut chars = prompt.chars();
    chars.next().map(|first| first.to_lowercase().chain(chars).collect()).unwrap_or_default()
}

/// A new `LAContext` with `reason` as its localized reason, and with interaction not allowed when `quiet` (a key that would ask then refuses).
fn context(reason: &str, quiet: bool) -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"LAContext")?;
    // SAFETY: +[LAContext new] gives a new context; -setLocalizedReason: copies the string; -setInteractionNotAllowed: takes a BOOL.
    unsafe {
        let made: Option<Retained<AnyObject>> = msg_send![class, new];
        let made = made?;
        if !reason.is_empty() {
            let text = NSString::from_str(reason);
            let _: () = msg_send![&made, setLocalizedReason: &*text];
        }
        if quiet {
            let _: () = msg_send![&made, setInteractionNotAllowed: Bool::YES];
        }
        Some(made)
    }
}

fn invalidate(context: &AnyObject) {
    // SAFETY: -[LAContext invalidate] takes nothing and gives nothing; a context invalidated twice stays invalidated.
    let _: () = unsafe { msg_send![context, invalidate] };
}

/// The domain and code of an `NSError`, for the reply blocks.
fn ns_refusal(error: *mut NSError) -> Refusal {
    let Some(error) = NonNull::new(error) else {
        return Refusal::failed("no_error");
    };
    // SAFETY: the reply's error is a live NSError for the block's call, read here before the block returns.
    let error = unsafe { error.as_ref() };
    refusal(&error.domain().to_string(), error.code())
}

/// Waits for an `LAContext` reply block's answer: `Ok` when the person passed, else why not.
fn wait_reply(ask: impl FnOnce(&block2::DynBlock<dyn Fn(Bool, *mut NSError)>)) -> Result<(), Refusal> {
    let (sender, receiver) = mpsc::channel();
    let reply = RcBlock::new(move |passed: Bool, error: *mut NSError| {
        let answer = if passed.as_bool() { Ok(()) } else { Err(ns_refusal(error)) };
        let _ = sender.send(answer);
    });
    ask(&reply);
    receiver.recv_timeout(CHECK_WAIT).unwrap_or(Err(Refusal::Cancelled))
}

/// Whether the person can check with Touch ID now, not set up, or not at all.
fn biometrics() -> Biometrics {
    let Some(context) = context("", false) else {
        return Biometrics::Unavailable;
    };
    let mut error: *mut NSError = ptr::null_mut();
    // SAFETY: -canEvaluatePolicy:error: takes an LAPolicy and a place for an autoreleased error, and gives a BOOL.
    let can: Bool = unsafe { msg_send![&context, canEvaluatePolicy: POLICY_BIOMETRICS, error: &mut error] };
    if can.as_bool() {
        return Biometrics::Available;
    }
    match ns_refusal(error) {
        Refusal::Unavailable if not_enrolled(error) => Biometrics::NotEnrolled,
        _ => Biometrics::Unavailable,
    }
}

fn not_enrolled(error: *mut NSError) -> bool {
    // SAFETY: as in `ns_refusal`: a live error, read once.
    NonNull::new(error).is_some_and(|error| unsafe { error.as_ref() }.code() == LA_BIOMETRY_NOT_ENROLLED)
}

/// Whether a key's check is of the presence class `passkey` (crypto objects rule 250): a `passcode` key in the Secure Enclave, made with
/// `USER_PRESENCE`, which signs only after the system's sheet (Touch ID, or the Mac's password where none is enrolled). A biometric key is
/// its own class; a software key's check is the app's own, never `passkey`.
const fn user_verified_of(purpose: Purpose, enclave: bool) -> bool {
    enclave && matches!(purpose, Purpose::Passcode)
}

/// The person's check for a development build's software keys: Touch ID or the Mac's password, the system's own sheet.
pub struct OwnerCheck;

impl Presence for OwnerCheck {
    fn check(&self, prompt: &str) -> Result<(), Refusal> {
        let context = context(&reason(prompt), false).ok_or_else(|| Refusal::failed("no_context"))?;
        let text = NSString::from_str(&reason(prompt));
        let answer = wait_reply(|reply| {
            // SAFETY: -evaluatePolicy:localizedReason:reply: takes an LAPolicy, a non-empty string and a block of (BOOL, NSError *), which it copies
            // and calls once on a queue of its own.
            let _: () = unsafe { msg_send![&context, evaluatePolicy: POLICY_OWNER, localizedReason: &*text, reply: reply] };
        });
        invalidate(&context);
        answer
    }
}

/// The data-protection Keychain's keys and blobs for one build, `identifier` naming its items.
pub struct KeychainKeys {
    identifier: String,
    enclave: bool,
}

impl KeychainKeys {
    fn tag(&self, alias: &str) -> CFType {
        CFData::from_buffer(format!("{}.keys.{alias}", self.identifier).as_bytes()).as_CFType()
    }

    fn service(&self) -> CFType {
        CFString::new(&format!("{}.keys", self.identifier)).as_CFType()
    }

    fn key_query(&self, alias: &str, extra: &[(CFStringRef, CFType)]) -> CFDictionary<CFType, CFType> {
        // SAFETY: reading Security's constants, which it keeps for the process's life.
        let mut pairs = unsafe {
            vec![
                (kSecClass, constant(kSecClassKey)),
                (kSecAttrApplicationTag, self.tag(alias)),
                (kSecAttrKeyType, constant(kSecAttrKeyTypeECSECPrimeRandom)),
                (kSecAttrKeyClass, constant(kSecAttrKeyClassPrivate)),
                (kSecUseDataProtectionKeychain, yes()),
            ]
        };
        pairs.extend_from_slice(extra);
        dictionary(&pairs)
    }

    fn blob_query(&self, name: &str, extra: &[(CFStringRef, CFType)]) -> CFDictionary<CFType, CFType> {
        // SAFETY: as in `key_query`.
        let mut pairs = unsafe {
            vec![
                (kSecClass, constant(kSecClassGenericPassword)),
                (kSecAttrService, self.service()),
                (kSecAttrAccount, CFString::new(name).as_CFType()),
                (kSecUseDataProtectionKeychain, yes()),
            ]
        };
        pairs.extend_from_slice(extra);
        dictionary(&pairs)
    }

    /// Keeps `bytes` under `name`, with the Keychain's `update` and `add`. A blob there is changed where it is, which the Keychain does whole or not
    /// at all, since it may be the only copy of the account's root key on this Mac; one is added only where there is none (or changed after all, if
    /// another write added it meanwhile). Nothing is ever deleted first: a refused write leaves what was there.
    fn keep_blob(&self, name: &str, bytes: &[u8], update: impl Fn(&Attributes, &Attributes) -> OsStatus, add: impl Fn(&Attributes) -> OsStatus) -> OsStatus {
        // What a blob is kept with, by an add and by a change alike: readable after the first unlock, on this Mac only.
        // SAFETY: as in `key_query`.
        let kept = unsafe {
            [(kSecValueData, CFData::from_buffer(bytes).as_CFType()), (kSecAttrAccessible, constant(kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly))]
        };
        // SAFETY: as in `key_query`.
        let never_synced = unsafe { (kSecAttrSynchronizable, no()) };
        let (there, attributes) = (self.blob_query(name, std::slice::from_ref(&never_synced)), dictionary(&kept));
        let changed = update(&there, &attributes);
        if changed != ERR_SEC_ITEM_NOT_FOUND {
            return changed;
        }
        let [value, accessible] = kept;
        let added = add(&self.blob_query(name, &[never_synced, value, accessible]));
        if added == ERR_SEC_DUPLICATE_ITEM { update(&there, &attributes) } else { added }
    }

    /// The key under `alias` and its purpose (its label), with `context` for the checks it needs.
    fn key(&self, alias: &str, context: Option<&AnyObject>) -> Result<(Purpose, CFType), Refusal> {
        let purpose = self.purpose(alias)?;
        // SAFETY: as in `key_query`.
        let mut extra = unsafe { vec![(kSecReturnRef, yes())] };
        if let Some(context) = context {
            // SAFETY: an LAContext is an Objective-C object, which CoreFoundation retains and releases as any CF object (toll-free); wrapped
            // under the get rule, the dictionary holds its own reference for its life.
            let context = unsafe { CFType::wrap_under_get_rule(ptr::from_ref(context).cast()) };
            // SAFETY: as in `key_query`.
            extra.push((unsafe { kSecUseAuthenticationContext }, context));
        }
        let query = self.key_query(alias, &extra);
        let mut found: CFTypeRef = ptr::null();
        // SAFETY: `query` is a live dictionary and `found` a place for one reference the caller then owns.
        let status = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
        let key = owned(found);
        match (status, key) {
            // SAFETY: SecKeyGetTypeID takes nothing; CFGetTypeID reads a live reference's type.
            (ERR_SEC_SUCCESS, Some(key)) if unsafe { CFGetTypeID(key.as_CFTypeRef()) == SecKeyGetTypeID() } => Ok((purpose, key)),
            (ERR_SEC_ITEM_NOT_FOUND, _) => Err(Refusal::NoKey),
            (status, _) => Err(Refusal::failed(format!("lookup:{status}"))),
        }
    }

    /// The purpose the key under `alias` was made for, from its label, read with no check.
    fn purpose(&self, alias: &str) -> Result<Purpose, Refusal> {
        let attributes = self.attributes(alias)?;
        // SAFETY: reading Security's constant.
        let label = member(&attributes, unsafe { kSecAttrLabel }).and_then(|value| value.downcast::<CFString>()).map(|label| label.to_string());
        label.as_deref().and_then(|label| label.strip_prefix("sylo.")).and_then(Purpose::from_name).ok_or_else(|| Refusal::failed("label"))
    }

    fn attributes(&self, alias: &str) -> Result<CFDictionary, Refusal> {
        // SAFETY: as in `key_query`.
        let query = self.key_query(alias, &unsafe { [(kSecReturnAttributes, yes()), (kSecMatchLimit, constant(kSecMatchLimitOne))] });
        let mut found: CFTypeRef = ptr::null();
        // SAFETY: as in `key`.
        let status = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
        match (status, owned(found).and_then(CFType::downcast_into::<CFDictionary>)) {
            (ERR_SEC_SUCCESS, Some(found)) => Ok(found),
            (ERR_SEC_ITEM_NOT_FOUND, _) => Err(Refusal::NoKey),
            (status, _) => Err(Refusal::failed(format!("attributes:{status}"))),
        }
    }

    /// The access control the key under `alias` was made with, which a hold's context evaluates for signing.
    fn access(&self, alias: &str) -> Result<CFType, Refusal> {
        let attributes = self.attributes(alias)?;
        // SAFETY: reading Security's constant.
        let access = member(&attributes, unsafe { kSecAttrAccessControl }).ok_or_else(|| Refusal::failed("access"))?;
        // SAFETY: SecAccessControlGetTypeID takes nothing; CFGetTypeID reads a live reference's type.
        if unsafe { CFGetTypeID(access.as_CFTypeRef()) != SecAccessControlGetTypeID() } {
            return Err(Refusal::failed("access"));
        }
        Ok(access)
    }

    fn signature(key: &CFType, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let data = CFData::from_buffer(message);
        let mut error: CFErrorRef = ptr::null_mut();
        // SAFETY: a live private key, Security's algorithm constant and live data; a failure gives an error the caller owns.
        let signed = unsafe { SecKeyCreateSignature(key.as_CFTypeRef(), kSecKeyAlgorithmECDSASignatureMessageX962SHA256, data.as_CFTypeRef(), &mut error) };
        let signed = owned(signed).ok_or_else(|| error_of(error))?;
        signed.downcast::<CFData>().map(|data| data.bytes().to_vec()).ok_or_else(|| Refusal::failed("signature"))
    }
}

/// External bytes of a key's public half: 65, uncompressed.
fn public_of(key: &CFType) -> Result<[u8; 65], Refusal> {
    // SAFETY: a live private key; SecKeyCopyPublicKey gives its public half, the caller's.
    let public = owned(unsafe { SecKeyCopyPublicKey(key.as_CFTypeRef()) }).ok_or_else(|| Refusal::failed("public"))?;
    let mut error: CFErrorRef = ptr::null_mut();
    // SAFETY: a live public key; a failure gives an error the caller owns.
    let data = owned(unsafe { SecKeyCopyExternalRepresentation(public.as_CFTypeRef(), &mut error) }).ok_or_else(|| error_of(error))?;
    let data = data.downcast::<CFData>().ok_or_else(|| Refusal::failed("public"))?;
    data.bytes().try_into().map_err(|_| Refusal::failed("public"))
}

/// A check on a Mac: an `LAContext` that a presence key's first signature evaluates with the key's access control (the one sheet), and
/// every later signature under it uses.
struct ContextCheck {
    store: Arc<KeychainKeys>,
    context: Option<Context>,
    reason: String,
    evaluated: bool,
}

/// An `LAContext` a check holds while its signatures are made, on whichever thread makes them.
struct Context(Retained<AnyObject>);

// SAFETY: LAContext may be used from any thread (the system calls its reply blocks on queues of its own), and a check uses its context from
// one thread at a time: the hold's table takes the check out while it signs.
unsafe impl Send for Context {}

impl Checked for ContextCheck {
    fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let context = &*self.context.as_ref().ok_or_else(|| Refusal::failed("no_context"))?.0;
        let purpose = self.store.purpose(alias)?;
        if !purpose.signs() {
            return Err(Refusal::Misuse("a vault key never signs"));
        }
        if purpose.checks_person() && !self.evaluated {
            let access = self.store.access(alias)?;
            let text = NSString::from_str(&self.reason);
            wait_reply(|reply| {
                // SAFETY: -evaluateAccessControl:operation:localizedReason:reply: takes a SecAccessControlRef, an LAAccessControlOperation, a
                // non-empty string and a block of (BOOL, NSError *), which it copies and calls once.
                let _: () = unsafe {
                    msg_send![context, evaluateAccessControl: AccessControlRef(access.as_CFTypeRef()), operation: OPERATION_USE_KEY_SIGN, localizedReason: &*text, reply: reply]
                };
            })?;
            self.evaluated = true;
        }
        let (_, key) = self.store.key(alias, Some(context))?;
        KeychainKeys::signature(&key, message)
    }
}

impl Drop for ContextCheck {
    fn drop(&mut self) {
        if let Some(context) = self.context.take() {
            invalidate(&context.0);
        }
    }
}

/// The store, behind an `Arc` so a check can reach it.
pub struct Keychain(Arc<KeychainKeys>);

impl Store for Keychain {
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal> {
        let store = &self.0;
        if purpose == Purpose::Biometric && !store.enclave {
            return Err(Refusal::Unavailable);
        }
        if purpose == Purpose::PresenceFallback {
            return Err(Refusal::NoSecureHardware);
        }
        // SAFETY: SecItemDelete reads a live query; deleting what isn't there is harmless.
        unsafe { SecItemDelete(store.key_query(alias, &[]).as_concrete_TypeRef()) };
        let mut flags = if store.enclave { PRIVATE_KEY_USAGE } else { 0 };
        flags |= match purpose {
            Purpose::Biometric => BIOMETRY_CURRENT_SET,
            Purpose::Passcode => USER_PRESENCE,
            Purpose::Background | Purpose::Vault | Purpose::PresenceFallback => 0,
        };
        // SAFETY: reading Security's constants.
        let accessible =
            unsafe { if purpose.checks_person() { kSecAttrAccessibleWhenUnlockedThisDeviceOnly } else { kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly } };
        let mut error: CFErrorRef = ptr::null_mut();
        // SAFETY: the default allocator (null), Security's protection constant and the flags above; a failure gives an error the caller owns.
        let access = owned(unsafe { SecAccessControlCreateWithFlags(ptr::null(), constant(accessible).as_CFTypeRef(), flags, &mut error) })
            .ok_or_else(|| error_of(error))?;
        // SAFETY: reading Security's constants.
        let private = unsafe {
            dictionary(&[
                (kSecAttrIsPermanent, yes()),
                (kSecAttrApplicationTag, store.tag(alias)),
                (kSecAttrAccessControl, access),
                (kSecAttrLabel, CFString::new(&format!("sylo.{}", purpose.name())).as_CFType()),
            ])
        };
        // SAFETY: reading Security's constants.
        let mut parameters = unsafe {
            vec![
                (kSecAttrKeyType, constant(kSecAttrKeyTypeECSECPrimeRandom)),
                (kSecAttrKeySizeInBits, CFNumber::from(256_i32).as_CFType()),
                (kSecPrivateKeyAttrs, private.as_CFType()),
                (kSecUseDataProtectionKeychain, yes()),
            ]
        };
        if store.enclave {
            // SAFETY: reading Security's constants.
            parameters.push(unsafe { (kSecAttrTokenID, constant(kSecAttrTokenIDSecureEnclave)) });
        }
        let mut error: CFErrorRef = ptr::null_mut();
        // SAFETY: a live dictionary of parameters; a failure gives an error the caller owns.
        let key = owned(unsafe { SecKeyCreateRandomKey(dictionary(&parameters).as_concrete_TypeRef(), &mut error) }).ok_or_else(|| error_of(error))?;
        let public = public_of(&key)?;
        Ok(Made { public, level: if store.enclave { Level::SecureEnclave } else { Level::Software } })
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        match self.0.key(alias, None) {
            Ok((_, key)) => public_of(&key).map(Some),
            Err(Refusal::NoKey) => Ok(None),
            Err(refusal) => Err(refusal),
        }
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        // A context that may not ask: a key that would show a sheet refuses instead, so nothing without a prompt ever shows one.
        let quiet = context("", true).ok_or_else(|| Refusal::failed("no_context"))?;
        let found = self.0.key(alias, Some(&quiet));
        invalidate(&quiet);
        let (purpose, key) = found?;
        if purpose != Purpose::Background {
            return Err(Refusal::Misuse("only a background key signs with no check"));
        }
        KeychainKeys::signature(&key, message)
    }

    fn check(&self, prompt: &str) -> Box<dyn Checked> {
        let reason = reason(prompt);
        Box::new(ContextCheck { store: Arc::clone(&self.0), context: context(&reason, false).map(Context), reason, evaluated: false })
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
        let (purpose, key) = self.0.key(alias, None)?;
        if purpose != Purpose::Vault {
            return Err(Refusal::Misuse("only a vault key agrees"));
        }
        // SAFETY: reading Security's constants.
        let attributes = unsafe {
            dictionary(&[
                (kSecAttrKeyType, constant(kSecAttrKeyTypeECSECPrimeRandom)),
                (kSecAttrKeyClass, constant(kSecAttrKeyClassPublic)),
                (kSecAttrKeySizeInBits, CFNumber::from(256_i32).as_CFType()),
            ])
        };
        let mut error: CFErrorRef = ptr::null_mut();
        // SAFETY: live data and attributes; a failure gives an error the caller owns.
        let peer = owned(unsafe { SecKeyCreateWithData(CFData::from_buffer(point).as_CFTypeRef(), attributes.as_concrete_TypeRef(), &mut error) }).ok_or_else(
            || {
                drop(error_of(error));
                Refusal::Misuse("not a P-256 point")
            },
        )?;
        let parameters: CFDictionary<CFType, CFType> = CFDictionary::from_CFType_pairs(&[]);
        let mut error: CFErrorRef = ptr::null_mut();
        // SAFETY: a live private key, Security's algorithm constant, a live public key and an empty dictionary; a failure gives an error the
        // caller owns.
        let shared = unsafe {
            SecKeyCopyKeyExchangeResult(
                key.as_CFTypeRef(),
                kSecKeyAlgorithmECDHKeyExchangeStandard,
                peer.as_CFTypeRef(),
                parameters.as_concrete_TypeRef(),
                &mut error,
            )
        };
        let shared = owned(shared).ok_or_else(|| error_of(error))?;
        let shared = shared.downcast::<CFData>().ok_or_else(|| Refusal::failed("shared"))?;
        let mut out = Zeroizing::new([0_u8; 32]);
        if shared.bytes().len() != 32 {
            return Err(Refusal::failed("shared"));
        }
        out.copy_from_slice(shared.bytes());
        Ok(out)
    }

    fn remove(&self, alias: &str) {
        // SAFETY: SecItemDelete reads a live query.
        unsafe { SecItemDelete(self.0.key_query(alias, &[]).as_concrete_TypeRef()) };
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        let status = self.0.keep_blob(
            name,
            bytes,
            // SAFETY: live dictionaries, which SecItemUpdate only reads.
            |there, attributes| unsafe { SecItemUpdate(there.as_concrete_TypeRef(), attributes.as_concrete_TypeRef()) },
            // SAFETY: a live dictionary, and no place for a result.
            |item| unsafe { SecItemAdd(item.as_concrete_TypeRef(), ptr::null_mut()) },
        );
        if status == ERR_SEC_SUCCESS { Ok(()) } else { Err(Refusal::failed(format!("store:{status}"))) }
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        // SAFETY: reading Security's constants.
        let query = self.0.blob_query(name, &unsafe { [(kSecReturnData, yes()), (kSecMatchLimit, constant(kSecMatchLimitOne))] });
        let mut found: CFTypeRef = ptr::null();
        // SAFETY: as in `KeychainKeys::key`.
        let status = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
        match (status, owned(found)) {
            (ERR_SEC_SUCCESS, Some(found)) => found.downcast::<CFData>().map(|data| Some(data.bytes().to_vec())).ok_or_else(|| Refusal::failed("load")),
            (ERR_SEC_ITEM_NOT_FOUND, _) => Ok(None),
            (status, _) => Err(Refusal::failed(format!("load:{status}"))),
        }
    }

    fn erase(&self, name: &str) {
        // SAFETY: SecItemDelete reads a live query.
        unsafe { SecItemDelete(self.0.blob_query(name, &[]).as_concrete_TypeRef()) };
    }

    fn biometrics(&self) -> Biometrics {
        if self.0.enclave { biometrics() } else { Biometrics::Unavailable }
    }

    fn software_fallback(&self) -> bool {
        false
    }

    fn asks_person(&self, alias: &str) -> bool {
        self.0.purpose(alias).is_ok_and(Purpose::checks_person)
    }

    fn software_keyed(&self, _alias: &str) -> bool {
        !self.0.enclave
    }

    /// A Secure Enclave key made with `USER_PRESENCE` signs only after the system's sheet, Touch ID or the Mac's password.
    fn user_verified(&self, alias: &str) -> bool {
        self.0.purpose(alias).is_ok_and(|purpose| user_verified_of(purpose, self.0.enclave))
    }
}

/// Whether this build may keep items in the data-protection Keychain: one signed with a provisioning profile that grants its access group.
/// It writes a throwaway item and deletes it. A lookup alone isn't enough: a Developer ID build with no profile can be told "not found"
/// for an item it would never be allowed to write, and then fails its first key with "missing entitlement" instead of falling back.
fn data_protection_keychain(identifier: &str) -> bool {
    let service = CFString::new(&format!("{identifier}.keys.probe"));
    // SAFETY: reading Security's constants.
    let item = unsafe {
        dictionary(&[
            (kSecClass, constant(kSecClassGenericPassword)),
            (kSecAttrService, service.as_CFType()),
            (kSecUseDataProtectionKeychain, yes()),
            (kSecValueData, CFData::from_buffer(b"probe").as_CFType()),
        ])
    };
    // SAFETY: a live item to add; no result is asked for.
    let added = unsafe { SecItemAdd(item.as_concrete_TypeRef(), ptr::null_mut()) };
    // SAFETY: reading Security's constants.
    let query = unsafe {
        dictionary(&[(kSecClass, constant(kSecClassGenericPassword)), (kSecAttrService, service.as_CFType()), (kSecUseDataProtectionKeychain, yes())])
    };
    // SAFETY: SecItemDelete reads a live query; deleting what isn't there is harmless.
    unsafe { SecItemDelete(query.as_concrete_TypeRef()) };
    added == ERR_SEC_SUCCESS || added == ERR_SEC_DUPLICATE_ITEM
}

/// Whether this Mac has a Secure Enclave: one that makes a key there that isn't kept anywhere, which needs no entitlement.
fn secure_enclave() -> bool {
    // SAFETY: reading Security's constants.
    let private = unsafe { dictionary(&[(kSecAttrIsPermanent, no())]) };
    // SAFETY: reading Security's constants.
    let parameters = unsafe {
        dictionary(&[
            (kSecAttrKeyType, constant(kSecAttrKeyTypeECSECPrimeRandom)),
            (kSecAttrKeySizeInBits, CFNumber::from(256_i32).as_CFType()),
            (kSecAttrTokenID, constant(kSecAttrTokenIDSecureEnclave)),
            (kSecPrivateKeyAttrs, private.as_CFType()),
        ])
    };
    let mut error: CFErrorRef = ptr::null_mut();
    // SAFETY: a live dictionary; a failure gives an error the caller owns, released here; a key made is released at once.
    let key = owned(unsafe { SecKeyCreateRandomKey(parameters.as_concrete_TypeRef(), &mut error) });
    if key.is_none() && !error.is_null() {
        // SAFETY: the error the failed call gave, the caller's, released once.
        drop(unsafe { CFError::wrap_under_create_rule(error) });
    }
    key.is_some()
}

/// Whether this build's keys on this Mac would be made in the Secure Enclave: the Keychain's entitlement and the enclave both there.
pub fn hardware_keys(identifier: &str) -> bool {
    data_protection_keychain(identifier) && secure_enclave()
}

/// This build's keys on this Mac: the Keychain's when the build has the entitlement for it, in the Secure Enclave when the Mac has one;
/// else a development build's software keys in `dir`, checked with the system's sheet, marked `dev`.
///
/// A build that gained the entitlement while its device's keys are still files in `dir` reads the Keychain first and the files only where the
/// Keychain has no such key (`Moving`), and writes every new key and blob to the Keychain alone, so the device kept under the files' aliases
/// still opens and the app moves it to Secure Enclave keys. Files are never a target of a write; the app removes them once the move is done.
pub fn open(identifier: &str, dir: PathBuf) -> Box<dyn Store> {
    if data_protection_keychain(identifier) {
        let keychain = Keychain(Arc::new(KeychainKeys { identifier: identifier.to_owned(), enclave: secure_enclave() }));
        if Moving::<Keychain>::wanted(&dir) {
            let legacy = SoftKeys::new(dir.clone(), Arc::new(OwnerCheck), true);
            Box::new(Moving::new(keychain, legacy, dir))
        } else {
            Box::new(keychain)
        }
    } else {
        Box::new(SoftKeys::new(dir, Arc::new(OwnerCheck), true))
    }
}

/// Removes every key and blob this build keeps in the Keychain (`--remove-local-data`); the development build's files go with the app's
/// folder. Gives false when the Keychain refused.
pub fn remove_all(identifier: &str) -> bool {
    // The device host's link secret, in the login Keychain on a build signed by a team.
    forget_secret(&format!("{identifier}.host"), "");
    if !data_protection_keychain(identifier) {
        return true;
    }
    let store = KeychainKeys { identifier: identifier.to_owned(), enclave: false };
    // Every key in this build's access group (only its own are there), and its blobs by their service.
    // SAFETY: reading Security's constants.
    let keys = unsafe { dictionary(&[(kSecClass, constant(kSecClassKey)), (kSecUseDataProtectionKeychain, yes())]) };
    // SAFETY: reading Security's constants.
    let blobs =
        unsafe { dictionary(&[(kSecClass, constant(kSecClassGenericPassword)), (kSecAttrService, store.service()), (kSecUseDataProtectionKeychain, yes())]) };
    [keys, blobs].iter().all(|query| {
        // SAFETY: SecItemDelete reads a live query; with the data-protection Keychain it deletes every item that matches.
        let status = unsafe { SecItemDelete(query.as_concrete_TypeRef()) };
        status == ERR_SEC_SUCCESS || status == ERR_SEC_ITEM_NOT_FOUND
    })
}

/// Whether this app is signed by a team (an Apple Development or a Developer ID certificate): its builds then share one designated
/// requirement, so the Keychain lets each read what the one before it kept, with no prompt. An ad-hoc build is its own stranger.
pub fn signed_by_team() -> bool {
    let mut me: SecRef = ptr::null();
    // SAFETY: default flags and a place for one reference the caller owns.
    if unsafe { SecCodeCopySelf(0, &mut me) } != ERR_SEC_SUCCESS {
        return false;
    }
    let Some(me) = owned(me) else {
        return false;
    };
    let mut on_disk: SecRef = ptr::null();
    // SAFETY: a live code reference and a place for one reference the caller owns.
    if unsafe { SecCodeCopyStaticCode(me.as_CFTypeRef(), 0, &mut on_disk) } != ERR_SEC_SUCCESS {
        return false;
    }
    let Some(on_disk) = owned(on_disk) else {
        return false;
    };
    let mut information: CFDictionaryRef = ptr::null();
    // SAFETY: a live static code reference and a place for the dictionary the caller owns.
    if unsafe { SecCodeCopySigningInformation(on_disk.as_CFTypeRef(), SIGNING_INFORMATION, &mut information) } != ERR_SEC_SUCCESS {
        return false;
    }
    let Some(information) = owned(information.cast()).and_then(CFType::downcast_into::<CFDictionary>) else {
        return false;
    };
    // SAFETY: reading Security's constant.
    member(&information, unsafe { kSecCodeInfoTeamIdentifier }).and_then(|team| team.downcast::<CFString>()).is_some_and(|team| team.char_len() > 0)
}

/// A generic-password item in the login Keychain, by service and account: what the device host keeps its link's secret in on a build signed
/// by a team (`hands::kept`). Never synchronized; the Keychain's own access list lets this app's builds alone read it.
fn secret_query(service: &str, account: &str, extra: &[(CFStringRef, CFType)]) -> CFDictionary<CFType, CFType> {
    // SAFETY: reading Security's constants.
    let mut pairs = unsafe {
        vec![
            (kSecClass, constant(kSecClassGenericPassword)),
            (kSecAttrService, CFString::new(service).as_CFType()),
            (kSecAttrAccount, CFString::new(account).as_CFType()),
        ]
    };
    pairs.extend_from_slice(extra);
    dictionary(&pairs)
}

/// Keeps `secret` under `service` and `account`, replacing any there; false when the Keychain refused.
pub fn keep_secret(service: &str, account: &str, secret: &[u8]) -> bool {
    forget_secret(service, account);
    // SAFETY: reading Security's constants.
    let item = secret_query(service, account, &unsafe { [(kSecValueData, CFData::from_buffer(secret).as_CFType()), (kSecAttrSynchronizable, no())] });
    // SAFETY: a live dictionary, and no place for a result.
    unsafe { SecItemAdd(item.as_concrete_TypeRef(), ptr::null_mut()) == ERR_SEC_SUCCESS }
}

/// The secret kept under `service` and `account`, if there is one.
pub fn read_secret(service: &str, account: &str) -> Option<Zeroizing<Vec<u8>>> {
    // SAFETY: reading Security's constants.
    let query = secret_query(service, account, &unsafe { [(kSecReturnData, yes()), (kSecMatchLimit, constant(kSecMatchLimitOne))] });
    let mut found: CFTypeRef = ptr::null();
    // SAFETY: a live query and a place for one reference the caller owns.
    let status = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
    let found = owned(found)?;
    (status == ERR_SEC_SUCCESS).then(|| found.downcast::<CFData>().map(|data| Zeroizing::new(data.bytes().to_vec()))).flatten()
}

/// Removes every item under `service` (and `account`, when given).
pub fn forget_secret(service: &str, account: &str) {
    let query = if account.is_empty() {
        // SAFETY: reading Security's constants.
        unsafe { dictionary(&[(kSecClass, constant(kSecClassGenericPassword)), (kSecAttrService, CFString::new(service).as_CFType())]) }
    } else {
        secret_query(service, account, &[])
    };
    // The login Keychain may delete one match a call, so it is asked until none is left (a few at most).
    for _ in 0..16 {
        // SAFETY: SecItemDelete reads a live query.
        if unsafe { SecItemDelete(query.as_concrete_TypeRef()) } != ERR_SEC_SUCCESS {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use block2::DynBlock;
    use core_foundation::base::TCFType;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::sel;
    use objc2_foundation::NSError;

    use super::{
        AccessControlRef, Attributes, ERR_SEC_DUPLICATE_ITEM, ERR_SEC_INTERACTION_NOT_ALLOWED, ERR_SEC_ITEM_NOT_FOUND, ERR_SEC_SUCCESS, KeychainKeys, OsStatus,
        Refusal, reason, refusal, user_verified_of,
    };
    use crate::keys::Purpose;

    /// What a write asked the Keychain, in order: `change` with what it looked for and what it set, `add` with the whole item.
    #[derive(Debug, PartialEq)]
    enum Asked {
        Change(Attributes, Attributes),
        Add(Attributes),
    }

    /// Keeps a blob with a Keychain that gives `answers` in turn, and says what it was asked. No real Keychain is reached.
    fn kept(answers: &[OsStatus]) -> (OsStatus, Vec<Asked>) {
        let asked = RefCell::new(Vec::new());
        let answer = |question: Asked| {
            asked.borrow_mut().push(question);
            answers.get(asked.borrow().len() - 1).copied().expect("asked no more than it answers")
        };
        let status = keys().keep_blob(
            "sylo.vault.t",
            b"sealed",
            |there, set| answer(Asked::Change(there.clone(), set.clone())),
            |item| answer(Asked::Add(item.clone())),
        );
        (status, asked.into_inner())
    }

    fn keys() -> KeychainKeys {
        KeychainKeys { identifier: String::from("im.sylo.desktop.test"), enclave: true }
    }

    /// What finds the blob, what a change sets on it, and the item an add makes.
    fn blob() -> (Attributes, Attributes, Attributes) {
        // SAFETY: reading Security's constants, which it keeps for the process's life.
        unsafe {
            let never_synced = (super::kSecAttrSynchronizable, super::no());
            let bytes = (super::kSecValueData, super::CFData::from_buffer(b"sealed").as_CFType());
            let accessible = (super::kSecAttrAccessible, super::constant(super::kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly));
            let there = keys().blob_query("sylo.vault.t", std::slice::from_ref(&never_synced));
            (there, super::dictionary(&[bytes.clone(), accessible.clone()]), keys().blob_query("sylo.vault.t", &[never_synced, bytes, accessible]))
        }
    }

    #[test]
    fn a_blob_there_is_changed_where_it_is_with_what_an_add_would_give_it() {
        let (there, set, _) = blob();
        assert_eq!(kept(&[ERR_SEC_SUCCESS]), (ERR_SEC_SUCCESS, vec![Asked::Change(there, set)]));
    }

    #[test]
    fn a_blob_is_added_only_where_there_is_none() {
        let (there, set, item) = blob();
        assert_eq!(kept(&[ERR_SEC_ITEM_NOT_FOUND, ERR_SEC_SUCCESS]), (ERR_SEC_SUCCESS, vec![Asked::Change(there, set), Asked::Add(item)]));
    }

    #[test]
    fn a_blob_another_write_added_meanwhile_is_changed_after_all() {
        let (there, set, item) = blob();
        assert_eq!(
            kept(&[ERR_SEC_ITEM_NOT_FOUND, ERR_SEC_DUPLICATE_ITEM, ERR_SEC_SUCCESS]),
            (ERR_SEC_SUCCESS, vec![Asked::Change(there.clone(), set.clone()), Asked::Add(item), Asked::Change(there, set)])
        );
    }

    #[test]
    fn a_refused_write_is_answered_as_it_is_and_tries_nothing_else() {
        let (there, set, item) = blob();
        // A locked Keychain refuses the change; a full disk (dskFulErr) refuses the add.
        assert_eq!(kept(&[ERR_SEC_INTERACTION_NOT_ALLOWED]), (ERR_SEC_INTERACTION_NOT_ALLOWED, vec![Asked::Change(there.clone(), set.clone())]));
        assert_eq!(kept(&[ERR_SEC_ITEM_NOT_FOUND, -34]), (-34, vec![Asked::Change(there, set), Asked::Add(item)]));
    }

    #[test]
    fn only_a_secure_enclave_passcode_key_is_user_verified() {
        assert!(user_verified_of(Purpose::Passcode, true));
        assert!(!user_verified_of(Purpose::Passcode, false), "a software key");
        for purpose in [Purpose::Background, Purpose::Vault, Purpose::Biometric, Purpose::PresenceFallback] {
            assert!(!user_verified_of(purpose, true), "{purpose:?}");
        }
    }

    #[test]
    fn the_sheet_reads_sylo_is_trying_to_and_the_pages_words() {
        assert_eq!(reason("Confirm it's you to let your Sylo run this routine"), "confirm it's you to let your Sylo run this routine");
        assert_eq!(reason(""), "");
    }

    #[test]
    fn the_systems_errors_say_what_happened_and_nothing_more() {
        assert_eq!(refusal("com.apple.LocalAuthentication", -2), Refusal::Cancelled);
        assert_eq!(refusal("com.apple.LocalAuthentication", -7), Refusal::Unavailable);
        assert_eq!(refusal("com.apple.LocalAuthentication", -1), Refusal::Failed(String::from("la:-1")));
        assert_eq!(refusal("NSOSStatusErrorDomain", -128), Refusal::Cancelled);
        assert_eq!(refusal("NSOSStatusErrorDomain", -25_300), Refusal::Invalidated);
        assert_eq!(refusal("NSOSStatusErrorDomain", -25_308), Refusal::Unavailable);
        assert_eq!(refusal("NSOSStatusErrorDomain", -34_018), Refusal::Failed(String::from("sec:-34018")));
    }

    // The messages this module sends by hand, checked against what LocalAuthentication itself declares for them.
    #[test]
    fn messages_sent_by_hand_are_as_local_authentication_declares_them() {
        // Naming the error domain links the framework, so its class is there.
        // SAFETY: reading the framework's constant, a pointer it keeps for the process's life.
        assert!(!unsafe { super::LAErrorDomain }.is_null());
        let class = AnyClass::get(c"LAContext").expect("LocalAuthentication's LAContext");
        class.metaclass().verify_sel::<(), *mut AnyObject>(sel!(new)).expect("+new");
        class.verify_sel::<(*mut AnyObject,), ()>(sel!(setLocalizedReason:)).expect("setLocalizedReason:");
        class.verify_sel::<(Bool,), ()>(sel!(setInteractionNotAllowed:)).expect("setInteractionNotAllowed:");
        class.verify_sel::<(), ()>(sel!(invalidate)).expect("invalidate");
        class.verify_sel::<(isize, *mut *mut AnyObject), Bool>(sel!(canEvaluatePolicy:error:)).expect("canEvaluatePolicy:error:");
        type Reply<'a> = &'a DynBlock<dyn Fn(Bool, *mut NSError)>;
        class.verify_sel::<(isize, *mut AnyObject, Reply<'_>), ()>(sel!(evaluatePolicy:localizedReason:reply:)).expect("evaluatePolicy:");
        class
            .verify_sel::<(AccessControlRef, isize, *mut AnyObject, Reply<'_>), ()>(sel!(evaluateAccessControl:operation:localizedReason:reply:))
            .expect("evaluateAccessControl:");
    }

    /// The Secure Enclave and Touch ID, on a Mac with both and a build signed with the provisioning profile (O3); run by hand as the PR's
    /// manual list says: `cargo test --release keys::macos::tests::on_device -- --ignored --nocapture` from that build's workspace.
    #[test]
    #[ignore = "needs a Mac with a Secure Enclave, a signed build with the Keychain entitlement, and a person at Touch ID"]
    fn on_device_a_secure_enclave_key_signs_after_touch_id() {
        use crate::keys::{Level, Purpose};
        let store = super::open("im.sylo.desktop.staging", std::env::temp_dir().join("sylo-se-test"));
        let made = store.generate("sylo.test.passcode", Purpose::Passcode).expect("a key");
        assert_eq!(made.level, Level::SecureEnclave);
        let signature = store.check("Confirm it's you to test Sylo's keys").sign("sylo.test.passcode", b"hello").expect("signed after Touch ID");
        assert!(sylo_crypto_native::soft::verifies(&made.public, b"hello", &signature));
        assert!(store.sign_now("sylo.test.passcode", b"hello").is_err(), "never without the check");
        store.remove("sylo.test.passcode");
    }
}
