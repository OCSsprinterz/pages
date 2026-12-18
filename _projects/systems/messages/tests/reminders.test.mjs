// Remind me about this: kept per account in this browser, set from a message's More menu for in 20
// minutes, in an hour or tomorrow at 9, cancelled the same way, and shown with Open and Done (and a
// desktop notification, once) when it comes due while /dm is open.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fakeEvent, installFakeDom } from './fake-dom.mjs';

const { document } = installFakeDom();

const { LocalPrefs } = await import('../js/local-prefs.js');
const { MessageReminders, ReminderAlerts, ReminderTimes, Reminders } = await import('../js/reminders.js');

class MemoryStorage {
  constructor() { this.items = new Map(); }
  getItem(key) { return this.items.has(key) ? this.items.get(key) : null; }
  setItem(key, value) { this.items.set(key, String(value)); }
  removeItem(key) { this.items.delete(key); }
}

const NOW = new Date(2026, 11, 17, 14, 30); // Dec 17, 2:30 PM local
const store = (storage = new MemoryStorage(), account = 'ada') => new Reminders({ prefs: new LocalPrefs({ storage, account }) });
const reminder = (messageId, dueAt, extra = {}) => ({
  kind: 'group', conversationId: 12, conversationName: 'Team Turing', messageId, sender: 'Grace', excerpt: 'Push the fix', dueAt, ...extra,
});

test('the three times are 20 minutes, an hour, and 9:00 tomorrow', () => {
  const [soon, hour, tomorrow] = ReminderTimes.choices(NOW);
  assert.equal(soon.at.getTime() - NOW.getTime(), 20 * 60000);
  assert.equal(hour.at.getTime() - NOW.getTime(), 60 * 60000);
  assert.deepEqual([tomorrow.at.getDate(), tomorrow.at.getHours(), tomorrow.at.getMinutes()], [18, 9, 0]);
  assert.match(ReminderTimes.describe(soon.at, NOW), /^today at /);
  assert.match(ReminderTimes.describe(tomorrow.at, NOW), /^tomorrow at /);
  assert.doesNotMatch(ReminderTimes.describe(new Date(2026, 11, 25, 9), NOW), /today|tomorrow/);
});

test('reminders are kept per account, one per message, soonest first', () => {
  const storage = new MemoryStorage();
  const ada = store(storage, 'ada');
  ada.set(reminder('m2', new Date(2026, 11, 18, 9)));
  ada.set(reminder('m1', new Date(2026, 11, 17, 15)));
  ada.set(reminder('m2', new Date(2026, 11, 17, 16)));
  assert.deepEqual(ada.list().map(item => item.messageId), ['m1', 'm2']);
  assert.equal(new Date(ada.find('group', 12, 'm2').dueAt).getHours(), 16, 'setting again replaces');
  assert.deepEqual(store(storage, 'bo').list(), [], 'another account in this browser sees none');
  assert.deepEqual(ada.due(new Date(2026, 11, 17, 15, 30)).map(item => item.messageId), ['m1']);
  ada.remove('group', 12, 'm1');
  assert.equal(ada.find('group', 12, 'm1'), null);
  assert.throws(() => ada.set({ kind: 'group', conversationId: 12, messageId: 'x', dueAt: 'not a time' }), TypeError);
});

test('the More menu offers the three times, then Cancel once one is set', () => {
  const reminders = store();
  const said = [];
  const items = new MessageReminders({
    reminders, active: () => ({ kind: 'group', id: 12 }), conversationName: () => 'Team Turing', myName: 'Ada',
    excerpt: message => message.body, now: () => NOW, onChange: text => said.push(text),
  });
  const message = { id: 'm7', body: 'Push the fix', senderName: 'Grace', isSelf: false };
  const offered = items.itemsFor(message);
  assert.deepEqual(offered.map(item => item.label), ['Remind me in 20 minutes', 'Remind me in 1 hour', 'Remind me tomorrow at 9:00 AM']);
  offered[1].onPick();
  const kept = reminders.find('group', 12, 'm7');
  assert.deepEqual([kept.sender, kept.excerpt, kept.conversationName], ['Grace', 'Push the fix', 'Team Turing']);
  assert.match(said[0], /^I’ll remind you today at /);
  const [cancel] = items.itemsFor(message);
  assert.match(cancel.label, /^Cancel reminder \(today at /);
  cancel.onPick();
  assert.equal(reminders.find('group', 12, 'm7'), null);
  assert.equal(items.itemsFor({ ...message, isSelf: true }).length, 3, 'your own messages can have reminders too');
});

function makeAlerts(reminders, { now = NOW } = {}) {
  const host = document.createElement('div');
  host.hidden = true;
  const opened = [];
  const notified = [];
  const alerts = new ReminderAlerts({
    host, reminders, now: () => now, setTimer: () => 0,
    openMessage: (...args) => opened.push(args), notify: (...args) => notified.push(args),
  });
  return { host, alerts, opened, notified };
}


test('a due reminder shows with Open and Done, and notifies once', () => {
  const reminders = store();
  reminders.set(reminder('m1', new Date(2026, 11, 17, 14, 0)));
  reminders.set(reminder('m2', new Date(2026, 11, 17, 18, 0)));
  const { host, alerts, notified } = makeAlerts(reminders);
  alerts.check();
  assert.equal(host.hidden, false);
  assert.equal(host.children.length, 1, 'only the one that is due');
  assert.equal(host.querySelector('.dm__reminder-text').textContent, 'Reminder: Grace in Team Turing Push the fix');
  alerts.check();
  assert.deepEqual(notified, [['Reminder: Grace in Team Turing', 'Push the fix', 'ocs-reminder-group-12-m1']], 'one notification, not one per check');
});

test('Open goes to the message and forgets the reminder; Done just forgets it', () => {
  const reminders = store();
  reminders.set(reminder('m1', new Date(2026, 11, 17, 14, 0)));
  reminders.set(reminder('m2', new Date(2026, 11, 17, 14, 10)));
  const { host, alerts, opened } = makeAlerts(reminders);
  alerts.check();
  const buttons = row => host.children[row].querySelectorAll('button');
  buttons(0)[0].click();
  assert.deepEqual(opened, [['group', 12, 'm1']]);
  assert.equal(host.children.length, 1);
  buttons(0)[1].click();
  assert.equal(host.hidden, true);
  assert.deepEqual(reminders.list(), []);
});

test('coming back to the tab checks again', () => {
  const reminders = store();
  const { host } = makeAlerts(reminders);
  reminders.set(reminder('m1', new Date(2026, 11, 17, 14, 0)));
  document.visibilityState = 'visible';
  document.dispatchEvent(fakeEvent('visibilitychange'));
  assert.equal(host.children.length, 1);
});

test('the words of a reminder are text, never markup', () => {
  const reminders = store();
  reminders.set(reminder('m1', new Date(2026, 11, 17, 14, 0), { sender: '<b>Eve</b>', excerpt: '<img src=x onerror=alert(1)>' }));
  const { host, alerts } = makeAlerts(reminders);
  alerts.check();
  const text = host.querySelector('.dm__reminder-text');
  assert.equal(text.querySelectorAll('img').length, 0);
  assert.match(text.textContent, /<b>Eve<\/b>.*<img src=x/);
});
