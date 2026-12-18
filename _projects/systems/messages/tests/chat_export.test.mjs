// Export as Markdown: a message's HTML and markers become Markdown, a conversation gets a title,
// day headings and its thread replies under the message they answer, notes stay one line, and
// nothing a message says can turn into HTML in a Markdown viewer.
import assert from 'node:assert/strict';
import test from 'node:test';

import { installFakeDom } from './fake-dom.mjs';

installFakeDom();

const replyHelpers = await import('../../../../assets/js/chat/chat-reply.js');
const { ChatExport } = await import('../js/chat-export.js');
const { CodeBlocks } = await import('../js/code-model.js');
const { FilesMarker } = await import('../js/files-model.js');

const options = { richText: replyHelpers, timeZone: 'UTC' };
const message = (id, body, extra = {}) => ({
  id, key: id, body, senderName: 'Grace Hopper', isSelf: false, deleted: false, edited: false,
  sentAt: '2026-12-16T17:05:00Z', ...extra,
});

test('the chat’s formatting becomes Markdown', () => {
  assert.equal(ChatExport.htmlToMarkdown('<p>Hi <strong>team</strong>, <em>see</em> <s>old</s> <a href="https://x.io/a(b)">this</a></p><p>one<br>two</p>'),
    'Hi **team**, _see_ ~~old~~ [this](https://x.io/a%28b%29)\n\none\\\ntwo');
  assert.equal(ChatExport.htmlToMarkdown('<ul><li>one</li><li>two<ul><li>deep</li></ul></li></ul><ol><li>a</li><li>b</li></ol>'),
    '- one\n- two\n  - deep\n\n1. a\n2. b');
});

test('nothing in a message becomes HTML or Markdown it didn’t mean', () => {
  assert.equal(ChatExport.htmlToMarkdown('<p>&lt;script&gt;alert(1)&lt;/script&gt; 2*3_4 [x] `y`</p>'),
    '&lt;script&gt;alert(1)&lt;/script&gt; 2\\*3\\_4 \\[x\\] \\`y\\`');
  assert.equal(ChatExport.htmlToMarkdown('<a href="javascript:alert(1)">click</a>'), 'click', 'only http, https and mailto links stay links');
});

test('a message’s reply, code, files, image and reactions are all written out', () => {
  const body = [
    replyHelpers.encodeReplyMarker({ id: '3', sender: 'Bo', excerpt: 'when?' }),
    FilesMarker.add(CodeBlocks.addMarker('<p>Friday</p>', 'python', 'print("```")'), [{ type: 'file', path: 'plan.md', size: 2048 }]),
  ].join(' ');
  const markdown = ChatExport.bodyMarkdown(message('9', body, {
    image: 'data:image/png;base64,AA', reactions: [{ reaction: 'like', people: [{ uid: 'a' }, { uid: 'b' }] }],
  }), options);
  assert.equal(markdown, [
    '> Replying to Bo: when?',
    'Friday',
    '````python\nprint("```")\n````',
    '[image]',
    '- 📎 plan.md (2 KB)',
    '👍 2',
  ].join('\n\n'));
  assert.equal(ChatExport.bodyMarkdown(message('11', '', { deleted: true }), options), '_This message was deleted._');
});

test('a conversation has a title, day headings, names and times, and its thread replies under their message', () => {
  const markdown = ChatExport.toMarkdown({
    ...options,
    title: 'Team Turing',
    exportedAt: new Date('2026-12-17T12:00:00Z'),
    messages: [
      message('1', '<p>Standup at 9?</p>', { sentAt: '2026-12-16T17:05:00Z' }),
      message('2', '<p>Yes</p>', { isSelf: true, threadOf: '1', sentAt: '2026-12-16T17:06:00Z' }),
      message('3', '[[pin:1]]', { pinNote: { action: 'pin', id: '1' }, sentAt: '2026-12-16T17:07:00Z' }),
      message('4', '<p>Done</p>', { edited: true, sentAt: '2026-12-17T08:00:00Z' }),
    ],
  });
  assert.equal(markdown, [
    '# Team Turing',
    '',
    '_Exported from Messages on Thursday, Dec 17, 2026 · 3 messages_',
    '',
    '## Wednesday, Dec 16, 2026',
    '',
    '**Grace Hopper** · 5:05 PM',
    '',
    'Standup at 9?',
    '',
    '> **You** · 5:06 PM · ↳ in thread',
    '>',
    '> Yes',
    '',
    '_📌 Grace Hopper pinned a message_',
    '',
    '## Thursday, Dec 17, 2026',
    '',
    '**Grace Hopper** · 8:00 AM _(edited)_',
    '',
    'Done',
    '',
  ].join('\n'));
});

test('a call record is a note, and the page can name its own notes', () => {
  const markdown = ChatExport.toMarkdown({
    ...options,
    title: 'x',
    exportedAt: new Date('2026-12-17T12:00:00Z'),
    messages: [
      message('1', '[[call:started|4|GROUP|12]]', { senderName: 'Ada' }),
      message('2', '[[task:1||]]'),
    ],
    noteFor: stored => (stored.body.startsWith('[[task:') ? 'Grace made a task' : null),
  });
  assert.match(markdown, /_📞 Ada started a call_/);
  assert.match(markdown, /_Grace made a task_/);
  assert.match(markdown, /· 0 messages_/, 'notes aren’t counted as messages');
});

test('the file is named after the chat and the day', () => {
  assert.equal(ChatExport.fileName('Team Turing: Sprint 3!', new Date(2026, 11, 17)), 'team-turing-sprint-3-2026-12-17.md');
  assert.equal(ChatExport.fileName('', new Date(2026, 0, 2)), 'conversation-2026-01-02.md');
});
