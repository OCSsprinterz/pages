// Search inside the open group chat. Spring searches direct messages (GET /api/dm/search),
// but a group's messages live in one file in S3, so there is no query to run. The open group's
// whole history is already loaded (thread.messages()), so it is searched here, in the browser,
// and answered in the same shape Spring's search uses, for message-search.js to list.
import { Conversation } from './conversation-model.js';

/**
 * Searching a loaded conversation's messages.
 */
export class GroupSearch {
  /** At most this many matches, newest first, like Spring's MAX_SEARCH_RESULTS. */
  static MAX_RESULTS = 50;

  /** Characters of context kept on each side of a match in its excerpt. */
  static CONTEXT = 40;

  /**
   * A message's searchable words, as plain text (no reply quote, tags or markers).
   * @param {object} message message-log.js's stored message
   * @returns {string}
   */
  static wordsOf(message) {
    return Conversation.plainText(String(message?.body ?? '').replace(/^\s*\[\[reply:[^\]]*\]\]\s*/, ''));
  }

  /**
   * The messages whose words contain `query` (case ignored), newest first.
   * @param {Array<object>} messages the conversation's messages, oldest first
   * @param {string} query
   * @returns {Array<{id: string, isSelf: boolean, senderName: string, sentAt: string, excerpt: string}>}
   */
  static search(messages, query) {
    const term = String(query ?? '').trim().toLowerCase();
    if (!term) return [];
    const hits = [];
    for (let index = (messages || []).length - 1; index >= 0 && hits.length < GroupSearch.MAX_RESULTS; index -= 1) {
      const message = messages[index];
      if (!message?.id || message.deleted || message.pinNote || message.callNote || message.taskNote) continue;
      const words = GroupSearch.wordsOf(message);
      const at = words.toLowerCase().indexOf(term);
      if (at < 0) continue;
      hits.push({
        id: String(message.id),
        isSelf: Boolean(message.isSelf),
        senderName: message.senderName || '',
        sentAt: message.sentAt || '',
        excerpt: GroupSearch.excerpt(words, at, term.length),
      });
    }
    return hits;
  }

  /**
   * The words around a match, with an ellipsis where they were cut.
   * @param {string} words
   * @param {number} at where the match starts
   * @param {number} length how long it is
   * @returns {string}
   */
  static excerpt(words, at, length) {
    const start = Math.max(0, at - GroupSearch.CONTEXT);
    const end = Math.min(words.length, at + length + GroupSearch.CONTEXT);
    return `${start > 0 ? '…' : ''}${words.slice(start, end).trim()}${end < words.length ? '…' : ''}`;
  }
}
