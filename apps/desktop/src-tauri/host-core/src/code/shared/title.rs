//! The name of a session, by the one order both programs of Sylo compute (rule 124, item 5; the `session_title` vectors of the device-host spec hold Sylo RS to it too).

/// A title's most code points.
pub const TITLE_MAX: usize = 80;

/// A title as one line of at most [`TITLE_MAX`] code points, with control and format characters removed (empty when nothing is left). The same cleaning as Sylo RS's, which
/// the `session_title` vectors hold both to.
pub fn clean_title(text: &str) -> String {
    let category = icu_properties::CodePointMapData::<icu_properties::props::GeneralCategory>::new();
    let kept: String = text
        .chars()
        .filter_map(|c| {
            if c.is_whitespace() {
                Some(' ')
            } else if c.is_control() || c == char::REPLACEMENT_CHARACTER || category.get(c) == icu_properties::props::GeneralCategory::Format {
                None
            } else {
                Some(c)
            }
        })
        .collect();
    let one: String = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    one.chars().take(TITLE_MAX).collect::<String>().trim().to_owned()
}

/// Every name a session can have, one per rung of the order. An empty rung is skipped.
#[derive(Clone, Debug, Default)]
pub struct Names<'a> {
    /// The record's title: a rename in either program.
    pub index: &'a str,
    /// A title the person typed in the Claude desktop app.
    pub desktop_user: &'a str,
    /// The transcript's last `custom-title` (`/rename`).
    pub custom: &'a str,
    /// The desktop app's own generated title.
    pub desktop: &'a str,
    /// The transcript's last `ai-title`.
    pub ai: &'a str,
    /// The program's registry `name`.
    pub registry: &'a str,
    /// The session's folder.
    pub folder: &'a str,
}

/// The title: the record's; a title the person typed in the desktop app; the transcript's `custom-title`; the desktop app's generated title, then the transcript's `ai-title`; the
/// registry's name unless it is the program's own `<folder name>-<number>`; the person's first words (`first_words`, read only when it comes to them); the folder's name. Each is
/// one line of at most 80 code points. Empty only when every rung is.
pub fn resolve(names: &Names<'_>, first_words: impl FnOnce() -> String) -> String {
    for rung in [names.index, names.desktop_user, names.custom, names.desktop, names.ai] {
        let title = clean_title(rung);
        if !title.is_empty() {
            return title;
        }
    }
    let registry = clean_title(names.registry);
    if !registry.is_empty() && !derived(&registry, names.folder) {
        return registry;
    }
    let said = clean_title(&first_words());
    if !said.is_empty() {
        return said;
    }
    let base = base_name(names.folder);
    if !base.is_empty() {
        return clean_title(base);
    }
    // Nothing better exists: a derived registry name is still a name.
    registry
}

fn base_name(folder: &str) -> &str {
    folder.trim().trim_end_matches('/').rsplit('/').next().unwrap_or_default()
}

/// The program's own `<folder name>-<number>`.
fn derived(name: &str, folder: &str) -> bool {
    let base = base_name(folder);
    if base.is_empty() || base == "." {
        return false;
    }
    name.strip_prefix(base).and_then(|rest| rest.strip_prefix('-')).is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_rung_wins_over_the_ones_after_it() {
        let mut names = Names { index: "i", desktop_user: "u", custom: "c", desktop: "d", ai: "a", registry: "r", folder: "/work/f" };
        for want in ["i", "u", "c", "d", "a", "r"] {
            assert_eq!(resolve(&names, || "words".into()), want);
            names = match want {
                "i" => Names { index: "", ..names },
                "u" => Names { desktop_user: "", ..names },
                "c" => Names { custom: "", ..names },
                "d" => Names { desktop: "", ..names },
                "a" => Names { ai: "", ..names },
                _ => Names { registry: "", ..names },
            };
        }
        assert_eq!(resolve(&names, || "words".into()), "words");
        assert_eq!(resolve(&names, String::new), "f");
    }

    #[test]
    fn a_registry_name_the_program_derived_from_the_folder_is_no_name() {
        let names = Names { registry: "sylo-cloud-11", folder: "/Users/a/sylo-cloud", ..Names::default() };
        assert_eq!(resolve(&names, || "Fix the build".into()), "Fix the build");
        assert_eq!(resolve(&names, String::new), "sylo-cloud", "then the folder");
        let kept = Names { registry: "sylo-cloud-notes", folder: "/Users/a/sylo-cloud", ..Names::default() };
        assert_eq!(resolve(&kept, String::new), "sylo-cloud-notes");
    }

    #[test]
    fn the_first_words_are_read_only_when_nothing_before_them_names_it() {
        let names = Names { custom: "Named", ..Names::default() };
        assert_eq!(resolve(&names, || panic!("not read")), "Named");
    }
}
