//! The key grammar of the `key` op (rule 6): modifiers, each followed by `+`, then one key, such as `cmd+shift+z`, `return` or `f5`. Two
//! chords are the same when their modifiers and key are, in whatever order the modifiers were written.

/// The longest `keys` argument, in characters.
pub const MAX_KEYS: usize = 40;

/// The keys a chord may end with that are one character: letters and digits, and the punctuation keys. Shift is a modifier, so letters are
/// lowercase.
const CHARACTER_KEYS: &str = "abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./";
/// The named keys, and the function keys.
const NAMED_KEYS: [&str; 15] =
    ["return", "enter", "tab", "space", "escape", "delete", "forward-delete", "up", "down", "left", "right", "home", "end", "page-up", "page-down"];
const FUNCTION_KEYS: [&str; 12] = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12"];

// The key as one of the grammar's own strings, so a chord holds no text from the call.
fn key(name: &str) -> Option<&'static str> {
    let mut characters = name.chars();
    match (characters.next(), characters.next()) {
        (Some(only), None) => CHARACTER_KEYS.find(only).map(|at| &CHARACTER_KEYS[at..at + only.len_utf8()]),
        _ => NAMED_KEYS.iter().chain(&FUNCTION_KEYS).copied().find(|key| *key == name),
    }
}

/// A set of the four modifiers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Modifiers(u8);

impl Modifiers {
    pub const CTRL: Self = Self(1);
    pub const OPT: Self = Self(2);
    pub const SHIFT: Self = Self(4);
    pub const CMD: Self = Self(8);

    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// These modifiers and `other` held together.
    #[must_use]
    pub const fn with(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    fn named(name: &str) -> Option<Self> {
        match name {
            "ctrl" => Some(Self::CTRL),
            "opt" => Some(Self::OPT),
            "shift" => Some(Self::SHIFT),
            "cmd" => Some(Self::CMD),
            _ => None,
        }
    }
}

/// One key with the modifiers held while it's pressed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Chord {
    pub modifiers: Modifiers,
    pub key: &'static str,
}

/// The chord a `keys` argument names, or `None` when it breaks the grammar: an unknown key or modifier, a modifier twice, no key, uppercase.
pub fn parse(text: &str) -> Option<Chord> {
    if text.len() > MAX_KEYS {
        return None;
    }
    let mut parts = text.split('+');
    let last = parts.next_back()?;
    let key = key(last)?;
    let mut modifiers = Modifiers::default();
    for part in parts {
        let modifier = Modifiers::named(part)?;
        if modifiers.contains(modifier) {
            return None;
        }
        modifiers.0 |= modifier.0;
    }
    Some(Chord { modifiers, key })
}

#[cfg(test)]
mod tests {
    use super::{Chord, Modifiers, parse};

    #[test]
    fn modifiers_in_any_order_name_the_same_chord() {
        let chord = parse("cmd+shift+d").expect("a chord");
        assert_eq!(parse("shift+cmd+d"), Some(chord));
        assert_eq!(chord, Chord { modifiers: Modifiers(Modifiers::CMD.0 | Modifiers::SHIFT.0), key: "d" });
        assert!(chord.modifiers.contains(Modifiers::CMD) && !chord.modifiers.contains(Modifiers::OPT));
        assert!(parse("return").expect("a key alone").modifiers.is_empty());
    }

    #[test]
    fn refuses_what_the_grammar_leaves_out() {
        for keys in ["", "cmd+", "+a", "cmd+cmd+a", "cmd+N", "Return", "fn+a", "f13", "f0", "cmd++", "a+b", "ctrl+opt+shift+cmd", "é", " a"] {
            assert_eq!(parse(keys), None, "{keys}");
        }
        assert_eq!(parse(&format!("{}a", "cmd+".repeat(10))), None);
    }

    #[test]
    fn takes_every_key_of_the_grammar() {
        for keys in ["a", "z", "0", "9", "`", "\\", "'", "/", "forward-delete", "page-down", "f1", "f12", "ctrl+opt+shift+cmd+escape", "ctrl+opt+cmd+."] {
            assert!(parse(keys).is_some(), "{keys}");
        }
    }
}
