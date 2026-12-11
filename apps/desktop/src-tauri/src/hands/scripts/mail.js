(() => {
  ObjC.import("Foundation");

  // NSUTF8StringEncoding, and the error Apple events give when the person hasn't let this app control Mail.
  const utf8 = 4;
  const notPermitted = -1743;
  // The words Mail's scripting takes for "all of these", "either of these", "holds this text" and "later than".
  const all = "_and";
  const either = "_or";
  const contains = "_contains";
  const after = "_greaterThan";
  // The most messages one mailbox gives a search, before the newest are kept, and the most mailboxes "all" reads.
  const mostEach = 500;
  const mostBoxes = 200;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };
  const ok = (found) => ({ ok: found });
  const no = (why) => ({ no: why });

  const minute = (date) => {
    const two = (part) => String(part).padStart(2, "0");
    const day = `${String(date.getFullYear()).padStart(4, "0")}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return `${day}T${two(date.getHours())}:${two(date.getMinutes())}`;
  };

  // The mailboxes a search or a read looks in: the unified ones Mail keeps for every account, or with "all" every mailbox of every account.
  const boxes = (mail, which) => {
    if (which === "inbox") {
      return [mail.inbox];
    }
    if (which === "sent") {
      return [mail.sentMailbox];
    }
    if (which === "drafts") {
      return [mail.draftsMailbox];
    }
    const found = [mail.inbox, mail.sentMailbox, mail.draftsMailbox];
    const accounts = mail.accounts();
    for (const account of accounts) {
      for (const box of account.mailboxes()) {
        if (found.length >= mostBoxes) {
          return found;
        }
        found.push(box);
      }
    }
    return found;
  };

  const addresses = (recipients) => recipients.map((recipient) => recipient.address());

  // Messages of the last days whose subject or sender holds the words, newest first: id, sender, subject and date. No message's text.
  const search = (mail, asked) => {
    const since = new Date(Date.now() - asked.days * 86400000);
    const filter = {
      [all]: [{ dateReceived: { [after]: since } }, { [either]: [{ subject: { [contains]: asked.query } }, { sender: { [contains]: asked.query } }] }],
    };
    const seen = new Set();
    const found = [];
    for (const box of boxes(mail, asked.mailbox)) {
      const matching = box.messages.whose(filter);
      const ids = matching.id().slice(0, mostEach);
      if (ids.length === 0) {
        continue;
      }
      const senders = matching.sender();
      const subjects = matching.subject();
      const dates = matching.dateReceived();
      ids.forEach((id, at) => {
        if (!seen.has(id)) {
          seen.add(id);
          found.push({ id: String(id), from: senders[at] || "", subject: subjects[at] || "", at: dates[at] });
        }
      });
    }
    found.sort((a, b) => b.at.getTime() - a.at.getTime());
    return ok({ messages: found.slice(0, asked.limit).map((each) => ({ ...each, at: minute(each.at) })) });
  };

  // The message with that id, wherever it is: Mail numbers each message once, across its mailboxes.
  const message = (mail, id) => {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number < 0 || String(number) !== id) {
      return undefined;
    }
    for (const box of boxes(mail, "all")) {
      const found = box.messages.whose({ id: number });
      if (found.length > 0) {
        return found[0];
      }
    }
    return undefined;
  };

  const read = (mail, asked) => {
    const found = message(mail, asked.id);
    if (found === undefined) {
      return no("not_found");
    }
    return ok({
      from: found.sender() || "",
      to: addresses(found.toRecipients()),
      cc: addresses(found.ccRecipients()),
      subject: found.subject() || "",
      at: minute(found.dateReceived()),
      body: found.content() || "",
    });
  };

  // What a draft or a send checks first: an account that can send, so a Mail with none is known before anything changes.
  const ready = (mail) => (mail.accounts().some((account) => account.enabled()) ? ok({}) : no("not_found"));

  // An outgoing message made of the call's arguments alone, exactly as the Ask showed them.
  const compose = (mail, asked, visible) => {
    const outgoing = mail.OutgoingMessage({ subject: asked.subject, content: asked.body, visible: visible });
    mail.outgoingMessages.push(outgoing);
    for (const address of asked.to) {
      outgoing.toRecipients.push(mail.ToRecipient({ address: address }));
    }
    for (const address of asked.cc || []) {
      outgoing.ccRecipients.push(mail.CcRecipient({ address: address }));
    }
    return outgoing;
  };

  // A draft shows in its own window for the person to see, and is saved to Drafts. Its id is the newest draft with that subject, when Mail
  // has filed it by then.
  const draft = (mail, asked) => {
    compose(mail, asked, true).save();
    const saved = mail.draftsMailbox.messages.whose({ subject: asked.subject });
    const ids = saved.id();
    if (ids.length === 0) {
      return ok({});
    }
    const dates = saved.dateReceived();
    const newest = ids.map((_, at) => at).sort((a, b) => dates[b].getTime() - dates[a].getTime())[0];
    return ok({ id: String(ids[newest]) });
  };

  const send = (mail, asked) => (compose(mail, asked, false).send() ? ok({}) : no("failed"));

  const actions = new Map([
    ["search", search],
    ["read", read],
    ["ready", ready],
    ["draft", draft],
    ["send", send],
  ]);

  try {
    const asked = input();
    const action = actions.get(asked.do);
    if (action === undefined) {
      return JSON.stringify(no("failed"));
    }
    return JSON.stringify(action(Application("Mail"), asked));
  } catch (error) {
    return JSON.stringify(no(error.errorNumber === notPermitted ? "automation" : "failed"));
  }
})();
