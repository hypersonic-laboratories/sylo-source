//! The wrap key that seals Linux's key files at rest, kept in the person's login keyring: the Secret Service (gnome-keyring, KWallet), reached
//! through libsecret, loaded by hand the first time the keys are used (libc's dlopen, as PAM is in `linux`), so the app starts where it is
//! missing and then keeps plain files, as before.
//!
//! The claim is the narrow one, and no more: a copy of this computer's key folder made after the files were sealed, from a backup or a
//! disk, is not the device without the person's login keyring. The Secret Service is open to every program the person runs while they are logged in, the keys stay software and the
//! check stays the app's own dialog, so the device stays `soft` and its checks stay `passcode`; nothing here changes either.
//!
//! The item is a 32-byte random wrap key, written base64url under the schema `im.sylo.desktop.KeyWrap` with one attribute, `folder`: the hex
//! SHA-256 of the keys folder's path, which keeps channels and builds apart. It is read once a process and held only in `Zeroizing` memory.
//! Files are sealed with AES-256-GCM, a fresh random 96-bit nonce on every write, the file's kind and name as associated data, so a sealed file
//! renamed to another alias opens as nothing. A sealed file is `nonce || ciphertext || tag`. Nothing here logs the wrap key, the item or a path;
//! a failure is a kind, never a message.
//!
//! If the keyring is reset (a forgotten password) the wrap key is gone and the sealed keys with it: the person removes this computer and adds it
//! again (`--remove-local-data` clears the folder). That is the price of the at-rest claim.
//!
//! libsecret's declarations below are as `secret-password.h`, `secret-schema.h` and glib's `ghash.h` and `gerror.h` give them.

use std::ffi::{CStr, CString, OsStr, c_char, c_int, c_void};
use std::path::Path;
use std::ptr;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom as _, SystemRandom};
use zeroize::Zeroizing;

use crate::keys::Refusal;
use crate::keys::soft::{Readiness, Seal};

/// The wrap key's length.
const WRAP_LEN: usize = 32;
/// The wrap key's text: 32 bytes in base64url with no padding.
const WRAP_TEXT_LEN: usize = (WRAP_LEN * 4).div_ceil(3);
/// The tag AES-GCM appends.
const TAG_LEN: usize = 16;

/// Whatever keeps the one wrap item: the Secret Service in the app, a double in the tests.
pub trait Keyring: Send + Sync {
    /// Whether the keyring can be asked now.
    fn readiness(&self) -> Readiness;
    /// The item's secret text, or `None` when there is none.
    ///
    /// # Errors
    /// [`Refusal::Unavailable`] when the keyring can't answer (locked, gone).
    fn lookup(&self) -> Result<Option<Zeroizing<Vec<u8>>>, Refusal>;
    /// Keeps `secret` as the item, replacing any.
    ///
    /// # Errors
    /// [`Refusal::Unavailable`] when the keyring won't take it.
    fn store(&self, secret: &[u8]) -> Result<(), Refusal>;
    /// Deletes the item; one that isn't there is already gone.
    fn clear(&self);
}

/// Seals files under the wrap key `keyring` keeps.
pub struct KeyringSeal {
    keyring: Arc<dyn Keyring>,
    /// The wrap key once read or made: held for the process, wiped when it ends.
    wrap: Mutex<Option<Zeroizing<[u8; WRAP_LEN]>>>,
}

impl KeyringSeal {
    pub fn new(keyring: Arc<dyn Keyring>) -> Self {
        Self { keyring, wrap: Mutex::new(None) }
    }

    /// The wrap key: the one held, else the keyring's. [`Refusal::Unavailable`] when there is none to be had, whatever the reason (locked, no
    /// service, an item gone or not ours), so a sealed file is never taken for a missing one.
    fn wrap_key(&self) -> Result<LessSafeKey, Refusal> {
        let mut held = self.wrap.lock().unwrap_or_else(PoisonError::into_inner);
        if held.is_none() {
            let secret = self.keyring.lookup()?.ok_or(Refusal::Unavailable)?;
            *held = Some(decode(&secret).ok_or(Refusal::Unavailable)?);
        }
        let wrap = held.as_ref().ok_or(Refusal::Unavailable)?;
        UnboundKey::new(&AES_256_GCM, wrap.as_slice()).map(LessSafeKey::new).map_err(|_| Refusal::failed("wrap"))
    }
}

impl Seal for KeyringSeal {
    fn ready(&self) -> Readiness {
        self.keyring.readiness()
    }

    /// Keeps a wrap key, never replacing one: the item is looked up first, and one that decodes is the wrap key (nothing is stored); only an
    /// answer of "there is none" makes a new one, kept and read back to be sure it is the one the keyring holds, before anything is sealed under
    /// it. A lookup that fails is [`Refusal::Unavailable`], not "none", and an item that is there but isn't a wrap key is left as it is.
    fn provision(&self) -> Result<(), Refusal> {
        let mut held = self.wrap.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(secret) = self.keyring.lookup().map_err(|_| Refusal::Unavailable)? {
            *held = Some(decode(&secret).ok_or(Refusal::Unavailable)?);
            return Ok(());
        }
        let mut made = Zeroizing::new([0_u8; WRAP_LEN]);
        SystemRandom::new().fill(made.as_mut_slice()).map_err(|_| Refusal::failed("random"))?;
        let text = encode(made.as_slice());
        self.keyring.store(&text)?;
        let read = self.keyring.lookup()?.and_then(|secret| decode(&secret));
        if read.is_none_or(|read| read.as_slice() != made.as_slice()) {
            self.keyring.clear();
            return Err(Refusal::failed("keyring_verify"));
        }
        *held = Some(made);
        Ok(())
    }

    fn seal(&self, bound: &[u8], plain: &[u8]) -> Result<Vec<u8>, Refusal> {
        let key = self.wrap_key()?;
        let mut nonce = [0_u8; NONCE_LEN];
        SystemRandom::new().fill(&mut nonce).map_err(|_| Refusal::failed("random"))?;
        // Room for the tag, so the plain bytes are encrypted where they are and no copy of them is left behind by a growing vector.
        let mut body = Zeroizing::new(Vec::with_capacity(plain.len() + TAG_LEN));
        body.extend_from_slice(plain);
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(bound), &mut *body).map_err(|_| Refusal::failed("seal"))?;
        let mut sealed = Vec::with_capacity(NONCE_LEN + body.len());
        sealed.extend_from_slice(&nonce);
        sealed.extend_from_slice(&body);
        Ok(sealed)
    }

    fn open(&self, bound: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, Refusal> {
        let key = self.wrap_key()?;
        let (nonce, body) = sealed.split_at_checked(NONCE_LEN).filter(|(_, body)| body.len() >= TAG_LEN).ok_or(Refusal::failed("sealed"))?;
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| Refusal::failed("sealed"))?;
        let mut plain = Zeroizing::new(body.to_vec());
        let length = key.open_in_place(nonce, Aad::from(bound), &mut plain).map_err(|_| Refusal::failed("sealed"))?.len();
        plain.truncate(length);
        Ok(plain)
    }
}

const URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// `bytes` as base64url with no padding.
fn encode(bytes: &[u8]) -> Zeroizing<Vec<u8>> {
    let mut out = Zeroizing::new(Vec::with_capacity(bytes.len().div_ceil(3) * 4));
    for chunk in bytes.chunks(3) {
        let word = chunk.iter().enumerate().fold(0_u32, |word, (index, byte)| word | (u32::from(*byte) << (16 - 8 * index)));
        for index in 0..=chunk.len() {
            out.push(URL[usize::try_from((word >> (18 - 6 * index)) & 63).unwrap_or(0)]);
        }
    }
    out
}

/// A wrap key from its text: exactly 32 bytes of base64url with no padding, else `None`.
fn decode(text: &[u8]) -> Option<Zeroizing<[u8; WRAP_LEN]>> {
    if text.len() != WRAP_TEXT_LEN {
        return None;
    }
    let mut out = Zeroizing::new([0_u8; WRAP_LEN]);
    let mut at = 0;
    for chunk in text.chunks(4) {
        let mut word = 0_u32;
        for (index, byte) in chunk.iter().enumerate() {
            let value = u32::try_from(URL.iter().position(|candidate| candidate == byte)?).ok()?;
            word |= value << (18 - 6 * index);
        }
        for index in 0..chunk.len() - 1 {
            *out.get_mut(at)? = u8::try_from((word >> (16 - 8 * index)) & 255).ok()?;
            at += 1;
        }
    }
    (at == WRAP_LEN).then_some(out)
}

/// Whether the keyring can be asked at all: a session bus named, the library loaded, and then what `probe` finds when it asks. Split out so
/// the first two can be tried without a bus or a library.
fn readiness_for(bus: Option<&OsStr>, library: bool, probe: impl FnOnce() -> Readiness) -> Readiness {
    if bus.is_none_or(OsStr::is_empty) || !library {
        return Readiness::Absent;
    }
    probe()
}

// libsecret and glib, as their headers give them.

/// `GError`: a domain, a code and a message this code never reads.
#[repr(C)]
struct GError {
    domain: u32,
    code: c_int,
    _message: *mut c_char,
}

/// `SecretSchemaAttribute`: a name and a type (0, `SECRET_SCHEMA_ATTRIBUTE_STRING`).
#[repr(C)]
#[derive(Clone, Copy)]
struct SchemaAttribute {
    name: *const c_char,
    kind: c_int,
}

/// `SecretSchema`: a name, flags, 32 attributes ended by a null name, and room libsecret keeps for itself.
#[repr(C)]
struct Schema {
    name: *const c_char,
    flags: c_int,
    attributes: [SchemaAttribute; 32],
    _reserved: c_int,
    _reserved_pointers: [*mut c_void; 7],
}

/// `SECRET_ERROR_IS_LOCKED`.
const SECRET_ERROR_IS_LOCKED: c_int = 2;

type Store = unsafe extern "C" fn(*const Schema, *mut c_void, *const c_char, *const c_char, *const c_char, *mut c_void, *mut *mut GError) -> c_int;
type Lookup = unsafe extern "C" fn(*const Schema, *mut c_void, *mut c_void, *mut *mut GError) -> *mut c_char;
type Clear = unsafe extern "C" fn(*const Schema, *mut c_void, *mut c_void, *mut *mut GError) -> c_int;
type Free = unsafe extern "C" fn(*mut c_char);
type Quark = unsafe extern "C" fn() -> u32;
type TableNew = unsafe extern "C" fn(*const c_void, *const c_void, *const c_void, *const c_void) -> *mut c_void;
type TableInsert = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> c_int;
type TableUnref = unsafe extern "C" fn(*mut c_void);
type ErrorFree = unsafe extern "C" fn(*mut GError);

/// The functions this calls, loaded once.
struct Api {
    store: Store,
    lookup: Lookup,
    clear: Clear,
    free: Free,
    secret_quark: Quark,
    table_new: TableNew,
    table_insert: TableInsert,
    table_unref: TableUnref,
    error_free: ErrorFree,
    str_hash: *const c_void,
    str_equal: *const c_void,
}

// SAFETY: the pointers are addresses of C functions in libraries that stay loaded for the process's life; nothing here mutates them.
unsafe impl Send for Api {}
// SAFETY: as above, shared reads of addresses.
unsafe impl Sync for Api {}

fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(|| {
        let open = |name: &CStr| {
            // SAFETY: dlopen takes a NUL-terminated name and flags; the library stays loaded for the process's life (it is never closed).
            let library = unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
            (!library.is_null()).then_some(library)
        };
        let (secret, glib) = (open(c"libsecret-1.so.0")?, open(c"libglib-2.0.so.0")?);
        let symbol = |library: *mut c_void, name: &CStr| {
            // SAFETY: dlsym takes the handle dlopen gave and a NUL-terminated name, and gives the symbol's address or null.
            let found = unsafe { libc::dlsym(library, name.as_ptr()) };
            (!found.is_null()).then_some(found)
        };
        let (store, lookup, clear, free, secret_quark) = (
            symbol(secret, c"secret_password_storev_sync")?,
            symbol(secret, c"secret_password_lookupv_sync")?,
            symbol(secret, c"secret_password_clearv_sync")?,
            symbol(secret, c"secret_password_free")?,
            symbol(secret, c"secret_error_get_quark")?,
        );
        let (table_new, table_insert, table_unref, error_free, str_hash, str_equal) = (
            symbol(glib, c"g_hash_table_new_full")?,
            symbol(glib, c"g_hash_table_insert")?,
            symbol(glib, c"g_hash_table_unref")?,
            symbol(glib, c"g_error_free")?,
            symbol(glib, c"g_str_hash")?,
            symbol(glib, c"g_str_equal")?,
        );
        // SAFETY: each address is the C function of that name in libsecret or glib, whose declaration (the headers named above) the type matches.
        unsafe {
            Some(Api {
                store: std::mem::transmute::<*mut c_void, Store>(store),
                lookup: std::mem::transmute::<*mut c_void, Lookup>(lookup),
                clear: std::mem::transmute::<*mut c_void, Clear>(clear),
                free: std::mem::transmute::<*mut c_void, Free>(free),
                secret_quark: std::mem::transmute::<*mut c_void, Quark>(secret_quark),
                table_new: std::mem::transmute::<*mut c_void, TableNew>(table_new),
                table_insert: std::mem::transmute::<*mut c_void, TableInsert>(table_insert),
                table_unref: std::mem::transmute::<*mut c_void, TableUnref>(table_unref),
                error_free: std::mem::transmute::<*mut c_void, ErrorFree>(error_free),
                str_hash: str_hash.cast_const(),
                str_equal: str_equal.cast_const(),
            })
        }
    })
    .as_ref()
}

/// Why libsecret didn't answer.
enum Failure {
    /// A collection that exists is locked, or the person left its unlock prompt.
    Locked,
    /// No service, no bus, or an error of the system's.
    Absent,
}

/// The schema, with one string attribute `folder`.
fn schema() -> Schema {
    let none = SchemaAttribute { name: ptr::null(), kind: 0 };
    let mut attributes = [none; 32];
    attributes[0] = SchemaAttribute { name: c"folder".as_ptr(), kind: 0 };
    Schema { name: c"im.sylo.desktop.KeyWrap".as_ptr(), flags: 0, attributes, _reserved: 0, _reserved_pointers: [ptr::null_mut(); 7] }
}

/// The Secret Service's item for one keys folder.
pub struct SecretService {
    /// The hex SHA-256 of the keys folder's path, the item's one attribute.
    folder: CString,
}

impl SecretService {
    pub fn new(dir: &Path) -> Self {
        use std::os::unix::ffi::OsStrExt as _;
        let hash = digest(&SHA256, dir.as_os_str().as_bytes());
        let hex: String = hash.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        Self { folder: CString::new(hex).unwrap_or_default() }
    }

    /// Runs `call` with the attribute table and the schema, frees the table, and gives the call's result with any error it set.
    fn with_attributes<T>(&self, api: &Api, call: impl FnOnce(&Schema, *mut c_void, &mut *mut GError) -> T) -> (T, Option<Failure>) {
        let schema = schema();
        // SAFETY: g_hash_table_new_full with glib's own string hash and equality and no destroy functions (the key and value are strings this
        // owns, alive for the call), giving a table or null.
        let table = unsafe { (api.table_new)(api.str_hash, api.str_equal, ptr::null(), ptr::null()) };
        // SAFETY: a table just made (checked for null below), a static key and a value alive until after the call; glib keeps the pointers only.
        let made = !table.is_null() && unsafe { (api.table_insert)(table, c"folder".as_ptr().cast_mut().cast(), self.folder.as_ptr().cast_mut().cast()) } != 0;
        let mut error: *mut GError = ptr::null_mut();
        let result = call(&schema, if made { table } else { ptr::null_mut() }, &mut error);
        if !table.is_null() {
            // SAFETY: the table g_hash_table_new_full gave, released once.
            unsafe { (api.table_unref)(table) };
        }
        let failure = if error.is_null() && made {
            None
        } else {
            let locked = !error.is_null() && {
                // SAFETY: a GError libsecret set, read before it is freed.
                let (domain, code) = unsafe { ((*error).domain, (*error).code) };
                // SAFETY: the error-domain function of libsecret, which takes nothing.
                domain == unsafe { (api.secret_quark)() } && code == SECRET_ERROR_IS_LOCKED
            };
            if !error.is_null() {
                // SAFETY: the GError libsecret set, freed once.
                unsafe { (api.error_free)(error) };
            }
            Some(if locked { Failure::Locked } else { Failure::Absent })
        };
        (result, failure)
    }

    fn raw_lookup(&self) -> Result<Option<Zeroizing<Vec<u8>>>, Failure> {
        let api = api().ok_or(Failure::Absent)?;
        let (found, failure) = self.with_attributes(api, |schema, table, error| {
            if table.is_null() {
                return ptr::null_mut();
            }
            // SAFETY: the schema and table `with_attributes` made, a null cancellable and a place for an error; libsecret gives a string to free
            // with secret_password_free, or null.
            unsafe { (api.lookup)(schema, table, ptr::null_mut(), error) }
        });
        if let Some(failure) = failure {
            if !found.is_null() {
                // SAFETY: a string libsecret gave, freed once.
                unsafe { (api.free)(found) };
            }
            return Err(failure);
        }
        if found.is_null() {
            return Ok(None);
        }
        // SAFETY: a NUL-terminated string libsecret gave, alive until freed below.
        let secret = Zeroizing::new(unsafe { CStr::from_ptr(found) }.to_bytes().to_vec());
        // SAFETY: the string libsecret gave, freed once; libsecret wipes it as it frees it.
        unsafe { (api.free)(found) };
        Ok(Some(secret))
    }
}

impl Keyring for SecretService {
    fn readiness(&self) -> Readiness {
        readiness_for(std::env::var_os("DBUS_SESSION_BUS_ADDRESS").as_deref(), api().is_some(), || match self.raw_lookup() {
            Ok(_) => Readiness::Ready,
            Err(Failure::Locked) => Readiness::Locked,
            Err(Failure::Absent) => Readiness::Absent,
        })
    }

    fn lookup(&self) -> Result<Option<Zeroizing<Vec<u8>>>, Refusal> {
        self.raw_lookup().map_err(|_| Refusal::Unavailable)
    }

    fn store(&self, secret: &[u8]) -> Result<(), Refusal> {
        let api = api().ok_or(Refusal::Unavailable)?;
        let mut text = Zeroizing::new(secret.to_vec());
        if text.contains(&0) {
            return Err(Refusal::Misuse("not text"));
        }
        text.push(0);
        let (stored, failure) = self.with_attributes(api, |schema, table, error| {
            if table.is_null() {
                return 0;
            }
            // SAFETY: the schema and table `with_attributes` made, the default collection's alias, a label, the secret as NUL-terminated text alive for
            // the call, a null cancellable and a place for an error.
            unsafe { (api.store)(schema, table, c"default".as_ptr(), c"Sylo's keys on this computer".as_ptr(), text.as_ptr().cast(), ptr::null_mut(), error) }
        });
        if stored != 0 && failure.is_none() { Ok(()) } else { Err(Refusal::Unavailable) }
    }

    fn clear(&self) {
        let Some(api) = api() else {
            return;
        };
        let _ = self.with_attributes(api, |schema, table, error| {
            if table.is_null() {
                return 0;
            }
            // SAFETY: the schema and table `with_attributes` made, a null cancellable and a place for an error.
            unsafe { (api.clear)(schema, table, ptr::null_mut(), error) }
        });
    }
}

/// The seal for the key files in `dir`: the Secret Service's wrap key for that folder.
pub fn seal_for(dir: &Path) -> Arc<dyn Seal> {
    Arc::new(KeyringSeal::new(Arc::new(SecretService::new(dir))))
}

#[cfg(test)]
pub(super) mod fake {
    use std::sync::{Arc, Mutex};

    use zeroize::Zeroizing;

    use super::Keyring;
    use crate::keys::Refusal;
    use crate::keys::soft::Readiness;

    /// A keyring in memory: the item, how ready it says it is, and what it was asked.
    pub struct Fake {
        pub ready: Mutex<Readiness>,
        pub item: Mutex<Option<Vec<u8>>>,
        pub stores: Mutex<usize>,
        /// Whether a lookup fails (the keyring is ready, and the answer is an error all the same).
        pub lookup_fails: Mutex<bool>,
    }

    impl Fake {
        pub fn new(ready: Readiness) -> Arc<Self> {
            Arc::new(Self { ready: Mutex::new(ready), item: Mutex::new(None), stores: Mutex::new(0), lookup_fails: Mutex::new(false) })
        }
    }

    impl Keyring for Fake {
        fn readiness(&self) -> Readiness {
            *self.ready.lock().unwrap()
        }

        fn lookup(&self) -> Result<Option<Zeroizing<Vec<u8>>>, Refusal> {
            if self.readiness() != Readiness::Ready || *self.lookup_fails.lock().unwrap() {
                return Err(Refusal::Unavailable);
            }
            Ok(self.item.lock().unwrap().clone().map(Zeroizing::new))
        }

        fn store(&self, secret: &[u8]) -> Result<(), Refusal> {
            if self.readiness() != Readiness::Ready {
                return Err(Refusal::Unavailable);
            }
            *self.stores.lock().unwrap() += 1;
            *self.item.lock().unwrap() = Some(secret.to_vec());
            Ok(())
        }

        fn clear(&self) {
            *self.item.lock().unwrap() = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::sync::Arc;

    use super::fake::Fake;
    use super::{KeyringSeal, Readiness, Seal as _, SecretService, decode, encode, readiness_for};
    use crate::keys::Refusal;

    fn provisioned() -> (Arc<Fake>, KeyringSeal) {
        let keyring = Fake::new(Readiness::Ready);
        let seal = KeyringSeal::new(keyring.clone());
        seal.provision().unwrap();
        (keyring, seal)
    }

    #[test]
    fn wrap_round_trips() {
        let (keyring, seal) = provisioned();
        let sealed = seal.seal(b"sylokey2a.key", b"the key file's bytes").unwrap();
        assert_eq!(seal.open(b"sylokey2a.key", &sealed).unwrap().as_slice(), b"the key file's bytes");
        // A process that starts later reads the same item and opens what the first sealed.
        assert_eq!(KeyringSeal::new(keyring.clone()).open(b"sylokey2a.key", &sealed).unwrap().as_slice(), b"the key file's bytes");
        // The item is text, 43 characters of base64url, and not the sealed bytes' key in any other form.
        let item = keyring.item.lock().unwrap().clone().unwrap();
        assert_eq!(item.len(), 43);
        assert!(item.iter().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')));
        assert_eq!(decode(&item).unwrap().len(), 32);
        // Changed bytes, or no wrap key to open them with, are refused.
        let mut changed = sealed.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(seal.open(b"sylokey2a.key", &changed).is_err());
        assert!(seal.open(b"sylokey2a.key", &sealed[..20]).is_err());
        let (_, other) = provisioned();
        assert!(other.open(b"sylokey2a.key", &sealed).is_err(), "another wrap key");
    }

    #[test]
    fn aad_binds_the_name() {
        let (_, seal) = provisioned();
        let sealed = seal.seal(b"sylokey2sylo.tag.background.key", b"bytes").unwrap();
        assert!(seal.open(b"sylokey2sylo.tag.other.key", &sealed).is_err(), "a sealed file renamed to another alias fails to open");
        assert!(seal.open(b"sylobl2\0sylo.tag.background.key", &sealed).is_err(), "and one of another kind");
        assert!(seal.open(b"sylokey2sylo.tag.background.key", &sealed).is_ok());
    }

    #[test]
    fn nonce_is_fresh_per_write() {
        let (_, seal) = provisioned();
        let nonces: Vec<Vec<u8>> = (0..64).map(|_| seal.seal(b"sylokey2a.key", b"the same bytes").unwrap()[..12].to_vec()).collect();
        for (index, nonce) in nonces.iter().enumerate() {
            assert!(!nonces[index + 1..].contains(nonce), "a nonce was used twice");
        }
        let (first, second) = (seal.seal(b"x", b"same").unwrap(), seal.seal(b"x", b"same").unwrap());
        assert_ne!(first, second);
    }

    #[test]
    fn missing_library_or_bus_is_absent() {
        let ready = || Readiness::Ready;
        assert_eq!(readiness_for(None, true, ready), Readiness::Absent, "no session bus");
        assert_eq!(readiness_for(Some(OsStr::new("")), true, ready), Readiness::Absent, "an empty one");
        assert_eq!(readiness_for(Some(OsStr::new("unix:path=/run/user/1/bus")), false, ready), Readiness::Absent, "no libsecret");
        assert_eq!(readiness_for(Some(OsStr::new("unix:path=/run/user/1/bus")), true, || Readiness::Locked), Readiness::Locked);
        assert_eq!(readiness_for(Some(OsStr::new("unix:path=/run/user/1/bus")), true, ready), Readiness::Ready);
        // The real keyring with no bus named never reaches libsecret: a process with none (a runner, SSH) asks nothing.
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            assert_eq!(super::Keyring::readiness(&SecretService::new(std::path::Path::new("/nonexistent"))), Readiness::Absent);
        }
    }

    #[test]
    fn a_locked_keyring_gives_no_wrap_and_no_new_one() {
        let (keyring, seal) = provisioned();
        let sealed = seal.seal(b"x", b"bytes").unwrap();
        *keyring.ready.lock().unwrap() = Readiness::Locked;
        // A process that starts while it is locked can neither open nor seal, and never makes a wrap key by itself.
        let later = KeyringSeal::new(keyring.clone());
        assert_eq!(later.open(b"x", &sealed).map(|_| ()), Err(Refusal::Unavailable));
        assert_eq!(later.seal(b"x", b"bytes"), Err(Refusal::Unavailable));
        assert_eq!(*keyring.stores.lock().unwrap(), 1);
        *keyring.ready.lock().unwrap() = Readiness::Ready;
        assert!(later.open(b"x", &sealed).is_ok(), "unlocked, it works");
    }

    #[test]
    fn provisioning_is_checked_by_reading_the_item_back() {
        struct Forgetful(Arc<Fake>);
        impl super::Keyring for Forgetful {
            fn readiness(&self) -> Readiness {
                Readiness::Ready
            }
            // There is no item until one is stored, and then it reads back as another key.
            fn lookup(&self) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, Refusal> {
                Ok((*self.0.stores.lock().unwrap() > 0).then(|| zeroize::Zeroizing::new(encode(&[7; 32]).to_vec())))
            }
            fn store(&self, secret: &[u8]) -> Result<(), Refusal> {
                self.0.store(secret)
            }
            fn clear(&self) {
                self.0.clear();
            }
        }
        let inner = Fake::new(Readiness::Ready);
        let seal = KeyringSeal::new(Arc::new(Forgetful(inner.clone())));
        assert_eq!(seal.provision(), Err(Refusal::failed("keyring_verify")), "an item that reads back as another is no wrap key");
        assert!(inner.item.lock().unwrap().is_none(), "and is removed");
    }

    #[test]
    fn provisioning_reuses_the_item_that_is_there_and_never_stores_over_it() {
        let (keyring, first) = provisioned();
        let sealed = first.seal(b"x", b"bytes").unwrap();
        let item = keyring.item.lock().unwrap().clone();
        // A process that finds the item takes it as the wrap key: it stores nothing, and what the first sealed still opens.
        let later = KeyringSeal::new(keyring.clone());
        later.provision().unwrap();
        assert_eq!(*keyring.stores.lock().unwrap(), 1, "the one store was the first process's");
        assert_eq!(*keyring.item.lock().unwrap(), item, "the item is as it was");
        assert_eq!(later.open(b"x", &sealed).unwrap().as_slice(), b"bytes");
        // An item that is there but isn't a wrap key is not replaced either; nothing is sealed under it.
        *keyring.item.lock().unwrap() = Some(b"not a wrap key".to_vec());
        assert_eq!(KeyringSeal::new(keyring.clone()).provision(), Err(Refusal::Unavailable));
        assert_eq!(*keyring.stores.lock().unwrap(), 1);
        assert_eq!(keyring.item.lock().unwrap().as_deref(), Some(b"not a wrap key".as_slice()));
    }

    #[test]
    fn provisioning_with_a_lookup_that_fails_stores_nothing() {
        let (keyring, first) = provisioned();
        let item = keyring.item.lock().unwrap().clone();
        *keyring.lookup_fails.lock().unwrap() = true;
        let later = KeyringSeal::new(keyring.clone());
        assert_eq!(later.provision(), Err(Refusal::Unavailable), "an answer it can't give is not \"there is none\"");
        assert_eq!(*keyring.stores.lock().unwrap(), 1, "nothing was stored");
        assert_eq!(*keyring.item.lock().unwrap(), item, "and the item is as it was");
        *keyring.lookup_fails.lock().unwrap() = false;
        assert!(later.seal(b"x", b"bytes").is_ok(), "once it answers, the wrap key is the one kept");
        assert!(first.seal(b"x", b"bytes").is_ok());
    }

    #[test]
    fn base64url_is_exact() {
        assert_eq!(encode(&[0xfb, 0xff, 0xfe]).as_slice(), b"-__-");
        assert_eq!(encode(&[0; 32]).as_slice(), [b'A'; 43].as_slice());
        let bytes: Vec<u8> = (0..32).collect();
        assert_eq!(decode(&encode(&bytes)).unwrap().as_slice(), bytes.as_slice());
        assert!(decode(b"too short").is_none() && decode(&[b'A'; 44]).is_none() && decode(&[b'+'; 43]).is_none());
    }

    /// The real Secret Service on a Linux desktop session with gnome-keyring unlocked: run by hand as the PR's manual list says,
    /// `cargo test keys::linux::secret_service::tests::on_device -- --ignored`. It leaves no item behind.
    #[test]
    #[ignore = "needs a Linux desktop session with an unlocked Secret Service"]
    fn on_device_keyring_seals_and_reopens() {
        let dir = std::env::temp_dir().join(format!("sylo-on-device-keyring-{}", std::process::id()));
        let service = Arc::new(SecretService::new(&dir));
        assert_eq!(super::Keyring::readiness(service.as_ref()), Readiness::Ready);
        let seal = KeyringSeal::new(service.clone());
        seal.provision().unwrap();
        let sealed = seal.seal(b"sylokey2on-device.key", b"bytes").unwrap();
        let later = KeyringSeal::new(Arc::new(SecretService::new(&dir)));
        assert_eq!(later.open(b"sylokey2on-device.key", &sealed).unwrap().as_slice(), b"bytes");
        super::Keyring::clear(service.as_ref());
        assert!(super::Keyring::lookup(service.as_ref()).unwrap().is_none(), "the item is gone");
    }
}
