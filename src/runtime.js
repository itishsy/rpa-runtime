'use strict';

const { exists, safePath } = require('./files');

const STATUS = { New: 0, Runnable: 1, Running: 2, Closed: 3, RobotError: 4, ClientError: 5, Upgrading: 6, UpgradeFailed: 7 };

class Runtime {
  constructor(config, api, windows, logger, changed = () => {}) {
    Object.assign(this, { config, api, windows, logger, changed });
    this.status = 'Closed'; this.desired = false; this.failures = 0; this.restarts = 0; this.startedAt = null;
  }
  setStatus(status) { this.status = status; this.changed(); }
  async probe() {
    const result = await this.api.request('/api/robot/start/status', { local: true });
    const value = Number(result);
    if (![0, 1, 2].includes(value) || result === '') throw new Error('机器人返回了无法识别的状态');
    return value;
  }
  async start() {
    if (!(await exists(await safePath(this.config.settings.workPath, 'startup.bat')))) throw new Error('未找到 startup.bat，请先完成安装');
    if (!this.config.executorToken) throw new Error('请先选择执行器平台账号');
    let alive = false, current = 0;
    try { current = await this.probe(); alive = true; } catch {}
    this.desired = true;
    await this.config.syncRuntime();
    if (!alive) await this.windows.start();
    this.failures = 0; this.startedAt = Date.now(); this.setStatus(alive ? current === 1 ? 'Running' : 'Runnable' : 'New');
    this.logger.info(alive ? '已连接正在运行的机器人' : '已发送机器人启动请求，等待服务就绪');
  }
  async stop() {
    await this.windows.stop();
    let stillAlive = false;
    try { await this.probe(); stillAlive = true; } catch {}
    if (stillAlive) throw new Error('机器人服务仍在运行，请确认进程属于当前工作目录，并检查管理员权限');
    this.desired = false;
    this.startedAt = null; this.failures = 0; this.setStatus('Closed');
    this.logger.info('机器人已停止');
  }
  async restart() { await this.stop(); await this.start(); }
  async health({ allowRecovery = true } = {}) {
    if (['Upgrading', 'UpgradeFailed'].includes(this.status)) return;
    if (!this.desired && this.status === 'Closed') return;
    try {
      const value = await this.probe();
      this.failures = 0;
      if (value === 2) {
        if (allowRecovery && this.desired) { this.logger.info('机器人请求重启'); await this.restart(); }
        return;
      }
      this.setStatus(value === 1 ? 'Running' : 'Runnable');
    } catch (error) {
      this.failures++;
      this.setStatus('RobotError');
      if (allowRecovery && this.desired && this.failures >= this.config.settings.failureThreshold) {
        if (this.restarts >= this.config.settings.maxRestarts) {
          this.desired = false;
          this.logger.error('自动重启次数已达上限，请检查日志后手动启动');
        } else {
          this.restarts++;
          this.logger.warn(`健康检查连续失败，正在进行第 ${this.restarts} 次自动重启`);
          await this.restart();
        }
      }
      this.changed();
    }
  }
}

module.exports = { Runtime, STATUS };
