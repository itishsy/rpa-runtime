const { execFile } = require('child_process')
const http = require('http')
const https = require('https')

function requestJson(url, method = 'POST', body, token, form = false, options = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? '' : form ? new URLSearchParams(body).toString() : JSON.stringify(body)
    const req = (url.startsWith('https:') ? https : http).request(url, {
      method, timeout: options.timeoutMs || 20000, headers: {
        Accept: 'application/json', 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk; if (text.length > 8 * 1024 * 1024) req.destroy(new Error('设备响应过大')) })
      res.on('error', reject)
      res.on('end', () => {
        try {
          let value
          try { value = JSON.parse(text) } catch (_) {
            if (res.statusCode === 401 || res.statusCode === 403) value = {}
            else throw new Error(`接口 ${new URL(url).pathname} 返回的内容不是 JSON（HTTP ${res.statusCode}）`)
          }
          if (res.statusCode < 200 || res.statusCode >= 300 || (value.code != null && ![0, 200].includes(Number(value.code)))) {
            const code = Number(value.code || res.statusCode)
            const reason = value.message || value.msg || value.error_description || value.error ||
              (typeof value.data === 'string' ? value.data : '') ||
              (code === 401 ? '认证被拒绝：Token 无效或该账号没有此接口权限' : code === 403 ? '该账号没有此接口权限' : '服务请求失败')
            const authDiagnostic = code === 401 || res.statusCode === 401
              ? ` [HTTP ${res.statusCode}；业务码 ${/^\d+$/.test(String(value.code)) ? value.code : '未提供'}；Authorization ${token ? '已发送' : '未发送'}；单点登录跳转 ${typeof value.loginUrl === 'string' && value.loginUrl ? '服务端已要求' : '未提供'}]` : ''
            const failure = new Error(`接口 ${new URL(url).pathname} 请求失败（${code}）：${String(reason).slice(0, 300)}${authDiagnostic}`)
            failure.statusCode = res.statusCode
            failure.businessCode = value.code
            failure.rejected = true
            throw failure
          }
          resolve(value)
        } catch (e) { reject(e instanceof SyntaxError ? new Error('服务返回的内容不是 JSON') : e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('设备请求超时')))
    req.on('error', reject)
    req.end(payload)
  })
}

function validateDevice(row) {
  for (const field of ['hostIpAddress', 'daemonIpAddress']) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(String(row[field] || ''))) throw new Error('设备主机地址无效')
  }
  if (!/^[\d]+-[\d]+(?:\.[\d]+)*$/.test(String(row.busId || ''))) throw new Error('设备 busId 无效')
  if (!Number.isInteger(Number(row.daemonPort)) || Number(row.daemonPort) < 1 || Number(row.daemonPort) > 65535) throw new Error('设备服务端口无效')
}

function parsePorts(output) {
  const result = []
  for (const block of String(output).split(/(?=^\s*Port\s+\d+:)/mi)) {
    const port = block.match(/^\s*Port\s+(\d+):/mi)
    if (!port) continue
    const remote = block.match(/usbip:\/\/([^\s/:]+)(?::\d+)?\/([\d]+-[\d]+(?:\.[\d]+)*)/i)
    result.push({ port: String(Number(port[1])), host: remote ? remote[1] : '', busId: remote ? remote[2] : '' })
  }
  if (output.trim() && !result.length && !/no (?:imported |attached )?devices|no ports|imported usb devices|usbip port/i.test(output)) throw new Error('无法识别 usbip port 输出，请检查 usbip 客户端版本')
  return result
}

function runUsbip(args) {
  return new Promise((resolve, reject) => {
    execFile('usbip.exe', args, { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(error.code === 'ENOENT' ? '未找到 usbip.exe，请安装 USB/IP 客户端及驱动，并加入 PATH' : `usbip 执行失败：${String(stderr || stdout || error.message).slice(0, 500)}`))
      resolve(stdout || '')
    })
  })
}
module.exports = { requestJson, validateDevice, parsePorts, runUsbip }
