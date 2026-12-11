(() => {
  ObjC.import("Foundation");
  ObjC.import("EventKit");

  // NSUTF8StringEncoding, NSCalendarUnitDay, EKEntityTypeEvent, EKAuthorizationStatusFullAccess and EKSpanThisEvent.
  const utf8 = 4;
  const unitDay = 16;
  const eventType = 0;
  const fullAccess = 3;
  const thisEvent = 0;
  // The most events one list gives.
  const most = 500;

  const input = () => {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return JSON.parse($.NSString.alloc.initWithDataEncoding(data, utf8).js);
  };
  const ok = (found) => ({ ok: found });
  const no = (why) => ({ no: why });
  const text = (value) => (value.isNil() ? "" : value.js);
  // The bridge gives a whole number as text.
  const count = (items) => Number(items.count);

  // A day or a minute on the Mac's clock, written the same whatever the Mac's language.
  const formatter = (format) => {
    const made = $.NSDateFormatter.alloc.init;
    made.setLocale($.NSLocale.localeWithLocaleIdentifier("en_US_POSIX"));
    made.setDateFormat(format);
    return made;
  };
  const dayFormat = formatter("yyyy-MM-dd");
  const minuteFormat = formatter("yyyy-MM-dd'T'HH:mm");

  const shape = (event) => {
    const allDay = Boolean(event.isAllDay);
    const written = allDay ? dayFormat : minuteFormat;
    return {
      key: text(event.eventIdentifier),
      at: Math.round(event.startDate.timeIntervalSince1970),
      title: text(event.title),
      start: written.stringFromDate(event.startDate).js,
      end: written.stringFromDate(event.endDate).js,
      allDay: allDay,
      calendar: text(event.calendar.title),
      place: text(event.location),
    };
  };

  // The calendars by that name, ignoring case; with `changes`, only those that take changes.
  const calendarsNamed = (store, name, changes) => {
    const all = store.calendarsForEntityType(eventType);
    const found = $.NSMutableArray.array;
    for (let at = 0; at < count(all); at += 1) {
      const calendar = all.objectAtIndex(at);
      const named = text(calendar.title).toLowerCase() === name.toLowerCase();
      if (named && (!changes || calendar.allowsContentModifications)) {
        found.addObject(calendar);
      }
    }
    return found;
  };

  // The one calendar a new event goes in: the one by that name that takes changes, or with no name the person's default.
  const calendarFor = (store, name) => {
    if (name === undefined) {
      const usual = store.defaultCalendarForNewEvents;
      return usual.isNil() ? undefined : usual;
    }
    const found = calendarsNamed(store, name, true);
    return count(found) === 1 ? found.objectAtIndex(0) : undefined;
  };

  // The event with that id that starts at that second: one occurrence of an event that repeats, never the whole series. Two that fit
  // (an occurrence moved onto another's time) can't be told apart, so they name none.
  const occurrence = (store, asked) => {
    const start = $.NSDate.dateWithTimeIntervalSince1970(asked.at);
    const around = store.predicateForEventsWithStartDateEndDateCalendars(start.dateByAddingTimeInterval(-1), start.dateByAddingTimeInterval(1), null);
    const found = store.eventsMatchingPredicate(around);
    let only;
    for (let at = 0; !found.isNil() && at < count(found); at += 1) {
      const event = found.objectAtIndex(at);
      if (text(event.eventIdentifier) === asked.key && Math.abs(event.startDate.timeIntervalSince1970 - asked.at) < 1) {
        if (only !== undefined) {
          return undefined;
        }
        only = event;
      }
    }
    return only;
  };

  const list = (store, asked) => {
    const from = dayFormat.dateFromString(asked.from);
    if (from.isNil()) {
      return no("failed");
    }
    const calendars = asked.calendar === undefined ? null : calendarsNamed(store, asked.calendar, false);
    if (calendars !== null && count(calendars) === 0) {
      return no("not_found");
    }
    const until = $.NSCalendar.currentCalendar.dateByAddingUnitValueToDateOptions(unitDay, asked.days, from, 0);
    const found = store.eventsMatchingPredicate(store.predicateForEventsWithStartDateEndDateCalendars(from, until, calendars));
    const events = [];
    if (!found.isNil()) {
      const inOrder = found.sortedArrayUsingSelector("compareStartDateWithEvent:");
      for (let at = 0; at < count(inOrder) && at < most; at += 1) {
        events.push(shape(inOrder.objectAtIndex(at)));
      }
    }
    return ok({ events: events, more: !found.isNil() && count(found) > most });
  };

  // What a change checks first, so that an event or a calendar that isn't there is known before anything changes.
  const writable = (store, asked) => (calendarFor(store, asked.calendar) === undefined ? no("not_found") : ok({}));

  const changeable = (store, asked) => {
    const event = occurrence(store, asked);
    if (event === undefined) {
      return { no: no("not_found") };
    }
    return event.calendar.allowsContentModifications ? { event: event } : { no: no("read_only") };
  };

  // The event to change or remove, only while it still is what the host looked at: the same title, start and end.
  const looked = (store, asked) => {
    const found = changeable(store, asked);
    if (found.event === undefined) {
      return found;
    }
    const now = shape(found.event);
    const expect = asked.expect;
    const same = expect !== undefined && now.title === expect.title && now.start === expect.start && now.end === expect.end;
    return same ? found : { no: no("changed") };
  };

  const find = (store, asked) => {
    const found = changeable(store, asked);
    return found.event === undefined ? found.no : ok(shape(found.event));
  };

  const add = (store, asked) => {
    const calendar = calendarFor(store, asked.calendar);
    const allDay = asked["all-day"] === true;
    const start = (allDay ? dayFormat : minuteFormat).dateFromString(asked.start);
    if (calendar === undefined) {
      return no("not_found");
    }
    if (start.isNil()) {
      return no("failed");
    }
    const event = $.EKEvent.eventWithEventStore(store);
    event.setCalendar(calendar);
    event.setTitle(asked.title);
    event.setAllDay(allDay);
    event.setStartDate(start);
    event.setEndDate(allDay ? start : start.dateByAddingTimeInterval(asked.minutes * 60));
    if (asked.place !== undefined) {
      event.setLocation(asked.place);
    }
    if (asked.note !== undefined) {
      event.setNotes(asked.note);
    }
    return store.saveEventSpanCommitError(event, thisEvent, true, null) ? ok(shape(event)) : no("failed");
  };

  // A new start keeps the event's length unless minutes are given too. An all-day event that gets a start or a length becomes a timed
  // one: from that start, or from the beginning of its day, for those minutes or an hour.
  const move = (event, asked) => {
    const start = asked.start === undefined ? event.startDate : minuteFormat.dateFromString(asked.start);
    if (start.isNil()) {
      return false;
    }
    const kept = event.isAllDay ? 3600 : event.endDate.timeIntervalSinceDate(event.startDate);
    const seconds = asked.minutes === undefined ? kept : asked.minutes * 60;
    event.setAllDay(false);
    event.setStartDate(start);
    event.setEndDate(start.dateByAddingTimeInterval(seconds));
    return true;
  };

  const retitle = (event, asked) => {
    if (asked.title !== undefined) {
      event.setTitle(asked.title);
    }
    if (asked.place !== undefined) {
      event.setLocation(asked.place);
    }
    if (asked.note !== undefined) {
      event.setNotes(asked.note);
    }
  };

  const change = (store, asked) => {
    const found = looked(store, asked);
    if (found.event === undefined) {
      return found.no;
    }
    retitle(found.event, asked);
    const moves = asked.start !== undefined || asked.minutes !== undefined;
    if (moves && !move(found.event, asked)) {
      return no("failed");
    }
    return store.saveEventSpanCommitError(found.event, thisEvent, true, null) ? ok(shape(found.event)) : no("failed");
  };

  // Removes this event from its calendar: of an event that repeats, this occurrence alone.
  const remove = (store, asked) => {
    const found = looked(store, asked);
    if (found.event === undefined) {
      return found.no;
    }
    const removed = shape(found.event);
    return store.removeEventSpanCommitError(found.event, thisEvent, true, null) ? ok(removed) : no("failed");
  };

  const actions = new Map([
    ["list", list],
    ["writable", writable],
    ["find", find],
    ["add", add],
    ["change", change],
    ["delete", remove],
  ]);

  try {
    const asked = input();
    const action = actions.get(asked.do);
    if (action === undefined) {
      return JSON.stringify(no("failed"));
    }
    if (Number($.EKEventStore.authorizationStatusForEntityType(eventType)) !== fullAccess) {
      return JSON.stringify(no("calendars"));
    }
    return JSON.stringify(action($.EKEventStore.alloc.init, asked));
  } catch {
    return JSON.stringify(no("failed"));
  }
})();
