// Search inside a group chat: the box shows for a group as well as a direct message, a group is
// searched in the browser from its loaded messages (group-search.js) without asking Spring, and a
// direct message still asks Spring.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fakeEvent, installFakeDom, settle } from './fake-dom.mjs';

const { document } = installFakeDom();

const { GroupSearch } = await import('../js/group-search.js');
const { initMessageSearch } = await import('../js/message-search.js');

const message = (id, body, extra = {}) => ({
  id, key: id, body, senderName: 'Grace Hopper', isSelf: false, deleted: false, sentAt: `2026-12-1${id.length}T10:00:00Z`, ...extra,
});

test('a group’s messages are searched newest first, ignoring case, tags and markers', () => {
  const messages = [
    message('a1', '<p>The <strong>sprint</strong> review is Friday</p>'),
    message('a2', '[[reply:a1|Grace|x]] <p>Which sprint?</p>', { isSelf: true }),
    message('a3', '<p>lunch?</p>'),
  ];
  const hits = GroupSearch.search(messages, 'SPRINT');
  assert.deepEqual(hits.map(hit => hit.id), ['a2', 'a1']);
  assert.equal(hits[0].isSelf, true);
  assert.equal(hits[1].excerpt, 'The sprint review is Friday');
  assert.deepEqual(GroupSearch.search(messages, '[[reply'), [], 'a marker is not words');
  assert.deepEqual(GroupSearch.search(messages, 'strong'), [], 'a tag is not words');
  assert.deepEqual(GroupSearch.search(messages, '   '), []);
});

test('deleted messages and notes aren’t found', () => {
  const messages = [
    message('b1', '<p>secret plan</p>', { deleted: true }),
    message('b2', '[[pin:b1]]', { pinNote: { action: 'pin' } }),
    message('b3', '<p>the plan for Friday</p>'),
  ];
  assert.deepEqual(GroupSearch.search(messages, 'plan').map(hit => hit.id), ['b3']);
});

test('a long message’s excerpt is cut around the match', () => {
  const words = `${'a '.repeat(60)}needle${' b'.repeat(60)}`;
  const [hit] = GroupSearch.search([message('c1', `<p>${words}</p>`)], 'needle');
  assert.match(hit.excerpt, /^….*needle.*…$/);
  assert.ok(hit.excerpt.length < 100);
});

test('at most 50 matches come back', () => {
  const messages = Array.from({ length: 70 }, (_, index) => message(`d${index}`, '<p>standup</p>'));
  const hits = GroupSearch.search(messages, 'standup');
  assert.equal(hits.length, GroupSearch.MAX_RESULTS);
  assert.equal(hits[0].id, 'd69');
});

// ── The search box ────────────────────────────────────────────────────────────────────
function makeBox({ searchGroup = null } = {}) {
  const make = tag => document.createElement(tag);
  const elements = { form: make('form'), input: make('input'), panel: make('div'), status: make('p'), results: make('div') };
  elements.form.hidden = true;
  const asked = [];
  const box = initMessageSearch({
    elements,
    me: { uid: 'ada' },
    api: { searchDms: async (query, id) => { asked.push(['spring', query, id]); return []; } },
    onPick: () => {},
    debounceMs: 0,
    searchGroup: searchGroup ? query => { asked.push(['browser', query]); return searchGroup(query); } : null,
  });
  const type = async value => {
    elements.input.value = value;
    elements.input.dispatchEvent(fakeEvent('input'));
    await settle();
  };
  return { elements, box, asked, type };
}

test('the box shows for a group and searches it in the browser, without asking Spring', async () => {
  const { elements, box, asked, type } = makeBox({
    searchGroup: query => GroupSearch.search([message('e1', '<p>sprint review</p>'), message('e2', '<p>mine too</p>', { isSelf: true })], query),
  });
  box.setConversation(12, 'Team Turing', 'group');
  assert.equal(elements.form.hidden, false);
  assert.equal(elements.input.getAttribute('aria-label'), 'Search messages with Team Turing');
  await type('sprint');
  assert.deepEqual(asked, [['browser', 'sprint']]);
  assert.equal(elements.status.textContent, '1 message');
  assert.equal(elements.results.children[0].querySelector('.ocs__nav-card-title').textContent, 'Grace Hopper');
  await type('mine');
  assert.equal(elements.results.children[0].querySelector('.ocs__nav-card-title').textContent, 'You');
});

test('switching from a group to a direct message empties the box and asks Spring again', async () => {
  const { elements, box, asked, type } = makeBox({ searchGroup: () => [] });
  box.setConversation(12, 'Team Turing', 'group');
  await type('plan');
  box.setConversation(12, 'Grace Hopper', 'dm');
  assert.equal(elements.input.value, '', 'a group and a DM with the same id are different chats');
  await type('plan');
  assert.deepEqual(asked, [['browser', 'plan'], ['spring', 'plan', 12]]);
});

test('a page that gives no group search keeps the box hidden for a group', () => {
  const { elements, box } = makeBox();
  box.setConversation(12, 'Team Turing', 'group');
  assert.equal(elements.form.hidden, true);
  box.setConversation(4, 'Grace', 'dm');
  assert.equal(elements.form.hidden, false);
});
