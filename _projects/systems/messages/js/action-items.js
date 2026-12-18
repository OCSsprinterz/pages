// Action items: turn a message into a task, optionally for someone, and check it off. Like pins
// (conversation-model.js), a task change is a message of its own whose whole body is a marker,
// so everyone in the conversation sees the same tasks and Spring stores nothing new:
//
//   [[task:<message id>|<assignee uid>|<assignee name>]]   make (or reassign) a task
//   [[taskdone:<message id>]]                               check it off (anyone can)
//   [[taskopen:<message id>]]                               open it again
//
// The uid and name are escaped (%XX) like the code marker's text. The log draws each change as
// a one-line note and the message as a task with a checkbox; the Shared panel's Tasks tab lists
// them, open first.
import { createDialog } from './dialogs.js';

const PATTERN = /^\s*\[\[(task|taskdone|taskopen):([^\]|]+)(?:\|([^\]|]*)\|([^\]|]*))?\]\]\s*$/;
const escape = text => String(text ?? '').replace(/[%[\]|<>&\u0000-\u001f\u007f]/g,
  character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
const unescape = text => {
  try {
    return decodeURIComponent(text || '');
  } catch {
    return null;
  }
};
const checkedId = id => {
  const text = String(id ?? '').trim();
  if (!text || /[\][|\s]/.test(text)) throw new TypeError(`A task needs a message id, not ${JSON.stringify(id)}`);
  return text;
};

/**
 * The task markers: writing them and reading them.
 */
export class TaskMarker {
  /**
   * @param {string|number} messageId the message that becomes a task
   * @param {{uid: string, name: string}|null} assignee who it is for, or null for nobody yet
   * @returns {string} the body of a message that makes (or reassigns) the task
   */
  static make(messageId, assignee = null) {
    return `[[task:${checkedId(messageId)}|${escape(assignee?.uid)}|${escape(assignee?.name)}]]`;
  }

  /** @returns {string} the body of a message that checks a task off */
  static done(messageId) {
    return `[[taskdone:${checkedId(messageId)}]]`;
  }

  /** @returns {string} the body of a message that opens a task again */
  static reopen(messageId) {
    return `[[taskopen:${checkedId(messageId)}]]`;
  }

  /**
   * Reads a task change from a body. Only a body that is nothing but the marker counts.
   * @param {string} raw
   * @returns {{action: 'make'|'done'|'open', id: string, assignee: ({uid: string, name: string}|null)}|null}
   */
  static extract(raw) {
    const match = PATTERN.exec(String(raw ?? ''));
    if (!match) return null;
    const id = match[2].trim();
    if (match[1] !== 'task') return match[3] === undefined ? { action: match[1] === 'taskdone' ? 'done' : 'open', id, assignee: null } : null;
    if (match[3] === undefined) return null;
    const uid = unescape(match[3]);
    const name = unescape(match[4]);
    if (uid === null || name === null) return null;
    return { action: 'make', id, assignee: uid || name ? { uid, name: name || uid } : null };
  }
}

/**
 * The tasks a conversation's loaded messages hold now.
 */
export class TaskList {
  /**
   * Replays the task changes in order. A task needs its message loaded and not deleted, and a
   * deleted or edited change counts for nothing (a change can't be edited, so an edited body
   * that reads like one is only text).
   * @param {Array<object>} messages message-log.js's stored messages, oldest first
   * @returns {Array<{message: object, assignee: object|null, madeBy: string, madeAt: string,
   *   done: boolean, doneBy: string, doneAt: string}>} open tasks oldest first, then done ones newest first
   */
  static current(messages) {
    const list = messages || [];
    const byId = new Map(list.map(message => [String(message.id), message]));
    const tasks = new Map();
    list.forEach(message => {
      if (message.deleted || message.edited) return;
      const change = TaskMarker.extract(message.body);
      if (!change) return;
      const name = message.senderName || '';
      if (change.action === 'make') {
        const task = tasks.get(change.id);
        if (task) task.assignee = change.assignee;
        else tasks.set(change.id, { assignee: change.assignee, madeBy: name, madeAt: message.sentAt || '', done: false, doneBy: '', doneAt: '' });
      } else if (tasks.has(change.id)) {
        Object.assign(tasks.get(change.id), change.action === 'done'
          ? { done: true, doneBy: name, doneAt: message.sentAt || '' }
          : { done: false, doneBy: '', doneAt: '' });
      }
    });
    const found = [...tasks.entries()]
      .map(([id, task]) => ({ ...task, message: byId.get(id) }))
      .filter(task => task.message && !task.message.deleted && !TaskMarker.extract(task.message.body) && !task.message.pinNote && !task.message.callNote);
    return [
      ...found.filter(task => !task.done),
      ...found.filter(task => task.done).sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt))),
    ];
  }

  /**
   * What a task change's note says, before the message's words.
   * @param {object} change TaskMarker.extract's answer
   * @param {string} who the sender's name ("You" for your own)
   * @returns {string}
   */
  static noteText(change, who) {
    if (change.action === 'done') return `${who} checked off a task:`;
    if (change.action === 'open') return `${who} reopened a task:`;
    return change.assignee ? `${who} made a task for ${change.assignee.name}:` : `${who} made a task:`;
  }
}

/**
 * The task checkbox under a message, and the Tasks tab's rows.
 */
export class TaskViews {
  /**
   * A task's checkbox and label. Anyone can check a task off.
   * @param {object} task one of TaskList.current's tasks
   * @param {object} options
   * @param {Function|null} options.onToggle onToggle(task, done); null shows it without the checkbox working
   * @param {string} [options.you] the account's name, to say "you"
   * @returns {HTMLElement}
   */
  static chip(task, { onToggle, you = '' }) {
    const box = document.createElement('div');
    box.className = 'chat-task';
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'chat-task-check';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', String(task.done));
    check.disabled = !onToggle;
    const glyph = document.createElement('i');
    glyph.className = task.done ? 'fas fa-square-check' : 'far fa-square';
    glyph.setAttribute('aria-hidden', 'true');
    check.append(glyph, ` ${TaskViews.label(task, you)}`);
    check.setAttribute('aria-label', `${TaskViews.label(task, you)}. ${task.done ? 'Open it again' : 'Check it off'}`);
    if (onToggle) {
      check.addEventListener('click', () => {
        check.disabled = true;
        onToggle(task, !task.done);
      });
    }
    box.appendChild(check);
    return box;
  }

  /**
   * "Task for Grace", "Task", or "Done by Ada".
   * @param {object} task
   * @param {string} you
   * @returns {string}
   */
  static label(task, you = '') {
    const named = name => (name && name === you ? 'you' : name);
    if (task.done) return `Done by ${named(task.doneBy) || 'someone'}`;
    return task.assignee ? `Task for ${named(task.assignee.name)}` : 'Task';
  }

  /**
   * The Tasks tab: open tasks then done ones, each with its checkbox, words and Show in the chat.
   * @param {HTMLElement} host
   * @param {Array<object>} tasks TaskList.current's answer
   * @param {object} options
   * @param {Function} options.words words(message) gives a message's words in one line
   * @param {Function} options.onToggle onToggle(task, done)
   * @param {Function} options.onShow onShow(message) shows it in the chat
   * @param {string} [options.you]
   * @returns {number} how many are open, for the tab's count
   */
  static renderTab(host, tasks, { words, onToggle, onShow, you = '' }) {
    if (!tasks.length) {
      const empty = document.createElement('p');
      empty.className = 'ocs__text';
      empty.textContent = 'No tasks yet. Use a message’s More (⋯) menu, Make task, to add one.';
      host.replaceChildren(empty);
      return 0;
    }
    const list = document.createElement('ul');
    list.className = 'ocs__file-list';
    tasks.forEach(task => {
      const row = document.createElement('li');
      row.className = `ocs__file dm__task-row${task.done ? ' is-done' : ''}`;
      const body = document.createElement('div');
      body.className = 'ocs__file-text';
      const name = document.createElement('b');
      name.className = 'ocs__file-name';
      name.textContent = words(task.message) || '…';
      name.title = name.textContent;
      const meta = document.createElement('em');
      meta.className = 'ocs__file-meta';
      meta.textContent = [task.done ? TaskViews.label(task, you) : (task.assignee ? `for ${task.assignee.name}` : 'for anyone'),
        task.madeBy ? `made by ${task.madeBy}` : ''].filter(Boolean).join(' · ');
      body.append(name, meta);
      const tools = document.createElement('div');
      tools.className = 'ocs__file-actions';
      const show = document.createElement('button');
      show.type = 'button';
      show.className = 'ocs__btn small';
      show.setAttribute('aria-label', 'Show in the chat');
      show.title = 'Show in the chat';
      const glyph = document.createElement('i');
      glyph.className = 'fas fa-comment';
      glyph.setAttribute('aria-hidden', 'true');
      show.appendChild(glyph);
      show.addEventListener('click', () => onShow(task.message));
      tools.appendChild(show);
      row.append(TaskViews.chip(task, { onToggle, you }), body, tools);
      list.appendChild(row);
    });
    host.replaceChildren(list);
    return tasks.filter(task => !task.done).length;
  }
}

/**
 * The Make task dialog: who the task is for (or nobody), then Make task sends the marker.
 */
export class TaskDialog {
  #elements;
  #send;
  #people;
  #dialog;
  #message = null;

  /**
   * @param {object} options
   * @param {object} options.elements { dialog, form, preview, assignee (a <select>), status, save }
   * @param {Function} options.send send(body) resolves whether the marker message went
   * @param {Function} options.people () => [{ uid, name, label }] who the task can be for (label is what the list shows)
   */
  constructor({ elements, send, people }) {
    this.#elements = elements;
    this.#send = send;
    this.#people = people;
    this.#dialog = createDialog(elements.dialog);
    elements.form.addEventListener('submit', event => {
      event.preventDefault();
      this.#save();
    });
  }

  /**
   * Opens the dialog for one message.
   * @param {object} message message-log.js's stored message
   * @param {string} words its words in one line
   * @param {object|null} current the task it already is, for reassigning
   * @param {HTMLElement} opener
   */
  open(message, words, current, opener) {
    this.#message = message;
    const { preview, assignee, status, save } = this.#elements;
    preview.textContent = words || '…';
    const nobody = new Option('Nobody yet', '');
    const seen = new Set();
    const people = (this.#people() || []).filter(person => person?.uid && !seen.has(person.uid) && seen.add(person.uid));
    assignee.replaceChildren(nobody, ...people.map(person => new Option(person.label || person.name || person.uid, person.uid)));
    assignee.value = current?.assignee?.uid || '';
    save.textContent = current ? 'Save' : 'Make task';
    save.disabled = false;
    status.textContent = '';
    this.#dialog.open(opener);
  }

  /** @returns {boolean} */
  isOpen() {
    return this.#dialog.isOpen();
  }

  async #save() {
    if (!this.#message) return;
    const { assignee, status, save } = this.#elements;
    const uid = assignee.value;
    const person = uid ? (this.#people() || []).find(each => each?.uid === uid) : null;
    save.disabled = true;
    const sent = await this.#send(TaskMarker.make(this.#message.id, person ? { uid: person.uid, name: person.name || person.uid } : null));
    save.disabled = false;
    if (sent) this.#dialog.close();
    else status.textContent = 'Could not save the task. Try again.';
  }
}

/**
 * The More menu's task items for a message of the open conversation, and checking tasks off.
 */
export class MessageTasks {
  #messages;
  #dialog;
  #send;
  #words;
  #notify;

  /**
   * @param {object} options
   * @param {Function} options.messages () => the open conversation's messages (thread.messages())
   * @param {TaskDialog} options.dialog
   * @param {Function} options.send send(body) resolves whether it went (thread.sendNote)
   * @param {Function} options.words words(message) gives a message's words in one line
   * @param {Function} [options.notify] notify(text) says what went wrong
   */
  constructor({ messages, dialog, send, words, notify = () => {} }) {
    this.#messages = messages;
    this.#dialog = dialog;
    this.#send = send;
    this.#words = words;
    this.#notify = notify;
  }

  /**
   * Make task (or, once it is one, Reassign task and Check off / Open again), for a message that
   * shows in the conversation itself.
   * @param {object} message
   * @param {string} where 'log' or 'thread'
   * @returns {Array<object>} PopupMenu items
   */
  itemsFor(message, where) {
    if (where !== 'log' || !message?.id || (message.threadOf && !message.alsoToChannel)) return [];
    const task = this.taskFor(message);
    if (!task) {
      return [{ icon: 'fa-list-check', label: 'Make task', onPick: button => this.#dialog.open(message, this.#words(message), null, button) }];
    }
    return [
      { icon: 'fa-user-pen', label: 'Reassign task', onPick: button => this.#dialog.open(message, this.#words(message), task, button) },
      { icon: task.done ? 'fa-rotate-left' : 'fa-square-check', label: task.done ? 'Open task again' : 'Check off task', onPick: () => this.toggle(task, !task.done) },
    ];
  }

  /** @returns {object|null} the message's task now */
  taskFor(message) {
    return TaskList.current(this.#messages()).find(task => String(task.message.id) === String(message?.id)) || null;
  }

  /**
   * Checks a task off (done) or opens it again. Anyone in the conversation can.
   * @returns {Promise<boolean>} whether the change went
   */
  async toggle(task, done) {
    const sent = await this.#send(done ? TaskMarker.done(task.message.id) : TaskMarker.reopen(task.message.id));
    if (!sent) this.#notify('Could not change the task. Try again.');
    return sent;
  }
}
