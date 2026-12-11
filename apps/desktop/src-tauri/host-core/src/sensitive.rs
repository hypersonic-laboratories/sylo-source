//! What asks or is refused, whatever the person's settings (rules 21, 22, 25 to 28): the few protected apps, the roles that raise floors, the
//! payment words and the send and delete words in seven languages, the refused key combinations, and the dynamic floors over the facts the host
//! reads natively at the moment of a call. A payment always asks; a send or a delete is raised once the call's work has read content from
//! outside, which `policy::decide` holds for the person's word in the chat rather than asking on the device.

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointSetData;
use icu_properties::props::DefaultIgnorableCodePoint;
use serde_json::{Map, Value};

use super::keys::{self, Chord};
use super::ops::Op;

/// This app's own bundle id, as tauri.conf.json names it: Sylo is protected, so nothing it posts can answer its own Ask. A build of another
/// channel is known by its own id too (`apps::id_of` gives the running app's as this one).
pub const OWN_APP: &str = "im.sylo.desktop";
/// The staging channel's app (tauri.staging.json), which a tester may run beside Sylo: protected too, so neither answers the other's Ask.
pub const STAGING_APP: &str = "im.sylo.desktop.staging";

/// The apps no call can target and no input event may reach (rule 22, macOS): Sylo itself, System Settings and the system's agents that take
/// the person's password, grant a permission, show a consent dialog, sign the person out or answer a notification, and the password managers.
/// Every other app is the person's to use through Sylo.
pub const PROTECTED_APPS: &[&str] = &[
    OWN_APP,
    STAGING_APP,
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

const MAIL_APPS: &[&str] = &["com.apple.mail", "com.microsoft.Outlook"];
const MESSAGING_APPS: &[&str] = &[
    "com.apple.MobileSMS",
    "net.whatsapp.WhatsApp",
    "desktop.WhatsApp",
    "com.tinyspeck.slackmacgap",
    "com.microsoft.teams2",
    "ru.keepcoder.Telegram",
    "org.whispersystems.signal-desktop",
    "com.hnc.Discord",
];
/// Terminals and script runners: a command or a script typed or run in one is a send and a delete at once (rule 25).
const TERMINAL_APPS: &[&str] = &[
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "dev.warp.Warp-Stable",
    "com.mitchellh.ghostty",
    "org.alacritty",
    "net.kovidgoyal.kitty",
    "com.github.wez.wezterm",
    "co.zeit.hyper",
    "org.tabby",
    "com.apple.ScriptEditor2",
    "com.apple.Automator",
    "com.apple.shortcuts",
];
const BROWSER_APPS: &[&str] =
    &["com.apple.Safari", "com.google.Chrome", "org.mozilla.firefox", "company.thebrowser.Browser", "com.microsoft.edgemac", "com.brave.Browser"];

// Bundle ids are matched ignoring ASCII case, as the system resolves them: a protected app or a role never escapes by its spelling.
fn listed(list: &[&str], app: &str) -> bool {
    list.iter().any(|listed| listed.eq_ignore_ascii_case(app))
}

/// Whether an app can never be chosen or targeted (rule 22).
pub fn is_protected_app(app: &str) -> bool {
    listed(PROTECTED_APPS, app)
}

/// The role of an app that raises floors (rule 25).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppKind {
    Mail,
    Messaging,
    Browser,
    Terminal,
    Other,
}

impl AppKind {
    /// The role of `app` in a build that turns the gates off (`gates_off`, the staging channel's), which raises no floor for a mail, messaging, browser or
    /// terminal app (every app is `Other`); the password managers and the other protected apps stay protected (`is_protected_app`) and the payment words
    /// still always ask. A build that keeps the gates gives `of`.
    pub fn in_build(gates_off: bool, app: &str) -> Self {
        if gates_off { Self::Other } else { Self::of(app) }
    }

    pub fn of(app: &str) -> Self {
        if listed(MAIL_APPS, app) {
            Self::Mail
        } else if listed(MESSAGING_APPS, app) {
            Self::Messaging
        } else if listed(BROWSER_APPS, app) {
            Self::Browser
        } else if listed(TERMINAL_APPS, app) {
            Self::Terminal
        } else {
            Self::Other
        }
    }
}

/// The payment words (rule 27), in English, Spanish, French, German, Italian, Portuguese and Dutch: a control that holds one may pay, or book
/// something that is paid for, and always asks.
pub const PAYMENT_WORDS: [&[&str]; 7] = [
    &["pay", "payment", "buy", "purchase", "order", "checkout", "subscribe", "transfer", "book", "donate"],
    &[
        "pagar",
        "paga",
        "pago",
        "comprar",
        "compra",
        "pedido",
        "pedir",
        "suscribirse",
        "suscribir",
        "suscríbete",
        "transferir",
        "transferencia",
        "reservar",
        "reserva",
    ],
    &[
        "payer",
        "payez",
        "paiement",
        "acheter",
        "achetez",
        "commander",
        "commandez",
        "commande",
        "abonner",
        "abonnez",
        "transférer",
        "virement",
        "réserver",
        "réservez",
    ],
    &["bezahlen", "zahlen", "zahlung", "kaufen", "bestellen", "bestellung", "kasse", "abonnieren", "überweisen", "überweisung", "buchen"],
    &[
        "paga",
        "pagare",
        "pagamento",
        "acquista",
        "acquistare",
        "compra",
        "ordina",
        "ordinare",
        "ordine",
        "cassa",
        "abbonati",
        "iscriviti",
        "trasferisci",
        "bonifico",
        "prenota",
    ],
    &[
        "pagar",
        "pague",
        "pagamento",
        "comprar",
        "compre",
        "encomendar",
        "encomenda",
        "pedido",
        "finalizar",
        "assinar",
        "assine",
        "transferir",
        "transferência",
        "reservar",
        "reserve",
    ],
    &["betalen", "betaal", "betaling", "kopen", "koop", "bestellen", "bestel", "afrekenen", "abonneren", "abonneer", "overmaken", "boeken", "boek"],
];

// The circled and squared Latin letters are symbols the Alphabetic property takes in; rule 27 splits words at them.
fn is_enclosed_letter(c: char) -> bool {
    matches!(c, '\u{24b6}'..='\u{24e9}' | '\u{1f130}'..='\u{1f149}' | '\u{1f150}'..='\u{1f169}' | '\u{1f170}'..='\u{1f189}')
}

// The combining marks of the general-purpose blocks. A mark outside them (or outside Alphabetic) splits a word, which can only find more
// sensitive words: no listed word holds a mark, so a word rule 27 finds is still found.
fn is_combining_mark(c: char) -> bool {
    matches!(c, '\u{0300}'..='\u{036f}' | '\u{1ab0}'..='\u{1aff}' | '\u{1dc0}'..='\u{1dff}' | '\u{20d0}'..='\u{20ff}' | '\u{fe20}'..='\u{fe2f}')
}

fn is_word_char(c: char) -> bool {
    (c.is_alphanumeric() && !is_enclosed_letter(c)) || is_combining_mark(c)
}

// A label as rule 27 reads it: NFKC, so fullwidth and mathematical letters and decomposed accents are the plain word, and each code point
// that shows nothing either dropped (`gap` None) or read as a break. It goes before normalizing, where it could keep an accent from composing,
// and again after.
fn normalized(label: &str, gap: Option<char>) -> String {
    let ignorable = CodePointSetData::new::<DefaultIgnorableCodePoint>();
    let shown = |text: &str| text.chars().filter_map(|c| if ignorable.contains(c) { gap } else { Some(c) }).collect::<String>();
    shown(ComposingNormalizerBorrowed::new_nfkc().normalize(&shown(label)).as_ref())
}

// Whether a label holds a word of `lists` (rule 27): normalized to NFKC, lowercased by Unicode's default case mapping, split at every code
// point that isn't a letter, a mark or a number, read once with its Default_Ignorable_Code_Points dropped and once with each a break. Either
// reading counts, so one can neither split a word apart nor hide a word against its neighbour.
fn holds_word(label: &str, lists: &[&[&str]; 7]) -> bool {
    [None, Some(' ')].into_iter().any(|gap| {
        let lower = normalized(label, gap).to_lowercase();
        lower.split(|c: char| !is_word_char(c)).any(|word| !word.is_empty() && lists.iter().any(|words| words.contains(&word)))
    })
}

/// Whether a label holds a payment word (rule 27).
pub fn holds_payment_word(label: &str) -> bool {
    holds_word(label, &PAYMENT_WORDS)
}

/// The key combinations refused outright (rule 28): they switch apps, open search, force quit, lock, log out, take pictures of the screen,
/// or pause the host.
pub const REFUSED_KEYS: [&str; 14] = [
    "cmd+space",
    "cmd+tab",
    "shift+cmd+tab",
    "opt+cmd+escape",
    "ctrl+cmd+q",
    "shift+cmd+q",
    "opt+shift+cmd+q",
    "shift+cmd+3",
    "shift+cmd+4",
    "shift+cmd+5",
    "shift+cmd+6",
    "ctrl+shift+cmd+3",
    "ctrl+shift+cmd+4",
    "ctrl+opt+cmd+.",
];

/// Whether a chord is refused outright, its modifiers in any order.
pub fn is_refused_key(chord: Chord) -> bool {
    REFUSED_KEYS.iter().any(|refused| keys::parse(refused) == Some(chord))
}

/// The element a click lands on, or that a key would press (the focused one, or a window's default button), as the host read it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Element {
    pub button: bool,
    /// Its title, description and identifier, joined by spaces.
    pub label: String,
}

/// What the host read natively at the moment of a call that can raise a dynamic floor (rule 26).
#[derive(Clone, Copy, Debug)]
pub struct FloorFacts<'a> {
    /// `click`: the element at the target; `key`: the element it would press. `None` when the host couldn't resolve one.
    pub element: Option<&'a Element>,
}

/// What raised a dynamic floor to an Ask on the device, which the Ask shows: the keys it can't read, the element's label, a menu title, or a file
/// to hand to a site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Raised {
    Keys,
    Label,
    Menu,
    Upload,
}

/// The dynamic floor of a call whose arguments check (rule 26): what raised it to Ask, or `None` when nothing did. An argument it can't read
/// raises it, so a call that slipped past the checks still asks. Only a payment word, a key it can't read and a file for a site raise one.
pub fn dynamic_floor(op: &Op, args: &Map<String, Value>, facts: &FloorFacts<'_>) -> Option<Raised> {
    let text = |name: &str| args.get(name).and_then(Value::as_str);
    let presses_payment = |element: &Element| holds_payment_word(&element.label);
    match op.name {
        "key" => {
            let Some(chord) = text("keys").and_then(keys::parse) else { return Some(Raised::Keys) };
            let presses = matches!(chord.key, "return" | "enter" | "space");
            (presses && facts.element.is_some_and(presses_payment)).then_some(Raised::Label)
        }
        "click" => facts.element.is_some_and(presses_payment).then_some(Raised::Label),
        "menu" => text("path").is_none_or(holds_payment_word).then_some(Raised::Menu),
        "files_read_bytes" => args.contains_key("ask").then_some(Raised::Upload),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::{
        AppKind, CodePointSetData, ComposingNormalizerBorrowed, DefaultIgnorableCodePoint, Element, FloorFacts, PROTECTED_APPS, Raised, dynamic_floor,
        holds_payment_word, is_protected_app, is_refused_key,
    };
    use crate::keys;
    use crate::ops;

    #[test]
    fn button_words_ask_in_each_language() {
        for label in [
            "Place order",
            "Suscríbete",
            "S'abonner",
            "Réservez maintenant",
            "Jetzt kaufen",
            "ÜBERWEISEN",
            "Acquista ora",
            "Finalizar compra",
            "Transferência",
            "primary afrekenen-button",
        ] {
            assert!(holds_payment_word(label), "{label}");
        }
        for label in
            ["Confirm", "Sign in", "Conferma", "Firmar", "Next", "Facebook Sender", "Sending", "Bookmarks", "Signal", "Postpone", "submit2", "", "→", "🅢🅔🅝🅓 x"]
        {
            assert!(!holds_payment_word(label), "{label}");
        }
        // A negative circled letter is a symbol NFKC leaves be, so it splits a word as a space does.
        assert!(holds_payment_word("🅐pay"));
    }

    #[test]
    fn letters_written_another_way_are_the_same_word() {
        for label in ["𝐏𝐚𝐲", "𝘉𝘶𝘺", "Ⓟⓐⓨ", "Suscri\u{0301}bete"] {
            assert!(holds_payment_word(label), "{label:?}");
        }
        for label in ["Ｓｅｎｄｉｎｇ", "𝐏𝐚𝐲𝐩𝐚𝐥", "lo\u{0308}schung"] {
            assert!(!holds_payment_word(label), "{label:?}");
        }
    }

    #[test]
    fn handing_a_file_to_a_site_raises_the_floor_only_when_the_call_says_ask() {
        let facts = super::FloorFacts { element: None };
        let floor = |args: serde_json::Value| {
            let (op, members) = crate::ops::check_args("files_read_bytes", &args).expect("arguments that check");
            super::dynamic_floor(op, members, &facts)
        };
        assert_eq!(floor(serde_json::json!({"path": "~/a.png", "part": 1})), None);
        assert_eq!(floor(serde_json::json!({"path": "~/a.png", "part": 3, "to": "example.com"})), None);
        assert_eq!(floor(serde_json::json!({"path": "~/a.png", "part": 1, "ask": true})), Some(Raised::Upload));
    }

    #[test]
    fn every_listed_word_is_found_whatever_its_case() {
        for words in super::PAYMENT_WORDS.iter() {
            for word in words.iter() {
                assert!(holds_payment_word(word) && holds_payment_word(&word.to_uppercase()), "{word}");
                assert!(holds_payment_word(&format!("«{word}»")), "{word}");
            }
        }
    }

    #[test]
    fn invisible_characters_hide_no_word() {
        for label in ["Pa\u{200b}y now", "\u{feff}Buy", "Che\u{200d}ckout", "Bu\u{fe0f}y"] {
            assert!(holds_payment_word(label), "{label:?}");
        }
        // A character that shows nothing can't hide a word against its neighbour either: read as a break, it splits them.
        assert!(holds_payment_word("pay\u{200b}now"));
        assert!(holds_payment_word("pay\u{200b} now"));
        assert!(holds_payment_word("Order\u{2060}History"));
        assert!(!holds_payment_word("re\u{200b}cent"));
    }

    // So removing them again after NFKC is only ever a guard: no code point NFKC gives is one that shows nothing, unless it was one already.
    #[test]
    fn normalizing_makes_no_invisible_character() {
        let ignorable = CodePointSetData::new::<DefaultIgnorableCodePoint>();
        let nfkc = ComposingNormalizerBorrowed::new_nfkc();
        let shown: String = (0..=0x10_ffff_u32).filter_map(char::from_u32).filter(|c| !ignorable.contains(*c)).collect();
        let made: Vec<String> = nfkc.normalize(&shown).chars().filter(|c| ignorable.contains(*c)).map(|c| format!("U+{:04X}", u32::from(c))).collect();
        assert!(made.is_empty(), "{made:?}");
    }

    #[test]
    fn sylo_itself_is_protected_by_the_id_it_ships_with_on_every_channel() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json parses");
        assert_eq!(config["identifier"].as_str(), Some(super::OWN_APP));
        assert!(is_protected_app(super::OWN_APP));
        for overlay in [include_str!("../../tauri.staging.json"), include_str!("../../tauri.production.json")] {
            let overlay: serde_json::Value = serde_json::from_str(overlay).expect("a channel's overlay parses");
            let identifier = overlay["identifier"].as_str().expect("an identifier");
            assert!(is_protected_app(identifier), "{identifier}");
        }
        assert_eq!(super::STAGING_APP, "im.sylo.desktop.staging");
    }

    #[test]
    fn protected_apps_match_whatever_their_case() {
        for app in PROTECTED_APPS {
            assert!(is_protected_app(app) && is_protected_app(&app.to_ascii_lowercase()) && is_protected_app(&app.to_ascii_uppercase()), "{app}");
        }
        assert!(is_protected_app("com.apple.systempreferences") && is_protected_app("com.1password.1password") && is_protected_app("im.sylo.desktop"));
        assert!(!is_protected_app("com.apple.Notes") && !is_protected_app("com.apple.Terminal.extra"));
        assert_eq!(AppKind::of("COM.APPLE.MAIL"), AppKind::Mail);
        assert_eq!(AppKind::of("com.brave.Browser"), AppKind::Browser);
        assert_eq!(AppKind::of("com.apple.TextEdit"), AppKind::Other);
    }

    #[test]
    fn escalating_combos_refused() {
        for combo in super::REFUSED_KEYS {
            assert!(is_refused_key(keys::parse(combo).expect("a chord")), "{combo}");
        }
        for combo in ["cmd+shift+q", "cmd+opt+ctrl+.", "cmd+shift+4", "cmd+shift+ctrl+3"] {
            assert!(is_refused_key(keys::parse(combo).expect("a chord")), "{combo}");
        }
        for combo in ["cmd+q", "cmd+shift+z", "space", "cmd+3", "ctrl+cmd+.", "opt+cmd+q"] {
            assert!(!is_refused_key(keys::parse(combo).expect("a chord")), "{combo}");
        }
    }

    #[test]
    fn the_protected_list_is_sylo_system_settings_and_password_managers_only() {
        assert_eq!(PROTECTED_APPS.len(), 19);
        // The system's own prompts stay protected: the one that shows macOS's consent dialogs (Automation, Contacts, Calendars, Files), the login
        // and log-out prompts, a notification's reply field and Control Center.
        for app in [
            "com.apple.UserNotificationCenter",
            "com.apple.loginwindow",
            "com.apple.notificationcenterui",
            "com.apple.controlcenter",
            "COM.APPLE.USERNOTIFICATIONCENTER",
        ] {
            assert!(is_protected_app(app), "{app}");
        }
        for app in [
            "com.apple.finder",
            "com.apple.dock",
            "com.apple.Terminal",
            "com.googlecode.iterm2",
            "com.microsoft.VSCode",
            "com.apple.Spotlight",
            "com.raycast.macos",
            "com.apple.ScriptEditor2",
            "com.apple.dt.Xcode",
            "com.google.Chrome",
            "com.apple.mail",
        ] {
            assert!(!is_protected_app(app), "{app}");
        }
    }

    fn floor(op: &str, args: Value, element: Option<&Element>) -> Option<Raised> {
        let args: Map<String, Value> = args.as_object().expect("an object").clone();
        let facts = FloorFacts { element };
        dynamic_floor(ops::find(op).expect("an op"), &args, &facts)
    }

    fn button(label: &str) -> Element {
        Element { button: true, label: String::from(label) }
    }

    #[test]
    fn a_payment_always_asks_and_nothing_else_does() {
        let click = json!({"app": "Safari", "ref": "e3"});
        for label in ["Pay", "Place order", "Book now", "Checkout", "Subscribe", "Reservar", "Jetzt kaufen"] {
            assert_eq!(floor("click", click.clone(), Some(&button(label))), Some(Raised::Label), "{label}");
        }
        assert_eq!(floor("key", json!({"app": "Safari", "keys": "return"}), Some(&button("Pay $20"))), Some(Raised::Label));
        assert_eq!(floor("key", json!({"app": "Safari", "keys": "space"}), Some(&button("Checkout"))), Some(Raised::Label));
        assert_eq!(floor("menu", json!({"app": "Safari", "path": "Store > Buy Now"}), None), Some(Raised::Menu));
        // Confirm and Sign are no longer words; a plain button never asks.
        for label in ["Confirm", "Sign in", "Sign", "Next", "Continue"] {
            assert_eq!(floor("click", click.clone(), Some(&button(label))), None, "{label}");
        }
    }

    // The nouns that name a payment are payment words, so a button that confirms, completes, continues to or submits one asks.
    #[test]
    fn the_nouns_for_a_payment_ask_with_nothing_read_in_every_language() {
        let click = json!({"app": "Safari", "ref": "e3"});
        for label in [
            "Confirm payment",
            "Complete payment",
            "Continue to payment",
            "Submit payment",
            "Donate",
            "Donate $5",
            "Confirmar pago",
            "Continuar al pago",
            "Confirmer le paiement",
            "Passer au paiement",
            "Zahlung bestätigen",
            "Weiter zur Zahlung",
            "Conferma il pagamento",
            "Procedi al pagamento",
            "Confirmar pagamento",
            "Ir para o pagamento",
            "Betaling bevestigen",
            "Doorgaan naar betaling",
            "ZAHLUNG",
            "Ｐａｙｍｅｎｔ",
        ] {
            assert!(holds_payment_word(label), "{label}");
            assert_eq!(floor("click", click.clone(), Some(&button(label))), Some(Raised::Label), "{label}");
            assert_eq!(floor("key", json!({"app": "Safari", "keys": "return"}), Some(&button(label))), Some(Raised::Label), "{label}");
            assert_eq!(floor("menu", json!({"app": "Safari", "path": label}), None), Some(Raised::Menu), "{label}");
        }
        for label in ["Paymaster", "Pagoda", "Donation history", "Confirm", "Continue"] {
            assert!(!holds_payment_word(label), "{label}");
        }
    }

    // What the work read decides nothing: a send, a delete, a key that presses Return and everything done in a terminal raise no floor of their own.
    #[test]
    fn a_send_a_delete_and_a_terminal_raise_no_floor() {
        let mail = json!({"to": ["a@example.com"], "subject": "s", "body": "b"});
        for (op, args) in [
            ("mail_send", mail),
            ("messages_send", json!({"to": ["+15550100"], "text": "hi"})),
            ("notes_delete", json!({"id": "n1"})),
            ("files_trash", json!({"path": "~/Projects/old.txt"})),
            ("key", json!({"app": "Messages", "keys": "return"})),
            ("key", json!({"app": "Notes", "keys": "cmd+delete"})),
            ("key", json!({"app": "com.apple.Terminal", "keys": "ctrl+m"})),
            ("click", json!({"app": "com.apple.Terminal", "ref": "e1"})),
            ("menu", json!({"app": "Mail", "path": "Message > Send Again"})),
        ] {
            assert_eq!(floor(op, args, None), None, "{op}");
        }
        let click = json!({"app": "Mail", "ref": "e3"});
        for label in ["Send", "Delete this message", "Move to Trash", "→"] {
            assert_eq!(floor("click", click.clone(), Some(&button(label))), None, "{label}");
        }
        assert_eq!(floor("click", click, None), None, "a click the host can't resolve");
    }

    // Change `host-unpaced`: the staging channel's build raises no floor for an app by its role; the production build's roles are unchanged, and a protected
    // app is protected in both.
    #[test]
    fn app_roles_are_production_s_and_the_staging_build_has_none() {
        for (app, kind) in [
            ("com.apple.mail", AppKind::Mail),
            ("com.microsoft.Outlook", AppKind::Mail),
            ("com.apple.MobileSMS", AppKind::Messaging),
            ("com.google.Chrome", AppKind::Browser),
            ("com.apple.Terminal", AppKind::Terminal),
            ("com.mitchellh.ghostty", AppKind::Terminal),
            ("com.apple.TextEdit", AppKind::Other),
        ] {
            assert_eq!(AppKind::in_build(false, app), kind, "{app}");
            assert_eq!(AppKind::in_build(false, app), AppKind::of(app), "{app}");
            assert_eq!(AppKind::in_build(true, app), AppKind::Other, "{app}");
        }
        for app in ["com.1password.1password", "com.apple.Passwords", "com.apple.keychainaccess", "org.keepassxc.keepassxc"] {
            assert!(is_protected_app(app), "{app} is protected in every build");
        }
    }

    #[test]
    fn opening_a_page_asks_nothing() {
        for op in ["open", "tabs_open"] {
            assert_eq!(ops::find(op).map(|op| op.floor), Some(ops::Floor::None), "{op}");
            assert_eq!(floor(op, json!({"url": "https://example.com/"}), None), None);
        }
    }
}
