'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { atomicWrite } = require('./config');

function inside(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || /^[a-z]:|^[\\/]/i.test(relative)) throw new Error('只允许工作目录内的相对路径');
  const target = path.resolve(root, relative.replace(/[\\/]/g, path.sep));
  const relation = path.relative(path.resolve(root), target);
  if (!relation || relation.startsWith(`..${path.sep}`) || relation === '..' || path.isAbsolute(relation)) throw new Error('路径超出工作目录');
  return target;
}

async function safePath(root, relative) {
  const target = inside(root, relative);
  let cursor = target;
  const base = path.resolve(root);
  while (true) {
    try { if ((await fs.lstat(cursor)).isSymbolicLink()) throw new Error('工作路径不能经过符号链接或目录联接'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (cursor === base) break;
    cursor = path.dirname(cursor);
  }
  // Check ancestors of the configured root as well.
  while (path.dirname(cursor) !== cursor) {
    cursor = path.dirname(cursor);
    try { if ((await fs.lstat(cursor)).isSymbolicLink()) throw new Error('工作目录不能经过符号链接或目录联接'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return target;
}

async function exists(file) {
  try { await fs.access(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function extract(zipFile, destination) {
  const zip = new AdmZip(zipFile);
  let total = 0;
  for (const entry of zip.getEntries()) {
    inside(destination, entry.entryName.replace(/[\\/]$/, ''));
    const mode = (entry.header.attr >>> 16) & 0xf000;
    if (mode === 0xa000) throw new Error('更新包不能包含符号链接');
    total += entry.header.size;
    if (total > 8 * 1024 ** 3) throw new Error('解压后的更新包超过 8 GB');
  }
  await fs.mkdir(destination, { recursive: true });
  // Each extracted entry was checked against the destination before any writes.
  zip.extractAllTo(destination, true);
}

class Logger {
  constructor(root) { this.root = root; this.recent = []; this.queue = Promise.resolve(); this.onChange = () => {}; }
  log(level, message) {
    const text = String(message).replace(/([?&](?:password|client_secret|access_token)=)[^&\s]+/gi, '$1[已隐藏]').replace(/Bearer\s+[^\s]+/gi, 'Bearer [已隐藏]');
    const item = { time: new Date().toISOString(), level, message: text };
    this.recent.push(item); this.recent = this.recent.slice(-300);
    const file = path.join(this.root, 'logs', 'runtime.log');
    this.queue = this.queue.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `[${item.time}] ${level.toUpperCase()} ${text}\n`);
    }).catch(() => {});
    this.onChange(item);
    return item;
  }
  info(message) { return this.log('info', message); }
  warn(message) { return this.log('warn', message); }
  error(message) { return this.log('error', message); }
}

async function cleanup(root, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const marker = await safePath(root, 'logs/cleanup.json');
  if (await exists(marker)) {
    try { if (JSON.parse(await fs.readFile(marker, 'utf8')).day === day) return 0; } catch {}
  }
  let count = 0;
  async function walk(relative, days) {
    const directory = await safePath(root, relative);
    if (!(await exists(directory))) return;
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      const name = path.join(relative, item.name);
      if (item.isDirectory()) await walk(name, name.replace(/\\/g, '/').includes('cache/webDriver') ? 2 : days);
      else if (item.isFile() && !['robot.log', 'runtime.log', 'cleanup.json'].includes(item.name)) {
        const file = await safePath(root, name);
        if (now.getTime() - (await fs.stat(file)).mtimeMs > days * 86400000) { await fs.unlink(file); count++; }
      }
    }
  }
  const log = await safePath(root, 'logs/runtime.log');
  const backup = await safePath(root, `logs/runtime.${day}.log`);
  if (await exists(log) && !(await exists(backup))) { await fs.copyFile(log, backup); await fs.truncate(log); }
  for (const dir of ['file', 'cache', 'logs']) await walk(dir, 60);
  const updates = await safePath(root, 'upgrade');
  if (await exists(updates)) await fs.rm(updates, { recursive: true, force: true });
  await atomicWrite(marker, JSON.stringify({ day }));
  return count;
}

module.exports = { inside, safePath, exists, extract, Logger, cleanup };
