//! Every string a person reads from the host itself comes from copy/en.json, which the repository's copy lint reads: the activity log's labels
//! and outcomes, the Ask's words, the confirmation of a change and the pickers' prompts, the notice that settings were reset, and the menu
//! bar item's. A template's `{name}` placeholders are filled from values the host chooses, in one pass, so a value that itself holds `{name}`
//! stays as written.

use std::sync::OnceLock;

use serde_json::{Map, Value};

const EN: &str = include_str!("../../copy/en.json");

fn strings() -> &'static Map<String, Value> {
    static STRINGS: OnceLock<Map<String, Value>> = OnceLock::new();
    STRINGS.get_or_init(|| match serde_json::from_str(EN) {
        Ok(Value::Object(strings)) => strings,
        _ => Map::new(),
    })
}

/// The template for `key`, or the key itself when en.json has none, which the tests rule out for every key the host uses.
pub fn template(key: &str) -> &str {
    strings().get(key).and_then(Value::as_str).unwrap_or(key)
}

/// The template for `key` with each `{name}` replaced by its value. A placeholder with no value stays as written.
pub fn fill(key: &str, values: &[(&str, &str)]) -> String {
    let mut filled = String::new();
    let mut rest = template(key);
    while let Some(open) = rest.find('{') {
        filled.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let named = after.find('}').and_then(|close| values.iter().find(|(name, _)| *name == &after[..close]).map(|(_, value)| (*value, &after[close + 1..])));
        match named {
            Some((value, tail)) => {
                filled.push_str(value);
                rest = tail;
            }
            None => {
                filled.push('{');
                rest = after;
            }
        }
    }
    filled.push_str(rest);
    filled
}

/// The placeholders a template names, in order.
pub fn placeholders(template: &str) -> Vec<&str> {
    template.split('{').skip(1).filter_map(|part| part.split_once('}').map(|(name, _)| name)).collect()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::{fill, placeholders, strings, template};
    use crate::hands::{activity, commands, gate, guide, input, menu_bar, store};

    #[test]
    fn every_string_the_host_shows_is_there_and_no_other() {
        let mut used: BTreeMap<String, Vec<&str>> = BTreeMap::new();
        used.extend(activity::copy_keys());
        used.extend(commands::copy_keys());
        used.extend(gate::copy_keys());
        used.extend(guide::copy_keys());
        used.extend(input::copy_keys());
        used.extend(menu_bar::copy_keys());
        used.extend(store::copy_keys());
        used.extend(crate::updates::copy_keys());
        used.extend(crate::keys::copy_keys());
        used.extend(crate::notify::copy_keys());
        used.extend(crate::shown_server::copy_keys());
        let listed: Vec<&String> = strings().keys().collect();
        assert_eq!(listed, used.keys().collect::<Vec<_>>(), "en.json holds exactly the keys the host uses");
        for (key, allowed) in &used {
            let text = strings()[key.as_str()].as_str().unwrap_or_else(|| panic!("{key} is text"));
            for name in placeholders(text) {
                assert!(allowed.contains(&name), "{key} names {{{name}}}, which the host never fills there");
            }
            assert!(!text.contains('\u{2014}'), "{key} holds an em dash");
        }
    }

    #[test]
    fn fills_in_one_pass() {
        assert_eq!(fill("activity.notes_add", &[("title", "{title} and {app}")]), "Add the note “{title} and {app}”");
        assert_eq!(fill("activity.look", &[]), "Look at {app}");
        assert_eq!(fill("activity.look", &[("app", "Notes"), ("unused", "x")]), "Look at Notes");
        assert_eq!(template("no.such.key"), "no.such.key");
        assert_eq!(placeholders("Open {host} in {app}"), ["host", "app"]);
    }
}
