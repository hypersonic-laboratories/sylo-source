// Checks the assumption the Ask's yes button stands on (device host spec rule 31): an event another program posts with CGEventPost carries
// that program's own process id as its source (kCGEventSourceUnixProcessID), never 0, even when the poster set the field to 0 itself. Only
// events from the HID system carry 0, so the Ask refuses a posted click.
//
// Run it on a Mac, in a Tart guest or on a QA machine, never on someone's working Mac in use (it posts one mouse-move at the pointer's own
// place, which moves nothing), from a terminal that holds Accessibility and Input Monitoring:
//
//     swiftc -O check-posted-source-pid.swift -o /tmp/check-posted-source-pid && /tmp/check-posted-source-pid
//
// Exit 0: the posted event reached a listen-only tap with a source process id that is this program's, not 0 (what rule 31 needs).
// Exit 1: it arrived with 0 (the Ask's check is void: do not ship). Exit 2: no tap could be made or no event arrived, so nothing was decided.

import CoreGraphics
import Foundation

let sourceProcess = CGEventField(rawValue: 41)!  // kCGEventSourceUnixProcessID
var seen: Int64?
var tapped = 0

let callback: CGEventTapCallBack = { _, _, event, _ in
    // Only the event this program posted: a mouse-move whose user data is the mark below.
    if event.getIntegerValueField(.eventSourceUserData) == 0x5359_4C4F {
        seen = event.getIntegerValueField(sourceProcess)
        tapped += 1
    }
    return Unmanaged.passUnretained(event)
}

guard
    let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
        eventsOfInterest: CGEventMask(1 << CGEventType.mouseMoved.rawValue), callback: callback, userInfo: nil)
else {
    FileHandle.standardError.write(Data("no event tap: grant this terminal Accessibility and Input Monitoring\n".utf8))
    exit(2)
}
let loop = CFMachPortCreateRunLoopSource(nil, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), loop, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)

let here = CGEvent(source: nil)?.location ?? .zero
for (name, state) in [("private source", CGEventSourceStateID.privateState), ("HID-state source", CGEventSourceStateID.hidSystemState)] {
    seen = nil
    guard let event = CGEvent(mouseEventSource: CGEventSource(stateID: state), mouseType: .mouseMoved, mouseCursorPosition: here, mouseButton: .left)
    else { exit(2) }
    event.setIntegerValueField(.eventSourceUserData, value: 0x5359_4C4F)
    event.setIntegerValueField(sourceProcess, value: 0)  // the poster claims to be the HID system
    event.post(tap: .cghidEventTap)
    let until = Date().addingTimeInterval(2)
    while seen == nil && Date() < until { CFRunLoopRunInMode(.defaultMode, 0.05, false) }
    guard let pid = seen else {
        FileHandle.standardError.write(Data("\(name): the posted event never reached the tap\n".utf8))
        exit(2)
    }
    print("\(name): posted with the source process id set to 0, the tap read \(pid) (this program is \(getpid()))")
    if pid == 0 {
        print("FAIL: a posted event can carry 0, so the Ask's source check proves nothing")
        exit(1)
    }
}
print("OK: a posted event never carries source process id 0")
exit(0)
