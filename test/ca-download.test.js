'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fixture } = require('./helpers');
const { downloadAnonymous } = require('../src/ca-manager');
const bytes = Buffer.from('verified installer bytes');
const digest = createHash('sha256').update(bytes).digest('hex');
const url = 'https://official.example/driver.zip';
test('CA提前结束自动续传，Chromium错误时切换下载实现，最后验证SHA', async t => {
  const { directory } = await fixture(t); const target = path.join(directory, 'ca.zip'); const cut = 7;
  let primary = 0, fallback = 0;
  await downloadAnonymous(url, target, { sha256: digest,
    fetchImpl: async (_url, options) => { primary++; assert.equal(options.headers, undefined); return new Response(bytes.subarray(0,cut), { headers: { 'content-length': String(bytes.length) } }); },
    fallbackFetchImpl: async (_url, options) => { fallback++; assert.deepEqual(options.headers, { Range: `bytes=${cut}-` }); return new Response(bytes.subarray(cut), { status: 206, headers: { 'content-range': `bytes ${cut}-${bytes.length-1}/${bytes.length}`, 'content-length': String(bytes.length-cut) } }); }
  });
  assert.deepEqual(await fs.readFile(target), bytes); assert.equal(primary, 1); assert.equal(fallback, 1);
  await assert.rejects(fs.access(target+'.download'), /ENOENT/);
});
test('CA服务端忽略Range时重头覆盖，错误Content-Length只能由完整SHA确认', async t => {
  const { directory } = await fixture(t); const target = path.join(directory, 'ca.zip');
  await fs.writeFile(target+'.download', bytes.subarray(0,5));
  await downloadAnonymous(url, target, { sha256: digest, fetchImpl: async (_url, options) => {
    assert.equal(options.headers.Range, 'bytes=5-'); return new Response(bytes, { headers: { 'content-length': '99999' } });
  } });
  assert.deepEqual(await fs.readFile(target), bytes);
});
test('CA下载连续网络错误保留断点，下次继续；不会替换原文件', async t => {
  const { directory } = await fixture(t); const target = path.join(directory, 'ca.zip');
  await fs.writeFile(target, 'old'); await fs.writeFile(target+'.download', bytes.subarray(0,4)); let calls = 0;
  const failed = async () => { calls++; throw Error('net::ERR_CONTENT_LENGTH_MISMATCH'); };
  await assert.rejects(downloadAnonymous(url,target,{sha256:digest,fetchImpl:failed,fallbackFetchImpl:failed}),/自动重试/);
  assert.equal(calls, 4); assert.equal(await fs.readFile(target,'utf8'),'old'); assert.deepEqual(await fs.readFile(target+'.download'), bytes.subarray(0,4));
  await downloadAnonymous(url,target,{sha256:digest,fetchImpl:async()=>new Response(bytes.subarray(4),{status:206,headers:{'content-range':`bytes 4-${bytes.length-1}/${bytes.length}`}})});
  assert.deepEqual(await fs.readFile(target), bytes);
});
test('CA校验不匹配不会进入正式缓存，非法续传范围会丢弃断点', async t => {
  const { directory } = await fixture(t); const target = path.join(directory, 'ca.zip');
  const wrong = async()=>new Response('different installer');
  await assert.rejects(downloadAnonymous(url,target,{sha256:digest,fetchImpl:wrong,fallbackFetchImpl:wrong}),/SHA-256/);
  await assert.rejects(fs.access(target),/ENOENT/);
  await fs.writeFile(target+'.download', bytes.subarray(0,4));
  await downloadAnonymous(url,target,{sha256:digest,fetchImpl:async()=>new Response('wrong range',{status:206,headers:{'content-range':'bytes 0-10/24'}}),fallbackFetchImpl:async(_url,options)=>{assert.equal(options.headers,undefined);return new Response(bytes);}});
  assert.deepEqual(await fs.readFile(target), bytes);
});
