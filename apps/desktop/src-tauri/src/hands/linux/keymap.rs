//! Keys as X11 names them: the keysyms of the `key` op's grammar and of typed characters, and the lookup of a keysym in the keyboard's own
//! key map. Pure: the table comes in as plain numbers, so the lookups are tested on every system.

pub const XK_SHIFT_L: u32 = 0xffe1;
pub const XK_CONTROL_L: u32 = 0xffe3;
pub const XK_ALT_L: u32 = 0xffe9;
pub const XK_SUPER_L: u32 = 0xffeb;

/// Which modifiers are held for a chord.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mods {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub logo: bool,
}

impl Mods {
    /// The modifier keysyms to hold, in the order they go down.
    pub fn keysyms(self) -> Vec<u32> {
        [(self.ctrl, XK_CONTROL_L), (self.alt, XK_ALT_L), (self.shift, XK_SHIFT_L), (self.logo, XK_SUPER_L)]
            .into_iter()
            .filter_map(|(held, keysym)| held.then_some(keysym))
            .collect()
    }
}

/// The keysym of a key of the grammar (`keys::parse`'s keys: a one-character key, a named key, or `f1` to `f12`), or `None` for another name.
pub fn keysym_of_key(key: &str) -> Option<u32> {
    let mut characters = key.chars();
    if let (Some(only), None) = (characters.next(), characters.next()) {
        return only.is_ascii().then(|| u32::from(only)).filter(|code| (0x20..0x7f).contains(code));
    }
    let named = match key {
        "return" => 0xff0d,
        // The keypad's Enter, which a form's default button answers as it does Return.
        "enter" => 0xff8d,
        "tab" => 0xff09,
        "space" => 0x20,
        "escape" => 0xff1b,
        // What the Mac calls delete is the key that deletes backwards.
        "delete" => 0xff08,
        "forward-delete" => 0xffff,
        "up" => 0xff52,
        "down" => 0xff54,
        "left" => 0xff51,
        "right" => 0xff53,
        "home" => 0xff50,
        "end" => 0xff57,
        "page-up" => 0xff55,
        "page-down" => 0xff56,
        _ => {
            let number: u32 = key.strip_prefix('f')?.parse().ok()?;
            return (1..=12).contains(&number).then(|| 0xffbe + number - 1);
        }
    };
    Some(named)
}

/// The keysym a typed character is: Latin-1 as itself, a tab as Tab, any other character as X11's Unicode keysym. `None` for a control
/// character, which typing never carries (a line break goes through the `key` op).
pub fn keysym_of_char(c: char) -> Option<u32> {
    let code = u32::from(c);
    match code {
        0x09 => Some(0xff09),
        0x00..=0x1f | 0x7f..=0x9f => None,
        0x20..=0x7e | 0xa0..=0xff => Some(code),
        _ => Some(0x0100_0000 + code),
    }
}

/// The keyboard's key map as the X server gives it: `per` keysyms for each keycode from `first` on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Table {
    pub first: u8,
    pub per: usize,
    pub syms: Vec<u32>,
}

/// How a keycode gives a keysym: on its own, or with Shift held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Plain,
    Shifted,
}

impl Table {
    fn row(&self, code: u8) -> Option<&[u32]> {
        let start = usize::from(code.checked_sub(self.first)?) * self.per;
        self.syms.get(start..start + self.per)
    }

    fn last(&self) -> u8 {
        let count = self.syms.len().checked_div(self.per).unwrap_or(0);
        u8::try_from(usize::from(self.first) + count.saturating_sub(1)).unwrap_or(u8::MAX)
    }

    /// The keycode that gives `keysym` with no modifier or with Shift (the first two columns of the first group, which every layout has),
    /// and which of the two; a plain one is preferred over a shifted one.
    pub fn find(&self, keysym: u32) -> Option<(u8, Level)> {
        let mut shifted = None;
        for code in self.first..=self.last() {
            let Some(row) = self.row(code) else { continue };
            if row.first() == Some(&keysym) {
                return Some((code, Level::Plain));
            }
            if shifted.is_none() && row.get(1) == Some(&keysym) {
                shifted = Some((code, Level::Shifted));
            }
        }
        shifted
    }

    /// A keycode no key uses (every column empty), the highest first so a real key is never mistaken for a spare, to remap for a character the
    /// layout doesn't have.
    pub fn spare(&self) -> Option<u8> {
        (self.first..=self.last()).rev().find(|code| self.row(*code).is_some_and(|row| row.iter().all(|sym| *sym == 0)))
    }
}

#[cfg(test)]
mod tests {
    use super::{Level, Mods, Table, XK_CONTROL_L, XK_SHIFT_L, keysym_of_char, keysym_of_key};

    #[test]
    fn grammar_keys_have_keysyms() {
        assert_eq!(keysym_of_key("a"), Some(0x61));
        assert_eq!(keysym_of_key("7"), Some(0x37));
        assert_eq!(keysym_of_key("`"), Some(0x60));
        assert_eq!(keysym_of_key("return"), Some(0xff0d));
        assert_eq!(keysym_of_key("space"), Some(0x20));
        assert_eq!(keysym_of_key("f1"), Some(0xffbe));
        assert_eq!(keysym_of_key("f12"), Some(0xffc9));
        assert_eq!(keysym_of_key("page-down"), Some(0xff56));
        assert_eq!(keysym_of_key("f13"), None);
        assert_eq!(keysym_of_key("f0"), None);
        assert_eq!(keysym_of_key("fx"), None);
        assert_eq!(keysym_of_key("é"), None, "the grammar has no such key");
        assert_eq!(keysym_of_key(""), None);
        // Every one-character key of the grammar and every named one is covered.
        for key in "abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./".chars() {
            assert!(keysym_of_key(&key.to_string()).is_some(), "{key}");
        }
        for key in
            ["return", "enter", "tab", "space", "escape", "delete", "forward-delete", "up", "down", "left", "right", "home", "end", "page-up", "page-down"]
        {
            assert!(keysym_of_key(key).is_some(), "{key}");
        }
    }

    #[test]
    fn typed_characters_have_keysyms() {
        assert_eq!(keysym_of_char('a'), Some(0x61));
        assert_eq!(keysym_of_char('A'), Some(0x41));
        assert_eq!(keysym_of_char('@'), Some(0x40));
        assert_eq!(keysym_of_char('é'), Some(0xe9), "Latin-1 as itself");
        assert_eq!(keysym_of_char('€'), Some(0x0100_20ac), "Unicode keysym");
        assert_eq!(keysym_of_char('\u{1f600}'), Some(0x0101_f600));
        assert_eq!(keysym_of_char('\t'), Some(0xff09));
        assert_eq!(keysym_of_char('\n'), None);
        assert_eq!(keysym_of_char('\u{7f}'), None);
    }

    #[test]
    fn modifiers_go_down_in_a_fixed_order() {
        assert_eq!(Mods { ctrl: true, shift: true, ..Mods::default() }.keysyms(), vec![XK_CONTROL_L, XK_SHIFT_L]);
        assert!(Mods::default().keysyms().is_empty());
    }

    // Keycodes 8..=13, four columns each: a A, 1 !, empty, z Z, 1 ! again, empty.
    fn table() -> Table {
        let rows: [[u32; 4]; 6] = [[0x61, 0x41, 0, 0], [0x31, 0x21, 0, 0], [0, 0, 0, 0], [0x7a, 0x5a, 0, 0], [0x31, 0x21, 0, 0], [0, 0, 0, 0]];
        Table { first: 8, per: 4, syms: rows.iter().flatten().copied().collect() }
    }

    #[test]
    fn a_keysym_is_found_plain_or_shifted_and_a_spare_is_the_highest_empty() {
        let table = table();
        assert_eq!(table.find(0x61), Some((8, Level::Plain)));
        assert_eq!(table.find(0x41), Some((8, Level::Shifted)));
        assert_eq!(table.find(0x21), Some((9, Level::Shifted)), "the first of two keys that give it");
        assert_eq!(table.find(0x31), Some((9, Level::Plain)));
        assert_eq!(table.find(0x0100_20ac), None);
        assert_eq!(table.spare(), Some(13));
        assert_eq!(Table { first: 8, per: 2, syms: vec![1, 2] }.spare(), None);
        assert_eq!(Table { first: 8, per: 0, syms: vec![] }.find(1), None);
    }
}
