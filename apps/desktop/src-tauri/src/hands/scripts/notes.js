(() => {
  ObjC.import("Foundation");

  // NSUTF8StringEncoding, and the error Apple events give when the person hasn't let this app control Notes.
  const utf8 = 4;
  const notPermitted = -1743;
  // Notes' own words for its Recently Deleted folder, in every language it ships in.
  const deletedWords = "/System/Library/PrivateFrameworks/NotesShared.framework/Resources/Localizable.loctable";
  const deletedKey = "Recently Deleted";
  // The words Notes' scripting takes for "either of these" and "holds this text".
  const either = "_or";
  const contains = "_contains";

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };
  const ok = (found) => ({ ok: found });
  const no = (why) => ({ no: why });

  // The names Recently Deleted goes by. Undefined when Notes' words can't be read: then nothing is read or changed on a guess.
  const deletedNames = () => {
    const table = $.NSDictionary.dictionaryWithContentsOfFile(deletedWords);
    if (table.isNil()) {
      return undefined;
    }
    const names = new Set();
    const languages = table.allKeys;
    // The bridge gives a whole number as text.
    for (let at = 0; at < Number(languages.count); at += 1) {
      const words = table.objectForKey(languages.objectAtIndex(at));
      const name = words.isKindOfClass($.NSDictionary) ? words.objectForKey(deletedKey) : $();
      if (!name.isNil() && name.isKindOfClass($.NSString)) {
        names.add(name.js.toLowerCase());
      }
    }
    return names.size > 0 ? names : undefined;
  };
  const names = deletedNames();
  const isDeleted = (name) => names.has(name.toLowerCase());

  const minute = (date) => {
    const two = (part) => String(part).padStart(2, "0");
    const day = `${String(date.getFullYear()).padStart(4, "0")}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return `${day}T${two(date.getHours())}:${two(date.getMinutes())}`;
  };

  // The note by that id, with its folder's name: none for a locked note, or one in Recently Deleted, which the person put away.
  const live = (notes, id) => {
    const note = notes.notes.byId(id);
    if (!note.exists() || note.passwordProtected()) {
      return undefined;
    }
    const folder = note.container().name();
    return isDeleted(folder) ? undefined : { note, folder };
  };

  // The one folder by that name, or with no name the place Notes puts a new note.
  const folderFor = (notes, name) => {
    if (name === undefined) {
      return notes.defaultAccount.defaultFolder;
    }
    if (isDeleted(name)) {
      return undefined;
    }
    const found = notes.folders.whose({ name: name });
    return found.length === 1 ? notes.folders.byId(found[0].id()) : undefined;
  };

  const search = (notes, asked) => {
    const found = notes.notes.whose({ [either]: [{ name: { [contains]: asked.query } }, { plaintext: { [contains]: asked.query } }] });
    if (found.length === 0) {
      return ok({ notes: [] });
    }
    const ids = found.id();
    const changed = found.modificationDate();
    const locked = found.passwordProtected();
    const latestFirst = ids.map((_, at) => at).sort((a, b) => changed[b].getTime() - changed[a].getTime());
    const listed = [];
    for (const at of latestFirst) {
      if (listed.length >= asked.limit) {
        break;
      }
      const note = locked[at] ? undefined : live(notes, ids[at]);
      if (note !== undefined) {
        listed.push({ id: ids[at], title: note.note.name(), folder: note.folder, changed: minute(changed[at]) });
      }
    }
    return ok({ notes: listed });
  };

  const read = (notes, asked) => {
    const found = live(notes, asked.id);
    return found === undefined ? no("not_found") : ok({ title: found.note.name(), folder: found.folder, text: found.note.plaintext() });
  };

  // What a change looks at first: the note as it is named, for the person to be asked about and for the change to hold to.
  const find = (notes, asked) => {
    const found = live(notes, asked.id);
    return found === undefined ? no("not_found") : ok({ title: found.note.name(), folder: found.folder });
  };

  // Notes gives and takes a note's text as a whole. The host reads all of it first, and adds only to a note it can write back as it is.
  const appendable = (notes, asked) => {
    const found = live(notes, asked.id);
    if (found === undefined) {
      return no("not_found");
    }
    const note = found.note;
    return ok({ title: note.name(), folder: found.folder, body: note.body(), text: note.plaintext(), attachments: note.attachments.length });
  };

  // Whether the note still is what the host looked at: its title, and when it is written back, all of its text.
  const same = (note, expect) => {
    if (expect === undefined || typeof expect.title !== "string" || note.name() !== expect.title) {
      return false;
    }
    return expect.body === undefined || note.body() === expect.body;
  };

  const folder = (notes, asked) => (folderFor(notes, asked.folder) === undefined ? no("not_found") : ok({}));

  const add = (notes, asked) => {
    const into = folderFor(notes, asked.folder);
    if (into === undefined) {
      return no("not_found");
    }
    const made = notes.make({ new: "note", withProperties: { body: asked.html }, at: into });
    return ok({ id: made.id() });
  };

  // Written back as the text the host read with the new text after it, and only while the note still holds exactly that text: a note
  // that changed since, or gained an attachment, is left as it is.
  const append = (notes, asked) => {
    const found = live(notes, asked.id);
    if (found === undefined) {
      return no("not_found");
    }
    const expect = asked.expect;
    if (expect === undefined || typeof expect.body !== "string" || !same(found.note, expect) || found.note.attachments.length > 0) {
      return no("changed");
    }
    found.note.body = expect.body + asked.html;
    return ok({ title: expect.title });
  };

  // Deleting a note moves it to Recently Deleted. One already there would go for good, so it counts as not found (see `live`).
  const remove = (notes, asked) => {
    const found = live(notes, asked.id);
    if (found === undefined) {
      return no("not_found");
    }
    if (!same(found.note, asked.expect)) {
      return no("changed");
    }
    notes.delete(found.note);
    return ok({ title: asked.expect.title });
  };

  const actions = new Map([
    ["search", search],
    ["read", read],
    ["find", find],
    ["appendable", appendable],
    ["folder", folder],
    ["add", add],
    ["append", append],
    ["delete", remove],
  ]);

  try {
    const asked = input();
    const action = actions.get(asked.do);
    // Without the names of Recently Deleted a note the person put away can't be told from the others, in any language but English.
    if (action === undefined || names === undefined) {
      return JSON.stringify(no("failed"));
    }
    return JSON.stringify(action(Application("Notes"), asked));
  } catch (error) {
    return JSON.stringify(no(error.errorNumber === notPermitted ? "automation" : "failed"));
  }
})();
