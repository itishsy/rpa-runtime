'use strict';

const fs = require('node:fs/promises');
const { safePath } = require('./files');

const sources = {
  executor: /^(robot|xc\.\d{4}-\d{2}-\d{2})\.log$/,
  runtime: /^runtime(?:\.\d{4}-\d{2}-\d{2})?\.log$/
};
const maxBytes = 512 * 1024;
const maxEntries = 300;

async function selectLogFile(root, source, filename) {
  if (!Object.hasOwn(sources, source)) throw new Error('不支持的日志来源');
  const pattern = sources[source];
  if (filename !== undefined && (typeof filename !== 'string' || !pattern.test(filename))) throw new Error('无效的日志文件');
  const directory = await safePath(root, 'logs');
  const main = source === 'runtime' ? 'runtime.log' : 'robot.log';
  const names = filename ? [filename] : await fs.readdir(directory, { withFileTypes: true }).then(items => [
    main,
    ...items.filter(item => item.isFile() && item.name !== main && pattern.test(item.name)).map(item => item.name).sort().reverse()
  ]).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  let latest = null;
  for (const name of names) {
    const file = await safePath(root, `logs/${name}`);
    const stat = await fs.stat(file).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat?.isFile() || !stat.size) continue;
    if (!latest || stat.mtimeMs > latest.modified) latest = { name, file, modified: stat.mtimeMs };
    if (name !== main) break;
  }
  return latest;
}

function parseLog(text) {
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    const runtime = /^\[([^\]]+)\] (TRACE|DEBUG|INFO|WARN|ERROR) (.*)$/.exec(line);
    const executor = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:[.,]\d+)?) \[[^\]]*\]\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+(.*)$/.exec(line);
    const match = runtime || executor;
    if (match) entries.push({ time: match[1], level: match[2].toLowerCase(), message: match[3] });
    else if (entries.length) entries.at(-1).message += '\n' + line;
    else if (line.trim()) entries.push({ time: '', level: '', message: line });
  }
  return entries.slice(-maxEntries).map(entry => ({ ...entry, message: entry.message.trimEnd() }));
}

async function readLog(root, source) {
  const selected = await selectLogFile(root, source);
  if (!selected) return { filename: '', entries: [] };
  let handle;
  try {
    handle = await fs.open(selected.file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let content = buffer.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
    if (start > 0) content = content.slice(content.indexOf('\n') + 1);
    return { filename: selected.name, entries: parseLog(content) };
  } catch (error) {
    if (error.code === 'ENOENT') return { filename: '', entries: [] };
    throw error;
  } finally { await handle?.close(); }
}

module.exports = { readLog, selectLogFile };
