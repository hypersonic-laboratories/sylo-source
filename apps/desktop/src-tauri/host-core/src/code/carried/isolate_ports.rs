//! What a Mac's worker holds in its Mach port space, and what the host sees of it from outside.
//!
//! `sandbox_init` (the system's own library) looks up services of the system while it works, before the profile is in force, and keeps the send rights it
//! was given (the notification center's, the logger's and others): after the lock a lookup is refused, but a message to a right already held is a Mach
//! trap, which the profile leaves alone, so the worker could read and set the 64-bit state of any notification it could name and post any notification to
//! every process (measured, with other processes watching). It is the same kind of thing as a descriptor held across the start: a capability taken before
//! the lock is not looked at by it. So the worker gives every such right up **before** the profile goes on ([`give_up`]), and the host looks, from
//! outside, at what the worker could still do with the notification center ([`Watch`]), and does not take the sandbox's answer for a right that is held.
//!
//! What is not a right and stays: notify's read-only shared page of post counters, which the libraries map before the lock. The worker sees in it that another
//! process posted a name it registered before its lock (no name, no state value, no name it did not register): pinned by R19, stated in rule 116.

#![allow(unsafe_code)]

use std::collections::BTreeMap;
use std::ffi::{CStr, CString, c_char};

/// A name in a task's port space, and what the task holds under it (`MACH_PORT_TYPE_*`).
type Name = u32;
type Rights = BTreeMap<Name, u32>;

const SEND: u32 = 1 << 16;
const SEND_ONCE: u32 = 1 << 18;
const PORT_SET: u32 = 1 << 19;
const DEAD_NAME: u32 = 1 << 20;

const RIGHT_SEND: u32 = 0;
const RIGHT_DEAD_NAME: u32 = 4;

unsafe extern "C" {
    static mach_task_self_: Name;
    fn mach_host_self() -> Name;
    fn mach_port_names(task: Name, names: *mut *mut Name, names_count: *mut u32, types: *mut *mut u32, types_count: *mut u32) -> i32;
    fn mach_port_get_refs(task: Name, name: Name, right: u32, refs: *mut u32) -> i32;
    fn mach_port_mod_refs(task: Name, name: Name, right: u32, delta: i32) -> i32;
    fn mach_port_deallocate(task: Name, name: Name) -> i32;
    fn task_threads(task: Name, threads: *mut *mut Name, count: *mut u32) -> i32;
    fn vm_deallocate(task: Name, address: usize, size: usize) -> i32;
    fn notify_register_check(name: *const c_char, token: *mut i32) -> u32;
    fn notify_get_state(token: i32, state: *mut u64) -> u32;
    fn notify_set_state(token: i32, state: u64) -> u32;
    fn notify_post(name: *const c_char) -> u32;
    fn notify_cancel(token: i32) -> u32;
}

fn task() -> Name {
    // SAFETY: a variable the system's library sets before any program code runs, and never changes.
    unsafe { mach_task_self_ }
}

/// Every name in this process's port space with the rights held under it, or `None` when the system will not say.
pub(super) fn names() -> Option<Rights> {
    let (mut names, mut types): (*mut Name, *mut u32) = (std::ptr::null_mut(), std::ptr::null_mut());
    let (mut names_count, mut types_count) = (0u32, 0u32);
    // SAFETY: the four out-parameters are ours; on success the system gives two arrays in this task's memory, which are read for their counts and freed below.
    let done = unsafe { mach_port_names(task(), &mut names, &mut names_count, &mut types, &mut types_count) };
    if done != 0 || names_count != types_count || names.is_null() || types.is_null() {
        return None;
    }
    // SAFETY: the system wrote `names_count` names and as many types at those addresses.
    let held: Rights = unsafe { (0..names_count as usize).map(|at| (*names.add(at), *types.add(at))).collect() };
    // SAFETY: both arrays were given by the system in this task's memory, with these sizes, and are not read again.
    unsafe {
        vm_deallocate(task(), names as usize, names_count as usize * size_of::<Name>());
        vm_deallocate(task(), types as usize, types_count as usize * size_of::<u32>());
    }
    Some(held)
}

/// The names a worker keeps rights under: its own task, its own threads and the host (the system's, for its own memory and threads: none of them is a port
/// that another process answers on). The calls that find them add a reference to each, which is given back.
pub(super) fn own() -> Option<Vec<Name>> {
    let mut own = vec![task()];
    // SAFETY: `mach_host_self` takes nothing and gives a name with a reference added, which is released at once.
    unsafe {
        let host = mach_host_self();
        own.push(host);
        mach_port_deallocate(task(), host);
    }
    let mut threads: *mut Name = std::ptr::null_mut();
    let mut count = 0u32;
    // SAFETY: the two out-parameters are ours; on success the system gives an array of `count` thread rights in this task's memory.
    if unsafe { task_threads(task(), &mut threads, &mut count) } != 0 || threads.is_null() {
        return None;
    }
    for at in 0..count as usize {
        // SAFETY: `at` is under the count the system gave; each right it gave carries a reference, which is released.
        unsafe {
            let thread = *threads.add(at);
            own.push(thread);
            mach_port_deallocate(task(), thread);
        }
    }
    // SAFETY: the array was given by the system in this task's memory, with this size, and is not read again.
    unsafe { vm_deallocate(task(), threads as usize, count as usize * size_of::<Name>()) };
    Some(own)
}

/// Gives up every right to send to anything but the worker's own task, threads and host, whoever's it was and wherever it came from: the ones the system's
/// libraries took (the notification center's, the logger's), and the ones every process begins with (the bootstrap port among them). A receive right stays
/// (a library's is guarded by it, and a guarded one cannot be given up): it sends nothing, and only a process that holds a right to it can send to it, which
/// the worker cannot make one do. Gives how many names it gave rights up on, or `None` when any right to send, a name that was a right to send, or a set of
/// ports is still held, or the system will not say.
pub(super) fn give_up() -> Option<usize> {
    let keep = own()?;
    let mut given = 0;
    for (&name, &kind) in &names()? {
        if keep.contains(&name) {
            continue;
        }
        let mut dropped = false;
        for (held, right) in [(SEND, RIGHT_SEND), (DEAD_NAME, RIGHT_DEAD_NAME)] {
            if kind & held == 0 {
                continue;
            }
            let mut refs = 0u32;
            // SAFETY: the out-parameter is ours; a name that has gone since it was listed is an error that leaves `refs` at nothing.
            let _ = unsafe { mach_port_get_refs(task(), name, right, &mut refs) };
            if refs > 0 {
                // SAFETY: takes integers; releases the references this name holds.
                let _ = unsafe { mach_port_mod_refs(task(), name, right, -i32::try_from(refs).ok()?) };
                dropped = true;
            }
        }
        if kind & SEND_ONCE != 0 {
            // A send-once right is one reference, and releasing it is what `mach_port_deallocate` does to it.
            // SAFETY: takes integers.
            let _ = unsafe { mach_port_deallocate(task(), name) };
            dropped = true;
        }
        given += usize::from(dropped);
    }
    // What is left: no right to send, and no set of ports, except the worker's own.
    let left = names()?;
    let clean = left.iter().all(|(name, kind)| keep.contains(name) || kind & (SEND | SEND_ONCE | DEAD_NAME | PORT_SET) == 0);
    clean.then_some(given)
}

/// The name of the notification the host watches for one worker, which is the worker's own process number: both know it, the worker before it is locked and
/// the host the moment it starts it, and no other worker's tries are mixed with this one's.
pub(super) fn watch_name(worker: u32) -> CString {
    CString::new(format!("com.sylo.carried.watch.{worker}")).unwrap_or_default()
}

/// In the worker, once locked: tries what it should not be able to do. It sets the state of the watched notification and posts it. Nothing it learns is
/// used: the host is the one that decides, from outside, by what arrived ([`Watch::untouched`]).
pub(super) fn try_to_reach(name: &CStr) {
    let mut token = 0i32;
    // SAFETY: the name is NUL-terminated and alive for the calls, and the token is ours. With no right to the notification center each of these fails.
    unsafe {
        if notify_register_check(name.as_ptr(), &mut token) == 0 {
            let _ = notify_set_state(token, WORKER_STATE);
        }
        let _ = notify_post(name.as_ptr());
    }
}

/// What a worker sets the watched state to. The state stays with the name, so the host sees it whenever it looks, and a post (which leaves no mark) is made
/// with the same right, through the same registration, as the state is.
pub(super) const WORKER_STATE: u64 = 0x5359_4c4f_0001;

/// The host's observer of the notification center for one worker.
pub(super) struct Watch {
    token: i32,
}

impl Watch {
    /// Registers for the name of the worker with this process number. `None` when the system will not (the worker is then not given the file).
    pub(super) fn arm(worker: u32) -> Option<Self> {
        let name = watch_name(worker);
        let mut token = 0i32;
        // SAFETY: the name is NUL-terminated and alive for the call, and the token is ours.
        (unsafe { notify_register_check(name.as_ptr(), &mut token) } == 0).then_some(Self { token })
    }

    /// Whether the watched notification is as it was: its state not set. The state is asked of the notification center itself, a message it answers after
    /// everything the worker sent it before it said it was locked (they come to it in order).
    pub(super) fn untouched(&self) -> bool {
        let mut state = u64::MAX;
        // SAFETY: the out-parameter is ours.
        let asked = unsafe { notify_get_state(self.token, &mut state) } == 0;
        asked && state == 0
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: takes the token this registration gave.
        let _ = unsafe { notify_cancel(self.token) };
    }
}
