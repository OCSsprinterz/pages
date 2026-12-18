// Action items: the task markers, replaying them into the conversation's tasks (anyone can check
// one off), the log's notes and checkboxes, the More menu's items, the Make task dialog and the
// Shared panel's Tasks tab.
import assert from 'node:assert/strict';
import test from 'node:test';

import { installFakeDom, settle } from './fake-dom.mjs';

const { document } = installFakeDom();

const replyHelpers = await import('../../../../assets/js/chat/chat-reply.js');
const { MessageTasks, TaskDialog, TaskList, TaskMarker, TaskViews } = await import('../js/action-items.js');
const { createMessageLog } = await import('../js/message-log.js');
const { ConversationPanel } = await import('../js/conversation-panel.js');
const { GroupSearch } = await import('../js/group-search.js');

const me = { id: 1, uid: 'ada', name: 'Ada Lovelace' };
const grace = { uid: 'grace', name: 'Grace Hopper' };
let clock = 0;
const msg = (id, body, extra = {}) => ({
  id, key: id, body, senderKey: extra.senderName || 'Bo', senderName: 'Bo', isSelf: false, deleted: false, edited: false,
  sentAt: `2026-12-17T10:${String(clock++).padStart(2, '0')}:00Z`, ...extra,
});

test('the markers carry the message and who the task is for, escaped', () => {
  const body = TaskMarker.make('m1', { uid: 'grace', name: 'Grace | <Hopper>' });
  assert.equal(body, '[[task:m1|grace|Grace %7C %3CHopper%3E]]');
  assert.deepEqual(TaskMarker.extract(body), { action: 'make', id: 'm1', assignee: { uid: 'grace', name: 'Grace | <Hopper>' } });
  assert.deepEqual(TaskMarker.extract(TaskMarker.make('m1')), { action: 'make', id: 'm1', assignee: null });
  assert.deepEqual(TaskMarker.extract(TaskMarker.done('m1')), { action: 'done', id: 'm1', assignee: null });
  assert.deepEqual(TaskMarker.extract(TaskMarker.reopen('m1')), { action: 'open', id: 'm1', assignee: null });
  assert.equal(TaskMarker.extract(`hello ${TaskMarker.done('m1')}`), null, 'only a body that is just the marker');
  assert.equal(TaskMarker.extract('[[taskdone:m1|x|y]]'), null);
  assert.throws(() => TaskMarker.make('a b'), TypeError);
});

test('tasks are replayed in order: made, reassigned, checked off by anyone, opened again', () => {
  const messages = [
    msg('m1', '<p>Write the README</p>'),
    msg('m2', '<p>Fix login</p>'),
    msg('t1', TaskMarker.make('m1', grace), { senderName: 'Ada Lovelace' }),
    msg('t2', TaskMarker.make('m2'), { senderName: 'Ada Lovelace' }),
    msg('t3', TaskMarker.make('m1', { uid: 'bo', name: 'Bo' }), { senderName: 'Grace Hopper' }),
    msg('t4', TaskMarker.done('m2'), { senderName: 'Bo' }),
    msg('t5', TaskMarker.done('m1'), { senderName: 'Alan' }),
    msg('t6', TaskMarker.reopen('m1'), { senderName: 'Bo' }),
  ];
  const tasks = TaskList.current(messages);
  assert.deepEqual(tasks.map(task => [task.message.id, task.done]), [['m1', false], ['m2', true]], 'open first, then done');
  assert.deepEqual(tasks[0].assignee, { uid: 'bo', name: 'Bo' }, 'reassigned');
  assert.equal(tasks[0].madeBy, 'Ada Lovelace', 'made by whoever made it first');
  assert.equal(tasks[1].doneBy, 'Bo', 'checked off by someone who isn’t the maker or the assignee');
});

test('a deleted message, a deleted change and an edited change count for nothing', () => {
  const messages = [
    msg('m1', '<p>gone</p>', { deleted: true }),
    msg('m2', '<p>stays</p>'),
    msg('t1', TaskMarker.make('m1')),
    msg('t2', TaskMarker.make('m2')),
    msg('t3', TaskMarker.done('m2'), { deleted: true }),
    msg('t4', TaskMarker.done('m2'), { edited: true }),
    msg('t5', TaskMarker.done('missing')),
    msg('t6', TaskMarker.make('t2')),
  ];
  assert.deepEqual(TaskList.current(messages).map(task => [task.message.id, task.done]), [['m2', false]]);
});

test('notes and labels say who did what', () => {
  assert.equal(TaskList.noteText({ action: 'make', assignee: grace }, 'Ada'), 'Ada made a task for Grace Hopper:');
  assert.equal(TaskList.noteText({ action: 'make', assignee: null }, 'You'), 'You made a task:');
  assert.equal(TaskList.noteText({ action: 'done' }, 'Bo'), 'Bo checked off a task:');
  assert.equal(TaskList.noteText({ action: 'open' }, 'Bo'), 'Bo reopened a task:');
  assert.equal(TaskViews.label({ done: false, assignee: { name: 'Ada' } }, 'Ada'), 'Task for you');
  assert.equal(TaskViews.label({ done: true, doneBy: 'Bo' }, 'Ada'), 'Done by Bo');
});

// ── The log ───────────────────────────────────────────────────────────────────────────
function makeLog(options = {}) {
  const element = document.createElement('div');
  const richText = { ...replyHelpers, renderRichMessage(container, raw) { container.appendChild(document.createTextNode(String(raw ?? ''))); } };
  const log = createMessageLog(element, { richText, me, onEdit() {}, onDelete() {}, ...options });
  const row = key => element.querySelector(`[data-key="${key}"]`);
  return { element, log, row };
}

test('a task change is a one-line note, and its message gets a checkbox anyone can use', () => {
  const toggled = [];
  const { element, log, row } = makeLog({ onTaskToggle: (task, done) => toggled.push([task.message.id, done]) });
  log.append(msg('m1', '<p>Write the README</p>'), false);
  log.append(msg('t1', TaskMarker.make('m1', grace), { senderName: 'Bo' }), false);
  assert.equal(row('t1').className, 'chat-task-note');
  assert.equal(row('t1').textContent, ' Bo made a task for Grace Hopper: Write the README');
  const check = row('m1').querySelector('.chat-task-check');
  assert.equal(check.getAttribute('aria-checked'), 'false');
  assert.match(check.textContent, /Task for Grace Hopper/);
  check.click();
  assert.deepEqual(toggled, [['m1', true]]);
  assert.equal(check.disabled, true, 'waits for the change to come back');

  log.append(msg('t2', TaskMarker.done('m1'), { senderName: 'Grace Hopper' }), false);
  const done = row('m1').querySelector('.chat-task-check');
  assert.equal(done.getAttribute('aria-checked'), 'true');
  assert.match(done.textContent, /Done by Grace Hopper/);
  assert.equal(element.querySelectorAll('.chat-task').length, 1, 'one checkbox, drawn again');
  assert.equal(log.get('t2').taskNote.action, 'done', 'the log marks it a note, for search and export');
  assert.deepEqual(GroupSearch.search(log.list(), 'readme').map(hit => hit.id), ['m1'], 'search skips task notes');
});

test('a read-only log shows tasks without a working checkbox, and deleting either side takes the task away', () => {
  const { log, row } = makeLog({ readOnly: true, onTaskToggle: () => {} });
  log.append(msg('m1', '<p>x</p>'), false);
  log.append(msg('t1', TaskMarker.make('m1')), false);
  assert.equal(row('m1').querySelector('.chat-task-check').disabled, true);
  log.markDeleted('t1');
  assert.equal(row('t1'), null);
  assert.equal(row('m1').querySelector('.chat-task'), null, 'deleting the note takes the task with it');
  log.append(msg('t2', TaskMarker.make('m1')), false);
  log.markDeleted('m1');
  assert.equal(row('m1').querySelector('.chat-task'), null);
});

test('a task whose note arrived before its message is drawn when the message comes', () => {
  const { log, row } = makeLog({ onTaskToggle: () => {} });
  log.append(msg('t1', TaskMarker.make('m9')), false);
  log.append(msg('m9', '<p>late</p>'), false);
  assert.ok(row('m9').querySelector('.chat-task'));
});

test('replies and search excerpts never show a task marker', () => {
  assert.equal(replyHelpers.stripChatMarkers(`${TaskMarker.make('m1', grace)} hi`), 'hi');
});

// ── The More menu and the dialog ──────────────────────────────────────────────────────
function makeTasks(messages) {
  const sent = [];
  const opened = [];
  const notes = [];
  let result = true;
  const tasks = new MessageTasks({
    messages: () => messages,
    dialog: { open: (...args) => opened.push(args) },
    send: async body => { sent.push(body); return result; },
    words: message => message.body,
    notify: text => notes.push(text),
  });
  return { tasks, sent, opened, notes, fail: () => { result = false; } };
}

test('the More menu offers Make task, then Reassign and Check off once it is a task', async () => {
  const messages = [msg('m1', 'README'), msg('t1', TaskMarker.make('m1'))];
  const { tasks, sent, opened } = makeTasks(messages);
  assert.deepEqual(tasks.itemsFor(msg('m2', 'x'), 'log').map(item => item.label), ['Make task']);
  tasks.itemsFor(msg('m2', 'x'), 'log')[0].onPick('button');
  assert.equal(opened[0][3], 'button');
  const items = tasks.itemsFor(messages[0], 'log');
  assert.deepEqual(items.map(item => item.label), ['Reassign task', 'Check off task']);
  items[1].onPick();
  await settle();
  assert.deepEqual(sent, ['[[taskdone:m1]]']);
  assert.deepEqual(tasks.itemsFor(messages[0], 'thread'), [], 'not from the thread panel');
  assert.deepEqual(tasks.itemsFor(msg('r1', 'x', { threadOf: 'm1' }), 'log'), [], 'not a reply kept in its thread');
});

test('a change that doesn’t go says so', async () => {
  const { tasks, notes, fail } = makeTasks([msg('m1', 'x'), msg('t1', TaskMarker.make('m1'))]);
  fail();
  assert.equal(await tasks.toggle(TaskList.current([msg('m1', 'x'), msg('t1', TaskMarker.make('m1'))])[0], true), false);
  assert.deepEqual(notes, ['Could not change the task. Try again.']);
});

test('the dialog lists the people with "(you)" only on screen, and sends who the task is for', async () => {
  const make = tag => document.createElement(tag);
  const elements = { dialog: make('div'), form: make('form'), preview: make('p'), assignee: make('select'), status: make('p'), save: make('button') };
  elements.dialog.className = 'ocs__modal hidden';
  elements.dialog.appendChild(elements.form);
  let value = '';
  Object.defineProperty(elements.assignee, 'value', { get: () => value, set: next => { value = next; } });
  elements.assignee.replaceChildren = (...options) => { elements.assignee.options = options; };
  const sent = [];
  const dialog = new TaskDialog({
    elements,
    send: async body => { sent.push(body); return true; },
    people: () => [{ uid: 'grace', name: 'Grace Hopper' }, { uid: 'ada', name: 'Ada Lovelace', label: 'Ada Lovelace (you)' }, { uid: 'grace', name: 'Grace Hopper' }],
  });
  dialog.open(msg('m1', 'x'), 'Write the README', null, null);
  assert.equal(elements.preview.textContent, 'Write the README');
  assert.deepEqual(elements.assignee.options.map(option => option.text), ['Nobody yet', 'Grace Hopper', 'Ada Lovelace (you)']);
  assert.equal(elements.save.textContent, 'Make task');
  value = 'ada';
  elements.form.dispatchEvent({ type: 'submit', preventDefault() {} });
  await settle();
  assert.deepEqual(sent, ['[[task:m1|ada|Ada Lovelace]]'], 'the name is saved without "(you)"');
  assert.equal(dialog.isOpen(), false);
  dialog.open(msg('m1', 'x'), 'x', { assignee: { uid: 'grace' } }, null);
  assert.equal(value, 'grace', 'reassigning starts on who it is for now');
  assert.equal(elements.save.textContent, 'Save');
});

// ── The Tasks tab ─────────────────────────────────────────────────────────────────────
test('the Shared panel has a Tasks tab that counts open tasks and checks them off', () => {
  const make = (tag, id) => {
    const node = document.createElement(tag);
    if (id) node.id = id;
    return node;
  };
  const panels = {
    files: make('div', 'pf'), media: make('div', 'pm'), links: make('div', 'pl'), pinned: make('div', 'pp'), tasks: make('div', 'pt'),
  };
  const dialog = make('div');
  dialog.className = 'ocs__modal hidden';
  const messages = [msg('m1', '<p>README</p>'), msg('m2', '<p>Login</p>'), msg('t1', TaskMarker.make('m1', grace)), msg('t2', TaskMarker.make('m2')), msg('t3', TaskMarker.done('m2'))];
  const toggled = [];
  const panel = new ConversationPanel({
    elements: { dialog, title: make('h3'), tabList: make('ul'), status: make('p'), panels },
    thread: { messages: () => messages, showMessage() {} },
    groupFilesFor: () => null,
    makeFileActions: () => ({ clear() {}, thumbnail: async () => '', handle() {} }),
    viewer: {},
    extraTabs: [{
      name: 'tasks', icon: 'fa-list-check', label: 'Tasks',
      render: (host, list) => TaskViews.renderTab(host, TaskList.current(list), {
        words: message => message.body.replace(/<[^>]+>/g, ''), onToggle: (task, done) => toggled.push([task.message.id, done]), onShow() {}, you: 'Ada',
      }),
    }],
  });
  panel.open({ kind: 'dm', id: 4, name: 'Grace' }, null, { tab: 'tasks' });
  assert.equal(panel.current(), 'tasks');
  assert.equal(panels.tasks.classList.contains('hidden'), false);
  const rows = panels.tasks.querySelectorAll('.dm__task-row');
  assert.deepEqual(rows.map(row => row.querySelector('.ocs__file-name').textContent), ['README', 'Login']);
  assert.equal(rows[1].classList.contains('is-done'), true);
  rows[0].querySelector('.chat-task-check').click();
  assert.deepEqual(toggled, [['m1', true]]);
});

test('with no tasks the tab says how to make one', () => {
  const host = document.createElement('div');
  assert.equal(TaskViews.renderTab(host, [], { words: () => '', onToggle() {}, onShow() {} }), 0);
  assert.match(host.textContent, /Make task/);
});
