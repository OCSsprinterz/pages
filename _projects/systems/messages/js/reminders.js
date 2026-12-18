// "Remind me about this": a message's More menu sets a reminder for in 20 minutes, in an hour or
// tomorrow at 9:00. Reminders are kept in this browser per account (local-prefs.js), like saved
// messages, and nothing goes to Spring. While /dm is open in any tab, a reminder that comes due
// shows above the conversations with Open and Done, and, when the browser already allows this
// site's notifications, as a desktop notification too.
//
// They fire only while /dm is open: a page can't run when the browser has no tab of it, and the
// rest of the site doesn't know which account the browser's reminders belong to. One that came
// due while /dm was closed shows the next time it opens.

const sameMessage = (item, kind, conversationId, messageId) => item.kind === kind
  && String(item.conversationId) === String(conversationId) && String(item.messageId) === String(messageId);

/**
 * The reminders kept for one account in this browser.
 */
export class Reminders {
  /** At most this many are kept; setting another forgets the one due last. */
  static LIMIT = 100;

  #prefs;

  /** @param {{prefs: object}} options prefs: local-prefs.js's LocalPrefs */
  constructor({ prefs }) {
    this.#prefs = prefs;
  }

  /** @returns {Array<object>} { kind, conversationId, conversationName, messageId, sender, excerpt, dueAt, notified }, soonest first */
  list() {
    const items = this.#prefs.get('reminders', []);
    return (Array.isArray(items) ? items : [])
      .filter(item => item && item.kind && item.messageId && Number.isFinite(Date.parse(item.dueAt)))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }

  /**
   * Sets a message's reminder, replacing any it had.
   * @param {object} item { kind, conversationId, conversationName, messageId, sender, excerpt, dueAt (a Date or ISO text) }
   * @returns {object} the reminder kept
   */
  set(item) {
    const due = new Date(item?.dueAt);
    if (!item?.kind || item.conversationId === undefined || !item.messageId || Number.isNaN(due.getTime())) {
      throw new TypeError('Reminders.set: kind, conversationId, messageId and a dueAt time are required');
    }
    const kept = {
      kind: item.kind, conversationId: item.conversationId, messageId: String(item.messageId),
      conversationName: String(item.conversationName || ''), sender: String(item.sender || ''),
      excerpt: String(item.excerpt || '').slice(0, 200), dueAt: due.toISOString(), notified: false,
    };
    const others = this.list().filter(each => !sameMessage(each, kept.kind, kept.conversationId, kept.messageId));
    this.#prefs.set('reminders', [...others, kept].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)).slice(0, Reminders.LIMIT));
    return kept;
  }

  /** @returns {object|null} the message's reminder */
  find(kind, conversationId, messageId) {
    return this.list().find(item => sameMessage(item, kind, conversationId, messageId)) || null;
  }

  /** Forgets a message's reminder (Done, Cancel or Open). */
  remove(kind, conversationId, messageId) {
    this.#prefs.set('reminders', this.list().filter(item => !sameMessage(item, kind, conversationId, messageId)));
  }

  /**
   * The reminders due by `now`, soonest first.
   * @param {Date} now
   * @returns {Array<object>}
   */
  due(now) {
    return this.list().filter(item => Date.parse(item.dueAt) <= now.getTime());
  }

  /** Notes that a reminder's desktop notification went out, so another tab doesn't send it again. */
  markNotified(kind, conversationId, messageId) {
    this.#prefs.set('reminders', this.list().map(item => (sameMessage(item, kind, conversationId, messageId) ? { ...item, notified: true } : item)));
  }
}

/**
 * When a reminder can be set for, and how a time is said.
 */
export class ReminderTimes {
  /**
   * The choices the More menu offers.
   * @param {Date} now
   * @returns {Array<{key: string, label: string, at: Date}>}
   */
  static choices(now) {
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
    return [
      { key: '20m', label: 'Remind me in 20 minutes', at: new Date(now.getTime() + 20 * 60000) },
      { key: '1h', label: 'Remind me in 1 hour', at: new Date(now.getTime() + 60 * 60000) },
      { key: 'tomorrow', label: 'Remind me tomorrow at 9:00 AM', at: tomorrow },
    ];
  }

  /**
   * "today at 3:40 PM", "tomorrow at 9:00 AM" or "Dec 20 at 9:00 AM".
   * @param {string|Date} at
   * @param {Date} now
   * @returns {string}
   */
  static describe(at, now) {
    const when = new Date(at);
    const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((new Date(when.getFullYear(), when.getMonth(), when.getDate())
      - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
    if (days === 0) return `today at ${time}`;
    if (days === 1) return `tomorrow at ${time}`;
    return `${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${time}`;
  }
}

/**
 * Shows reminders as they come due: a line above the conversations with Open and Done, and a
 * desktop notification where the browser already allows them.
 */
export class ReminderAlerts {
  /** What the alerts say. */
  static TEXTS = Object.freeze({
    title: 'Reminder',
    from: '{sender} in {conversation}',
    open: 'Open',
    done: 'Done',
  });

  /** How often due reminders are checked for, in milliseconds. */
  static CHECK_MS = 30000;

  #host;
  #reminders;
  #openMessage;
  #now;
  #notify;
  #timer = null;

  /**
   * @param {object} options
   * @param {HTMLElement} options.host where the alerts go
   * @param {Reminders} options.reminders
   * @param {Function} options.openMessage openMessage(kind, conversationId, messageId) goes to the message
   * @param {Function} [options.now] () => Date
   * @param {Function|null} [options.notify] notify(title, body, tag) shows a desktop notification;
   *   null for none (ReminderAlerts.desktopNotifier gives the browser's)
   * @param {Function} [options.setTimer] setInterval, for tests
   */
  constructor({ host, reminders, openMessage, now = () => new Date(), notify = null, setTimer = (fn, ms) => setInterval(fn, ms) }) {
    this.#host = host;
    this.#reminders = reminders;
    this.#openMessage = openMessage;
    this.#now = now;
    this.#notify = notify;
    this.#timer = setTimer(() => this.check(), ReminderAlerts.CHECK_MS);
    document.addEventListener('visibilitychange', this.#onVisible);
  }

  /**
   * The browser's desktop notifications, used only when this site is already allowed them (the
   * page never asks for permission for a reminder).
   * @returns {Function|null}
   */
  static desktopNotifier() {
    if (typeof Notification !== 'function') return null;
    return (title, body, tag) => {
      if (Notification.permission !== 'granted') return;
      try {
        // eslint-disable-next-line no-new
        new Notification(title, { body, tag });
      } catch (error) {
        console.warn('Messages: the browser refused the reminder notification', error);
      }
    };
  }

  /** Draws the due reminders, and sends each one's desktop notification once. */
  check() {
    const due = this.#reminders.due(this.#now());
    this.#host.replaceChildren(...due.map(item => this.#row(item)));
    this.#host.hidden = !due.length;
    due.filter(item => !item.notified).forEach(item => {
      this.#reminders.markNotified(item.kind, item.conversationId, item.messageId);
      this.#notify?.(`${ReminderAlerts.TEXTS.title}: ${this.#from(item)}`, item.excerpt || '', `ocs-reminder-${item.kind}-${item.conversationId}-${item.messageId}`);
    });
  }

  /** Stops checking (for tests and a page that goes away). */
  destroy() {
    clearInterval(this.#timer);
    document.removeEventListener('visibilitychange', this.#onVisible);
  }

  #onVisible = () => {
    if (document.visibilityState === 'visible') this.check();
  };

  #from(item) {
    return ReminderAlerts.TEXTS.from.replace('{sender}', item.sender || 'Someone').replace('{conversation}', item.conversationName || 'a conversation');
  }

  #row(item) {
    const row = document.createElement('article');
    row.className = 'dm__reminder';
    row.dataset.kind = item.kind;
    row.dataset.id = String(item.conversationId);
    row.dataset.message = item.messageId;
    const glyph = document.createElement('i');
    glyph.className = 'fas fa-bell';
    glyph.setAttribute('aria-hidden', 'true');
    const text = document.createElement('p');
    text.className = 'dm__reminder-text';
    const title = document.createElement('strong');
    title.textContent = `${ReminderAlerts.TEXTS.title}: ${this.#from(item)}`;
    text.appendChild(title);
    if (item.excerpt) text.append(' ', item.excerpt);
    const open = ReminderAlerts.#button(ReminderAlerts.TEXTS.open, 'ocs__btn small accent fill', () => {
      this.#reminders.remove(item.kind, item.conversationId, item.messageId);
      this.check();
      this.#openMessage(item.kind, Number(item.conversationId), item.messageId);
    });
    const done = ReminderAlerts.#button(ReminderAlerts.TEXTS.done, 'ocs__btn small', () => {
      this.#reminders.remove(item.kind, item.conversationId, item.messageId);
      this.check();
    });
    row.append(glyph, text, open, done);
    return row;
  }

  static #button(label, className, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }
}

/**
 * The More menu's reminder items for a message of the open conversation.
 */
export class MessageReminders {
  #reminders;
  #active;
  #conversationName;
  #excerpt;
  #myName;
  #now;
  #onChange;

  /**
   * @param {object} options
   * @param {Reminders} options.reminders
   * @param {Function} options.active () => { kind, id } of the open conversation, or null
   * @param {Function} options.conversationName () => the open conversation's name
   * @param {Function} options.excerpt excerpt(message) gives a message's words in one line
   * @param {string} options.myName the account's name, for your own messages
   * @param {Function} [options.now] () => Date
   * @param {Function} [options.onChange] onChange(text) says what was set or cancelled
   */
  constructor({ reminders, active, conversationName, excerpt, myName, now = () => new Date(), onChange = () => {} }) {
    this.#reminders = reminders;
    this.#active = active;
    this.#conversationName = conversationName;
    this.#excerpt = excerpt;
    this.#myName = myName;
    this.#now = now;
    this.#onChange = onChange;
  }

  /**
   * The items: Cancel for a message with a reminder, otherwise the three times.
   * @param {object} message message-log.js's stored message
   * @returns {Array<object>} PopupMenu items
   */
  itemsFor(message) {
    const active = this.#active();
    if (!active || !message?.id) return [];
    const now = this.#now();
    const set = this.#reminders.find(active.kind, active.id, message.id);
    if (set) {
      return [{
        icon: 'fa-bell-slash',
        label: `Cancel reminder (${ReminderTimes.describe(set.dueAt, now)})`,
        onPick: () => {
          this.#reminders.remove(active.kind, active.id, message.id);
          this.#onChange('Reminder cancelled.');
        },
      }];
    }
    return ReminderTimes.choices(now).map(choice => ({
      icon: 'fa-bell',
      label: choice.label,
      onPick: () => {
        this.#reminders.set({
          kind: active.kind, conversationId: active.id, conversationName: this.#conversationName(), messageId: message.id,
          sender: message.isSelf ? this.#myName : message.senderName, excerpt: this.#excerpt(message), dueAt: choice.at,
        });
        this.#onChange(`I’ll remind you ${ReminderTimes.describe(choice.at, this.#now())}. Keep Messages open in a tab.`);
      },
    }));
  }
}
