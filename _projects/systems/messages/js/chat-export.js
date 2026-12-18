// Export a conversation, or one thread, as a Markdown file: for a project's docs, a sprint
// retrospective, or evidence of how a team worked. Everything comes from the messages the page
// already loaded (thread.messages()), so nothing is asked of Spring.
//
// Messages are sanitized HTML with a few chat markers in front (reply, files, code);
// this turns each into Markdown. Text keeps its &lt; &gt; &amp; entities, so a message that says
// <script> stays words in any Markdown viewer instead of becoming HTML.
import { CallRecord } from './call-record.js';
import { CodeBlocks } from './code-model.js';
import { FilesMarker, SharedFiles } from './files-model.js';
import { Reactions } from './reactions.js';

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
const SAFE_HREF = /^(https?:|mailto:)/i;
const escapeText = text => text
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/([\\`*_[\]~])/g, '\\$1');
const hrefOf = attributes => {
  const match = /href\s*=\s*"([^"]*)"/i.exec(attributes) || /href\s*=\s*'([^']*)'/i.exec(attributes);
  const href = match ? match[1].replace(/&amp;/g, '&').trim() : '';
  return SAFE_HREF.test(href) ? href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20') : '';
};

/**
 * Conversations and threads as Markdown.
 */
export class ChatExport {
  /** What the file says around the messages. */
  static TEXTS = Object.freeze({
    exported: 'Exported from Messages on {date} · {count}',
    oneMessage: '1 message',
    manyMessages: '{count} messages',
    you: 'You',
    edited: '(edited)',
    deleted: 'This message was deleted.',
    image: '[image]',
    replyingTo: 'Replying to {name}:',
    pinned: '📌 {name} pinned a message',
    unpinned: '📌 {name} unpinned a message',
    callStarted: '📞 {name} started a call',
    callEnded: '📞 Call ended',
    minutes: '{count} min',
    threadReply: '↳ in thread',
  });

  /**
   * A message body's HTML as Markdown: paragraphs, line breaks, bold, italics, strike-through,
   * links and lists (what the chat's sanitizer keeps); any other tag is dropped, its words kept.
   * @param {string} html
   * @returns {string}
   */
  static htmlToMarkdown(html) {
    const lists = []; // { ordered, next } for each list we are inside
    const links = []; // the href of each <a> we are inside ('' when it isn't a safe link)
    let out = '';
    const breakBlock = () => { out = `${out.replace(/[ \t]+$/, '')}\n\n`; };
    const source = String(html ?? '');
    let at = 0;
    let match;
    TAG.lastIndex = 0;
    while ((match = TAG.exec(source))) {
      out += escapeText(source.slice(at, match.index));
      at = TAG.lastIndex;
      const closing = match[1] === '/';
      const tag = match[2].toLowerCase();
      // A line break is CommonMark's backslash break; inside a list item it continues the item.
      if (tag === 'br') out += lists.length ? `\n${'  '.repeat(lists.length)}` : '\\\n';
      else if (tag === 'p' || tag === 'div') {
        if (!lists.length && (closing || out.trim())) breakBlock();
      } else if (tag === 'strong' || tag === 'b') out += '**';
      else if (tag === 'em' || tag === 'i') out += '_';
      else if (tag === 's' || tag === 'strike') out += '~~';
      else if (tag === 'a') {
        if (!closing) {
          const href = hrefOf(match[3]);
          links.push(href);
          if (href) out += '[';
        } else {
          const href = links.pop();
          if (href) out += `](${href})`;
        }
      } else if (tag === 'ul' || tag === 'ol') {
        if (!closing) {
          if (!lists.length && out.trim()) breakBlock();
          lists.push({ ordered: tag === 'ol', next: 1 });
        } else {
          lists.pop();
          if (!lists.length) breakBlock();
        }
      } else if (tag === 'li' && !closing && lists.length) {
        const list = lists[lists.length - 1];
        const bullet = list.ordered ? `${list.next++}.` : '-';
        out = `${out.replace(/[ \t]+$/, '')}${out.trim() && !out.endsWith('\n') ? '\n' : ''}${'  '.repeat(lists.length - 1)}${bullet} `;
      }
    }
    out += escapeText(source.slice(at));
    return out.replace(/[ \t]+$/gm, '').replace(/\\\n(?=\n|$)/g, '\n').replace(/\n{3,}/g, '\n\n').trim().replace(/\\$/, '');
  }

  /**
   * One message as Markdown, without its name line: any quote, its words, its code, its files
   * and its reactions.
   * @param {object} message message-log.js's stored message
   * @param {object} options
   * @param {object} options.richText rich-text.js, for its reply marker
   * @param {string} [options.timeZone] unused here; kept so callers pass one set of options
   * @returns {string}
   */
  static bodyMarkdown(message, { richText, timeZone } = {}) {
    const text = ChatExport.TEXTS;
    if (message.deleted) return `_${text.deleted}_`;
    const { reply, html: afterReply } = typeof richText?.extractReplyMarker === 'function'
      ? richText.extractReplyMarker(message.body) : { reply: null, html: String(message.body ?? '') };
    const { items, html: afterFiles } = FilesMarker.extract(afterReply);
    const { language, code, html } = CodeBlocks.extractMarker(afterFiles);
    const parts = [];
    if (reply) parts.push(`> ${text.replyingTo.replace('{name}', escapeText(reply.sender || '…'))} ${escapeText(reply.excerpt || '')}`.trimEnd());
    const words = ChatExport.htmlToMarkdown(html);
    if (words) parts.push(words);
    if (code !== null) parts.push(`${ChatExport.#fence(code)}${language}\n${code}\n${ChatExport.#fence(code)}`);
    if (message.image) parts.push(text.image);
    if (items.length) {
      parts.push(items.map(item => (item.type === 'folder'
        ? `- 📁 ${escapeText(item.path)}/ (${SharedFiles.countFiles(item.count)}, ${SharedFiles.formatBytes(item.size)})`
        : `- 📎 ${escapeText(item.path)} (${SharedFiles.formatBytes(item.size)})`)).join('\n'));
    }
    const reactions = (message.reactions || [])
      .map(entry => {
        const kind = Reactions.KINDS.find(each => each.key === entry.reaction);
        return kind && entry.people?.length ? `${kind.emoji} ${entry.people.length}` : '';
      })
      .filter(Boolean);
    if (reactions.length) parts.push(reactions.join(' · '));
    return parts.join('\n\n');
  }

  /**
   * A whole conversation (or a thread: pass its parent and replies) as a Markdown file.
   * A reply kept in its thread follows the message it answers, indented as a quote.
   * @param {object} options
   * @param {string} options.title the conversation's name, or "Thread in …"
   * @param {Array<object>} options.messages message-log.js's stored messages, oldest first
   * @param {object} options.richText rich-text.js
   * @param {Date} [options.exportedAt]
   * @param {string} [options.timeZone] for every date and time (tests pin it)
   * @param {Function} [options.noteFor] noteFor(message) gives a one-line note for a message the
   *   page draws as one (task notes); null for an ordinary message
   * @returns {string}
   */
  static toMarkdown({ title, messages, richText, exportedAt = new Date(), timeZone, noteFor = () => null }) {
    const text = ChatExport.TEXTS;
    const list = (messages || []).filter(Boolean);
    const shown = new Set(list.map(message => String(message.id)));
    const keptInThread = message => Boolean(message.threadOf) && !message.alsoToChannel && shown.has(String(message.threadOf));
    const replies = new Map();
    list.filter(keptInThread).forEach(message => {
      const key = String(message.threadOf);
      if (!replies.has(key)) replies.set(key, []);
      replies.get(key).push(message);
    });
    const count = list.filter(message => !ChatExport.#isNote(message, noteFor)).length;
    const lines = [
      `# ${escapeText(title || 'Conversation')}`,
      '',
      `_${text.exported.replace('{date}', ChatExport.#date(exportedAt, timeZone, false))
        .replace('{count}', count === 1 ? text.oneMessage : text.manyMessages.replace('{count}', count))}_`,
    ];
    let day = null;
    list.filter(message => !keptInThread(message)).forEach(message => {
      const thisDay = ChatExport.#date(message.sentAt, timeZone, false);
      if (thisDay && thisDay !== day) {
        day = thisDay;
        lines.push('', `## ${thisDay}`);
      }
      lines.push('', ChatExport.#entry(message, { richText, timeZone, noteFor }));
      (replies.get(String(message.id)) || []).forEach(reply => {
        lines.push('', ChatExport.#entry(reply, { richText, timeZone, noteFor, inThread: true })
          .split('\n').map(line => (line ? `> ${line}` : '>')).join('\n'));
      });
    });
    return `${lines.join('\n')}\n`;
  }

  /**
   * A file name for the export: the title in lowercase words, then the date.
   * @param {string} title
   * @param {Date} [date]
   * @returns {string} such as team-turing-2026-12-17.md
   */
  static fileName(title, date = new Date()) {
    const slug = String(title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    const pad = number => String(number).padStart(2, '0');
    return `${slug || 'conversation'}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.md`;
  }

  // A name line and the message, or a note's one line.
  static #entry(message, { richText, timeZone, noteFor, inThread = false }) {
    const text = ChatExport.TEXTS;
    const name = escapeText(message.isSelf ? text.you : (message.senderName || 'Someone'));
    const note = ChatExport.#note(message, name, noteFor);
    if (note) return `_${note}_`;
    const time = ChatExport.#time(message.sentAt, timeZone);
    const head = `**${name}**${time ? ` · ${time}` : ''}${inThread ? ` · ${text.threadReply}` : ''}${message.edited && !message.deleted ? ` _${text.edited}_` : ''}`;
    const body = ChatExport.bodyMarkdown(message, { richText, timeZone });
    return body ? `${head}\n\n${body}` : head;
  }

  static #isNote(message, noteFor) {
    return Boolean(message.pinNote || message.callNote || noteFor(message) || (!message.deleted && CallRecord.parse(message.body)));
  }

  static #note(message, name, noteFor) {
    const text = ChatExport.TEXTS;
    const custom = noteFor(message);
    if (custom) return custom;
    if (message.pinNote) return (message.pinNote.action === 'unpin' ? text.unpinned : text.pinned).replace('{name}', name);
    const call = message.callNote || (message.deleted ? null : CallRecord.parse(message.body));
    if (!call) return null;
    if (call.kind === 'started') return text.callStarted.replace('{name}', name);
    const minutes = CallRecord.minutes(call);
    return minutes === null ? text.callEnded : `${text.callEnded} · ${text.minutes.replace('{count}', minutes)}`;
  }

  // A fence longer than any run of backticks in the code, so the code can't close it.
  static #fence(code) {
    const longest = Math.max(2, ...(String(code).match(/`+/g) || []).map(run => run.length));
    return '`'.repeat(longest + 1);
  }

  static #date(value, timeZone, withTime) {
    const when = value ? new Date(value) : null;
    if (!when || Number.isNaN(when.getTime())) return '';
    return when.toLocaleString('en-US', {
      timeZone, weekday: withTime ? undefined : 'long', month: 'short', day: 'numeric', year: 'numeric',
      ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
    });
  }

  static #time(value, timeZone) {
    const when = value ? new Date(value) : null;
    if (!when || Number.isNaN(when.getTime())) return '';
    return when.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  }
}
