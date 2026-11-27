'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

module.exports = async ({ appOutDir }) => {
  const file = path.join(appOutDir, 'resources', 'frp', 'frpc.exe');
  let contents;
  try { contents = await fs.readFile(file); }
  catch (error) {
    throw new Error('打包缺少 resources/frp/frpc.exe。请将官方 FRP 0.55.1 Windows x64 客户端放在 vendor/frp/frpc.exe。', { cause: error });
  }
  const hash = createHash('sha256').update(contents).digest('hex');
  if (hash !== 'e45e1eff99bacf90d595cefa07bd0aa7d805b1a4c3b32b7406b77b3a3a689301') {
    throw new Error('打包的 frpc.exe 未通过官方版本的 SHA-256 校验');
  }
};
