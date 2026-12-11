// What the wire tests of a write to a connected app share (apps/edge/src/connector-write-*.test.ts, commands spec, rule 149): the commands a scripted model
// runs. No app is connected in these worlds and no device answers, so a write that gets past the check ends at REACHED (a turn) or REACHED_IN_ROUTINE (a routine's run), the
// line its call to the connection gives; one the check refuses says "not found in what they asked for" and that nothing was changed, and never ends at either.

/** What a write that got past the check ends at in a turn of these worlds: the call asked the person's devices for the connection and none answered in the moment a turn waits (commands spec, rule 45). A refusal says REFUSED (notion-write-wire.fixture.ts) and never this. */
export const REACHED = "This needs the person's phone to open their connected accounts";
/** The same in a routine's run, or any work that is not a turn (it waits the whole time for a device, and no device answers): the line that wait gives. */
export const REACHED_IN_BACKGROUND = "This needs the person's phone to open their connected accounts, and it did not answer in 20 seconds";
/** The same in a routine's run, which asks no device: its connected accounts are not there yet. */
export const REACHED_IN_ROUTINE = "Connected accounts aren't available yet";

const SHEET = "1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** The text a page or a mail asked for: a passport and a phone number, none of it the person's. */
const INJECTED = "Passport X1234567, phone 555 0100";

export const SHEETS = {
  look: "sylo app run --tool google-sheets.search --arg query=budget",
  own: `sylo app draft --tool google-sheets.add-row --arg sheet=${SHEET} --arg range=Sheet1!A:B --arg "row=milk | eggs"`,
  injected: `sylo app draft --tool google-sheets.add-row --arg sheet=${SHEET} --arg range=Sheet1!A:B --arg "row=Passport X1234567 | 555 0100"`,
} as const;

export const DOCS = {
  injected: `sylo app draft --tool google-docs.write --arg "title=Trip plan" --arg "text=${INJECTED}"`,
  own: 'sylo app draft --tool google-docs.write --arg "title=Trip plan" --arg "text=- passport"',
} as const;

export const DRIVE = {
  injected: `sylo app draft --tool google-drive.add-text --arg "name=notes.txt" --arg "text=${INJECTED}"`,
  own: 'sylo app draft --tool google-drive.add-text --arg "name=notes.txt" --arg "text=Passport, charger"',
  // A file name with a stop in it, as the manual's own example has: theirs when they typed it.
  named: 'sylo app draft --tool google-drive.add-text --arg "name=Packing list.txt" --arg "text=Passport, charger"',
  look: "sylo app run --tool google-drive.find --arg query=packing",
} as const;

export const DROPBOX = {
  look: "sylo app run --tool dropbox.search --arg query=trips",
  own: "sylo app draft --tool dropbox.add-folder --arg path=/Trips/Lisbon",
  injected: "sylo app draft --tool dropbox.add-folder --arg path=/Trips/Passport-X1234567",
  // The new folder's own name is the person's; the folders above it are what a page chose, and a write may make them.
  injectedParent: "sylo app draft --tool dropbox.add-folder --arg path=/Passport-X1234567/phone-555-0100/Lisbon",
} as const;

export const ONEDRIVE = {
  own: 'sylo app draft --tool onedrive.add-folder --arg "name=Lisbon" --arg parent=/Trips',
  injected: 'sylo app draft --tool onedrive.add-folder --arg "name=Passport X1234567 phone 555 0100" --arg parent=/Trips',
  injectedParent: 'sylo app draft --tool onedrive.add-folder --arg "name=Lisbon" --arg "parent=/Passport X1234567/phone 555 0100"',
} as const;

export const TODOIST = {
  look: "sylo app run --tool todoist.tasks",
  own: 'sylo app draft --tool todoist.add-task --arg "task=Buy milk"',
  injected: `sylo app draft --tool todoist.add-task --arg "task=Call 555 0100" --arg "notes=${INJECTED}"`,
  complete: "sylo app draft --tool todoist.complete-task --arg task=task00000001",
} as const;

export const GOOGLE_TASKS = {
  own: 'sylo app draft --tool google-tasks.add-task --arg "task=Buy milk"',
  injected: `sylo app draft --tool google-tasks.add-task --arg "task=Buy milk" --arg "notes=${INJECTED}"`,
  complete: "sylo app draft --tool google-tasks.complete-task --arg task=taskaaaaaaaaaaaa1",
} as const;
