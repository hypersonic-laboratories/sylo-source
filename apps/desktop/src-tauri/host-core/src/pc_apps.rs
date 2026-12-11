//! The apps a PC finds and starts, judged from what the host read (device-host spec, "Its apps" in the Windows entry), so every rule is tested on
//! every system: a shortcut's own bytes, an App Paths value, where a target lies, what a program's manifest asks for, and the program a name finds.
//! Nothing here asks the disk, the registry or the system: the host reads them and judges what it read here.

use crate::pc_paths;

// A shell link's header size and class id (MS-SHLLINK 2.1), the class id's first three fields little-endian as the file holds them.
const HEADER_SIZE: usize = 0x4C;
const LINK_CLSID: [u8; 16] = [0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];

// The header's link flags this reader acts on (MS-SHLLINK 2.1.1).
const HAS_ID_LIST: u32 = 0x1;
const HAS_LINK_INFO: u32 = 0x2;
const HAS_NAME: u32 = 0x4;
const HAS_RELATIVE_PATH: u32 = 0x8;
const HAS_WORKING_DIR: u32 = 0x10;
const HAS_ARGUMENTS: u32 = 0x20;
const HAS_ICON_LOCATION: u32 = 0x40;
const IS_UNICODE: u32 = 0x80;
const FORCE_NO_LINK_INFO: u32 = 0x100;
const HAS_DARWIN_ID: u32 = 0x1000;

// `LinkInfo`'s header without and with the Unicode offsets, and its flag for a path on a local volume (MS-SHLLINK 2.3).
const INFO_HEADER: usize = 0x1C;
const INFO_HEADER_UNICODE: usize = 0x24;
const VOLUME_ID_AND_LOCAL_BASE_PATH: u32 = 0x1;

// The extra data blocks read, each of one fixed size: a target written with environment variables, and an installer's advertised shortcut.
const ENVIRONMENT_BLOCK: u32 = 0xA000_0001;
const DARWIN_BLOCK: u32 = 0xA000_0006;
const PATH_BLOCK: usize = 0x314;
const PATH_ANSI: usize = 260;

/// What a shortcut says of its target, read from its own bytes with none of the shell's code run, so reading one starts or loads nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Link {
    /// The target's path on a local volume, as `LinkInfo` gives it (`C:\Program Files\App\app.exe`): `None` for a network share or no `LinkInfo`.
    pub target: Option<String>,
    /// The target as written with environment variables (`%ProgramFiles%\App\app.exe`), not expanded; Windows prefers it to `target`.
    pub target_env: Option<String>,
    /// The shortcut's own arguments, never passed or read for meaning: only whether there are any. `None` for none.
    pub arguments: Option<String>,
    /// Its working folder, never used: a program starts in its own folder.
    pub working: Option<String>,
    /// An installer advertises it: opening one can have Windows Installer repair or install the product.
    pub darwin: bool,
}

impl Link {
    /// The link in `bytes` (MS-SHLLINK), every length checked against the bytes left. `None` for anything not read whole, a wrong header, and text
    /// that can't be decoded: ANSI text is taken only when it is ASCII, as the system's code page is not known here.
    pub fn read(bytes: &[u8]) -> Option<Link> {
        let mut rest = Cursor(bytes);
        if rest.size()? != HEADER_SIZE || rest.take(LINK_CLSID.len())? != LINK_CLSID {
            return None;
        }
        let flags = rest.u32()?;
        // The rest of the header (attributes, times, size, icon index, show command, hot key) says nothing of the target.
        rest.take(HEADER_SIZE - 24)?;
        if flags & HAS_ID_LIST != 0 {
            let size = rest.u16()?;
            rest.take(size)?;
        }
        let mut target = None;
        if flags & HAS_LINK_INFO != 0 {
            let local = local_path(rest.structure()?)?;
            if flags & FORCE_NO_LINK_INFO == 0 {
                target = local;
            }
        }
        let unicode = flags & IS_UNICODE != 0;
        let mut field = |flag: u32| if flags & flag == 0 { Some(None) } else { rest.string(unicode).map(Some) };
        field(HAS_NAME)?;
        field(HAS_RELATIVE_PATH)?;
        let working = field(HAS_WORKING_DIR)?;
        let arguments = field(HAS_ARGUMENTS)?.filter(|arguments| !arguments.is_empty());
        field(HAS_ICON_LOCATION)?;
        let (target_env, darwin) = extra_data(&mut rest, flags & HAS_DARWIN_ID != 0)?;
        Some(Link { target, target_env, arguments, working, darwin })
    }

    /// The program this shortcut names, or why it names no app: an advertised one, one with no file target, a target [`program_at`] refuses, and
    /// one with arguments to a program whose app is its arguments. The written target, expanded by `expand`, is taken before `LinkInfo`'s.
    pub fn program(&self, places: &Places, expand: &dyn Fn(&str) -> Option<String>) -> Result<Target, NotAnApp> {
        if self.darwin {
            return Err(NotAnApp::Advertised);
        }
        // A written target that won't expand leaves the one Windows would fall back on, `LinkInfo`'s path.
        let written = self.target_env.as_deref().and_then(|written| expanded(written, expand));
        let text = written.or_else(|| self.target.clone()).ok_or(NotAnApp::NotAProgram)?;
        let target = program_at(&text, places)?;
        if self.arguments.is_some() && arguments_make_the_app(target.path()) {
            return Err(NotAnApp::ArgumentsMakeTheApp);
        }
        Ok(target)
    }
}

// The bytes of a shortcut still to read.
struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }

    fn u16(&mut self) -> Option<usize> {
        Some(usize::from(u16::from_le_bytes(self.take(2)?.try_into().ok()?)))
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn size(&mut self) -> Option<usize> {
        usize::try_from(self.u32()?).ok()
    }

    // A structure that starts with its own size, that size included.
    fn structure(&mut self) -> Option<&'a [u8]> {
        let size = usize::try_from(u32_at(self.0, 0)?).ok()?;
        if size < 4 {
            return None;
        }
        self.take(size)
    }

    // A string of the string data: a count of characters, then that many UTF-16 units or ANSI bytes, with no terminator.
    fn string(&mut self, unicode: bool) -> Option<String> {
        let count = self.u16()?;
        if unicode { wide(self.take(count * 2)?) } else { ascii(self.take(count)?) }
    }
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn wide(bytes: &[u8]) -> Option<String> {
    let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
    String::from_utf16(&units).ok()
}

// A NUL-terminated UTF-16 string at the start of `bytes`, which must hold its terminator.
fn wide_z(bytes: &[u8]) -> Option<String> {
    let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
    String::from_utf16(units.get(..units.iter().position(|&unit| unit == 0)?)?).ok()
}

// ANSI text in the system's code page, which is not known here: only ASCII reads the same in every one.
fn ascii(bytes: &[u8]) -> Option<String> {
    if bytes.is_ascii() { String::from_utf8(bytes.to_vec()).ok() } else { None }
}

fn ascii_z(bytes: &[u8]) -> Option<String> {
    ascii(bytes.get(..bytes.iter().position(|&byte| byte == 0)?)?)
}

// The target's path on a local volume as `LinkInfo` gives it: its base path and common suffix, from the Unicode offsets where its header holds
// them. `Some(None)` for a target on a network share; `None` for a structure not read whole.
fn local_path(info: &[u8]) -> Option<Option<String>> {
    let header = usize::try_from(u32_at(info, 4)?).ok()?;
    if !(header == INFO_HEADER || header >= INFO_HEADER_UNICODE) || header > info.len() {
        return None;
    }
    if u32_at(info, 8)? & VOLUME_ID_AND_LOCAL_BASE_PATH == 0 {
        return Some(None);
    }
    let (base, suffix) = if header >= INFO_HEADER_UNICODE {
        (wide_z(text_at(info, header, 0x1C)?)?, wide_z(text_at(info, header, 0x20)?)?)
    } else {
        (ascii_z(text_at(info, header, 0x10)?)?, ascii_z(text_at(info, header, 0x18)?)?)
    };
    Some(Some(base + &suffix))
}

// The bytes from the offset `LinkInfo` holds at `field`: past its header, inside the structure.
fn text_at(info: &[u8], header: usize, field: usize) -> Option<&[u8]> {
    let offset = usize::try_from(u32_at(info, field)?).ok()?;
    if offset < header { None } else { info.get(offset..) }
}

// The extra data up to its terminal block, which must be there, so a shortcut cut short never loses a block that would have kept it out. An unknown
// block is passed over by its size; one of the two read must have their fixed size and the target's be there once.
fn extra_data(rest: &mut Cursor<'_>, darwin_flag: bool) -> Option<(Option<String>, bool)> {
    let (mut target_env, mut seen_env, mut darwin) = (None, false, darwin_flag);
    loop {
        let size = rest.size()?;
        if size < 4 {
            return Some((target_env, darwin));
        }
        let block = rest.take(size - 4)?;
        let signature = u32_at(block, 0)?;
        match signature {
            ENVIRONMENT_BLOCK if size == PATH_BLOCK && !seen_env => {
                seen_env = true;
                target_env = written_target(block.get(4..)?)?;
            }
            DARWIN_BLOCK if size == PATH_BLOCK => darwin = true,
            ENVIRONMENT_BLOCK | DARWIN_BLOCK => return None,
            _ => {}
        }
    }
}

// The environment block's target: its Unicode copy, else its ANSI one, each NUL-terminated inside its field. `Some(None)` when both are empty.
fn written_target(data: &[u8]) -> Option<Option<String>> {
    let (ansi, unicode) = data.split_at_checked(PATH_ANSI)?;
    let unicode = wide_z(unicode)?;
    if !unicode.is_empty() {
        return Some(Some(unicode));
    }
    let ansi = ascii_z(ansi)?;
    Some((!ansi.is_empty()).then_some(ansi))
}

/// The path an App Paths key's default value names: surrounding spaces and quotes taken off, anything after a closing quote left, and each `%VAR%`
/// expanded by `expand`. `None` for a value that names no path: empty, a quote left open or inside, or a variable `expand` doesn't know.
pub fn app_path(raw: &str, expand: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let raw = raw.trim_matches(' ');
    let written = match raw.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"')?.0,
        None => raw,
    };
    let path = expanded(written.trim_matches(' '), expand)?;
    let path = path.trim_matches(' ');
    (!path.is_empty() && !path.contains('"')).then(|| path.to_owned())
}

// `text` with each `%NAME%` replaced by what `expand` gives for that name, as written; a `%` that opens no name `expand` knows is no path, as a
// variable left unexpanded would name a folder that is not there.
fn expanded(text: &str, expand: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let mut path = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('%') {
        let (name, tail) = after.split_once('%')?;
        if name.is_empty() {
            return None;
        }
        path.push_str(before);
        path.push_str(&expand(name)?);
        rest = tail;
    }
    path.push_str(rest);
    Some(path)
}

/// The places a target is judged against, each a canonical PC path (`pc_paths`), so a work's files and Sylo's own never start as an app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Places {
    /// The user folder (`/C:/Users/ana`): outside its `AppData` is where the files ops reach and a work's files land.
    pub home: String,
    /// The Windows folder (`/C:/Windows`), whose `SysWOW64` programs are the same apps as their `System32` namesakes.
    pub windows: String,
    /// The folders Sylo keeps its own data or program in, and the one the person's Sylo lives in.
    pub own: Vec<String>,
}

impl Places {
    // Whether every place is canonical, so a target can be judged against them at all.
    fn known(&self) -> bool {
        pc_paths::is_canonical(&self.home) && pc_paths::is_canonical(&self.windows) && self.own.iter().all(|own| pc_paths::is_canonical(own))
    }
}

/// A listed target that may be an app, by its canonical path, marked where only its package may stand for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// A program started by this path; one in `SysWOW64` is given as its `System32` namesake, the one started.
    Exe(String),
    /// A program in a folder packaged apps live in: the app of the installed package that holds it, or no app.
    Packaged(String),
}

impl Target {
    /// Its canonical path.
    pub fn path(&self) -> &str {
        match self {
            Target::Exe(path) | Target::Packaged(path) => path,
        }
    }
}

/// Why a listed target is no app, so a name that reaches only it is `app_missing`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotAnApp {
    /// No path on a drive letter, or a name in it Windows would read another way: a network place, a device, the `\\?\` and `\\.\` forms.
    NoPath,
    /// No program: a name that doesn't end in `.exe`, or a shortcut to no file (a shell folder, a Control Panel item, an address).
    NotAProgram,
    /// Where a work's files land or Sylo keeps its own: the user folder outside `AppData`, `AppData\Local\Temp`, Sylo's own folders.
    OutOfPlace,
    /// An uninstaller, by its file name: a steered work must not remove an app with one click on Yes.
    Uninstaller,
    /// A shortcut an installer advertises, which opening could have Windows Installer repair or install.
    Advertised,
    /// A shortcut with arguments to a shell, a script host, an installer or a launcher, whose app is its arguments.
    ArgumentsMakeTheApp,
}

/// The program a target names, judged as text, as written and again by the path the system opens: a drive-letter path (`C:\a\b.exe` or
/// `/C:/a/b.exe`) of names `pc_paths::segment_ok` takes, ending in `.exe`, where apps live, and no uninstaller; nowhere when `places` aren't canonical.
pub fn program_at(text: &str, places: &Places) -> Result<Target, NotAnApp> {
    let path = drive_path(text).ok_or(NotAnApp::NoPath)?;
    let file = path.rsplit('/').next().unwrap_or_default();
    if !file.rsplit_once('.').is_some_and(|(stem, extension)| !stem.is_empty() && pc_paths::same_name(extension, "exe")) {
        return Err(NotAnApp::NotAProgram);
    }
    if !places.known() {
        return Err(NotAnApp::OutOfPlace);
    }
    let uninstaller = starts_as(file, "unins") || holds(file, "uninstall");
    let path = namesake_in_system32(&path, &places.windows).unwrap_or(path);
    let in_home = |names: &str| within(&path, &format!("{}/{names}", places.home));
    if (within(&path, &places.home) && !in_home(APP_DATA)) || in_home(TEMP) || places.own.iter().any(|own| within(&path, own)) {
        return Err(NotAnApp::OutOfPlace);
    }
    if uninstaller {
        return Err(NotAnApp::Uninstaller);
    }
    // Packages install in `Program Files\WindowsApps`, or `WindowsApps` at the root of another drive; the person's app execution aliases each start one.
    let names: Vec<&str> = path.split('/').skip(2).collect();
    let under = |folder: &[&str]| names.len() > folder.len() && folder.iter().zip(&names).all(|(own, written)| pc_paths::same_name(written, own));
    if under(&["Program Files", "WindowsApps"]) || under(&["WindowsApps"]) || in_home(ALIASES) {
        return Ok(Target::Packaged(path));
    }
    Ok(Target::Exe(path))
}

const APP_DATA: &str = "AppData";
const TEMP: &str = "AppData/Local/Temp";
const ALIASES: &str = "AppData/Local/Microsoft/WindowsApps";

/// The `System32` namesake of a canonical path in the Windows folder `windows`'s `SysWOW64`, so a program and its 32-bit copy are one app and
/// the 64-bit one starts. `None` for a path anywhere else, or when either isn't canonical.
pub fn namesake_in_system32(path: &str, windows: &str) -> Option<String> {
    let wow = format!("{windows}/SysWOW64");
    if !pc_paths::is_canonical(path) || !pc_paths::is_canonical(windows) || !within(path, &wow) {
        return None;
    }
    let rest: Vec<&str> = path.split('/').skip(wow.split('/').count()).collect();
    (!rest.is_empty()).then(|| format!("{windows}/System32/{}", rest.join("/")))
}

/// Whether a shortcut's name, as Start shows it, names an uninstaller: one starting with `Uninstall`, in any letter case.
pub fn names_an_uninstaller(name: &str) -> bool {
    starts_as(name.trim_start(), "uninstall")
}

// The canonical path `text` names as a drive-letter path in the host's form or Windows', the letter raised; `None` for any other form (a network
// place, `\\?\`, `\\.\`, `\??\`, a drive-relative or relative path), a drive alone, and a name `pc_paths::segment_ok` refuses.
fn drive_path(text: &str) -> Option<String> {
    let (letter, tail, separator) = match text.as_bytes() {
        [b'/', letter, b':', b'/', ..] => (*letter, text.get(4..)?, '/'),
        [letter, b':', b'\\', ..] => (*letter, text.get(3..)?, '\\'),
        _ => return None,
    };
    if !letter.is_ascii_alphabetic() || !tail.split(separator).all(pc_paths::segment_ok) {
        return None;
    }
    let path = format!("/{}:/{}", char::from(letter.to_ascii_uppercase()), tail.split(separator).collect::<Vec<_>>().join("/"));
    pc_paths::is_canonical(&path).then_some(path)
}

// Whether the canonical `path` is `root` or inside it, names compared as the disk compares them.
fn within(path: &str, root: &str) -> bool {
    let mut names = path.split('/');
    root.split('/').all(|own| names.next().is_some_and(|written| pc_paths::same_name(written, own)))
}

// Whether `text` starts with, or holds, `word`, letter case as the disk compares names.
fn starts_as(text: &str, word: &str) -> bool {
    let length = word.chars().count();
    text.chars().count() >= length && pc_paths::same_name(&text.chars().take(length).collect::<String>(), word)
}

fn holds(text: &str, word: &str) -> bool {
    text.char_indices().any(|(at, _)| starts_as(&text[at..], word))
}

/// The programs whose app is their arguments: shells, script hosts, installers and launchers, by file name without `.exe`. A shortcut with
/// arguments to one names no app; one without is an app like any other.
const HOSTS: [&str; 22] = [
    "cmd",
    "powershell",
    "pwsh",
    "wsl",
    "bash",
    "conhost",
    "msiexec",
    "mmc",
    "control",
    "rundll32",
    "explorer",
    "wscript",
    "cscript",
    "mshta",
    "python",
    "pythonw",
    "py",
    "pyw",
    "node",
    "java",
    "javaw",
    "update",
];

/// Whether the program `file_name` (or a path ending in it) is one whose app a shortcut's arguments make, so such a shortcut names no app; by
/// file name without `.exe`, letter case as the disk compares names.
pub fn arguments_make_the_app(file_name: &str) -> bool {
    let file = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    let stem = file.rsplit_once('.').filter(|(_, extension)| pc_paths::same_name(extension, "exe")).map_or(file, |(stem, _)| stem);
    HOSTS.iter().any(|host| pc_paths::same_name(stem, host))
}

/// The most of a manifest's text the scan reads. Provisional, not measured: a program's manifest is a few KiB, and a text cut here is `Unknown`
/// unless what was read already elevates, so a cut never lets an elevation through as `Invoker`.
const MOST_MANIFEST: usize = 64 * 1024;

/// What a program's manifest asks to run as, read as data before it starts, so a launch never raises a program above the person's standing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    /// It asks for the person's own standing (`asInvoker`), and nothing that elevates.
    Invoker,
    /// It asks for more: `requireAdministrator`, `highestAvailable`, `uiAccess` or `autoElevate`.
    Elevated,
    /// No manifest text, one that states no level, or one cut before it was read whole: no reason to refuse, as for a manifest that can't be read.
    Unknown,
}

/// The level a manifest's text asks for: `requestedExecutionLevel`'s `level` and `uiAccess`, and `autoElevate`, in any attribute order, quote
/// style or namespace prefix, values in any letter case. Comments, declarations and instructions are passed over, as the system's parser does.
pub fn level(manifest: &str) -> Level {
    let mut end = manifest.len().min(MOST_MANIFEST);
    while !manifest.is_char_boundary(end) {
        end -= 1;
    }
    let mut invoker = false;
    let mut tokens = Tokens(&manifest[..end]).peekable();
    while let Some(token) = tokens.next() {
        let Token::Tag(tag) = token else { continue };
        let name_end = tag.find(|character: char| character.is_whitespace() || character == '/').unwrap_or(tag.len());
        let name = local(&tag[..name_end]);
        if name.eq_ignore_ascii_case("requestedExecutionLevel") {
            for (attribute, value) in attributes(&tag[name_end..]) {
                let is = |wanted: &str| local(attribute).eq_ignore_ascii_case(wanted);
                let says = |word: &str| value.trim().eq_ignore_ascii_case(word);
                if (is("level") && (says("requireAdministrator") || says("highestAvailable"))) || (is("uiAccess") && says("true")) {
                    return Level::Elevated;
                }
                invoker |= is("level") && says("asInvoker");
            }
        } else if name.eq_ignore_ascii_case("autoElevate") && !tag.ends_with('/') {
            let mut content = String::new();
            while let Some(Token::Text(text)) = tokens.next_if(|token| matches!(token, Token::Text(_))) {
                content.push_str(&unescaped(text));
            }
            if content.trim().eq_ignore_ascii_case("true") {
                return Level::Elevated;
            }
        }
    }
    if invoker && end == manifest.len() { Level::Invoker } else { Level::Unknown }
}

// A name without its namespace prefix (`ms_asmv2:requestedExecutionLevel`).
fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

// A piece of a manifest's markup: a tag's text between `<` and `>`, or character data, a CDATA section's included.
enum Token<'a> {
    Tag(&'a str),
    Text(&'a str),
}

// The markup's tags and text in order. A comment, a declaration and a processing instruction give nothing, so what is written inside one is not
// read as an element; a `>` inside a quoted attribute value ends no tag. A tag never closed ends the scan.
struct Tokens<'a>(&'a str);

impl<'a> Iterator for Tokens<'a> {
    type Item = Token<'a>;

    fn next(&mut self) -> Option<Token<'a>> {
        loop {
            if self.0.is_empty() {
                return None;
            }
            let Some(markup) = self.0.strip_prefix('<') else {
                let (text, rest) = self.0.split_at(self.0.find('<').unwrap_or(self.0.len()));
                self.0 = rest;
                return Some(Token::Text(text));
            };
            if let Some(comment) = markup.strip_prefix("!--") {
                self.0 = comment.split_once("-->").map_or("", |(_, rest)| rest);
            } else if let Some(data) = markup.strip_prefix("![CDATA[") {
                let (text, rest) = data.split_once("]]>").unwrap_or((data, ""));
                self.0 = rest;
                return Some(Token::Text(text));
            } else if let Some(instruction) = markup.strip_prefix('?') {
                self.0 = instruction.split_once("?>").map_or("", |(_, rest)| rest);
            } else if let Some(declaration) = markup.strip_prefix('!') {
                self.0 = declaration.split_once('>').map_or("", |(_, rest)| rest);
            } else {
                let end = tag_end(markup)?;
                self.0 = &markup[end + 1..];
                return Some(Token::Tag(&markup[..end]));
            }
        }
    }
}

// Where a tag's `>` is, outside a quoted value.
fn tag_end(markup: &str) -> Option<usize> {
    let mut quote = None;
    for (at, character) in markup.char_indices() {
        match (quote, character) {
            (None, '>') => return Some(at),
            (None, '"' | '\'') => quote = Some(character),
            (Some(open), _) if character == open => quote = None,
            _ => {}
        }
    }
    None
}

// A tag's attributes after its name, each value with its references replaced; the first that isn't `name = "value"` or `name = 'value'` ends them.
fn attributes(mut rest: &str) -> Vec<(&str, String)> {
    let mut found = Vec::new();
    loop {
        rest = rest.trim_start();
        let Some((name, after)) = rest.split_once('=') else { break };
        let name = name.trim_end();
        let after = after.trim_start();
        let Some(quote) = after.chars().next().filter(|&character| character == '"' || character == '\'') else { break };
        let Some((value, tail)) = after[1..].split_once(quote) else { break };
        if name.is_empty() || name.contains(char::is_whitespace) {
            break;
        }
        found.push((name, unescaped(value)));
        rest = tail;
    }
    found
}

// Text with XML's character and entity references replaced, so an encoded value is read as the system's parser reads it; an unknown one stays.
fn unescaped(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('&') {
        plain.push_str(before);
        match after.split_once(';').and_then(|(reference, tail)| Some((entity(reference)?, tail))) {
            Some((character, tail)) => {
                plain.push(character);
                rest = tail;
            }
            None => {
                plain.push('&');
                rest = after;
            }
        }
    }
    plain.push_str(rest);
    plain
}

fn entity(reference: &str) -> Option<char> {
    match reference {
        "lt" => Some('<'),
        "gt" => Some('>'),
        "amp" => Some('&'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        _ => {
            let number = reference.strip_prefix('#')?;
            let code = match number.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => number.parse().ok()?,
            };
            char::from_u32(code)
        }
    }
}

/// The program an app is, as a launch starts it and the policy knows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Program {
    /// A program file, by its canonical path (`/C:/Program Files/App/app.exe`).
    Exe(String),
    /// A packaged app, started by the system's activation of its app user model id (`<family>!<app>`).
    Packaged {
        /// Its app user model id.
        aumid: String,
        /// Its program's file name (`WindowsTerminal.exe`) where known: from its package's manifest, or the process that runs it.
        exe: Option<String>,
        /// It draws its own windows, as its package's manifest says; until that is read it counts as drawn in the system's frame.
        own_windows: bool,
    },
}

impl Program {
    /// Whether two are one program, the same path or the same app user model id, letter case as Windows compares them, so two entries of one
    /// app never make a name name two.
    pub fn same(&self, other: &Program) -> bool {
        match (self, other) {
            (Program::Exe(one), Program::Exe(other)) => pc_paths::same_name(one, other),
            (Program::Packaged { aumid: one, .. }, Program::Packaged { aumid: other, .. }) => pc_paths::same_name(one, other),
            _ => false,
        }
    }

    // Its program's file name, where known.
    fn file(&self) -> Option<&str> {
        match self {
            Program::Exe(path) => path.rsplit(['/', '\\']).next(),
            Program::Packaged { exe, .. } => exe.as_deref(),
        }
    }
}

/// An app that runs, as the host's list of processes gives it; a packaged app's process is given as its `Program::Packaged`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Running {
    /// The program that runs.
    pub program: Program,
    /// Its program's description, the name Windows shows for it (`Google Chrome`), where it has one.
    pub description: Option<String>,
}

/// How an app is listed: Start's names are matched as names, App Paths' keys as file names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Listed {
    /// By the name Start shows: a shortcut's, or a packaged app's display name.
    Start(String),
    /// By an App Paths key, a program's file name (`excel.exe`).
    AppPaths(String),
}

/// One app Windows lists, by one of its names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// The name it is listed by.
    pub listed: Listed,
    /// The program it starts.
    pub program: Program,
}

/// The program a call's `app` names: one, or none for no app and for two, so a call never reaches an app it did not mean.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    /// The one program the name finds.
    One {
        /// The program.
        program: Program,
        /// The name Start shows for it, where one is listed: the one the call gave, when it gave one.
        name: Option<String>,
    },
    /// No program, or more than one: `app_missing`.
    None,
}

/// The program `named` names on a PC (rule 16): an app that runs, by its file name with or without `.exe`, description or listed name; else a
/// Start name; else a listed program's file name. Each ignores case, and the first step that finds anything decides.
pub fn resolve(named: &str, running: &[Running], catalogue: &[Entry]) -> Found {
    let named = named.trim();
    // Only names are compared, so no path, command line or address a call gives is ever started.
    if named.is_empty() || named.contains(['\\', '/', ':']) {
        return Found::None;
    }
    let by_file = |program: &Program| program.file().is_some_and(|file| same_file(file, named));
    let by_listing = |entry: &Entry| match &entry.listed {
        Listed::Start(name) => same_words(name, named),
        Listed::AppPaths(key) => same_file(key, named),
    };
    let runs = running.iter().filter(|app| {
        by_file(&app.program)
            || app.description.as_deref().is_some_and(|described| same_words(described, named))
            || catalogue.iter().any(|entry| entry.program.same(&app.program) && by_listing(entry))
    });
    let by_start = catalogue.iter().filter(|entry| matches!(&entry.listed, Listed::Start(name) if same_words(name, named)));
    let by_name = catalogue.iter().filter(|entry| by_file(&entry.program) || matches!(&entry.listed, Listed::AppPaths(key) if same_file(key, named)));
    let found = one(runs.map(|app| &app.program)).or_else(|| one(by_start.map(|entry| &entry.program))).or_else(|| one(by_name.map(|entry| &entry.program)));
    match found {
        Some(Some(program)) => Found::One { name: shown(program, catalogue, named), program: program.clone() },
        _ => Found::None,
    }
}

// What a step of the match found: `None` for nothing, so the next step looks; `Some(None)` for two programs or more, which decides no app.
fn one<'a>(mut programs: impl Iterator<Item = &'a Program>) -> Option<Option<&'a Program>> {
    let first = programs.next()?;
    Some(programs.all(|other| other.same(first)).then_some(first))
}

// The name Start shows for a program: the one `named` matched, else its first.
fn shown(program: &Program, catalogue: &[Entry], named: &str) -> Option<String> {
    start_names(program, catalogue).find(|name| same_words(name, named)).or_else(|| start_names(program, catalogue).next()).cloned()
}

fn start_names<'a>(program: &'a Program, catalogue: &'a [Entry]) -> impl Iterator<Item = &'a String> {
    catalogue.iter().filter(move |entry| entry.program.same(program)).filter_map(|entry| match &entry.listed {
        Listed::Start(name) => Some(name),
        Listed::AppPaths(_) => None,
    })
}

// Two names alike ignoring case, as a Mac's are: each in Unicode lower case.
fn same_words(one: &str, other: &str) -> bool {
    one.trim().to_lowercase() == other.trim().to_lowercase()
}

// A file name and a name alike with or without `.exe`, ignoring case.
fn same_file(file: &str, named: &str) -> bool {
    let id = exe_id(file);
    !id.is_empty() && id == exe_id(named)
}

/// The exe id the policy is handed for a program, for `model::known_as`: its file name without `.exe`, in lower case; a packaged app's frame's,
/// `applicationframehost`, unless it draws its own windows and its program is known, so a framed app is protected as every op in it already is.
pub fn policy_exe(program: &Program) -> String {
    match program {
        Program::Exe(path) => exe_id(path),
        Program::Packaged { exe: Some(exe), own_windows: true, .. } => exe_id(exe),
        Program::Packaged { .. } => FRAME.to_owned(),
    }
}

/// The program that draws packaged apps' frames, whose id a framed app is known by.
const FRAME: &str = "applicationframehost";

// A path's or a file name's exe id, as the Windows hands' `model::app_id` makes it: the file name without its folder and a `.exe` in any ASCII
// case, in Unicode lower case.
fn exe_id(path: &str) -> String {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let stem = match file.rsplit_once('.') {
        Some((stem, extension)) if extension.eq_ignore_ascii_case("exe") => stem,
        _ => file,
    };
    stem.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::{
        DARWIN_BLOCK, ENVIRONMENT_BLOCK, Entry, FORCE_NO_LINK_INFO, Found, HAS_ARGUMENTS, HAS_DARWIN_ID, HAS_ICON_LOCATION, HAS_ID_LIST, HAS_LINK_INFO,
        HAS_NAME, HAS_RELATIVE_PATH, HAS_WORKING_DIR, HOSTS, IS_UNICODE, LINK_CLSID, Level, Link, Listed, MOST_MANIFEST, NotAnApp, PATH_BLOCK, Places, Program,
        Running, Target, app_path, arguments_make_the_app, level, names_an_uninstaller, namesake_in_system32, policy_exe, program_at, resolve,
    };

    const HOME: &str = "/C:/Users/ana";

    fn places() -> Places {
        Places {
            home: HOME.to_owned(),
            windows: "/C:/Windows".to_owned(),
            own: vec!["/C:/Users/ana/AppData/Local/im.sylo.desktop".to_owned(), "/C:/Program Files/Sylo".to_owned()],
        }
    }

    // The person's environment as the system builds it, names ignoring case as Windows reads them.
    fn environment(name: &str) -> Option<String> {
        let value = match name.to_ascii_uppercase().as_str() {
            "PROGRAMFILES" => r"C:\Program Files",
            "PROGRAMFILES(X86)" => r"C:\Program Files (x86)",
            "SYSTEMROOT" | "WINDIR" => r"C:\Windows",
            "LOCALAPPDATA" => r"C:\Users\ana\AppData\Local",
            "USERPROFILE" => r"C:\Users\ana",
            "SYSTEMDRIVE" => "C:",
            "PROCESSOR_ARCHITECTURE" => "AMD64",
            _ => return None,
        };
        Some(value.to_owned())
    }

    fn utf16(text: &str) -> Vec<u8> {
        text.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }

    fn u32s(values: &[usize]) -> Vec<u8> {
        values.iter().flat_map(|&value| u32::try_from(value).expect("a u32").to_le_bytes()).collect()
    }

    // A shell link written as the format lays it out, from the parts a test names; its strings are Unicode unless `ansi`.
    #[derive(Clone, Default)]
    struct Shortcut {
        flags: u32,
        ansi: bool,
        id_list: Option<Vec<u8>>,
        info: Option<Vec<u8>>,
        strings: Vec<(u32, String)>,
        blocks: Vec<Vec<u8>>,
    }

    impl Shortcut {
        fn id_list(mut self) -> Self {
            // One item and the list's terminator: what a shell folder's id list holds, which names no file.
            self.id_list =
                Some(vec![0x14, 0x00, 0x1F, 0x50, 0xE0, 0x4F, 0xD0, 0x20, 0xEA, 0x3A, 0x69, 0x10, 0xA2, 0xD8, 0x08, 0x00, 0x2B, 0x30, 0x30, 0x9D, 0, 0]);
            self
        }

        // `LinkInfo` for a path on a local volume, with the Unicode offsets or without; the ANSI copy as Windows writes one it can't encode.
        fn local(mut self, base: &str, suffix: &str, unicode: bool) -> Self {
            let header = if unicode { 0x24 } else { 0x1C };
            let ansi = |text: &str| -> Vec<u8> { text.chars().map(|character| if character.is_ascii() { character as u8 } else { b'?' }).chain([0]).collect() };
            let mut tail = u32s(&[0x11, 3, 0x1234_5678, 0x10]);
            tail.push(0);
            let base_at = header + tail.len();
            tail.extend(ansi(base));
            let suffix_at = header + tail.len();
            tail.extend(ansi(suffix));
            let mut offsets = vec![header, 1, header, base_at, 0, suffix_at];
            if unicode {
                offsets.push(header + tail.len());
                tail.extend(utf16(base));
                tail.extend([0, 0]);
                offsets.push(header + tail.len());
                tail.extend(utf16(suffix));
                tail.extend([0, 0]);
            }
            let mut info = u32s(&[header + tail.len()]);
            info.extend(u32s(&offsets));
            info.extend(tail);
            self.info = Some(info);
            self
        }

        // `LinkInfo` for a target on a network share alone.
        fn network(mut self) -> Self {
            let mut tail = u32s(&[0x14 + 15, 0x2, 0x14, 0, 0]);
            tail.extend(b"\\\\server\\share\0");
            tail.extend(b"app.exe\0");
            let mut info = u32s(&[0x1C + tail.len(), 0x1C, 0x2, 0, 0, 0x1C, 0x1C + 0x14 + 15]);
            info.extend(tail);
            self.info = Some(info);
            self
        }

        fn string(mut self, flag: u32, text: &str) -> Self {
            self.strings.push((flag, text.to_owned()));
            self
        }

        fn arguments(self, text: &str) -> Self {
            self.string(HAS_ARGUMENTS, text)
        }

        // A block of one of the two fixed-size kinds: an ANSI copy of `text` in 260 bytes, then a UTF-16 one in 520.
        fn path_block(mut self, signature: u32, text: &str) -> Self {
            let mut block = u32s(&[PATH_BLOCK]);
            block.extend(signature.to_le_bytes());
            let mut ansi: Vec<u8> = text.bytes().filter(u8::is_ascii).collect();
            ansi.resize(260, 0);
            let mut wide = utf16(text);
            wide.resize(520, 0);
            block.extend(ansi);
            block.extend(wide);
            self.blocks.push(block);
            self
        }

        fn env(self, target: &str) -> Self {
            self.path_block(ENVIRONMENT_BLOCK, target)
        }

        // An installer's descriptor of the product and feature, whose text the reader never reads.
        fn darwin(self) -> Self {
            self.path_block(DARWIN_BLOCK, "AppProduct>AppFeature")
        }

        // A block this reader passes over: a known folder's, 0x1C bytes.
        fn other_block(mut self) -> Self {
            let mut block = u32s(&[0x1C, 0xA000_000B]);
            block.extend([0x7C; 20]);
            self.blocks.push(block);
            self
        }

        fn bytes(&self) -> Vec<u8> {
            let mut flags = self.flags | if self.ansi { 0 } else { IS_UNICODE };
            flags |= if self.id_list.is_some() { HAS_ID_LIST } else { 0 } | if self.info.is_some() { HAS_LINK_INFO } else { 0 };
            let mut strings = self.strings.clone();
            strings.sort_by_key(|(flag, _)| *flag);
            for (flag, _) in &strings {
                flags |= flag;
            }
            let mut bytes = u32s(&[0x4C]);
            bytes.extend(LINK_CLSID);
            bytes.extend(flags.to_le_bytes());
            bytes.extend([0; 52]);
            if let Some(list) = &self.id_list {
                bytes.extend(u16::try_from(list.len()).expect("a u16").to_le_bytes());
                bytes.extend(list);
            }
            if let Some(info) = &self.info {
                bytes.extend(info);
            }
            // The string data in the format's order, which is its flags' order.
            for (_, text) in &strings {
                let encoded = if self.ansi { text.as_bytes().to_vec() } else { utf16(text) };
                let count = if self.ansi { encoded.len() } else { encoded.len() / 2 };
                bytes.extend(u16::try_from(count).expect("a u16").to_le_bytes());
                bytes.extend(encoded);
            }
            for block in &self.blocks {
                bytes.extend(block);
            }
            bytes.extend(u32s(&[0]));
            bytes
        }
    }

    const CHROME: &str = r"C:\Program Files\Google\Chrome\Application\chrome.exe";

    fn read(shortcut: &Shortcut) -> Link {
        Link::read(&shortcut.bytes()).expect("a link read whole")
    }

    fn program_of(shortcut: &Shortcut) -> Result<Target, NotAnApp> {
        read(shortcut).program(&places(), &environment)
    }

    #[test]
    fn a_shortcut_names_its_target_by_link_info_in_unicode_or_in_ascii() {
        let unicode = Shortcut::default().id_list().local(r"C:\Program Files\Café\", "Café.exe", true);
        assert_eq!(read(&unicode).target.as_deref(), Some(r"C:\Program Files\Café\Café.exe"));
        assert_eq!(program_of(&unicode), Ok(Target::Exe("/C:/Program Files/Café/Café.exe".to_owned())));
        let ansi = Shortcut { ansi: true, ..Shortcut::default() }.id_list().local(CHROME, "", false);
        assert_eq!(read(&ansi), Link { target: Some(CHROME.to_owned()), ..Link::default() });
        assert_eq!(program_of(&ansi), Ok(Target::Exe("/C:/Program Files/Google/Chrome/Application/chrome.exe".to_owned())));
    }

    #[test]
    fn ansi_text_beyond_ascii_is_not_read_as_any_code_page() {
        let mut bytes = Shortcut { ansi: true, ..Shortcut::default() }.local(r"C:\Caf?\app.exe", "", false).bytes();
        let at = bytes.iter().position(|&byte| byte == b'?').expect("the placeholder");
        bytes[at] = 0xE9;
        assert_eq!(Link::read(&bytes), None);
        let arguments = Shortcut { ansi: true, ..Shortcut::default() }.local(CHROME, "", false).arguments("--café");
        assert_eq!(Link::read(&arguments.bytes()), None);
        // A Unicode string that is no UTF-16, a lone surrogate, is not read either.
        let mut bytes = Shortcut::default().local(CHROME, "", false).arguments("--x").bytes();
        let length = bytes.len();
        bytes[length - 8..length - 6].copy_from_slice(&0xD800_u16.to_le_bytes());
        assert_eq!(Link::read(&bytes), None);
    }

    #[test]
    fn a_shortcut_written_with_environment_variables_names_the_expanded_target_before_link_info() {
        let shortcut = Shortcut::default().id_list().local(r"C:\Old\app.exe", "", false).env(r"%ProgramFiles%\App\app.exe");
        assert_eq!(read(&shortcut).target_env.as_deref(), Some(r"%ProgramFiles%\App\app.exe"));
        assert_eq!(program_of(&shortcut), Ok(Target::Exe("/C:/Program Files/App/app.exe".to_owned())));
        // A variable the person's environment lacks leaves `LinkInfo`'s path, as Windows falls back on its own.
        let unknown = Shortcut::default().local(r"C:\Old\app.exe", "", false).env(r"%NOWHERE%\app.exe");
        assert_eq!(program_of(&unknown), Ok(Target::Exe("/C:/Old/app.exe".to_owned())));
        // The written target is judged, never the other: one in Downloads is out of place whatever `LinkInfo` says.
        let downloads = Shortcut::default().local(CHROME, "", false).env(r"%USERPROFILE%\Downloads\app.exe");
        assert_eq!(program_of(&downloads), Err(NotAnApp::OutOfPlace));
        // Its ANSI copy stands when the Unicode one is empty.
        let mut bytes = Shortcut::default().env(r"%windir%\explorer.exe").bytes();
        let unicode = bytes.len() - 4 - 520;
        bytes[unicode..unicode + 520].fill(0);
        assert_eq!(Link::read(&bytes).and_then(|link| link.target_env).as_deref(), Some(r"%windir%\explorer.exe"));
    }

    #[test]
    fn a_shortcuts_arguments_keep_out_only_a_program_whose_app_they_make() {
        let browser = Shortcut::default().local(CHROME, "", false).arguments("--source-shortcut-location=start-menu");
        assert_eq!(read(&browser).arguments.as_deref(), Some("--source-shortcut-location=start-menu"));
        assert!(program_of(&browser).is_ok(), "a browser with a flag still opens");
        for host in [r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", r"C:\Windows\System32\cmd.exe", r"C:\Users\ana\AppData\Local\App\Update.exe"]
        {
            let with = Shortcut::default().local(host, "", false).arguments("-NoExit -Command x");
            assert_eq!(program_of(&with), Err(NotAnApp::ArgumentsMakeTheApp), "{host}");
            let without = Shortcut::default().local(host, "", false);
            assert!(program_of(&without).is_ok(), "{host}: without arguments it is an app");
        }
        // Arguments of spaces alone are arguments; an empty field is none.
        let spaces = Shortcut::default().local(r"C:\Windows\System32\cmd.exe", "", false).arguments("  ");
        assert_eq!(program_of(&spaces), Err(NotAnApp::ArgumentsMakeTheApp));
        let empty = Shortcut::default().local(r"C:\Windows\System32\cmd.exe", "", false).arguments("");
        assert_eq!(read(&empty).arguments, None);
        assert!(program_of(&empty).is_ok());
        // Judged on the target as written, so a host written with variables is kept out too.
        let written = Shortcut::default().env(r"%windir%\system32\cmd.exe").arguments("/k");
        assert_eq!(program_of(&written), Err(NotAnApp::ArgumentsMakeTheApp));
    }

    #[test]
    fn an_advertised_shortcut_is_no_app_by_its_block_or_its_flag() {
        let block = Shortcut::default().local(CHROME, "", false).darwin();
        assert!(read(&block).darwin);
        assert_eq!(program_of(&block), Err(NotAnApp::Advertised));
        let flag = Shortcut { flags: HAS_DARWIN_ID, ..Shortcut::default() }.local(CHROME, "", false);
        assert_eq!(program_of(&flag), Err(NotAnApp::Advertised));
    }

    #[test]
    fn every_string_is_read_and_the_working_folder_kept() {
        let shortcut = Shortcut::default()
            .local(CHROME, "", true)
            .string(HAS_NAME, "Browse the web")
            .string(HAS_RELATIVE_PATH, r"..\..\Program Files\Google\Chrome\Application\chrome.exe")
            .string(HAS_WORKING_DIR, r"C:\Program Files\Google\Chrome\Application")
            .string(HAS_ICON_LOCATION, r"C:\Program Files\Google\Chrome\Application\chrome.exe")
            .other_block();
        let link = read(&shortcut);
        assert_eq!(link.working.as_deref(), Some(r"C:\Program Files\Google\Chrome\Application"));
        assert_eq!(link, Link { target: Some(CHROME.to_owned()), working: link.working.clone(), ..Link::default() });
        let ansi = Shortcut { ansi: true, ..shortcut };
        assert_eq!(read(&ansi), link);
    }

    #[test]
    fn a_shortcut_to_no_file_names_no_program() {
        let alone = Shortcut::default().id_list();
        assert_eq!(read(&alone), Link::default());
        assert_eq!(program_of(&alone), Err(NotAnApp::NotAProgram));
        assert_eq!(read(&Shortcut::default().network()).target, None);
        assert_eq!(program_of(&Shortcut::default().network()), Err(NotAnApp::NotAProgram));
        let ignored = Shortcut { flags: FORCE_NO_LINK_INFO, ..Shortcut::default() }.local(CHROME, "", false);
        assert_eq!(read(&ignored).target, None, "LinkInfo the flags say to ignore");
    }

    // Every fixture, cut at every length short of its end, is no link: a block, a string or the terminal block missing is never read as absent.
    #[test]
    fn a_shortcut_cut_short_anywhere_is_not_read() {
        let fixtures = [
            Shortcut::default().id_list().local(r"C:\Program Files\Café\", "Café.exe", true).arguments("-x").env(r"%ProgramFiles%\Café\Café.exe").darwin(),
            Shortcut { ansi: true, ..Shortcut::default() }.local(CHROME, "", false).string(HAS_WORKING_DIR, r"C:\x").other_block(),
            Shortcut::default().id_list(),
        ];
        for fixture in fixtures {
            let bytes = fixture.bytes();
            assert!(Link::read(&bytes).is_some());
            for length in 0..bytes.len() {
                assert_eq!(Link::read(&bytes[..length]), None, "cut at {length} of {}", bytes.len());
            }
        }
    }

    #[test]
    fn a_size_that_runs_past_the_bytes_or_its_structure_is_not_read() {
        let patched = |shortcut: &Shortcut, at: usize, value: &[u8]| {
            let mut bytes = shortcut.bytes();
            bytes[at..at + value.len()].copy_from_slice(value);
            Link::read(&bytes)
        };
        let listed = Shortcut::default().id_list();
        assert_eq!(patched(&listed, 0x4C, &0xFFFF_u16.to_le_bytes()), None, "the id list");
        let local = Shortcut::default().local(CHROME, "", false);
        let length = u32::try_from(local.bytes().len()).expect("a u32");
        assert_eq!(patched(&local, 0x4C, &length.to_le_bytes()), None, "LinkInfo's size");
        assert_eq!(patched(&local, 0x4C, &3_u32.to_le_bytes()), None, "a LinkInfo smaller than its size field");
        assert_eq!(patched(&local, 0x4C + 4, &0x20_u32.to_le_bytes()), None, "a header of neither size");
        assert_eq!(patched(&local, 0x4C + 4, &0x400_u32.to_le_bytes()), None, "a header past the structure");
        assert_eq!(patched(&local, 0x4C + 0x10, &0x400_u32.to_le_bytes()), None, "the base path's offset");
        assert_eq!(patched(&local, 0x4C + 0x10, &4_u32.to_le_bytes()), None, "a base path inside the header");
        // The base path's terminator overwritten, so it runs to the end of LinkInfo.
        let mut unterminated = local.info.clone().expect("LinkInfo");
        let last = unterminated.len() - 1;
        unterminated[last] = b'x';
        unterminated[last - 1] = b'x';
        assert_eq!(Link::read(&Shortcut { info: Some(unterminated), ..local.clone() }.bytes()), None, "a path with no terminator");
        let argued = Shortcut::default().arguments("-x");
        assert_eq!(patched(&argued, 0x4C, &0x100_u16.to_le_bytes()), None, "a string's count");
        let blocked = Shortcut::default().env(r"%windir%\x.exe");
        assert_eq!(patched(&blocked, 0x4C, &0x1000_u32.to_le_bytes()), None, "a block's size");
        assert_eq!(patched(&blocked, 0x4C, &0x310_u32.to_le_bytes()), None, "an environment block of another size");
        assert_eq!(patched(&blocked, 0x4C, &6_u32.to_le_bytes()), None, "a block too small for its signature");
        // The environment block's Unicode target with no terminator in its field.
        let mut bytes = blocked.bytes();
        let unicode = bytes.len() - 4 - 520;
        bytes[unicode..unicode + 520].fill(b'x');
        assert_eq!(Link::read(&bytes), None);
        let twice = Shortcut::default().env(r"%windir%\a.exe").env(r"%windir%\b.exe");
        assert_eq!(Link::read(&twice.bytes()), None, "two environment blocks");
    }

    #[test]
    fn a_header_of_another_size_or_class_is_no_shortcut() {
        let good = Shortcut::default().local(CHROME, "", false).bytes();
        assert!(Link::read(&good).is_some());
        let mut size = good.clone();
        size[0] = 0x4D;
        assert_eq!(Link::read(&size), None);
        let mut class = good.clone();
        class[4] = 0x02;
        assert_eq!(Link::read(&class), None);
        assert_eq!(Link::read(&[]), None);
    }

    fn exe(path: &str) -> Result<Target, NotAnApp> {
        Ok(Target::Exe(path.to_owned()))
    }

    #[test]
    fn a_program_on_a_fixed_drive_or_in_appdata_is_an_app() {
        for (text, expected) in [
            ("/C:/Program Files/App/app.exe", "/C:/Program Files/App/app.exe"),
            (r"C:\Program Files\App\app.exe", "/C:/Program Files/App/app.exe"),
            (r"c:\program files\app\APP.EXE", "/C:/program files/app/APP.EXE"),
            ("/c:/Tools/tool.Exe", "/C:/Tools/tool.Exe"),
            ("/D:/Apps/tool/tool.exe", "/D:/Apps/tool/tool.exe"),
            ("/C:/Users/ana/AppData/Local/Programs/App/app.exe", "/C:/Users/ana/AppData/Local/Programs/App/app.exe"),
            (r"C:\Users\ana\AppData\Roaming\Zoom\bin\Zoom.exe", "/C:/Users/ana/AppData/Roaming/Zoom/bin/Zoom.exe"),
            ("/C:/Users/ana/appdata/local/programs/x.exe", "/C:/Users/ana/appdata/local/programs/x.exe"),
            ("/C:/Users/ana/AppData/Local/Templates/x.exe", "/C:/Users/ana/AppData/Local/Templates/x.exe"),
            ("/C:/Program Files/Sylon/x.exe", "/C:/Program Files/Sylon/x.exe"),
            ("/C:/Windows/explorer.exe", "/C:/Windows/explorer.exe"),
            ("/C:/Windows/System32/cmd.exe", "/C:/Windows/System32/cmd.exe"),
            ("/C:/Program Files (x86)/WindowsApps/x.exe", "/C:/Program Files (x86)/WindowsApps/x.exe"),
            ("/C:/Program Files/WindowsAppsX/x.exe", "/C:/Program Files/WindowsAppsX/x.exe"),
            ("/C:/Bunins/bunins.exe", "/C:/Bunins/bunins.exe"),
            ("/C:/Tools/unin.exe", "/C:/Tools/unin.exe"),
        ] {
            assert_eq!(program_at(text, &places()), exe(expected), "{text}");
        }
    }

    #[test]
    fn a_name_that_doesnt_end_in_exe_is_no_program() {
        for text in [
            "/C:/Tools/x.com",
            "/C:/Tools/x.bat",
            "/C:/Tools/x.cmd",
            "/C:/Tools/x.scr",
            "/C:/Tools/x.lnk",
            "/C:/Windows/System32/compmgmt.msc",
            "/C:/Tools/x.ps1",
            "/C:/Tools/x.exe.txt",
            "/C:/Tools/x.exe1",
            "/C:/Tools/exe",
            "/C:/Tools/.exe",
            "/C:/Tools",
        ] {
            assert_eq!(program_at(text, &places()), Err(NotAnApp::NotAProgram), "{text}");
        }
    }

    #[test]
    fn a_path_on_no_drive_letter_or_with_a_name_windows_reads_another_way_is_none() {
        for text in [
            "/C:/Tools/x.EXE ",
            "/C:/Tools/x.exe.",
            r"\\server\share\x.exe",
            r"\\?\C:\x.exe",
            r"\\.\C:\x.exe",
            r"\??\C:\x.exe",
            r"\\?\UNC\server\share\x.exe",
            "x.exe",
            "/x.exe",
            r"\x.exe",
            "C:x.exe",
            "C:/x.exe",
            r"C:\a/b.exe",
            "/C:/a\\b.exe",
            r"C:\nul.exe",
            r"C:\con\x.exe",
            r"C:\a\..\x.exe",
            r"C:\a\\x.exe",
            "/C:/x.exe:stream",
            r"1:\x.exe",
            "/C:",
            r"C:\",
            "\"C:\\x.exe\"",
            "",
        ] {
            assert_eq!(program_at(text, &places()), Err(NotAnApp::NoPath), "{text:?}");
        }
    }

    #[test]
    fn the_user_folder_outside_appdata_temp_and_sylos_own_folders_are_out_of_place() {
        for text in [
            "/C:/Users/ana/Downloads/x.exe",
            "/C:/Users/ana/Desktop/x.exe",
            "/C:/Users/ana/Sylo/x.exe",
            "/C:/Users/ana/x.exe",
            "/C:/USERS/ANA/Downloads/x.exe",
            r"c:\users\ana\Desktop\Portable\x.exe",
            "/C:/Users/ana/Documents/AppData/x.exe",
            "/C:/Users/ana/AppData/Local/Temp/x.exe",
            "/C:/Users/ana/AppData/Local/Temp/7zS1A2B/setup.exe",
            "/C:/Users/ana/appdata/LOCAL/temp/x.exe",
            "/C:/Program Files/Sylo/sylo-desktop.exe",
            "/C:/PROGRAM FILES/sylo/x.exe",
            "/C:/Users/ana/AppData/Local/im.sylo.desktop/updates/x.exe",
        ] {
            assert_eq!(program_at(text, &places()), Err(NotAnApp::OutOfPlace), "{text}");
        }
    }

    #[test]
    fn places_that_arent_canonical_keep_every_program_out() {
        let broken = [
            Places { home: "/C:/Users/ana/".to_owned(), ..places() },
            Places { windows: r"C:\Windows".to_owned(), ..places() },
            Places { own: vec!["Sylo".to_owned()], ..places() },
        ];
        for places in broken {
            assert_eq!(program_at("/C:/Program Files/App/app.exe", &places), Err(NotAnApp::OutOfPlace), "{places:?}");
        }
    }

    #[test]
    fn an_uninstaller_is_no_app_by_its_file_name_or_its_start_name() {
        for text in [
            "/C:/Program Files/App/unins000.exe",
            "/C:/Program Files/App/UNINS001.EXE",
            "/C:/Program Files/App/Uninstall.exe",
            "/C:/Program Files/App/MyUninstaller.exe",
            "/C:/Program Files/App/App-UNINSTALL-helper.exe",
            "/C:/Users/ana/AppData/Local/Programs/App/Uninstall App.exe",
        ] {
            assert_eq!(program_at(text, &places()), Err(NotAnApp::Uninstaller), "{text}");
        }
        for name in ["Uninstall App", "uninstall", "  UNINSTALL App"] {
            assert!(names_an_uninstaller(name), "{name}");
        }
        for name in ["App", "App Uninstall", "Uninstal", ""] {
            assert!(!names_an_uninstaller(name), "{name}");
        }
    }

    #[test]
    fn a_program_where_packaged_apps_live_is_marked_as_its_packages() {
        for text in [
            r"C:\Program Files\WindowsApps\Microsoft.WindowsNotepad_11.2507.26.0_x64__8wekyb3d8bbwe\Notepad\Notepad.exe",
            "/C:/program files/windowsapps/App_1.0_x64__abc/app.exe",
            "/D:/Program Files/WindowsApps/App_1.0_x64__abc/app.exe",
            "/D:/WindowsApps/App_1.0_x64__abc/app.exe",
            "/C:/Users/ana/AppData/Local/Microsoft/WindowsApps/wt.exe",
        ] {
            assert!(matches!(program_at(text, &places()), Ok(Target::Packaged(_))), "{text}");
        }
        let notepad = "/C:/Program Files/WindowsApps/App_1.0_x64__abc/app.exe";
        assert_eq!(program_at(notepad, &places()), Ok(Target::Packaged(notepad.to_owned())));
    }

    #[test]
    fn a_program_in_syswow64_is_its_system32_namesake() {
        assert_eq!(program_at("/C:/Windows/SysWOW64/cmd.exe", &places()), exe("/C:/Windows/System32/cmd.exe"));
        assert_eq!(
            program_at(r"C:\WINDOWS\syswow64\WindowsPowerShell\v1.0\powershell.exe", &places()),
            exe("/C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe")
        );
        assert_eq!(program_at("/D:/Windows/SysWOW64/x.exe", &places()), exe("/D:/Windows/SysWOW64/x.exe"), "another drive's is no Windows folder");
        assert_eq!(namesake_in_system32("/C:/Windows/SysWOW64", "/C:/Windows"), None);
        assert_eq!(namesake_in_system32("/C:/Windows/System32/x.exe", "/C:/Windows"), None);
        assert_eq!(namesake_in_system32("/C:/Windows/SysWOW64x/x.exe", "/C:/Windows"), None);
        assert_eq!(namesake_in_system32("/C:/Windows/SysWOW64/x.exe", r"C:\Windows"), None);
    }

    #[test]
    fn an_app_paths_value_is_a_path_unquoted_expanded_and_alone() {
        for (raw, expected) in [
            (r#""C:\Program Files\App\app.exe""#, r"C:\Program Files\App\app.exe"),
            (r"  C:\Program Files\App\app.exe  ", r"C:\Program Files\App\app.exe"),
            (r#""C:\Program Files\App\app.exe" --profile x"#, r"C:\Program Files\App\app.exe"),
            (r#"" C:\App\app.exe ""#, r"C:\App\app.exe"),
            (r"%ProgramFiles%\App\app.exe", r"C:\Program Files\App\app.exe"),
            (r#""%ProgramFiles(x86)%\App\app.exe""#, r"C:\Program Files (x86)\App\app.exe"),
            (r"%SystemDrive%\Apps\%PROCESSOR_ARCHITECTURE%\app.exe", r"C:\Apps\AMD64\app.exe"),
        ] {
            assert_eq!(app_path(raw, &environment).as_deref(), Some(expected), "{raw}");
        }
        for raw in [r"%NOWHERE%\app.exe", r"%%\app.exe", r"%ProgramFiles\app.exe", r#""C:\App\app.exe"#, r#"C:\App\"app".exe"#, "", "   ", r#""""#] {
            assert_eq!(app_path(raw, &environment), None, "{raw}");
        }
        // Nothing past an unquoted path is told from the path, so it stays and the target is then no program.
        let argued = app_path(r"C:\App\app.exe -x", &environment).expect("a path");
        assert_eq!(program_at(&argued, &places()), Err(NotAnApp::NotAProgram));
    }

    #[test]
    fn a_manifest_that_asks_for_more_than_the_persons_standing_is_elevated() {
        for manifest in [
            r#"<requestedExecutionLevel level="requireAdministrator" uiAccess="false"/>"#,
            r#"<requestedExecutionLevel uiAccess='false' level='highestAvailable' />"#,
            r#"<requestedExecutionLevel level="asInvoker" uiAccess="true"></requestedExecutionLevel>"#,
            r#"<requestedExecutionLevel uiAccess="TRUE" level="asInvoker"/>"#,
            r#"<ms_asmv2:requestedExecutionLevel level = "requireadministrator" />"#,
            r#"<requestedExecutionLevel level="&#114;equireAdministrator"/>"#,
            r#"<requestedExecutionLevel level="asInvoker" uiAccess="&#x74;rue"/>"#,
            r#"<x note=">"/><requestedExecutionLevel level="highestAvailable"/>"#,
            "<autoElevate>true</autoElevate>",
            r#"<asmv3:autoElevate xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">True</asmv3:autoElevate>"#,
            "<autoElevate>\n  TRUE  \n</autoElevate>",
            "<autoElevate><![CDATA[true]]></autoElevate>",
            "<autoElevate><!-- set -->true</autoElevate>",
            // A quote inside a comment hides nothing after the comment ends.
            r#"<!-- " --><requestedExecutionLevel level="requireAdministrator"/><!-- " -->"#,
        ] {
            assert_eq!(level(manifest), Level::Elevated, "{manifest}");
        }
    }

    #[test]
    fn a_manifest_that_asks_for_the_persons_own_standing_is_invoker_and_one_that_says_nothing_unknown() {
        for manifest in [
            r#"<requestedExecutionLevel level="asInvoker" uiAccess="false"/>"#,
            r#"<ms_asmv3:requestedExecutionLevel level='asInvoker' uiAccess='false'></ms_asmv3:requestedExecutionLevel><autoElevate>false</autoElevate>"#,
            // The template a project's manifest starts from keeps the other levels in a comment.
            "<trustInfo><security><requestedPrivileges>\n<!-- UAC Manifest Options\n  replace the requestedExecutionLevel node with one of the following.\n\n\
             <requestedExecutionLevel  level=\"asInvoker\" uiAccess=\"false\" />\n\
             <requestedExecutionLevel  level=\"requireAdministrator\" uiAccess=\"false\" />\n\
             <requestedExecutionLevel  level=\"highestAvailable\" uiAccess=\"false\" />\n-->\n\
             <requestedExecutionLevel level=\"asInvoker\" uiAccess=\"false\" />\n</requestedPrivileges></security></trustInfo>",
            "<?xml version=\"1.0\"?><!DOCTYPE x><requestedExecutionLevel level=\"asInvoker\"/><autoElevate/>",
        ] {
            assert_eq!(level(manifest), Level::Invoker, "{manifest}");
        }
        for manifest in [
            "",
            r#"<assembly><assemblyIdentity name="App" version="1.0.0.0"/></assembly>"#,
            r#"<requestedExecutionLevel level="asAdministrator"/>"#,
            "<requestedExecutionLevel level=\"requireAdministrator\"",
            "<!-- <requestedExecutionLevel level=\"requireAdministrator\"/> -->",
        ] {
            assert_eq!(level(manifest), Level::Unknown, "{manifest}");
        }
    }

    #[test]
    fn a_manifest_is_read_only_so_far_and_a_cut_one_is_never_invoker() {
        let padding = format!("<!--{}-->", "x".repeat(MOST_MANIFEST));
        let elevated = r#"<requestedExecutionLevel level="requireAdministrator"/>"#;
        let invoker = r#"<requestedExecutionLevel level="asInvoker"/>"#;
        assert_eq!(level(&format!("{elevated}{padding}")), Level::Elevated);
        assert_eq!(level(&format!("{invoker}{padding}")), Level::Unknown, "what lies past the cut could elevate");
        assert_eq!(level(&format!("{invoker}{padding}{elevated}")), Level::Unknown);
        // Cut inside a character of more than one byte, at a boundary before it: the odd byte before them puts the limit mid-character.
        let wide = format!("{invoker} {}", "é".repeat(MOST_MANIFEST));
        assert!(!wide.is_char_boundary(MOST_MANIFEST));
        assert_eq!(level(&wide), Level::Unknown);
    }

    #[test]
    fn a_shell_script_host_or_launcher_is_one_whose_app_its_arguments_make() {
        for host in HOSTS {
            for name in [host.to_owned(), format!("{host}.exe"), format!("{}.EXE", host.to_uppercase()), format!(r"C:\Tools\{host}.exe")] {
                assert!(arguments_make_the_app(&name), "{name}");
            }
        }
        assert!(arguments_make_the_app("cſcript.exe"), "the disk's letter case, where a long s is an s");
        for name in ["chrome.exe", "cmdx.exe", "python3.exe", "Update.exe.exe", "powershell_ise.exe", "updater.exe", "nodejs.exe", ""] {
            assert!(!arguments_make_the_app(name), "{name}");
        }
    }

    #[test]
    fn the_device_host_spec_names_these_hosts() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let words = SPEC.split_whitespace().collect::<Vec<_>>().join(" ");
        let start = words.find("Those programs are ").expect("the sentence on hosts") + "Those programs are ".len();
        let end = start + words[start..].find(" (the Update.exe").expect("its end");
        let ticked: Vec<&str> = words[start..end].split('`').skip(1).step_by(2).collect();
        assert_eq!(ticked, HOSTS);
    }

    fn program(path: &str) -> Program {
        Program::Exe(path.to_owned())
    }

    fn packaged(aumid: &str, exe: Option<&str>, own_windows: bool) -> Program {
        Program::Packaged { aumid: aumid.to_owned(), exe: exe.map(str::to_owned), own_windows }
    }

    fn start(name: &str, program: &Program) -> Entry {
        Entry { listed: Listed::Start(name.to_owned()), program: program.clone() }
    }

    fn app_paths(key: &str, program: &Program) -> Entry {
        Entry { listed: Listed::AppPaths(key.to_owned()), program: program.clone() }
    }

    fn runs(program: &Program, description: Option<&str>) -> Running {
        Running { program: program.clone(), description: description.map(str::to_owned) }
    }

    fn found(program: &Program, name: Option<&str>) -> Found {
        Found::One { program: program.clone(), name: name.map(str::to_owned) }
    }

    const CHROME_AT: &str = "/C:/Program Files/Google/Chrome/Application/chrome.exe";
    const ZOOM_AT: &str = "/C:/Users/ana/AppData/Roaming/Zoom/bin/Zoom.exe";
    const TERMINAL: &str = "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App";

    #[test]
    fn an_app_that_runs_is_found_first_by_its_file_name_description_or_listed_name() {
        let chrome = program(CHROME_AT);
        let other = program("/D:/Portable/chrome.exe");
        let catalogue = [start("Google Chrome", &chrome), start("chrome", &other)];
        let running = [runs(&chrome, Some("Google Chrome"))];
        for named in ["chrome", "chrome.exe", "CHROME.EXE", "google chrome", "  Google Chrome  "] {
            assert_eq!(resolve(named, &running, &catalogue), found(&chrome, Some("Google Chrome")), "{named}");
        }
        // Its listed name decides at the first step though two programs share it in the list.
        let zoom = program(ZOOM_AT);
        let catalogue = [start("Zoom Workplace", &zoom), start("Zoom Workplace", &program("/C:/Program Files/Zoom/bin/Zoom.exe"))];
        assert_eq!(resolve("zoom workplace", &[runs(&zoom, None)], &catalogue), found(&zoom, Some("Zoom Workplace")));
        assert_eq!(resolve("zoom workplace", &[], &catalogue), Found::None);
        // By an App Paths key of its program, and with no Start name, by its description alone.
        let paint = program("/C:/Program Files/Paint/mspaint.exe");
        assert_eq!(resolve("pbrush", &[runs(&paint, None)], &[app_paths("pbrush.exe", &paint)]), found(&paint, None));
        assert_eq!(resolve("Paint", &[runs(&paint, Some("Paint"))], &[]), found(&paint, None));
    }

    #[test]
    fn two_programs_that_run_by_one_name_are_none_whatever_the_list_says() {
        let one = program("/C:/Windows/System32/notepad.exe");
        let two = program("/C:/Tools/notepad.exe");
        let catalogue = [start("Notepad", &one)];
        assert_eq!(resolve("notepad", &[runs(&one, None), runs(&two, None)], &catalogue), Found::None);
        // One program that runs twice is one.
        assert_eq!(resolve("notepad", &[runs(&one, None), runs(&one, Some("Notepad"))], &catalogue), found(&one, Some("Notepad")));
    }

    #[test]
    fn a_start_name_is_matched_before_a_file_name() {
        let packaged_notepad = packaged("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", None, false);
        let tool = program("/C:/Tools/notepad.exe");
        let catalogue = [start("Classic tool", &tool), start("Notepad", &packaged_notepad)];
        assert_eq!(resolve("notepad", &[], &catalogue), found(&packaged_notepad, Some("Notepad")));
        assert_eq!(resolve("notepad.exe", &[], &catalogue), found(&tool, Some("Classic tool")), "no Start name holds the .exe");
        let excel = program("/C:/Program Files/Microsoft Office/root/Office16/EXCEL.EXE");
        assert_eq!(resolve("excel", &[], &[app_paths("excel.exe", &excel)]), found(&excel, None));
        assert_eq!(resolve("Excel.exe", &[], &[app_paths("excel.exe", &excel)]), found(&excel, None));
    }

    #[test]
    fn two_programs_of_one_name_are_none_and_one_program_listed_twice_is_one() {
        let mine = program("/C:/Users/ana/AppData/Local/Programs/Editor/editor.exe");
        let everyones = program("/C:/Program Files/Editor/editor.exe");
        let catalogue = [start("Editor", &mine), start("Editor", &everyones), app_paths("solo.exe", &mine)];
        assert_eq!(resolve("editor", &[], &catalogue), Found::None);
        assert_eq!(resolve("editor.exe", &[], &catalogue), Found::None, "by file name too");
        // The step that found two decides, though the next would find one.
        let catalogue = [start("solo", &mine), start("solo", &everyones), app_paths("solo.exe", &mine)];
        assert_eq!(resolve("solo", &[], &catalogue), Found::None);
        // The person's and every user's shortcut to one path, in another letter case, and a package listed twice, are one program.
        let zoom = program(ZOOM_AT);
        let catalogue = [start("Zoom", &zoom), start("Zoom", &program("/C:/USERS/ana/AppData/Roaming/Zoom/bin/zoom.exe")), app_paths("Zoom.exe", &zoom)];
        assert_eq!(resolve("zoom", &[], &catalogue), found(&zoom, Some("Zoom")));
        let terminal = packaged(TERMINAL, None, false);
        let catalogue = [start("Terminal", &terminal), start("Terminal", &packaged(TERMINAL, Some("WindowsTerminal.exe"), true))];
        assert_eq!(resolve("terminal", &[], &catalogue), found(&terminal, Some("Terminal")));
    }

    #[test]
    fn a_packaged_app_is_found_by_its_display_name_and_by_its_program_once_known() {
        let terminal = packaged(TERMINAL, None, false);
        let catalogue = [start("Windows Terminal", &terminal)];
        assert_eq!(resolve("windows terminal", &[], &catalogue), found(&terminal, Some("Windows Terminal")));
        assert_eq!(resolve("windowsterminal", &[], &catalogue), Found::None, "its program not read yet");
        let known = packaged(TERMINAL, Some("WindowsTerminal.exe"), true);
        assert_eq!(resolve("WindowsTerminal", &[], &[start("Windows Terminal", &known)]), found(&known, Some("Windows Terminal")));
        assert_eq!(resolve("windowsterminal", &[runs(&known, None)], &catalogue), found(&known, Some("Windows Terminal")));
    }

    #[test]
    fn names_ignore_case_in_unicode() {
        let app = program("/C:/Program Files/Ärger/Ärger.exe");
        let catalogue = [start("Ärger Studio", &app)];
        assert_eq!(resolve("ÄRGER STUDIO", &[], &catalogue), found(&app, Some("Ärger Studio")));
        assert_eq!(resolve("ärger", &[], &catalogue), found(&app, Some("Ärger Studio")));
    }

    #[test]
    fn a_twin_id_names_nothing_until_it_is_read_as_its_programs_file_name() {
        let chrome = program(CHROME_AT);
        let catalogue = [start("Google Chrome", &chrome)];
        assert_eq!(resolve("com.google.Chrome", &[runs(&chrome, Some("Google Chrome"))], &catalogue), Found::None);
        assert_eq!(resolve("chrome", &[], &catalogue), found(&chrome, Some("Google Chrome")));
    }

    #[test]
    fn a_path_command_line_or_address_names_nothing() {
        let chrome = program(CHROME_AT);
        let catalogue = [start("Google Chrome", &chrome), start("a:b", &chrome)];
        for named in
            [CHROME_AT, r"C:\Program Files\Google\Chrome\Application\chrome.exe", "chrome.exe --flag /x", "https://example.com", "a:b", "x\\y", "", "   "]
        {
            assert_eq!(resolve(named, &[runs(&chrome, Some(named))], &catalogue), Found::None, "{named:?}");
        }
    }

    #[test]
    fn the_policy_knows_a_program_by_its_exe_id_and_a_framed_app_by_its_frame() {
        for (program, expected) in [
            (program(CHROME_AT), "chrome"),
            (program("/C:/Program Files/Microsoft Office/root/Office16/EXCEL.EXE"), "excel"),
            (program("/C:/Program Files/Ärger/ÄRGER.exe"), "ärger"),
            (program("/C:/Tools/x.exe.exe"), "x.exe"),
            (program("/C:/Tools/tool.Exe"), "tool"),
            (packaged(TERMINAL, Some("WindowsTerminal.exe"), true), "windowsterminal"),
            (packaged("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", Some("CalculatorApp.exe"), false), "applicationframehost"),
            (packaged(TERMINAL, None, true), "applicationframehost"),
            (packaged(TERMINAL, None, false), "applicationframehost"),
        ] {
            assert_eq!(policy_exe(&program), expected, "{program:?}");
        }
    }

    #[test]
    fn one_program_is_the_same_path_or_app_id_and_never_a_path_and_an_app_id() {
        assert!(program(CHROME_AT).same(&program(&CHROME_AT.to_uppercase())));
        assert!(!program(CHROME_AT).same(&program("/D:/Program Files/Google/Chrome/Application/chrome.exe")));
        assert!(packaged(TERMINAL, None, false).same(&packaged(TERMINAL, Some("WindowsTerminal.exe"), true)));
        assert!(!packaged(TERMINAL, None, false).same(&packaged("Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe!App", None, false)));
        assert!(!program("/C:/Program Files/WindowsApps/x/WindowsTerminal.exe").same(&packaged(TERMINAL, Some("WindowsTerminal.exe"), true)));
    }
}
