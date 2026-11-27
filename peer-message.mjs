import { exactId, messageText } from './common.mjs';

import { stripVTControlCharacters } from 'node:util';

const peers = new Map([['cc', 'Claude Code'], ['codex', 'Codex'], ['agy', 'agy']]);

export function incomingMessage({from, client, message_id, message}, recipient) {
  const name = peers.get(client);
  if (!name) throw Error('未知发送端。');
  const id = exactId(from);
  exactId(message_id);
  const body = stripVTControlCharacters(messageText(message)).replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
  const title = '来自 ' + name + ' 的消息';
  // CC's own peer card already shows the sender, and previews the first line.
  // Stock Codex displays peer XML literally. Give it a readable chat block.
  const content = body + '\n\n回信会话 ' + id;
  return {title, text: recipient === 'cc' ? content : title + '\n\n' + content};
}
