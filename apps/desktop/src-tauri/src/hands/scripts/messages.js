(() => {
  ObjC.import("Foundation");

  // NSUTF8StringEncoding, and the error Apple events give when the person hasn't let this app control Messages.
  const utf8 = 4;
  const notPermitted = -1743;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };
  const ok = (found) => ({ ok: found });
  const no = (why) => ({ no: why });

  const handles = (chat) => chat.participants().map((participant) => participant.handle());

  // The chats as Messages lists them, latest first: id, name and the handles in each. No message's text.
  const chats = (messages, asked) => {
    const listed = [];
    for (const chat of messages.chats()) {
      if (listed.length >= asked.limit) {
        break;
      }
      listed.push({ id: chat.id(), name: chat.name() || "", handles: handles(chat) });
    }
    return ok({ chats: listed });
  };

  // The handles of the chat with that id, for the link that shows it.
  const members = (messages, asked) => {
    const chat = messages.chats.byId(asked.chat);
    return chat.exists() ? ok({ handles: handles(chat) }) : no("not_found");
  };

  // The accounts a message can go through: iMessage first, then a phone's text messages when the Mac relays them.
  const accounts = (messages) =>
    ["iMessage", "SMS"].flatMap((service) =>
      messages.accounts
        .whose({ serviceType: service })()
        .filter((account) => account.enabled()),
    );

  // What a send checks first: an account it can go through, so a Mac with none is known before anything changes.
  const ready = (messages) => (accounts(messages).length > 0 ? ok({}) : no("not_found"));

  // To the one handle the call names, with its text exactly, through one account: iMessage, or a phone's text messages when the Mac has no
  // iMessage. It is tried once: a send that may have gone is never sent again another way.
  const send = (messages, asked) => {
    const account = accounts(messages)[0];
    if (account === undefined) {
      return no("not_found");
    }
    messages.send(asked.text, { to: account.participants[asked.to] });
    return ok({ service: account.serviceType() });
  };

  const actions = new Map([
    ["chats", chats],
    ["members", members],
    ["ready", ready],
    ["send", send],
  ]);

  try {
    const asked = input();
    const action = actions.get(asked.do);
    if (action === undefined) {
      return JSON.stringify(no("failed"));
    }
    return JSON.stringify(action(Application("Messages"), asked));
  } catch (error) {
    return JSON.stringify(no(error.errorNumber === notPermitted ? "automation" : "failed"));
  }
})();
