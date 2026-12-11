//! What the Windows hands read and say, in plain types and plain functions: no system call, no dependence on the app crate, so every rule
//! here is tested on any system (and the real-OS probe compiles this file as it is). `uia` fills these from UI Automation, `send` and `capture`
//! take the keys, points and pictures they name, and `mod.rs` turns them into the host's own portable types.

/// A rectangle on the screen in physical pixels, from the top left of the virtual desktop (negative on a display left of or above the primary).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn from_edges(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self { x: left, y: top, width: right.saturating_sub(left), height: bottom.saturating_sub(top) }
    }

    /// The point in the middle, where a click on the element lands.
    pub const fn middle(self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }

    pub const fn contains(self, (x, y): (i32, i32)) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }

    /// Whether the rectangle has an area, which an element that is on the screen has.
    pub const fn visible(self) -> bool {
        self.width > 0 && self.height > 0
    }

    /// The rectangle with `by` pixels more on each of its four sides.
    #[must_use]
    pub const fn grown(self, by: i32) -> Self {
        let (right, bottom) = (self.x.saturating_add(self.width), self.y.saturating_add(self.height));
        Self::from_edges(self.x.saturating_sub(by), self.y.saturating_sub(by), right.saturating_add(by), bottom.saturating_add(by))
    }
}

/// The UI Automation patterns an element supports that the hands use, as bits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Patterns(pub u16);

impl Patterns {
    pub const INVOKE: Self = Self(1);
    pub const TOGGLE: Self = Self(2);
    pub const SELECTION_ITEM: Self = Self(4);
    pub const VALUE: Self = Self(8);
    pub const EXPAND_COLLAPSE: Self = Self(16);
    pub const SCROLL: Self = Self(32);
    pub const TEXT: Self = Self(64);

    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    #[must_use]
    pub const fn with(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    /// The patterns by name, in a fixed order, as the look and the probe print them.
    pub fn names(self) -> Vec<&'static str> {
        [
            (Self::INVOKE, "invoke"),
            (Self::TOGGLE, "toggle"),
            (Self::SELECTION_ITEM, "select"),
            (Self::VALUE, "value"),
            (Self::EXPAND_COLLAPSE, "expand"),
            (Self::SCROLL, "scroll"),
            (Self::TEXT, "text"),
        ]
        .into_iter()
        .filter(|(pattern, _)| self.contains(*pattern))
        .map(|(_, name)| name)
        .collect()
    }

    /// Whether the element can be pressed without a click: it can be invoked, toggled or selected.
    pub const fn pressable(self) -> bool {
        self.0 & (Self::INVOKE.0 | Self::TOGGLE.0 | Self::SELECTION_ITEM.0) != 0
    }
}

/// One element of an app's window as UI Automation gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node {
    /// The control type in words, such as `Button`, `Edit`, `Window`.
    pub role: String,
    pub name: String,
    /// What a field holds or a label says, from its Value pattern. Never read of a password field.
    pub value: Option<String>,
    pub automation_id: String,
    pub bounds: Option<Rect>,
    pub enabled: bool,
    pub focused: bool,
    /// A password field (`IsPassword`): only that it is there is known of it, no name, no value, no children.
    pub password: bool,
    pub patterns: Patterns,
}

impl Node {
    /// What is known of a password field, or of an element whose password flag couldn't be read (which may be one).
    pub fn secret(role: &str, bounds: Option<Rect>) -> Self {
        Self {
            role: String::from(role),
            name: String::new(),
            value: None,
            automation_id: String::new(),
            bounds,
            enabled: true,
            focused: false,
            password: true,
            patterns: Patterns::default(),
        }
    }

    /// The label a click or a key lands on, as the Mac reads one: the name and the automation id, joined by a space. Never of a password field.
    pub fn label(&self) -> String {
        if self.password {
            return String::new();
        }
        [self.name.as_str(), self.automation_id.as_str()].into_iter().filter(|part| !part.trim().is_empty()).collect::<Vec<_>>().join(" ")
    }

    /// Whether the element is a button of some kind.
    pub fn is_button(&self) -> bool {
        matches!(self.role.as_str(), "Button" | "SplitButton")
    }

    /// Whether the element takes typed text. A password field does too: the reading that asks.
    pub fn takes_text(&self) -> bool {
        self.password || matches!(self.role.as_str(), "Edit" | "ComboBox" | "Document")
    }
}

/// How much of a window one look reads: the same limits the Mac's look has (rule 12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub elements: usize,
    pub depth: usize,
}

impl Limits {
    pub const LOOK: Self = Self { elements: 400, depth: 12 };
}

/// An app's elements as UI Automation gives them. `node` and `children` are never asked of a password field.
pub trait Source {
    type Handle;
    /// Whether the element is a password field, or `None` when that can't be read.
    fn password(&self, element: &Self::Handle) -> Option<bool>;
    /// The element's role and place alone, which is all that is read of a password field.
    fn bare(&self, element: &Self::Handle) -> (String, Option<Rect>);
    fn node(&self, element: &Self::Handle) -> Node;
    /// The element's first children, at most `most`: an app that says an element has a million gets no more kept than a look lists.
    fn children(&self, element: &Self::Handle, most: usize) -> Vec<Self::Handle>;
}

/// A walk's nodes in order, each before its children, with the handles they came from, and whether a limit left some out.
#[derive(Debug)]
pub struct Walked<H> {
    pub nodes: Vec<Node>,
    pub handles: Vec<H>,
    pub more: bool,
}

/// Walks the elements under `window` up to `limits` or until `stop` says so. Of a password field, and of an element whose password flag
/// can't be read, only that it is there is taken: no name, no value and no children.
pub fn walk<S: Source>(source: &S, window: &S::Handle, limits: Limits, stop: &dyn Fn() -> bool) -> Walked<S::Handle> {
    let most = limits.elements + 1;
    let mut walked = Walked { nodes: Vec::new(), handles: Vec::new(), more: false };
    // Each level is pushed last child first, so the next one taken is the first child of the element just listed.
    let mut waiting: Vec<(S::Handle, usize)> = source.children(window, most).into_iter().rev().map(|element| (element, 1)).collect();
    while let Some((element, depth)) = waiting.pop() {
        if walked.nodes.len() == limits.elements || stop() {
            walked.more = true;
            break;
        }
        let node = if source.password(&element) == Some(false) {
            let node = source.node(&element);
            let children = source.children(&element, most);
            if depth < limits.depth {
                waiting.extend(children.into_iter().rev().map(|child| (child, depth + 1)));
            } else if !children.is_empty() {
                walked.more = true;
            }
            node
        } else {
            let (role, bounds) = source.bare(&element);
            Node::secret(&role, bounds)
        };
        walked.nodes.push(node);
        walked.handles.push(element);
    }
    walked
}

/// A control type in the Mac's words where there is one (`Edit` is a `text field`), otherwise its name in lower case words.
pub fn role_words(node: &Node) -> String {
    if node.password {
        return String::from("password field");
    }
    let name = node.role.as_str();
    match name {
        "Edit" => String::from("text field"),
        "Hyperlink" => String::from("link"),
        "CheckBox" => String::from("checkbox"),
        "RadioButton" => String::from("radio button"),
        "ComboBox" => String::from("pop up button"),
        "Text" => String::from("static text"),
        "TabItem" => String::from("tab"),
        "" => String::from("element"),
        other => split_words(other),
    }
}

// `MenuItem` as `menu item`; anything that isn't plain letters is only an element.
fn split_words(name: &str) -> String {
    if name.len() > 40 || !name.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return String::from("element");
    }
    let mut words = String::new();
    for (at, letter) in name.chars().enumerate() {
        if letter.is_ascii_uppercase() && at > 0 {
            words.push(' ');
        }
        words.push(letter.to_ascii_lowercase());
    }
    words
}

/// The names UI Automation's control type ids have, from `UIA_ButtonControlTypeId` (50000) on.
pub fn control_type_name(id: i32) -> &'static str {
    const NAMES: [&str; 41] = [
        "Button",
        "Calendar",
        "CheckBox",
        "ComboBox",
        "Edit",
        "Hyperlink",
        "Image",
        "ListItem",
        "List",
        "Menu",
        "MenuBar",
        "MenuItem",
        "ProgressBar",
        "RadioButton",
        "ScrollBar",
        "Slider",
        "Spinner",
        "StatusBar",
        "Tab",
        "TabItem",
        "Text",
        "ToolBar",
        "ToolTip",
        "Tree",
        "TreeItem",
        "Custom",
        "Group",
        "Thumb",
        "DataGrid",
        "DataItem",
        "Document",
        "SplitButton",
        "Window",
        "Pane",
        "Header",
        "HeaderItem",
        "Table",
        "TitleBar",
        "Separator",
        "SemanticZoom",
        "AppBar",
    ];
    usize::try_from(id - 50000).ok().and_then(|at| NAMES.get(at).copied()).unwrap_or("Element")
}

/// The integrity a process runs at, and so whether input can reach it (UIPI): a window of a higher level ignores injected input.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Integrity {
    Untrusted,
    Low,
    Medium,
    High,
    System,
}

impl Integrity {
    /// The level a mandatory integrity RID names (`SECURITY_MANDATORY_*_RID`): 0x0000, 0x1000, 0x2000, 0x3000, 0x4000, with the in-between
    /// values counting as the level below, as the system orders them.
    pub const fn of_rid(rid: u32) -> Self {
        match rid {
            0..=0x0FFF => Self::Untrusted,
            0x1000..=0x1FFF => Self::Low,
            0x2000..=0x2FFF => Self::Medium,
            0x3000..=0x3FFF => Self::High,
            _ => Self::System,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Untrusted => "untrusted",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::System => "system",
        }
    }
}

/// What the hands know of a process they were asked to drive.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Standing {
    pub integrity: Option<Integrity>,
    /// The token is elevated (UAC's "run as administrator").
    pub elevated: Option<bool>,
}

/// The reason the hands give, and a page can show, while Sylo itself runs elevated (as administrator) or at High integrity or above.
pub const HOST_ELEVATED: &str = "host_elevated";

/// Why the hands don't run in this process at all, or `None` when they may. Never while Sylo itself runs elevated: what it posted would reach
/// the person's administrator windows, which UIPI keeps from every program of theirs that isn't. Nor when its own standing can't be read.
pub fn refused_host(ours: Standing) -> Option<&'static str> {
    match (ours.elevated, ours.integrity) {
        (Some(true), _) | (_, Some(Integrity::High | Integrity::System)) => Some(HOST_ELEVATED),
        (Some(false), Some(_)) => None,
        _ => Some("unreadable"),
    }
}

/// Why input can't reach a process, or `None` when it can. Nothing reaches one while the hands may not run (`refused_host`); an elevated
/// target, or one at High integrity or above, is never driven, whatever Sylo's own standing; nor one above ours, nor one that can't be read.
pub fn unreachable(ours: Standing, theirs: Standing) -> Option<&'static str> {
    if let Some(why) = refused_host(ours) {
        return Some(why);
    }
    let (Some(mine), Some(their)) = (ours.integrity, theirs.integrity) else { return Some("unreadable") };
    if theirs.elevated == Some(true) || their >= Integrity::High {
        return Some("elevated");
    }
    if their > mine {
        return Some("higher");
    }
    if theirs.elevated.is_none() {
        return Some("unreadable");
    }
    None
}

/// One key of the host's key grammar as Windows names it: its virtual key code, and whether it is an extended key (the arrows, the
/// navigation block), which the key event says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtualKey {
    pub code: u16,
    pub extended: bool,
}

pub const VK_SHIFT: u16 = 0x10;
pub const VK_CONTROL: u16 = 0x11;
pub const VK_MENU: u16 = 0x12;
pub const VK_LWIN: u16 = 0x5B;
pub const VK_RWIN: u16 = 0x5C;
const VK_BACK: u16 = 0x08;
const VK_TAB: u16 = 0x09;
const VK_ESCAPE: u16 = 0x1B;
const VK_END: u16 = 0x23;
const VK_SNAPSHOT: u16 = 0x2C;
const VK_DELETE: u16 = 0x2E;
const VK_OEM_PERIOD: u16 = 0xBE;
// The left and right keys of each modifier, which a chord is refused with as with the either-side key.
const CONTROLS: [u16; 3] = [VK_CONTROL, 0xA2, 0xA3];
const ALTS: [u16; 3] = [VK_MENU, 0xA4, 0xA5];

/// The virtual key of a key of the grammar (`keys`: a letter or digit, a punctuation key, a named key, `f1` to `f12`) on a US layout's
/// virtual key codes, which name the key and not what a layout prints on it (the way the Mac's key codes are used).
pub fn virtual_key(key: &str) -> Option<VirtualKey> {
    let plain = |code: u16| Some(VirtualKey { code, extended: false });
    let extended = |code: u16| Some(VirtualKey { code, extended: true });
    let mut characters = key.chars();
    if let (Some(only), None) = (characters.next(), characters.next()) {
        return match only {
            'a'..='z' => plain(u16::from(only as u8 - b'a') + 0x41),
            '0'..='9' => plain(u16::from(only as u8 - b'0') + 0x30),
            ';' => plain(0xBA),
            '=' => plain(0xBB),
            ',' => plain(0xBC),
            '-' => plain(0xBD),
            '.' => plain(0xBE),
            '/' => plain(0xBF),
            '`' => plain(0xC0),
            '[' => plain(0xDB),
            '\\' => plain(0xDC),
            ']' => plain(0xDD),
            '\'' => plain(0xDE),
            _ => None,
        };
    }
    match key {
        "return" => plain(0x0D),
        // The keypad's Enter is the extended one; it presses the same default button.
        "enter" => extended(0x0D),
        "tab" => plain(0x09),
        "space" => plain(0x20),
        "escape" => plain(0x1B),
        // The Mac's "delete" is the key that erases backwards.
        "delete" => plain(0x08),
        "forward-delete" => extended(0x2E),
        "up" => extended(0x26),
        "down" => extended(0x28),
        "left" => extended(0x25),
        "right" => extended(0x27),
        "home" => extended(0x24),
        "end" => extended(0x23),
        "page-up" => extended(0x21),
        "page-down" => extended(0x22),
        _ => {
            let number: u16 = key.strip_prefix('f')?.parse().ok().filter(|number| (1..=12).contains(number))?;
            plain(0x6F + number)
        }
    }
}

/// The modifiers of a chord as the keys that are held for it: `cmd` is Control, the key that a shortcut's command key is on Windows (so `cmd+c`
/// copies), and `opt` is Alt. The Windows key is never pressed: a chord with it is the system's own shortcut. Each virtual key once.
pub fn held_keys(control: bool, option: bool, shift: bool, command: bool) -> Vec<u16> {
    let mut held = Vec::new();
    if control || command {
        held.push(VK_CONTROL);
    }
    if option {
        held.push(VK_MENU);
    }
    if shift {
        held.push(VK_SHIFT);
    }
    held
}

/// How many wheel clicks a line is: the system moves a line for each click of 120 units.
pub const WHEEL_DELTA: i32 = 120;

/// What a name, a path or an id of a running app is called here: its executable's file name without its folder and extension, in lower case.
pub fn app_id(exe_path: &str) -> String {
    let file = exe_path.rsplit(['\\', '/']).next().unwrap_or(exe_path);
    let stem = match file.rsplit_once('.') {
        Some((stem, extension)) if extension.eq_ignore_ascii_case("exe") => stem,
        _ => file,
    };
    stem.to_lowercase()
}

/// The name the person knows the app by, from its id: the first letter capitalised (`notepad` is `Notepad`).
pub fn app_name(id: &str) -> String {
    let mut letters = id.chars();
    letters.next().map_or_else(String::new, |first| first.to_uppercase().chain(letters).collect())
}

/// The longest name a call's app is shown by, as the host's facts cut it.
const MOST_NAME: usize = 64;

/// The name an app is shown by in an Ask, a result and the activity log: its program's own description, which is what Windows shows for it
/// (`Google Chrome`, `Microsoft Edge`), or else its id capitalised. Never the Mac twin the policy knows it by. A description that is blank, longer
/// than a name is shown or holds a control character is none.
pub fn shown_name(description: Option<&str>, id: &str) -> String {
    description
        .map(str::trim)
        .filter(|described| !described.is_empty() && described.chars().count() <= MOST_NAME && !described.chars().any(char::is_control))
        .map_or_else(|| app_name(id), String::from)
}

/// The id host-core's policy tables know an app by, for the Windows apps they have a Mac twin for. The policy names Mac bundle ids (the apps no
/// call may target, and the mail, messaging, terminal and browser roles that raise floors), and has no Windows names yet: an app named here is
/// handed to the policy under its twin's id, so it is protected or raises the same floors. An app not named is known by its own id, but for
/// a Sylo program of another channel than the twins name, which is known as Sylo.
pub fn policy_id(id: &str) -> Option<&'static str> {
    TWINS.iter().find(|(own, _)| *own == id).map(|(_, twin)| *twin).or_else(|| sylo_program(id).then_some(SYLO))
}

/// Whether an app is one no call may target and no input may reach (rule 22's roles, Windows' own list): a Sylo program of any channel, the
/// system's settings, prompts and shell, and the password managers. Each is twinned with an app host-core's policy protects, so the policy
/// refuses it as it refuses that one; `PROTECTED_TWINS` is that list.
pub fn protected(id: &str) -> bool {
    sylo_program(id) || policy_id(id).is_some_and(|twin| PROTECTED_TWINS.iter().any(|protected| protected.eq_ignore_ascii_case(twin)))
}

/// Sylo's own desktop programs: `sylo-desktop` (production, and a build from source) and `sylo-desktop-<channel>` (`sylo-desktop-staging`),
/// as `tauri.production.json` and `tauri.staging.json` name them. The list of apps leaves out only this process (`system::top_windows`), so a
/// Sylo of another channel running beside it is refused here, or it could be driven and its Ask answered.
pub fn sylo_program(id: &str) -> bool {
    id == "sylo-desktop" || id.starts_with("sylo-desktop-")
}

// Sylo's id in the policy (`sensitive::OWN_APP`), and the staging channel's (`sensitive::STAGING_APP`).
const SYLO: &str = "im.sylo.desktop";
const SYLO_STAGING: &str = "im.sylo.desktop.staging";

// The apps host-core's policy never lets a call target (`sensitive::PROTECTED_APPS`, rule 22): a copy, which a test holds to that list, so this
// file depends on nothing of the app's. A Windows app twinned with one of these is protected.
const PROTECTED_TWINS: &[&str] = &[
    SYLO,
    SYLO_STAGING,
    "com.apple.systempreferences",
    "com.apple.controlcenter",
    "com.apple.SecurityAgent",
    "com.apple.LocalAuthentication.UIAgent",
    "com.apple.coreservices.uiagent",
    "com.apple.loginwindow",
    "com.apple.notificationcenterui",
    "com.apple.UserNotificationCenter",
    "com.apple.keychainaccess",
    "com.apple.Passwords",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.bitwarden.desktop",
    "org.keepassxc.keepassxc",
    "com.dashlane.dashlanephonefinal",
    "in.sinew.Enpass-Desktop",
    "me.proton.pass.electron",
];

// Each Windows app (its executable's name in lower case) with the id the policy knows its Mac twin by. Several apps share a twin, so a twin's id
// names no one program: an app is found by the name a call gave, never by its twin.
const TWINS: &[(&str, &str)] = &[
    // The sign-in, consent and permission surfaces (UAC, the lock screen, credential prompts), settings and the system's shell.
    ("consent", "com.apple.SecurityAgent"),
    ("securityhealthsystray", "com.apple.SecurityAgent"),
    ("securityhealthui", "com.apple.SecurityAgent"),
    ("credentialuibroker", "com.apple.LocalAuthentication.UIAgent"),
    ("credentialenrollmentmanager", "com.apple.LocalAuthentication.UIAgent"),
    ("logonui", "com.apple.loginwindow"),
    ("lockapp", "com.apple.loginwindow"),
    ("winlogon", "com.apple.loginwindow"),
    ("systemsettings", "com.apple.systempreferences"),
    ("taskmgr", "com.apple.systempreferences"),
    ("regedit", "com.apple.systempreferences"),
    ("mmc", "com.apple.systempreferences"),
    ("control", "com.apple.systempreferences"),
    ("shellexperiencehost", "com.apple.controlcenter"),
    ("startmenuexperiencehost", "com.apple.controlcenter"),
    ("searchhost", "com.apple.controlcenter"),
    ("searchapp", "com.apple.controlcenter"),
    ("textinputhost", "com.apple.controlcenter"),
    // Windows Security under its program's real name, UAC's own settings, and SmartScreen's "Windows protected your PC", whose Run anyway
    // lets an unknown program start (the Mac's Gatekeeper prompt is `coreservices.uiagent`).
    ("sechealthui", "com.apple.SecurityAgent"),
    ("useraccountcontrolsettings", "com.apple.systempreferences"),
    ("smartscreen", "com.apple.coreservices.uiagent"),
    // Windows 11's quick settings and notification center, a notification's reply field among them.
    ("shellhost", "com.apple.controlcenter"),
    // The frame every packaged app's window is drawn in: Settings and Windows Security are its child windows, so their top-level window is
    // this program's and never theirs. Refused whole, packaged apps with them, until a frame is known by the app it holds.
    ("applicationframehost", "com.apple.systempreferences"),
    // The credentials Windows keeps: Credential Manager's stored passwords (a `rundll32` of `keymgr.dll`, so every `rundll32` window is
    // refused) and their backup wizard.
    ("credwiz", "com.apple.keychainaccess"),
    ("rundll32", "com.apple.keychainaccess"),
    // Sylo's own programs, as `sylo_program` names them.
    ("sylo-desktop", SYLO),
    ("sylo-desktop-staging", SYLO_STAGING),
    // Password managers. Those with no Mac twin of their own stand in for the system's Passwords, the role they share.
    ("1password", "com.1password.1password"),
    ("bitwarden", "com.bitwarden.desktop"),
    ("keepassxc", "org.keepassxc.keepassxc"),
    ("keepass", "org.keepassxc.keepassxc"),
    ("dashlane", "com.dashlane.dashlanephonefinal"),
    ("enpass", "in.sinew.Enpass-Desktop"),
    ("proton pass", "me.proton.pass.electron"),
    ("protonpass", "me.proton.pass.electron"),
    ("keeperpasswordmanager", "com.apple.Passwords"),
    ("keeper password manager", "com.apple.Passwords"),
    ("keeper", "com.apple.Passwords"),
    ("nordpass", "com.apple.Passwords"),
    ("roboform", "com.apple.Passwords"),
    ("robotaskbaricon", "com.apple.Passwords"),
    ("lastpass", "com.apple.Passwords"),
    // Terminals and script runners.
    ("windowsterminal", "com.apple.Terminal"),
    ("wt", "com.apple.Terminal"),
    ("cmd", "com.apple.Terminal"),
    ("powershell", "com.apple.Terminal"),
    ("pwsh", "com.apple.Terminal"),
    ("conhost", "com.apple.Terminal"),
    ("openconsole", "com.apple.Terminal"),
    ("mintty", "com.apple.Terminal"),
    ("powershell_ise", "com.apple.Terminal"),
    ("wsl", "com.apple.Terminal"),
    ("wslhost", "com.apple.Terminal"),
    ("alacritty", "org.alacritty"),
    ("wezterm-gui", "com.github.wez.wezterm"),
    ("warp", "dev.warp.Warp-Stable"),
    ("tabby", "org.tabby"),
    // Mail and messaging.
    ("outlook", "com.microsoft.Outlook"),
    ("olk", "com.microsoft.Outlook"),
    ("thunderbird", "com.apple.mail"),
    ("whatsapp", "net.whatsapp.WhatsApp"),
    ("whatsapp.root", "net.whatsapp.WhatsApp"),
    ("slack", "com.tinyspeck.slackmacgap"),
    ("teams", "com.microsoft.teams2"),
    ("ms-teams", "com.microsoft.teams2"),
    ("telegram", "ru.keepcoder.Telegram"),
    ("signal", "org.whispersystems.signal-desktop"),
    ("discord", "com.hnc.Discord"),
    // Browsers.
    ("chrome", "com.google.Chrome"),
    ("msedge", "com.microsoft.edgemac"),
    ("firefox", "org.mozilla.firefox"),
    ("brave", "com.brave.Browser"),
];

/// The id the policy is given for an app: its Mac twin's where it has one, else its own.
pub fn known_as(id: &str) -> String {
    policy_id(id).map_or_else(|| String::from(id), String::from)
}

/// The host's stop chord on Windows: Control, Alt, the Windows key and Period, held in that order. No chord of the hands' may press it.
pub const STOP_CHORD: ([u16; 3], u16) = ([VK_CONTROL, VK_MENU, VK_LWIN], VK_OEM_PERIOD);

/// Whether a chord is refused on Windows outright, whatever the policy said: Windows' own list for the roles of rule 28's keys on a Mac
/// (switch apps, open search, force quit, lock, sign out, take a picture of the screen, pause the host).
/// - Any chord with the Windows key, or the key alone: each is the system's own (Start and search, Win+L's lock, Task View, Win+Shift+S's
///   picture, Win+X's sign-out menu) or the host's stop chord. `held_keys` never holds it; this refuses it should anything else.
/// - Print Screen with anything held, or alone: a picture of the screen.
/// - Alt with Tab or Escape: the switcher, which also moves what follows to another window.
/// - Control with Escape: the Start menu, and with Shift, Task Manager.
/// - Control and Alt with Delete or Backspace (the secure attention sequence) or End (the same, in a remote session).
pub fn refused_chord(held: &[u16], key: VirtualKey) -> bool {
    let windows_key = |code: &u16| matches!(*code, VK_LWIN | VK_RWIN);
    let alt = held.iter().any(|code| ALTS.contains(code));
    let control = held.iter().any(|code| CONTROLS.contains(code));
    held.iter().any(windows_key)
        || windows_key(&key.code)
        || key.code == VK_SNAPSHOT
        || (alt && matches!(key.code, VK_TAB | VK_ESCAPE))
        || (control && key.code == VK_ESCAPE)
        || (alt && control && matches!(key.code, VK_DELETE | VK_BACK | VK_END))
}

/// Where a field's caret is, as UI Automation's text pattern says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Caret {
    /// All of the field is selected (an empty field's caret is this too).
    All,
    /// Nothing is selected and the caret is after the last character.
    End,
    /// Anywhere else, or the field doesn't say.
    Elsewhere,
}

/// The longest value, in UTF-16 units, that is set whole in place of typing: past it, setting it whole would cost more than typing, and an
/// editor's undo history would hold the whole of it as one change.
pub const MOST_SET: usize = 10_000;

/// The value a field holds once `typed` is typed into it, when setting that value in one step is the same as typing: into an empty field,
/// over a selection of all of it, or after its last character. `None` otherwise (the caret in the middle, or a value over `MOST_SET`): the text
/// is then typed key by key.
pub fn typed_value(value: &str, caret: Caret, typed: &str) -> Option<String> {
    if value.encode_utf16().count() + typed.encode_utf16().count() > MOST_SET {
        return None;
    }
    match caret {
        Caret::All => Some(String::from(typed)),
        Caret::End => Some(format!("{value}{typed}")),
        Caret::Elsewhere => value.is_empty().then(|| String::from(typed)),
    }
}

/// Whether a field of this UI framework (UI Automation's `FrameworkId`) takes a value set through UI Automation as its own text, as a person's
/// typing would leave it: Win32, WinForms, WPF and XAML controls do. A web page's field (Chromium's `Chrome`, Firefox's `Gecko`) does not: a
/// rich editor keeps its own model of the text, which a set value skips while the field reads back as though it took it.
pub fn sets_value(framework: &str) -> bool {
    matches!(framework, "Win32" | "WinForm" | "WPF" | "XAML" | "DirectUI")
}

/// The element with the keyboard's focus just before a chunk is typed, against the one typing began in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Focus {
    /// It is the element typing began in.
    pub same: bool,
    /// It, or the element typing began in, is now a password field.
    pub password: bool,
}

/// Why typing stops before a chunk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moved {
    /// The focus is in a password field now: what is typed next is never put there.
    Secure,
    /// The focus went to another element, or to no element of the app's.
    Away,
}

/// Whether the next chunk may be typed: only while the focus is still where typing began, and never into a password field, which a dialog
/// that takes the focus partway through (a sign-in, a credential prompt) would otherwise get the rest of the text in.
pub fn focus_moved(focus: Option<Focus>) -> Option<Moved> {
    match focus {
        Some(Focus { password: true, .. }) => Some(Moved::Secure),
        Some(Focus { same: true, .. }) => None,
        _ => Some(Moved::Away),
    }
}

/// The processes that own a point of the screen: the top-level window's there, and the deepest window's there, which is another process's
/// where a window holds one of another's (a packaged app's frame holds the app's own window, an app may hold a web view's).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Owners {
    pub top: u32,
    pub deepest: u32,
}

/// Why input doesn't go to a point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unreached {
    /// Outside the target window, or another window covers it there.
    Covered,
    /// A window there is a protected program's, or of a process input must not reach.
    Protected,
}

/// Whether input may land at a point: inside the target window, where the target owns the top-level window, and where neither that window
/// nor the deepest one there is of a process `barred` names (a protected program, Sylo, one this host must not reach), as the Mac checks the
/// window at each point against the target and the protected list.
pub fn reach_at(inside: bool, target: u32, owners: Option<Owners>, barred: &dyn Fn(u32) -> bool) -> Result<(), Unreached> {
    let owners = owners.filter(|owners| inside && owners.top == target).ok_or(Unreached::Covered)?;
    if barred(owners.top) || barred(owners.deepest) {
        return Err(Unreached::Protected);
    }
    Ok(())
}

/// An app that is running, with a visible window, by the id its windows are driven by (`window_for`). A call's name finds an app through
/// host-core's `pc_apps` instead.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Running {
    pub id: String,
    pub name: String,
    pub exe: String,
    pub pid: u32,
}

/// What a JPEG or PNG picture of a window is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// How it was taken: `print-window` (the window's own drawing, even behind others) or `screen` (the pixels on the screen, of the
    /// window's visible frame alone, taken only while nothing covers it: `shown_whole`).
    pub method: &'static str,
}

/// How far apart, in pixels, the points are that a window must own for its pixels to be taken from the screen, and the most along a side.
pub const GRID_STEP: i32 = 32;
pub const GRID_MOST: usize = 64;

/// Points across a rectangle, in rows and columns `step` apart at most (further apart only where a side would need more than `most`), its
/// first and last pixel on each side among them. None for a rectangle with no area.
pub fn grid(rect: Rect, step: i32, most: usize) -> Vec<(i32, i32)> {
    if !rect.visible() || step <= 0 || most < 2 {
        return Vec::new();
    }
    let along = |start: i32, length: i32| -> Vec<i32> {
        let count = usize::try_from(length / step + 2).unwrap_or(most).clamp(2, most);
        let last = i64::try_from(count - 1).unwrap_or(1);
        (0..count)
            .map(|at| {
                let offset = i64::try_from(at).unwrap_or(0) * i64::from(length - 1) / last;
                start + i32::try_from(offset).unwrap_or(0)
            })
            .collect()
    };
    let columns = along(rect.x, rect.width);
    along(rect.y, rect.height).into_iter().flat_map(|y| columns.iter().map(move |x| (*x, y))).collect()
}

/// Whether the screen shows all of a window, so its pixels there are the window's and nobody else's: it is in front, its frame is on the
/// virtual desktop, and it is the top-level window at every point of a grid across its frame (`owns`).
pub fn shown_whole(frame: Rect, in_front: bool, desktop: Rect, owns: &dyn Fn((i32, i32)) -> bool) -> bool {
    let on_desktop = frame.x >= desktop.x
        && frame.y >= desktop.y
        && frame.x.saturating_add(frame.width) <= desktop.x.saturating_add(desktop.width)
        && frame.y.saturating_add(frame.height) <= desktop.y.saturating_add(desktop.height);
    let points = grid(frame, GRID_STEP, GRID_MOST);
    in_front && on_desktop && !points.is_empty() && points.into_iter().all(owns)
}

/// The size a picture of `width` x `height` is scaled to so that its longer side is at most `max_edge`, never larger than it is.
pub fn fit(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= max_edge || longest == 0 || max_edge == 0 {
        return (width, height);
    }
    let scale = |side: u32| u32::try_from((u64::from(side) * u64::from(max_edge) + u64::from(longest) / 2) / u64::from(longest)).unwrap_or(1).max(1);
    (scale(width), scale(height))
}

/// The size a window draws itself at when asked to paint into a bitmap: its rectangle's size scaled by its own DPI over the display's effective
/// DPI. A window aware of the display's scale has the same DPI as the display and is drawn at the rectangle's size; one that isn't draws at
/// 96 dpi. Unknown DPIs (zero) leave the size as it is.
pub fn drawn_size(width: i32, height: i32, window_dpi: u32, display_dpi: u32) -> (i32, i32) {
    if window_dpi == 0 || display_dpi == 0 || window_dpi >= display_dpi {
        return (width, height);
    }
    let scale =
        |side: i32| i32::try_from((i64::from(side) * i64::from(window_dpi) + i64::from(display_dpi) / 2) / i64::from(display_dpi)).unwrap_or(side).max(1);
    (scale(width), scale(height))
}

/// Whether a 32-bit picture is all black: what a window drawn by the GPU gives when `PrintWindow` can't get at its surface.
pub fn blank(bgra: &[u8]) -> bool {
    // A sample every so often is enough: a window has more than a few black pixels, a failed capture has nothing else.
    bgra.as_chunks::<4>().0.iter().step_by(7).all(|pixel| pixel[0] == 0 && pixel[1] == 0 && pixel[2] == 0)
}

/// The picture scaled down to `to` by averaging the source pixels each destination pixel covers; BGRA in, BGR out, rows without padding.
pub fn scale_to_bgr(bgra: &[u8], (width, height): (u32, u32), (to_width, to_height): (u32, u32)) -> Vec<u8> {
    let (width, height, to_width, to_height) = (width as usize, height as usize, to_width as usize, to_height as usize);
    let mut out = Vec::with_capacity(to_width * to_height * 3);
    for y in 0..to_height {
        let top = y * height / to_height;
        let bottom = ((y + 1) * height / to_height).max(top + 1).min(height);
        for x in 0..to_width {
            let left = x * width / to_width;
            let right = ((x + 1) * width / to_width).max(left + 1).min(width);
            let mut sum = [0_u32; 3];
            let mut count = 0_u32;
            for row in top..bottom {
                for column in left..right {
                    let at = (row * width + column) * 4;
                    if let Some(pixel) = bgra.get(at..at + 3) {
                        sum[0] += u32::from(pixel[0]);
                        sum[1] += u32::from(pixel[1]);
                        sum[2] += u32::from(pixel[2]);
                        count += 1;
                    }
                }
            }
            let count = count.max(1);
            out.extend(sum.map(|channel| u8::try_from(channel / count).unwrap_or(u8::MAX)));
        }
    }
    out
}

/// The most pixels a picture of a window may have: more than one 8K display's (33 million), and its 32-bit pixels at most 144 MiB.
pub const MOST_PIXELS: u64 = 36_000_000;
/// The longest side a picture may have, as the capture always held it to.
pub const MOST_SIDE: u32 = 16_384;

/// Whether a window of `width` x `height` pixels is past what a picture of it may be: more than `MOST_PIXELS` in all, or a side past `MOST_SIDE`.
pub fn over(width: u32, height: u32) -> bool {
    u64::from(width) * u64::from(height) > MOST_PIXELS || width > MOST_SIDE || height > MOST_SIDE
}

/// A 32-bit picture as one 8-bit grey picture of `to`, scaled down as `scale_to_bgr` scales: each pixel the luma (Rec. 601's weights) of the
/// source pixels it covers, averaged; rows without padding. The alpha byte, which `PrintWindow` leaves as it likes, counts for nothing, and the
/// pixels a short buffer lacks count as none.
pub fn grey(bgra: &[u8], (width, height): (u32, u32), (to_width, to_height): (u32, u32)) -> Vec<u8> {
    let (width, height, to_width, to_height) = (width as usize, height as usize, to_width as usize, to_height as usize);
    let mut out = Vec::with_capacity(to_width * to_height);
    for y in 0..to_height {
        let top = y * height / to_height;
        let bottom = ((y + 1) * height / to_height).max(top + 1).min(height);
        for x in 0..to_width {
            let left = x * width / to_width;
            let right = ((x + 1) * width / to_width).max(left + 1).min(width);
            let (mut sum, mut count) = (0_u64, 0_u64);
            for row in top..bottom {
                for column in left..right {
                    let at = (row * width + column) * 4;
                    if let Some(&[blue, green, red, _]) = bgra.get(at..at + 4) {
                        sum += 299 * u64::from(red) + 587 * u64::from(green) + 114 * u64::from(blue);
                        count += 1;
                    }
                }
            }
            out.push(if count == 0 { 0 } else { u8::try_from((sum + count * 500) / (count * 1000)).unwrap_or(u8::MAX) });
        }
    }
    out
}

/// The one shade a password field is painted over with in a grey picture before its text is read: a flat block, in which nothing reads.
pub const PAINTED: u8 = 128;

/// Paints each rectangle (in the picture's pixels) of a grey picture of `width` x `height` with `PAINTED`, clipped to the picture: one outside it
/// paints nothing, and nothing is written past a short buffer.
pub fn paint_over(grey: &mut [u8], (width, height): (u32, u32), rects: &[Rect]) {
    let clipped = |start: i32, length: i32, most: u32| {
        let (first, last) = (i64::from(start).clamp(0, i64::from(most)), (i64::from(start) + i64::from(length)).clamp(0, i64::from(most)));
        (usize::try_from(first).unwrap_or(0), usize::try_from(last.max(first)).unwrap_or(0))
    };
    for rect in rects {
        let ((left, right), (top, bottom)) = (clipped(rect.x, rect.width, width), clipped(rect.y, rect.height, height));
        for row in top..bottom {
            let start = row * width as usize;
            if let Some(line) = grey.get_mut(start + left..start + right) {
                line.fill(PAINTED);
            }
        }
    }
}

/// The pixels of `part`, a rectangle of a 32-bit picture of `width` x `height`, as a picture of their own, rows without padding. Empty for a part
/// with no area or not wholly inside the picture (`input::crop_around` places one inside), so the part's size is always the rectangle's.
pub fn cut(bgra: &[u8], (width, height): (u32, u32), part: Rect) -> Vec<u8> {
    let inside = part.visible()
        && part.x >= 0
        && part.y >= 0
        && i64::from(part.x) + i64::from(part.width) <= i64::from(width)
        && i64::from(part.y) + i64::from(part.height) <= i64::from(height);
    if !inside {
        return Vec::new();
    }
    let (x, y, across, down) =
        (part.x.unsigned_abs() as usize, part.y.unsigned_abs() as usize, part.width.unsigned_abs() as usize, part.height.unsigned_abs() as usize);
    let mut out = Vec::with_capacity(across * down * 4);
    for row in y..y + down {
        let start = (row * width as usize + x) * 4;
        let Some(line) = bgra.get(start..start + across * 4) else { return Vec::new() };
        out.extend_from_slice(line);
    }
    out
}

/// Where a rectangle of the screen is in a picture of `width` x `height` that covers the screen's rectangle `covers`: clipped to it, and rounded
/// outward, so all of what was on the screen is inside what is given (a password field painted over is painted whole). `None` for one outside it.
pub fn in_picture(rect: Rect, covers: Rect, (width, height): (u32, u32)) -> Option<Rect> {
    if !covers.visible() || width == 0 || height == 0 {
        return None;
    }
    // The first and the last edge along one side, in the picture's pixels: `floor` and `ceil` of the screen's, scaled by picture over screen.
    let along = |start: i32, length: i32, from: i32, across: i32, picture: u32| -> Option<(i32, i32)> {
        let low = i64::from(start).max(i64::from(from)) - i64::from(from);
        let high = (i64::from(start) + i64::from(length)).min(i64::from(from) + i64::from(across)) - i64::from(from);
        if low >= high {
            return None;
        }
        let (across, picture) = (i64::from(across), i64::from(picture));
        let (first, last) = ((low * picture).div_euclid(across), -(-high * picture).div_euclid(across));
        Some((i32::try_from(first).ok()?, i32::try_from(last).ok()?))
    };
    let (left, right) = along(rect.x, rect.width, covers.x, covers.width, width)?;
    let (top, bottom) = along(rect.y, rect.height, covers.y, covers.height, height)?;
    Some(Rect::from_edges(left, top, right, bottom))
}

/// Where a box of a picture of `width` x `height` that covers the screen's rectangle `covers` is on the screen, each edge to the nearest pixel:
/// `in_picture` the other way. A picture of no size is taken as one pixel.
pub fn on_screen(boxed: Rect, covers: Rect, (width, height): (u32, u32)) -> Rect {
    let along = |at: i32, from: i32, across: i32, picture: u32| -> i32 {
        let picture = i64::from(picture.max(1));
        let place = i64::from(from) + (2 * i64::from(at) * i64::from(across) + picture).div_euclid(2 * picture);
        i32::try_from(place).unwrap_or(if place < 0 { i32::MIN } else { i32::MAX })
    };
    let left = along(boxed.x, covers.x, covers.width, width);
    let right = along(boxed.x.saturating_add(boxed.width), covers.x, covers.width, width);
    let top = along(boxed.y, covers.y, covers.height, height);
    let bottom = along(boxed.y.saturating_add(boxed.height), covers.y, covers.height, height);
    Rect::from_edges(left, top, right, bottom)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    #[derive(Clone, Debug, Default)]
    struct Fake {
        role: &'static str,
        name: &'static str,
        value: Option<&'static str>,
        password: Option<bool>,
        kids: Vec<Self>,
    }

    fn fake(role: &'static str, name: &'static str, kids: Vec<Fake>) -> Fake {
        Fake { role, name, password: Some(false), kids, ..Fake::default() }
    }

    #[derive(Default)]
    struct Fixture {
        read: RefCell<Vec<&'static str>>,
        opened: RefCell<Vec<&'static str>>,
    }

    impl Source for Fixture {
        type Handle = Fake;

        fn password(&self, element: &Fake) -> Option<bool> {
            element.password
        }

        fn bare(&self, element: &Fake) -> (String, Option<Rect>) {
            (String::from(element.role), None)
        }

        fn node(&self, element: &Fake) -> Node {
            self.read.borrow_mut().push(element.name);
            Node {
                role: String::from(element.role),
                name: String::from(element.name),
                value: element.value.map(String::from),
                automation_id: String::new(),
                bounds: None,
                enabled: true,
                focused: false,
                password: false,
                patterns: Patterns::default(),
            }
        }

        fn children(&self, element: &Fake, most: usize) -> Vec<Fake> {
            self.opened.borrow_mut().push(element.name);
            element.kids.iter().take(most).cloned().collect()
        }
    }

    fn names(walked: &Walked<Fake>) -> Vec<&str> {
        walked.nodes.iter().map(|node| node.name.as_str()).collect()
    }

    #[test]
    fn walks_each_element_before_its_children() {
        let window =
            fake("Window", "w", vec![fake("Pane", "a", vec![fake("Button", "a1", vec![]), fake("Button", "a2", vec![])]), fake("Button", "b", vec![])]);
        let walked = walk(&Fixture::default(), &window, Limits::LOOK, &|| false);
        assert_eq!(names(&walked), ["a", "a1", "a2", "b"]);
        assert_eq!(walked.handles.len(), walked.nodes.len());
        assert!(!walked.more);
    }

    #[test]
    fn a_password_field_gives_nothing_but_that_it_is_there() {
        let secret = Fake { password: Some(true), value: Some("hunter2"), kids: vec![fake("Text", "inner", vec![])], ..fake("Edit", "Password", vec![]) };
        let unreadable = Fake { password: None, value: Some("maybe"), ..fake("Edit", "Unknown", vec![]) };
        let window = fake("Window", "w", vec![secret, unreadable, fake("Edit", "User", vec![])]);
        let source = Fixture::default();
        let walked = walk(&source, &window, Limits::LOOK, &|| false);
        assert_eq!(walked.nodes.len(), 3);
        for node in &walked.nodes[..2] {
            assert!(node.password, "{node:?}");
            assert!(node.name.is_empty() && node.value.is_none() && node.label().is_empty(), "nothing of it was read: {node:?}");
            assert_eq!(role_words(node), "password field");
        }
        assert!(!walked.nodes[2].password);
        assert_eq!(*source.read.borrow(), ["User"], "no text was asked of either");
        assert_eq!(*source.opened.borrow(), ["w", "User"], "no children were asked of either");
    }

    #[test]
    fn stops_at_the_element_limit_and_the_depth_limit_and_says_so() {
        let many: Vec<Fake> = (0..10).map(|_| fake("Button", "b", vec![])).collect();
        let window = fake("Window", "w", many);
        let walked = walk(&Fixture::default(), &window, Limits { elements: 4, depth: 12 }, &|| false);
        assert_eq!((walked.nodes.len(), walked.more), (4, true));

        let deep = fake("Pane", "p1", vec![fake("Pane", "p2", vec![fake("Pane", "p3", vec![fake("Button", "b", vec![])])])]);
        let window = fake("Window", "w", vec![deep]);
        let walked = walk(&Fixture::default(), &window, Limits { elements: 400, depth: 2 }, &|| false);
        assert_eq!(names(&walked), ["p1", "p2"]);
        assert!(walked.more, "p2 has children that were left out");
        let walked = walk(&Fixture::default(), &window, Limits { elements: 400, depth: 3 }, &|| false);
        assert_eq!(names(&walked), ["p1", "p2", "p3"]);
    }

    #[test]
    fn asks_no_more_children_of_an_element_than_a_look_lists() {
        struct Counting(RefCell<Vec<usize>>);
        impl Source for Counting {
            type Handle = ();
            fn password(&self, (): &()) -> Option<bool> {
                Some(false)
            }
            fn bare(&self, (): &()) -> (String, Option<Rect>) {
                (String::new(), None)
            }
            fn node(&self, (): &()) -> Node {
                Node::secret("Button", None)
            }
            fn children(&self, (): &(), most: usize) -> Vec<()> {
                self.0.borrow_mut().push(most);
                Vec::new()
            }
        }
        let counting = Counting(RefCell::default());
        walk(&counting, &(), Limits::LOOK, &|| false);
        assert_eq!(*counting.0.borrow(), [401]);
    }

    #[test]
    fn a_stop_ends_the_walk_with_more_unsaid() {
        let window = fake("Window", "w", vec![fake("Button", "a", vec![]), fake("Button", "b", vec![])]);
        let walked = walk(&Fixture::default(), &window, Limits::LOOK, &|| true);
        assert!(walked.nodes.is_empty() && walked.more);
    }

    #[test]
    fn roles_read_as_words() {
        let node = |role: &str| Node { role: String::from(role), ..Node::secret(role, None) };
        let said = |role: &str| role_words(&Node { password: false, ..node(role) });
        assert_eq!(said("Edit"), "text field");
        assert_eq!(said("MenuItem"), "menu item");
        assert_eq!(said("Button"), "button");
        assert_eq!(said("Window"), "window");
        assert_eq!(said("weird role!"), "element");
        assert_eq!(control_type_name(50000), "Button");
        assert_eq!(control_type_name(50004), "Edit");
        assert_eq!(control_type_name(50032), "Window");
        assert_eq!(control_type_name(50040), "AppBar");
        assert_eq!(control_type_name(1), "Element");
    }

    #[test]
    fn elevated_and_higher_targets_are_refused() {
        let medium = Standing { integrity: Some(Integrity::Medium), elevated: Some(false) };
        let admin = Standing { integrity: Some(Integrity::High), elevated: Some(true) };
        assert_eq!(unreachable(medium, medium), None);
        assert_eq!(unreachable(medium, admin), Some("elevated"));
        assert_eq!(unreachable(medium, Standing { integrity: Some(Integrity::System), elevated: Some(false) }), Some("elevated"));
        assert_eq!(unreachable(medium, Standing { integrity: Some(Integrity::Low), elevated: Some(false) }), None, "a lower level takes input");
        assert_eq!(unreachable(Standing { integrity: Some(Integrity::Low), ..medium }, medium), Some("higher"));
        assert_eq!(unreachable(medium, Standing { integrity: None, elevated: Some(false) }), Some("unreadable"));
        assert_eq!(unreachable(medium, Standing { integrity: Some(Integrity::Medium), elevated: None }), Some("unreadable"));
        assert_eq!(unreachable(Standing { integrity: None, elevated: None }, medium), Some("unreadable"));
        assert_eq!(Integrity::of_rid(0x2000), Integrity::Medium);
        assert_eq!(Integrity::of_rid(0x2100), Integrity::Medium);
        assert_eq!(Integrity::of_rid(0x3000), Integrity::High);
        assert_eq!(Integrity::of_rid(0x4000), Integrity::System);
        assert_eq!(Integrity::of_rid(0x1000), Integrity::Low);
    }

    #[test]
    fn an_elevated_or_high_target_is_refused_whatever_sylo_is() {
        let admin = Standing { integrity: Some(Integrity::High), elevated: Some(true) };
        let high = Standing { integrity: Some(Integrity::High), elevated: Some(false) };
        let medium = Standing { integrity: Some(Integrity::Medium), elevated: Some(false) };
        // An elevated host reached elevated apps before; nothing does now.
        assert_eq!(unreachable(admin, admin), Some(HOST_ELEVATED));
        assert_eq!(unreachable(high, high), Some(HOST_ELEVATED));
        assert_eq!(unreachable(medium, high), Some("elevated"), "High integrity without an elevated token");
        assert_eq!(unreachable(medium, Standing { elevated: Some(true), ..medium }), Some("elevated"), "an elevated token at Medium");
    }

    #[test]
    fn no_hands_while_sylo_itself_runs_elevated() {
        let medium = Standing { integrity: Some(Integrity::Medium), elevated: Some(false) };
        assert_eq!(refused_host(medium), None);
        assert_eq!(refused_host(Standing { integrity: Some(Integrity::Low), ..medium }), None);
        assert_eq!(refused_host(Standing { elevated: Some(true), ..medium }), Some(HOST_ELEVATED));
        assert_eq!(refused_host(Standing { integrity: Some(Integrity::High), ..medium }), Some(HOST_ELEVATED));
        assert_eq!(refused_host(Standing { integrity: Some(Integrity::System), elevated: None }), Some(HOST_ELEVATED));
        assert_eq!(refused_host(Standing { elevated: None, ..medium }), Some("unreadable"));
        assert_eq!(refused_host(Standing { integrity: None, ..medium }), Some("unreadable"));
        assert_eq!(HOST_ELEVATED, "host_elevated", "a page shows this code");
        // A host that may not run reaches nothing, a Medium app included.
        assert_eq!(unreachable(Standing { elevated: Some(true), ..medium }, medium), Some(HOST_ELEVATED));
    }

    #[test]
    fn every_key_of_the_grammar_maps_and_nothing_else() {
        let characters = "abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./";
        for character in characters.chars() {
            assert!(virtual_key(&character.to_string()).is_some(), "{character}");
        }
        for named in
            ["return", "enter", "tab", "space", "escape", "delete", "forward-delete", "up", "down", "left", "right", "home", "end", "page-up", "page-down"]
        {
            assert!(virtual_key(named).is_some(), "{named}");
        }
        for number in 1..=12 {
            assert_eq!(virtual_key(&format!("f{number}")).map(|key| key.code), Some(0x6F + number), "f{number}");
        }
        assert_eq!(virtual_key("a"), Some(VirtualKey { code: 0x41, extended: false }));
        assert_eq!(virtual_key("0"), Some(VirtualKey { code: 0x30, extended: false }));
        assert_eq!(virtual_key("left"), Some(VirtualKey { code: 0x25, extended: true }));
        assert_eq!(virtual_key("delete").map(|key| key.code), Some(0x08));
        for refused in ["f13", "f0", "A", "", "ab", "!", "ctrl", "f-1"] {
            assert_eq!(virtual_key(refused), None, "{refused:?}");
        }
        let mut codes: Vec<u16> = characters.chars().filter_map(|character| virtual_key(&character.to_string())).map(|key| key.code).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), characters.chars().count(), "no two keys share a code");
    }

    #[test]
    fn a_shortcut_modifier_is_control() {
        assert_eq!(held_keys(false, false, false, true), [VK_CONTROL], "cmd+c copies");
        assert_eq!(held_keys(true, false, false, true), [VK_CONTROL], "once");
        assert_eq!(held_keys(false, true, true, false), [VK_MENU, VK_SHIFT]);
        assert!(held_keys(false, false, false, false).is_empty());
    }

    #[test]
    fn windows_apps_are_known_to_the_policy_by_their_mac_twins() {
        assert_eq!(known_as("cmd"), "com.apple.Terminal");
        assert_eq!(known_as("1password"), "com.1password.1password");
        assert_eq!(known_as("chrome"), "com.google.Chrome");
        assert_eq!(known_as("notepad"), "notepad");
        for id in ["consent", "logonui", "systemsettings", "credentialuibroker"] {
            assert!(policy_id(id).is_some_and(|twin| twin.starts_with("com.apple.")), "{id}");
        }
    }

    #[test]
    fn chords_that_leave_the_window_are_refused() {
        let key = |name: &str| virtual_key(name).expect("a key");
        assert!(refused_chord(&held_keys(false, true, false, false), key("tab")), "alt+tab");
        assert!(refused_chord(&held_keys(false, true, true, false), key("tab")), "alt+shift+tab");
        assert!(refused_chord(&held_keys(true, true, false, false), key("tab")), "ctrl+alt+tab, the switcher that stays");
        assert!(refused_chord(&held_keys(false, true, false, false), key("escape")), "alt+escape");
        assert!(refused_chord(&held_keys(true, true, false, false), key("forward-delete")), "ctrl+alt+delete");
        assert!(refused_chord(&held_keys(true, true, false, false), key("delete")), "ctrl+alt+backspace");
        assert!(refused_chord(&held_keys(true, true, false, false), key("end")), "ctrl+alt+end, the same in a remote session");
        assert!(refused_chord(&held_keys(true, false, true, false), key("escape")), "ctrl+shift+escape");
        assert!(refused_chord(&held_keys(false, false, false, true), key("escape")), "ctrl+escape opens Start");
        assert!(refused_chord(&held_keys(true, false, false, false), key("escape")), "ctrl+escape, by its own name");
        assert!(!refused_chord(&held_keys(false, false, false, true), key("c")), "copy");
        assert!(!refused_chord(&held_keys(false, true, false, false), key("f4")), "alt+f4 closes the app's own window");
        assert!(!refused_chord(&held_keys(true, true, false, false), key(".")), "ctrl+alt+. without the Windows key is no stop chord");
        assert!(!refused_chord(&held_keys(false, false, true, false), key("escape")), "shift+escape");
        assert!(!refused_chord(&[], key("tab")));
        assert!(!refused_chord(&[], key("escape")));
    }

    #[test]
    fn the_windows_key_print_screen_and_the_stop_chord_are_refused() {
        let key = |name: &str| virtual_key(name).expect("a key");
        let (held, period) = STOP_CHORD;
        assert!(refused_chord(&held, VirtualKey { code: period, extended: false }), "the stop chord");
        assert_eq!(STOP_CHORD, ([VK_CONTROL, VK_MENU, VK_LWIN], key(".").code), "control, alt, the Windows key and period");
        for (held, name) in [(&[VK_LWIN][..], "l"), (&[VK_RWIN][..], "d"), (&[VK_LWIN, VK_SHIFT][..], "s"), (&[VK_LWIN][..], "tab"), (&[VK_LWIN][..], "x")] {
            assert!(refused_chord(held, key(name)), "win+{name}");
        }
        assert!(refused_chord(&[], VirtualKey { code: VK_LWIN, extended: true }), "the Windows key alone opens Start");
        let print_screen = VirtualKey { code: 0x2C, extended: false };
        assert!(refused_chord(&[], print_screen), "print screen");
        assert!(refused_chord(&[VK_MENU], print_screen), "alt+print screen");
        assert!(refused_chord(&[VK_CONTROL], print_screen));
        // The left and right keys of a modifier refuse as the either-side one does.
        assert!(refused_chord(&[0xA4], key("tab")), "left alt+tab");
        assert!(refused_chord(&[0xA3], key("escape")), "right ctrl+escape");
        assert!(refused_chord(&[0xA2, 0xA5], key("forward-delete")), "left ctrl+right alt+delete");
        // No key of the grammar is one of these, and `held_keys` never holds the Windows key.
        for name in ["printscreen", "win", "lwin", "cmd"] {
            assert_eq!(virtual_key(name), None, "{name}");
        }
        assert!(!held_keys(true, true, true, true).iter().any(|code| matches!(*code, VK_LWIN | VK_RWIN)));
    }

    #[test]
    fn windows_own_protected_programs_are_refused_by_the_policy() {
        let protected_by_policy = |id: &str| crate::hands::sensitive::is_protected_app(&known_as(id));
        for id in [
            // Sylo, its staging channel, and any other channel's program.
            "sylo-desktop",
            "sylo-desktop-staging",
            "sylo-desktop-dev",
            // The system's settings, prompts and shell.
            "consent",
            "credentialuibroker",
            "logonui",
            "systemsettings",
            "applicationframehost",
            "securityhealthui",
            "sechealthui",
            "useraccountcontrolsettings",
            "smartscreen",
            "shellhost",
            "credwiz",
            "rundll32",
            // Password managers.
            "1password",
            "keepassxc",
            "keepass",
            "keeperpasswordmanager",
            "keeper password manager",
            "nordpass",
            "roboform",
            "lastpass",
        ] {
            assert!(protected(id), "{id}");
            assert!(protected_by_policy(id), "{id} is refused by the policy too");
        }
        assert_eq!(known_as("sylo-desktop"), "im.sylo.desktop");
        assert_eq!(known_as("sylo-desktop-staging"), "im.sylo.desktop.staging");
        assert_eq!(known_as("sylo-desktop-dev"), "im.sylo.desktop");
        for id in ["notepad", "chrome", "cmd", "outlook", "explorer", "sylo", "sylo-desktopx", "keepassium"] {
            assert!(!protected(id), "{id}");
            assert!(!protected_by_policy(id), "{id}");
        }
        // Every app twinned with a protected one is protected, and the copy of the policy's list is that list.
        for (own, twin) in TWINS {
            assert_eq!(protected(own), crate::hands::sensitive::is_protected_app(twin), "{own}");
        }
        let mut copy: Vec<&str> = PROTECTED_TWINS.to_vec();
        let mut policy: Vec<&str> = crate::hands::sensitive::PROTECTED_APPS.to_vec();
        copy.sort_unstable();
        policy.sort_unstable();
        assert_eq!(copy, policy);
        assert_eq!(SYLO, crate::hands::sensitive::OWN_APP);
        assert_eq!(SYLO_STAGING, crate::hands::sensitive::STAGING_APP);
    }

    #[test]
    fn the_sylo_programs_are_the_channels_binaries() {
        for config in [include_str!("../../../tauri.production.json"), include_str!("../../../tauri.staging.json")] {
            let config: serde_json::Value = serde_json::from_str(config).expect("JSON");
            let binary = config["mainBinaryName"].as_str().expect("a binary name");
            assert!(sylo_program(binary) && protected(binary), "{binary}");
        }
        assert!(sylo_program(env!("CARGO_PKG_NAME")), "a build from source runs as the crate's own binary");
    }

    #[test]
    fn the_device_host_spec_lists_exactly_these_programs() {
        const SPEC: &str = include_str!("../../../../../../docs/specs/device-host/v1.md");
        let section = SPEC.split("**The host on Windows**").nth(1).and_then(|rest| rest.split("\n## ").next()).expect("the Windows lists");
        let (protected_table, roles_table) = section.split_once("rule 25's roles").expect("two tables");
        let named = |table: &str| -> Vec<String> {
            table
                .lines()
                .filter(|line| line.trim_start().starts_with("| ") && !line.contains("---") && !line.contains("| Role |"))
                .flat_map(|line| line.split('`').skip(1).step_by(2).map(String::from).collect::<Vec<_>>())
                .filter(|id| !id.contains('<'))
                .collect()
        };
        let (listed_protected, listed_roles) = (named(protected_table), named(roles_table));
        for (own, _) in TWINS {
            let listed = if protected(own) { &listed_protected } else { &listed_roles };
            assert!(listed.iter().any(|id| id == own), "{own} is in the spec's table of its role");
        }
        for id in listed_protected.iter().chain(&listed_roles) {
            assert!(TWINS.iter().any(|(own, _)| own == id), "{id} is in the spec but not here");
        }
        assert!(listed_protected.iter().all(|id| protected(id)) && listed_roles.iter().all(|id| !protected(id)));
    }

    #[test]
    fn an_app_is_shown_by_its_own_name_never_its_mac_twin() {
        assert_eq!(shown_name(Some("Google Chrome"), "chrome"), "Google Chrome");
        assert_eq!(shown_name(Some("  Microsoft Edge "), "msedge"), "Microsoft Edge");
        assert_eq!(shown_name(None, "notepad"), "Notepad");
        assert_eq!(shown_name(Some(""), "notepad"), "Notepad");
        assert_eq!(shown_name(Some("Bad\u{7}name"), "notepad"), "Notepad");
        assert_eq!(shown_name(Some(&"x".repeat(65)), "notepad"), "Notepad");
        assert_eq!(shown_name(Some(&"x".repeat(64)), "notepad"), "x".repeat(64));
        for (id, _) in TWINS {
            assert!(!shown_name(None, id).contains("com."), "{id}");
        }
    }

    #[test]
    fn a_value_is_set_whole_only_where_that_is_what_typing_would_leave() {
        assert_eq!(typed_value("", Caret::Elsewhere, "hello").as_deref(), Some("hello"), "an empty field");
        assert_eq!(typed_value("old", Caret::All, "new").as_deref(), Some("new"), "over a selection of all of it");
        assert_eq!(typed_value("Hello", Caret::End, ", you").as_deref(), Some("Hello, you"), "after its last character");
        assert_eq!(typed_value("Hello", Caret::Elsewhere, "x"), None, "the caret in the middle is typed into");
        assert_eq!(typed_value(&"a".repeat(MOST_SET), Caret::End, "b"), None, "past the most that is set whole");
        assert_eq!(typed_value("", Caret::All, &"b".repeat(MOST_SET)).map(|value| value.len()), Some(MOST_SET));
        for framework in ["Win32", "WinForm", "WPF", "XAML", "DirectUI"] {
            assert!(sets_value(framework), "{framework}");
        }
        for framework in ["Chrome", "Gecko", "", "Qt", "win32"] {
            assert!(!sets_value(framework), "{framework:?} keeps its own model of the text");
        }
    }

    #[test]
    fn typing_stops_when_the_focus_moves_or_lands_in_a_password_field() {
        assert_eq!(focus_moved(Some(Focus { same: true, password: false })), None);
        assert_eq!(focus_moved(Some(Focus { same: true, password: true })), Some(Moved::Secure), "the field became a password field");
        assert_eq!(focus_moved(Some(Focus { same: false, password: true })), Some(Moved::Secure), "a sign-in dialog took the focus");
        assert_eq!(focus_moved(Some(Focus { same: false, password: false })), Some(Moved::Away));
        assert_eq!(focus_moved(None), Some(Moved::Away), "no element of the app's has the focus");
    }

    #[test]
    fn a_point_is_reached_only_in_the_target_and_no_protected_window() {
        let barred = |pid: u32| pid == 9;
        let owners = |top: u32, deepest: u32| Some(Owners { top, deepest });
        assert_eq!(reach_at(true, 1, owners(1, 1), &barred), Ok(()));
        assert_eq!(reach_at(true, 1, owners(1, 3), &barred), Ok(()), "a web view's child window of its own process");
        assert_eq!(reach_at(false, 1, owners(1, 1), &barred), Err(Unreached::Covered), "outside the window");
        assert_eq!(reach_at(true, 1, owners(2, 2), &barred), Err(Unreached::Covered), "another window covers it");
        assert_eq!(reach_at(true, 1, None, &barred), Err(Unreached::Covered), "nothing there");
        assert_eq!(reach_at(true, 1, owners(1, 9), &barred), Err(Unreached::Protected), "a protected program's window inside the target's");
        assert_eq!(reach_at(true, 9, owners(9, 9), &barred), Err(Unreached::Protected), "the target's own window, protected at the point");
    }

    #[test]
    fn a_grid_spans_the_whole_rectangle() {
        let rect = Rect { x: -100, y: 20, width: 100, height: 33 };
        let points = grid(rect, 32, 64);
        for corner in [(-100, 20), (-1, 20), (-100, 52), (-1, 52)] {
            assert!(points.contains(&corner), "{corner:?}");
        }
        assert!(points.iter().all(|point| rect.contains(*point)));
        let xs: Vec<i32> = points.iter().filter(|(_, y)| *y == 20).map(|(x, _)| *x).collect();
        assert!(xs.windows(2).all(|pair| pair[1] - pair[0] <= 32), "{xs:?}");
        assert_eq!(grid(Rect { x: 0, y: 0, width: 100_000, height: 1 }, 32, 64).len(), 64 * 2, "at most 64 a side");
        assert_eq!(grid(Rect { x: 0, y: 0, width: 1, height: 1 }, 32, 64), [(0, 0); 4]);
        assert!(grid(Rect { x: 0, y: 0, width: 0, height: 10 }, 32, 64).is_empty());
    }

    #[test]
    fn the_screen_is_copied_only_where_the_window_is_in_front_and_whole() {
        let desktop = Rect { x: -1920, y: 0, width: 3840, height: 1080 };
        let window = Rect { x: 100, y: 100, width: 400, height: 300 };
        assert!(shown_whole(window, true, desktop, &|point| window.contains(point)));
        assert!(!shown_whole(window, false, desktop, &|_| true), "not in front");
        // A small window over one corner, and one over the middle, are each found.
        let corner = Rect { x: 480, y: 380, width: 40, height: 40 };
        assert!(!shown_whole(window, true, desktop, &|point| !corner.contains(point)));
        let middle = Rect { x: 280, y: 230, width: 40, height: 40 };
        assert!(!shown_whole(window, true, desktop, &|point| !middle.contains(point)));
        assert!(!shown_whole(Rect { x: 1800, ..window }, true, desktop, &|_| true), "partly off the desktop");
        assert!(!shown_whole(Rect { width: 0, ..window }, true, desktop, &|_| true), "no area");
    }

    #[test]
    fn apps_are_named_by_their_executable() {
        assert_eq!(app_id(r"C:\Windows\System32\Notepad.EXE"), "notepad");
        assert_eq!(app_id("calc"), "calc");
        assert_eq!(app_name("notepad"), "Notepad");
    }

    #[test]
    fn pictures_are_fitted_and_blank_ones_known() {
        assert_eq!(fit(2000, 1000, 1000), (1000, 500));
        assert_eq!(fit(800, 600, 1000), (800, 600));
        assert_eq!(fit(1000, 4000, 1000), (250, 1000));
        assert_eq!(drawn_size(780, 540, 96, 144), (520, 360), "a DPI-unaware window on a 150% display");
        assert_eq!(drawn_size(780, 540, 144, 144), (780, 540));
        assert_eq!(drawn_size(780, 540, 0, 144), (780, 540));
        assert!(blank(&[0, 0, 0, 255, 0, 0, 0, 255]));
        assert!(!blank(&[0, 0, 0, 255, 9, 0, 0, 255, 9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255]));
        let bgra = [10, 20, 30, 255, 30, 40, 50, 255, 10, 20, 30, 255, 30, 40, 50, 255];
        assert_eq!(scale_to_bgr(&bgra, (2, 2), (1, 1)), [20, 30, 40]);
        assert_eq!(scale_to_bgr(&bgra, (2, 2), (2, 2)).len(), 12);
    }

    #[test]
    fn a_picture_past_its_most_pixels_in_all_is_too_large() {
        assert_eq!(MOST_PIXELS, 6_000 * 6_000);
        assert!(!over(6_000, 6_000), "at the most");
        assert!(over(6_000, 6_001) && over(6_001, 6_000), "one row or column past it, each side well within the longest");
        assert!(!over(7_680, 4_320), "an 8K display, whole");
        assert!(!over(16_384, 2_197), "the longest side, within the most in all");
        assert!(over(16_385, 1) && over(1, 16_385), "a side past the longest");
        assert!(!over(0, 0));
    }

    #[test]
    fn a_grey_picture_keeps_each_pixels_luma_and_averages_what_it_scales_down() {
        // Blue, green, red, then alpha, which counts for nothing.
        let (red, green, blue, white, black) = ([0, 0, 255, 255], [0, 255, 0, 0], [255, 0, 0, 7], [255_u8; 4], [0, 0, 0, 255]);
        assert_eq!(grey(&[red, green, blue, white].concat(), (2, 2), (2, 2)), [76, 150, 29, 255], "the same size: each pixel's own luma");
        assert_eq!(grey(&[white, black, black, white].concat(), (2, 2), (1, 1)), [128], "2 x 2 to 1 x 1: the average");
        assert_eq!(grey(&[white, black, white, black].concat(), (4, 1), (2, 1)), [128, 128]);
        assert_eq!(grey(&[red, red, red, red].concat(), (2, 2), (1, 1)), [76]);
        // A buffer short of its size: the pixels it lacks count as none, and nothing is read past it.
        assert_eq!(grey(&white, (2, 2), (2, 2)), [255, 0, 0, 0]);
        assert_eq!(grey(&white, (2, 2), (1, 1)), [255], "only the pixel it has");
        assert_eq!(grey(&[white, white].concat()[..7], (2, 1), (2, 1)), [255, 0], "nor part of a pixel");
        assert_eq!(grey(&[], (3, 3), (2, 2)), [0; 4]);
        assert!(grey(&white, (1, 1), (0, 0)).is_empty());
    }

    #[test]
    fn painting_over_fills_exactly_the_rectangles_clipped_to_the_picture() {
        let painted = |rects: &[Rect]| {
            let mut grey = vec![0_u8; 4 * 3];
            paint_over(&mut grey, (4, 3), rects);
            grey
        };
        let at = |x: usize, y: usize| y * 4 + x;
        let field = painted(&[Rect { x: 1, y: 1, width: 2, height: 1 }]);
        for (index, shade) in field.iter().enumerate() {
            assert_eq!(*shade, if index == at(1, 1) || index == at(2, 1) { PAINTED } else { 0 }, "{index}");
        }
        let clipped = painted(&[Rect { x: -1, y: -1, width: 2, height: 2 }, Rect { x: 3, y: 2, width: 5, height: 5 }]);
        assert_eq!((clipped[at(0, 0)], clipped[at(3, 2)]), (PAINTED, PAINTED));
        assert_eq!(clipped.iter().filter(|shade| **shade == PAINTED).count(), 2, "nothing past the picture's edges");
        for outside in [
            Rect { x: 4, y: 0, width: 1, height: 1 },
            Rect { x: -5, y: -5, width: 2, height: 2 },
            Rect { x: 0, y: 3, width: 4, height: 1 },
            Rect { x: 0, y: 0, width: 0, height: 3 },
            Rect { x: 2, y: 1, width: -2, height: 1 },
        ] {
            assert_eq!(painted(&[outside]), [0; 12], "{outside:?}");
        }
        let mut short = vec![0_u8; 5];
        paint_over(&mut short, (4, 3), &[Rect { x: 0, y: 0, width: 4, height: 3 }]);
        assert_eq!(short, [PAINTED, PAINTED, PAINTED, PAINTED, 0], "nothing written past a short buffer");
    }

    #[test]
    fn a_part_is_cut_row_by_row_and_only_from_inside_the_picture() {
        // 3 x 2, each pixel's four bytes its own number.
        let bgra: Vec<u8> = (0..6_u8).flat_map(|pixel| [pixel; 4]).collect();
        assert_eq!(cut(&bgra, (3, 2), Rect { x: 1, y: 0, width: 2, height: 2 }), [[1; 4], [2; 4], [4; 4], [5; 4]].concat());
        assert_eq!(cut(&bgra, (3, 2), Rect { x: 0, y: 1, width: 1, height: 1 }), [3; 4]);
        assert_eq!(cut(&bgra, (3, 2), Rect { x: 0, y: 0, width: 3, height: 2 }), bgra, "the whole");
        for outside in [
            Rect { x: 3, y: 0, width: 1, height: 1 },
            Rect { x: 0, y: 2, width: 1, height: 1 },
            Rect { x: 2, y: 1, width: 2, height: 1 },
            Rect { x: -1, y: 0, width: 2, height: 1 },
            Rect { x: 0, y: 0, width: 0, height: 1 },
        ] {
            assert!(cut(&bgra, (3, 2), outside).is_empty(), "{outside:?}");
        }
        assert!(cut(&bgra[..20], (3, 2), Rect { x: 0, y: 0, width: 3, height: 2 }).is_empty(), "a short buffer");
    }

    fn edges_within(rect: Rect, whole: Rect) -> bool {
        rect.x >= whole.x && rect.y >= whole.y && rect.x + rect.width <= whole.x + whole.width && rect.y + rect.height <= whole.y + whole.height
    }

    #[test]
    fn a_place_goes_into_a_picture_and_back_within_a_pixel() {
        let covers = Rect { x: -1_500, y: 200, width: 1_200, height: 900 };
        let places = [
            Rect { x: -1_400, y: 250, width: 300, height: 40 },
            Rect { x: -1_499, y: 201, width: 1, height: 1 },
            Rect { x: -301, y: 1_099, width: 1, height: 1 },
            Rect { x: -777, y: 613, width: 97, height: 23 },
            covers,
        ];
        // The window's own scale, one drawn at 150% of it, and one drawn at 96 dpi on a display at 150% (an app unaware of the display's scale).
        for picture in [(1_200_u32, 900_u32), (1_800, 1_350), (800, 600)] {
            let whole = Rect { x: 0, y: 0, width: picture.0.cast_signed(), height: picture.1.cast_signed() };
            for place in places {
                let inside = in_picture(place, covers, picture).expect("inside");
                assert!(edges_within(inside, whole), "{picture:?}: {inside:?}");
                let back = on_screen(inside, covers, picture);
                let near = |one: i32, other: i32| (one - other).abs() <= 1;
                let edges = |rect: Rect| [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
                assert!(edges(back).into_iter().zip(edges(place)).all(|(one, other)| near(one, other)), "{picture:?}: {place:?} came back as {back:?}");
            }
        }
        assert_eq!(in_picture(places[0], covers, (1_200, 900)), Some(Rect { x: 100, y: 50, width: 300, height: 40 }), "less the corner, at its own scale");
        assert_eq!(in_picture(places[1], covers, (800, 600)), Some(Rect { x: 0, y: 0, width: 2, height: 2 }), "rounded outward: all of it");
        assert_eq!(in_picture(Rect { x: -1_600, y: 150, width: 200, height: 100 }, covers, (1_200, 900)), Some(Rect { x: 0, y: 0, width: 100, height: 50 }));
        for outside in [
            Rect { x: -1_600, y: 300, width: 100, height: 10 },
            Rect { x: -300, y: 300, width: 100, height: 10 },
            Rect { x: -1_000, y: 1_100, width: 100, height: 10 },
            Rect { width: 0, ..places[0] },
            Rect { height: -5, ..places[0] },
        ] {
            assert_eq!(in_picture(outside, covers, (1_200, 900)), None, "{outside:?}");
        }
        assert_eq!(in_picture(places[0], Rect { width: 0, ..covers }, (1_200, 900)), None, "a picture that covers nothing");
        assert_eq!(in_picture(places[0], covers, (0, 900)), None, "a picture of no size");
        let doubled = on_screen(Rect { x: 10, y: 20, width: 30, height: 40 }, Rect { x: 100, y: -50, width: 200, height: 200 }, (100, 100));
        assert_eq!(doubled, Rect { x: 120, y: -10, width: 60, height: 80 }, "a picture half the window's size doubles its boxes");
        assert_eq!(on_screen(Rect { x: 1, y: 1, width: 1, height: 1 }, covers, (0, 0)), Rect { x: -300, y: 1_100, width: 1_200, height: 900 });
    }

    #[test]
    fn rectangles() {
        let rect = Rect::from_edges(10, 20, 110, 70);
        assert_eq!(rect, Rect { x: 10, y: 20, width: 100, height: 50 });
        assert_eq!(rect.middle(), (60, 45));
        assert!(rect.contains((10, 20)) && !rect.contains((110, 20)) && !rect.contains((9, 30)));
        assert!(rect.visible() && !Rect::from_edges(5, 5, 5, 9).visible());
        assert_eq!(rect.grown(3), Rect { x: 7, y: 17, width: 106, height: 56 }, "three more on each side");
        assert_eq!(Rect { x: -5, y: 0, width: 0, height: 0 }.grown(2), Rect { x: -7, y: -2, width: 4, height: 4 }, "a point grows into a square");
        let far = Rect { x: i32::MAX - 1, y: i32::MIN + 1, width: 1, height: 1 }.grown(5);
        assert_eq!(far, Rect::from_edges(i32::MAX - 6, i32::MIN, i32::MAX, i32::MIN + 7), "held to what a pixel number holds");
        assert_eq!(Patterns::INVOKE.with(Patterns::VALUE).names(), ["invoke", "value"]);
        assert!(Patterns::TOGGLE.pressable() && !Patterns::VALUE.pressable());
    }
}
