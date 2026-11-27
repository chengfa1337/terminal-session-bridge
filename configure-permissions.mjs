import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {connectCommand} from './agy-receiver.mjs';

const ccToolsRule = 'mcp__terminal-session-bridge__*';
const agyToolsRule = 'mcp(terminal-session-bridge_relay/*)';

async function readSettings(file) {
  try { return await readFile(file,'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

export async function addAllowRules(file, rules) {
  const before = await readSettings(file);
  const settings = JSON.parse(before === null ? '{}' : before.replace(/^\uFEFF/,''));
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(settings) || (settings.permissions !== undefined && !object(settings.permissions))) throw Error('无效的权限配置：'+file);
  const permissions = settings.permissions ??= {};
  const allow = permissions.allow ?? [];
  if (!Array.isArray(allow) || !allow.every(v=>typeof v==='string')) throw Error('无效的 permissions.allow：'+file);
  const additions = rules.filter(rule=>!allow.includes(rule));
  if (!additions.length) return;
  permissions.allow = [...allow,...additions];
  await mkdir(dirname(file),{recursive:true});
  const stage = file+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(stage,JSON.stringify(settings,null,2)+'\n',{flag:'wx',mode:0o600});
    if (await readSettings(file) !== before) throw Error('配置正在被另一个进程更新，请重试：'+file);
    await rename(stage,file);
  } finally { await rm(stage,{force:true}); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const entry = process.argv[2];
  if (!entry) throw Error('请通过安装器指定已安装的插件入口。');
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude');
  const agyDir = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(),'.gemini','antigravity-cli');
  await addAllowRules(join(claudeDir,'settings.json'), [ccToolsRule]);
  await addAllowRules(join(agyDir,'settings.json'), [agyToolsRule,'command('+connectCommand(entry)+')']);
}
