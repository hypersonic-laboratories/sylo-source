//! WhatsApp, which has no scripting of its own (device-host rules 7, 37 and 39; mac-hands.md "WhatsApp"). A chat opens by a phone number,
//! through WhatsApp's own link, or by its exact title, through WhatsApp's search; a message goes only after the compose field reads back as
//! exactly the text the Ask then shows, and only on the person's yes; after Send the field must be empty, or the host can't say it went.
//! Pure here: which chat a call names, the link, and the reading of the field. The Mac's side, through accessibility, is `macos::whatsapp`.
//!
//! - **Before the Ask** the host opens the chat and puts the text in the compose field (`WhatsApp::open` and `put`), then reads the field
//!   back (`compose`). Only when it holds exactly the text is the person asked; anything else holds the send, and nobody is asked.
//! - **After the yes** the field is read once more, the person's Pause and settings are read again, and only then is Send pressed.

use serde_json::{Map, Value};

use super::chats::Link;
use super::exec::Started;
use super::input::NotActed;

/// WhatsApp's app on the Mac.
pub const APP: &str = "net.whatsapp.WhatsApp";

/// The chat a call names: by a phone number in E.164 form, which WhatsApp's link opens, or by its title, exactly as WhatsApp shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Chat<'a> {
    Phone(&'a str),
    Title(&'a str),
}

impl<'a> Chat<'a> {
    /// The chat a call's checked arguments name: exactly one of `phone` and `chat`, as their rule says.
    pub fn of(args: &'a Map<String, Value>) -> Option<Self> {
        match (args.get("phone").and_then(Value::as_str), args.get("chat").and_then(Value::as_str)) {
            (Some(phone), None) => Some(Self::Phone(phone)),
            (None, Some(title)) => Some(Self::Title(title)),
            _ => None,
        }
    }

    /// How a result names the chat: the number, or the title between quotes.
    pub fn shown(self) -> String {
        match self {
            Self::Phone(phone) => phone.to_owned(),
            Self::Title(title) => super::scripted::quoted(title),
        }
    }
}

/// The link that opens WhatsApp's chat with `phone`: the number's digits after `phone=`, and no text, which goes in through the field.
/// `None` for anything but `+` and 7 to 15 digits.
pub fn link(phone: &str) -> Option<Link> {
    let digits = phone.strip_prefix('+')?;
    let number = (7..=15).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit());
    number.then(|| Link::new(APP, format!("whatsapp://send?phone={digits}")))
}

/// The words WhatsApp labels its Send button and its search field with, in the languages the host reads labels in (rule 27's).
const SEND_WORDS: [&str; 9] = ["send", "enviar", "envia", "envoyer", "senden", "invia", "inviare", "verzenden", "versturen"];
const SEARCH_WORDS: [&str; 9] = ["search", "buscar", "pesquisar", "rechercher", "recherche", "suchen", "cerca", "cercare", "zoeken"];

fn holds_word(label: &str, words: &[&str]) -> bool {
    label.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|word| words.contains(&word))
}

/// Whether an element's label (its title, description and identifier) names a Send button.
pub fn is_send_label(label: &str) -> bool {
    holds_word(label, &SEND_WORDS)
}

/// Whether an element's label names a search field.
pub fn is_search_label(label: &str) -> bool {
    holds_word(label, &SEARCH_WORDS)
}

/// Whether the compose field holds the message exactly: the same characters in the same order. Anything else, a cut, an emoji WhatsApp
/// changed or a line break it dropped, holds the send.
pub fn holds_exactly(field: &str, text: &str) -> bool {
    field == text
}

/// WhatsApp on this device, for an op the single entry started. Each step that changes something on screen is a commit point, checked as
/// every event is (`Started::before_event`), and stops the moment the person uses the Mac.
pub trait WhatsApp: Send + Sync {
    /// Opens the chat on screen, in the front. `not_found` when no chat has that title, or more than one does.
    fn open(&self, started: &Started<'_>, chat: Chat<'_>) -> Result<(), NotActed>;
    /// Puts `text` in the open chat's compose field, in place of what it held.
    fn put(&self, started: &Started<'_>, text: &str) -> Result<(), NotActed>;
    /// What the open chat's compose field holds now. Reads, and changes nothing.
    fn compose(&self, started: &Started<'_>) -> Result<String, NotActed>;
    /// Presses the open chat's Send button: the send's one commit point.
    fn press_send(&self, started: &Started<'_>) -> Result<(), NotActed>;
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::{APP, Chat, holds_exactly, is_search_label, is_send_label, link};

    fn args(value: Value) -> Map<String, Value> {
        if let Value::Object(members) = value { members } else { Map::new() }
    }

    #[test]
    fn a_call_names_one_chat_by_number_or_by_title() {
        assert_eq!(Chat::of(&args(json!({"phone": "+351912345678", "text": "hi"}))), Some(Chat::Phone("+351912345678")));
        assert_eq!(Chat::of(&args(json!({"chat": "Book club"}))), Some(Chat::Title("Book club")));
        assert_eq!(Chat::of(&args(json!({"chat": "Book club", "phone": "+351912345678"}))), None);
        assert_eq!(Chat::of(&args(json!({"text": "hi"}))), None);
        assert_eq!(Chat::Title("Book club").shown(), "\"Book club\"");
    }

    #[test]
    fn the_link_names_the_number_alone() {
        let opened = link("+351912345678").expect("a link");
        assert_eq!((opened.app(), opened.url()), (APP, "whatsapp://send?phone=351912345678"));
        for refused in ["351912345678", "+0123456789", "+12345", "+1234567890123456", "+35191234567a", "+351 912 345 678", "+351912345678&text=hi"] {
            assert_eq!(link(refused), None, "{refused}");
        }
    }

    #[test]
    fn the_send_button_and_the_search_field_are_known_by_their_words() {
        for send in ["Send", "send message", "Enviar", "Envoyer", "Senden", "Invia", "Verzenden", "ChatBar.Send"] {
            assert!(is_send_label(send), "{send}");
        }
        for other in ["Sender", "Sent", "Voice message", "Attach", "Search", ""] {
            assert!(!is_send_label(other), "{other}");
        }
        assert!(is_search_label("Search or start a new chat") && is_search_label("Pesquisar") && !is_search_label("Researcher"));
    }

    #[test]
    fn only_the_exact_text_lets_the_send_go_on() {
        assert!(holds_exactly("Lunch at 1? \u{1f37d}\nI booked Taberna.", "Lunch at 1? \u{1f37d}\nI booked Taberna."));
        for differs in [
            "Lunch at 1?",
            "Lunch at 1? \u{1f37d} I booked Taberna.",
            "lunch at 1? \u{1f37d}\nI booked Taberna.",
            "",
            "Lunch at 1? \u{1f37d}\nI booked Taberna. ",
        ] {
            assert!(!holds_exactly(differs, "Lunch at 1? \u{1f37d}\nI booked Taberna."), "{differs:?}");
        }
    }
}
