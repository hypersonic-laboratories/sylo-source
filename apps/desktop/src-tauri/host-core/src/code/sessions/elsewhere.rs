//! Which program holds a live session of the person's that none of this host's runs started: the program word a listing gives it (`elsewhere`).
//!
//! The process's parents are walked, at most eight high (as binding a helper does), and each one's program path is matched against a fixed list of
//! applications. Only the path of a program is read: never its arguments, never a window title.

use std::collections::HashSet;

/// How many parents above a session's process are looked at.
const DEPTH: usize = 8;

/// The program whose window or process a live session runs in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Program {
    Terminal,
    ClaudeApp,
    Ide,
    Rs,
}

impl Program {
    pub fn word(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::ClaudeApp => "claude_app",
            Self::Ide => "ide",
            Self::Rs => "rs",
        }
    }
}

/// Another program's live run of a session: the program when the parents say which.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Elsewhere {
    pub program: Option<Program>,
}

// The application bundles and binaries the words name, matched on the program's own path.
const TERMINALS: [&str; 6] = ["/Terminal.app/", "/iTerm.app/", "/Ghostty.app/", "/WezTerm.app/", "/Warp.app/", "/wezterm-gui"];
const IDES: [&str; 14] = [
    "/Visual Studio Code.app/",
    "/Cursor.app/",
    "/IntelliJ IDEA.app/",
    "/IntelliJ IDEA CE.app/",
    "/PyCharm.app/",
    "/PyCharm CE.app/",
    "/WebStorm.app/",
    "/GoLand.app/",
    "/CLion.app/",
    "/RubyMine.app/",
    "/PhpStorm.app/",
    "/Rider.app/",
    "/DataGrip.app/",
    "/RustRover.app/",
];

/// The program a process's own path names, if it is one of the fixed list.
pub fn program_of(path: &str) -> Option<Program> {
    if path.contains("/Sylo RS.app/") {
        Some(Program::Rs)
    } else if path.contains("/Claude.app/Contents/") {
        Some(Program::ClaudeApp)
    } else if TERMINALS.iter().any(|name| path.contains(name)) {
        Some(Program::Terminal)
    } else if IDES.iter().any(|name| path.contains(name)) {
        Some(Program::Ide)
    } else {
        None
    }
}

/// Whether the live session of `pid` runs elsewhere, from the system's process table (pid, parent, program path): not when it or a parent is one of
/// this host's own runs (`own`), or when the table has no such process (a look that failed names nothing). The program is the first parent, nearest
/// first, whose path is on the list.
pub fn look(pid: u32, table: &[(u32, u32, String)], own: &HashSet<u32>) -> Option<Elsewhere> {
    let mut at = pid;
    let mut program = None;
    for step in 0..=DEPTH {
        if own.contains(&at) {
            return None;
        }
        let Some((_, parent, path)) = table.iter().find(|(number, _, _)| *number == at) else {
            if step == 0 {
                return None;
            }
            break;
        };
        program = program.or_else(|| program_of(path));
        if step == DEPTH || *parent <= 1 || *parent == at {
            break;
        }
        at = *parent;
    }
    Some(Elsewhere { program })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Vec<(u32, u32, String)> {
        vec![
            (1, 0, String::from("/sbin/launchd")),
            (10, 1, String::from("/Applications/Ghostty.app/Contents/MacOS/ghostty")),
            (11, 10, String::from("/bin/zsh")),
            (12, 11, String::from("/Users/x/.local/bin/claude")),
            (20, 1, String::from("/Applications/Visual Studio Code.app/Contents/MacOS/Electron")),
            (21, 20, String::from("/Users/x/.local/bin/claude")),
            (30, 1, String::from("/Applications/Claude.app/Contents/MacOS/Claude")),
            (31, 30, String::from("/Users/x/.local/bin/claude")),
            (40, 1, String::from("/Applications/Sylo RS.app/Contents/MacOS/rs")),
            (41, 40, String::from("/Users/x/.local/bin/claude")),
            (50, 1, String::from("/usr/bin/tmux")),
            (51, 50, String::from("/Users/x/.local/bin/claude")),
            (60, 12, String::from("/Users/x/.local/bin/claude")),
        ]
    }

    #[test]
    fn a_parent_chain_names_the_program() {
        let own = HashSet::new();
        let word = |pid| look(pid, &table(), &own).map(|found| found.program.map(Program::word));
        assert_eq!(word(12), Some(Some("terminal")));
        assert_eq!(word(21), Some(Some("ide")));
        assert_eq!(word(31), Some(Some("claude_app")));
        assert_eq!(word(41), Some(Some("rs")));
        assert_eq!(word(51), Some(None), "elsewhere, with no program named");
        assert_eq!(word(60), Some(Some("terminal")), "the nearest named parent, however far up");
    }

    #[test]
    fn a_session_of_this_hosts_own_run_is_not_elsewhere() {
        let own: HashSet<u32> = [11].into_iter().collect();
        assert_eq!(look(12, &table(), &own), None, "a parent is a run of this host");
        assert_eq!(look(21, &table(), &own).map(|found| found.program), Some(Some(Program::Ide)));
    }

    #[test]
    fn a_process_the_table_does_not_hold_is_not_elsewhere() {
        assert_eq!(look(999, &table(), &HashSet::new()), None);
        assert_eq!(look(12, &[], &HashSet::new()), None);
    }

    #[test]
    fn the_walk_stops_after_eight_parents() {
        let mut chain: Vec<(u32, u32, String)> = vec![(200, 1, String::from("/Applications/Terminal.app/Contents/MacOS/Terminal"))];
        for number in 201..=210 {
            chain.push((number, number - 1, String::from("/bin/zsh")));
        }
        let own = HashSet::new();
        assert_eq!(look(208, &chain, &own).map(|found| found.program), Some(Some(Program::Terminal)), "eight parents up");
        assert_eq!(look(209, &chain, &own).map(|found| found.program), Some(None), "nine is too far");
    }
}
