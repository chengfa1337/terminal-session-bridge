import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const exec = promisify(execFile);
export const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function exactId(value) {
  if (typeof value !== 'string' || !uuid.test(value) || value.length !== 36) throw Error('请提供完整的原生会话 UUID。');
  return value.toLowerCase();
}
export function messageText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 14000 || value.includes('\0')) {
    throw Error('消息必须为 1 至 14000 个字符的非空文本，且不能含 NUL。');
  }
  return value;
}
export const root = fileURLToPath(new URL('.', import.meta.url));
export async function liveLocks(id, agyParent = 0) {
  let python = 'python.exe';
  try { python = JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8').replace(/^\uFEFF/, '')).python; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const {stdout} = await exec(python, ['-I', '-B', join(root, 'live_sessions.py'), id ? exactId(id) : '-', String(agyParent)],
    {windowsHide: true, timeout: 10000});
  return JSON.parse(stdout);
}
export function codexCaller(meta = {}) {
  let turn = meta['x-codex-turn-metadata'];
  if (typeof turn === 'string') turn = JSON.parse(turn);
  const ids = [turn?.thread_id, meta['openai/threadId'], meta['openai/thread_id'],
    meta['codex/threadId'], meta.codexThreadId, meta.codex_thread_id, meta.threadId,
    meta.thread_id, meta.thread?.id].filter(id => id !== undefined).map(exactId);
  if (new Set(ids).size !== 1) throw Error('Codex 未提供唯一的本次调用会话 ID。');
  return ids[0];
}
