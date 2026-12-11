(() => {
  ObjC.import("Foundation");
  ObjC.import("Contacts");
  ObjC.import("sys/stat");

  // NSUTF8StringEncoding, CNEntityTypeContacts and CNAuthorizationStatusAuthorized.
  const utf8 = 4;
  const contactsType = 0;
  const authorized = 3;
  // The most contacts one look-up gives, and the most numbers and addresses of each.
  const most = 10;
  const mostEach = 10;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };
  const ok = (found) => ({ ok: found });
  const no = (why) => ({ no: why });
  const text = (value) => (value.isNil() ? "" : value.js);
  // The bridge gives a whole number as text.
  const count = (items) => Number(items.count);

  const values = (labelled, read) => {
    const found = [];
    for (let at = 0; at < count(labelled) && found.length < mostEach; at += 1) {
      const value = read(labelled.objectAtIndex(at).value);
      if (value !== "") {
        found.push(value);
      }
    }
    return found;
  };

  // The contacts whose name holds the words, as Contacts matches a name: each one's name, numbers and email addresses.
  const find = (asked) => {
    if (Number($.CNContactStore.authorizationStatusForEntityType(contactsType)) !== authorized) {
      return no("contacts");
    }
    const store = $.CNContactStore.alloc.init;
    const keys = $.NSArray.arrayWithArray([
      $.CNContactGivenNameKey,
      $.CNContactFamilyNameKey,
      $.CNContactOrganizationNameKey,
      $.CNContactPhoneNumbersKey,
      $.CNContactEmailAddressesKey,
    ]);
    const matching = $.CNContact.predicateForContactsMatchingName(asked.name);
    const found = store.unifiedContactsMatchingPredicateKeysToFetchError(matching, keys, null);
    const contacts = [];
    for (let at = 0; !found.isNil() && at < count(found) && contacts.length < most; at += 1) {
      const contact = found.objectAtIndex(at);
      const name = [text(contact.givenName), text(contact.familyName)].filter((part) => part !== "").join(" ");
      contacts.push({
        name: name === "" ? text(contact.organizationName) : name,
        phones: values(contact.phoneNumbers, (number) => text(number.stringValue)),
        emails: values(contact.emailAddresses, text),
      });
    }
    return ok({ contacts: contacts });
  };

  // Every contact of every account, each once, as the system's vCard serializer needs them fetched.
  const everyone = (store) => {
    const keys = $.NSArray.arrayWithObject($.CNContactVCardSerialization.descriptorForRequiredKeys);
    const containers = store.containersMatchingPredicateError($(), null);
    const seen = {};
    const all = $.NSMutableArray.alloc.init;
    for (let at = 0; !containers.isNil() && at < count(containers); at += 1) {
      const inside = $.CNContact.predicateForContactsInContainerWithIdentifier(containers.objectAtIndex(at).identifier);
      const found = store.unifiedContactsMatchingPredicateKeysToFetchError(inside, keys, null);
      for (let each = 0; !found.isNil() && each < count(found); each += 1) {
        const contact = found.objectAtIndex(each);
        const id = text(contact.identifier);
        if (seen[id] !== true) {
          seen[id] = true;
          all.addObject(contact);
        }
      }
    }
    return all;
  };

  // All of them as one vCard file at the path given, replacing the one a last export left there; only how many, never what they hold.
  const exportAll = (asked) => {
    if (Number($.CNContactStore.authorizationStatusForEntityType(contactsType)) !== authorized) {
      return no("contacts");
    }
    const all = everyone($.CNContactStore.alloc.init);
    if (count(all) === 0) {
      return ok({ count: 0, bytes: 0 });
    }
    const data = $.CNContactVCardSerialization.dataWithContactsError(all, null);
    const folder = $.NSString.stringWithString(asked.path).stringByDeletingLastPathComponent;
    $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(folder, true, $(), null);
    // The whole book is for the person alone: the file is made owner read and write only (umask 077 while it is written), never readable first and tightened after.
    const before = $.umask(0o77);
    const written = !data.isNil() && data.writeToFileAtomically(asked.path, true);
    $.umask(before);
    if (!written) {
      return no("failed");
    }
    return ok({ count: count(all), bytes: Number(data.length) });
  };

  try {
    const asked = input();
    if (asked.do === "find") {
      return JSON.stringify(find(asked));
    }
    return JSON.stringify(asked.do === "export" ? exportAll(asked) : no("failed"));
  } catch (_) {
    return JSON.stringify(no("failed"));
  }
})();
