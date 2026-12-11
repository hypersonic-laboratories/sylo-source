//! The rig's yes. The host asks the person to confirm what loosens its folder settings and to pick a folder (rule 32); a headless rig has no sheet to show,
//! so it answers for the throwaway device and the rig's own scratch folder: yes to a confirmation, and the scratch folder for a pick. Only the rig builds these
//! (the module is behind the `code-rig` feature), and nothing else of the host takes them.

use std::path::PathBuf;
use std::sync::Arc;

use crate::hands::commands::{Confirm, Picked};
use crate::hands::macos::{ConfirmWith, PickWith};
use crate::hands::store::Confirmed;

/// Yes to every confirmation, with no words logged of what it was for.
pub fn confirm() -> ConfirmWith {
    Arc::new(|_| {
        crate::hands::log::event("rig.confirm", &[]);
        Confirm::Yes(Confirmed::by_the_person())
    })
}

/// The picker's answer: the rig's scratch folder, whatever the page asked to pick.
pub fn pick(work: PathBuf) -> PickWith {
    Arc::new(move || match std::fs::canonicalize(&work) {
        Ok(path) => Picked::Folder { path, confirmed: Confirmed::by_the_person() },
        Err(_) => Picked::Unreadable,
    })
}
