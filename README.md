# RPA Runtime

设置中已移除Nginx反向代理功能。反向代理由独立的RPA Cloud Proxy管理；Runtime升级时只会清理经私有状态校验确认属于旧版Runtime的代理实例。

后台服务的添加/编辑窗口提供“启用代理”开关：开启后只填写代理地址和连接密钥，服务名称与账号自动读取；关闭后保留原服务名称、SaaS/独立部署地址、账号密码的配置方式。切换开关会保留当前窗口尚未提交的输入。

UKey挂载：通过左侧菜单查询当前云后台账号的UKey，支持关键词查询，以及挂载、续期、断开和重新插拔。该模块不要求停止执行器。本机需预先安装USB/IP客户端及驱动，并将 `usbip.exe` 加入 PATH；设备主机、绑定服务和Hub服务需能从本机访问。

断开确认本机USB/IP连接已移除后，即使远端解绑超时，也会继续请求云后台释放占用。只有云端释放已成功时，界面才显示“已释放，远端待确认”，保留“重试解绑”入口；重新尝试前会查询设备当前占用状态，若已被重新占用，则结束旧清理记录，不操作新连接。远端未确认不会被当作完全解绑成功。

挂载依次申请云端占用、绑定远端设备、连接本机USB/IP端口。断开仅处理所选设备的本机端口。本机挂载记录保存在用户数据目录的 `ukey-mounts.json`，关闭客户端后保留；失败的回滚可通过“本机挂载记录”中的“断开”重试。当前云后台账号通过 Agent、IDE 或执行器占用的 UKey，也可续期、断开及重新插拔；操作前会重新核对云端使用人，恢复清理过程会保存为可重试的本机记录。重新插拔会先释放所选连接，完成后需重新挂载。过期占用显示为“占用已超时”，仍按实际使用人核对操作权限。

**RPA Runtime** 是对 `svn` 中 C# 客户端已实现功能的 Electron 重写，面向 Windows x64。机器人仍由既有 Java JAR 与 `startup.bat` 执行，RPA Runtime 负责部署、进程管理、状态检测和维护。

## 启动与构建

Windows 下可直接双击本目录的 `build-exe.bat` 打包。脚本检查 Node.js 版本，按锁文件安装完整依赖，执行语法检查及自动测试，再生成 EXE 安装包。首次构建需要联网下载依赖和打包工具；失败时窗口保留错误信息。

```powershell
.\build-exe.bat                         # 安装依赖、校验、打包，结束后暂停
.\build-exe.bat --skip-install          # 已安装依赖时跳过 npm ci
.\build-exe.bat --skip-install --no-pause # 自动化调用，返回构建退出码
```

使用 Node.js **22.12 或更高版本**，在本目录执行：

```powershell
npm ci
npm start
```

Electron 45 的运行时通过本项目的 `postinstall` 下载。内网环境可配置 `ELECTRON_MIRROR`；如果首次下载中断，重新执行 `npm run postinstall`。

```powershell
npm run check       # JavaScript 语法检查
npm test            # 本地 HTTP 服务驱动的功能及回归测试
npm run test:ui     # 启动真实 Electron，使用隔离临时目录进行界面验证
npm run test:windows # 临时目录中的真实 Windows 批处理启动与进程停止验证
npm run pack        # 生成可直接运行的 Windows 程序目录
npm run dist        # 生成 NSIS Windows x64 安装包
npm run test:packaged # 验证 dist/win-unpacked 中的打包程序
```

安装包输出到 `dist/rpa-runtime-1.2.26-setup.exe`。开发模式不修改系统开机启动项，也不生成指向 Electron 开发程序的桌面快捷方式；这两项在打包安装版生效。

如果旧客户端正从 `dist/win-unpacked` 运行并锁定目录，可使用独立输出目录构建：

```powershell
npm run dist -- --config.directories.output=dist/1.2.26
$env:RPA_RUNTIME_PACKAGED_EXE = "$PWD/dist/1.2.26/win-unpacked/rpa-runtime.exe"
npm run test:packaged
```

首次使用：在「设置」填写客户端服务端地址、机器码并登录服务端，进入「安装与更新」部署环境；在「设置 → RPA云后台服务」添加业务平台账号，保存后点击右上角云服务账号，选择账号并点击“切换并运行”，将所选平台凭据应用到执行器并启动。切换使用前先退出旧 C# 客户端，避免两个客户端同时管理同一机器人。

## 客户端服务端与执行器平台

| 配置 | 用途 | 凭据存储 |
| --- | --- | --- |
| 设置 → 客户端服务端地址 | 版本检测、组件下载与升级、客户端心跳、设备认证和诊断日志上传 | 服务端 Token 独立加密保存在 `service-session.json` |
| 设置 → RPA云后台服务 → 平台 URL、账号和 Token | 选中账号后写入执行器 `application.properties` 的 `rpa.server`、`rpa.token`，并同步客户及账号标识 | 平台凭据加密保存在 `platform-accounts.json` |

切换平台只修改执行器配置，不改变设置里的服务端地址或服务端登录。普通配置同步不会用管理服务地址覆盖执行器 `rpa.server`。心跳、版本和下载请求始终使用客户端服务端地址及其独立 Token；本机执行器接口使用执行器 Token。

修改或退出客户端服务端连接、服务端认证失效均不清除平台 Token，也不停止执行器。未选择执行器账号时，已登录的客户端仍可发送心跳、安装组件和检查版本。升级后请在设置中确认客户端服务端地址并单独登录，不会把原共享配置中的平台 Token 迁移为服务端 Token。

## 多平台账号管理

RPA云后台服务账号管理移植自 `rpa-agent`：可新增、编辑、删除多个平台账号，同一 URL 可以重复，平台名称和登录账号分别唯一。编辑时密码留空保留原密码，支持明确清除已保存密码。

- 保存账号会自动登录，按账号独立缓存 Token；仅登录备用账号不会切换当前运行环境。
- 切换前校验缓存 Token，过期或被拒绝时用已保存密码重新登录。目标账号验证失败时，原账号继续运行；客户端设备认证由设置中的管理服务端独立处理。
- 一个本机机器人同时使用一个平台账号。确认切换后停止原机器人，将平台 URL、Token、账号 ID、客户信息写入共享配置，再启动新上下文。
- 机器人执行任务、启动中或更新中不能切换。更新当前账号的凭据或删除当前账号前需先停止机器人；修改备用账号不影响当前任务。
- 列表分别显示登录状态和本机运行状态（就绪、执行中、已停止、异常等）。顶部及运行概览显示当前平台与账号，提供手动刷新状态。
- 当前账号、凭据和选择会跨客户端重启保存；退出登录会停止机器人、清除当前 Token 与选择，账号记录及加密密码仍可继续使用。
- 切换过程中的配置或启动失败会尝试恢复原账号；恢复失败会明确报告错误，不将失败状态显示为已切换成功。

账号密码和缓存 Token 使用 Electron `safeStorage`（Windows 用户凭据加密）保存在用户数据目录的 `platform-accounts.json`。渲染进程只能获得账号摘要和状态，无法读取密码或 Token。首次使用会将已有共享配置中的登录 Token 纳入账号列表，原配置没有记录用户名时，编辑该账号补齐用户名和密码即可。

新的平台账号采用与 `rpa-agent` 相同的 `client_id=rpa` 授权以及 AES-128-ECB/PKCS7 密码传输协议；平台登录响应应包含 `access_token`、`custId`、`custName`。设置中的客户端服务端登录采用 `rpa_console` 协议，凭据独立保存。

## 功能范围

| 功能 | 实现内容 |
| --- | --- |
| 登录认证 | 客户端服务端与执行器平台独立登录；服务端使用机器码认证；管理 Token 失效不停止执行器 |
| 环境安装 | 拉取服务端安装清单、下载解压、可选覆盖、组件安装、安装登记、桌面快捷方式与开机启动 |
| 启停管理 | 执行工作目录的 `startup.bat`，启动、停止和重启，识别目录内的机器人进程及子进程 |
| 健康检查 | 默认每 10 秒查询本机状态，识别空闲/执行中/请求重启，连续失败后有限次数恢复 |
| 心跳与远程维护 | 上报机器码、状态、版本、CPU/内存信息；接收启动、停止、重启、清理浏览器、清理数据库、诊断文件上传指令 |
| 组件更新 | 默认每 60 秒检查版本，机器人空闲时下载替换；临时下载、可选 SHA-256 校验、文件及版本写入失败回滚 |
| 本机运维 | 系统托盘、单实例、版本信息、工作目录与日志目录、浏览器清理、U 盾辅助程序启动 |
| 配置与日志 | 兼容 `application.properties`、实时日志/筛选/导出、每日归档、历史文件与升级缓存清理 |

USB 端口绑定、激活、设备变更均已按要求移除。旧的空执行器窗口、挂载 Usbserver 空实现、未接通的 CA 升级和数据库异常检测也没有迁入。

默认清理规则：`file`、`cache`、`logs` 中超过 60 天未修改的文件；`cache/webDriver` 中超过 2 天未修改的文件；保留 `robot.log` 与当前运行端日志。自动清理在本地时间凌晨 1 点、更新检查完成后执行，每天最多一次。「运维工具」也可手动触发。

## 配置兼容

首次启动读取以下旧配置文件，之后以 RPA Runtime 自己的设置为准：

```text
C:\Program Files\rpa\rpa.init       机器码
C:\Program Files\rpa\server.init    服务端 API 根地址
C:\Program Files\rpa\workpath.init  机器人工作目录
```

默认工作目录：`D:\seebon\rpa`，默认机器人服务端口：`9090`。缺少机器码时可在设置中手动填写服务端分配的值。

- 运行端设置：Electron 用户数据目录中的 `settings.json`（通常位于 `%APPDATA%\rpa-runtime`）。
- 机器人共享配置：`<workPath>/application.properties`，保留已有自定义配置项。
- 运行端事件日志：`<workPath>/logs/runtime.log`。
- 机器人进程日志：由既有 `startup.bat` 管理，通常在 `<workPath>/logs`。
- 平台账号及加密凭据：用户数据目录中的 `platform-accounts.json`；当前账号 ID 保存在 `settings.json` 的 `activePlatformId` 中。
- 客户端管理服务端凭据：用户数据目录中的 `service-session.json`，与服务端 URL 绑定，不写入执行器 properties。
- 界面不暴露密码或令牌；机器人所需的当前账号令牌按现有协议保存在共享 properties 文件。

## 服务端接口约定

客户端管理接口沿用 `svn/Constant.cs` 对应的协议，均使用 POST，地址来自设置中的客户端服务端地址。通常返回 `{ "code": 200, "data": ... }`；除登录外，请求携带独立的管理服务端 Bearer 令牌。

| 路径（相对于 API 根地址） | 用途 |
| --- | --- |
| `/oauth/token` | 管理服务端使用 `client_id=rpa_console`；其余参数为 `client_secret=123`、`grant_type=password`、`username`、`password` |
| `/robot/client/check?machineCode=...` | 认证与安装登记，data 为 `1` 表示通过 |
| `/robot/client/install/dirs` | 安装清单，逗号分隔字符串或字符串数组 |
| `/robot/download/{relativePath}` | 安装文件下载 |
| `/robot/client/latest/{component}?version=...` | 查询最新组件 metadata |
| `/robot/client/heartbeat?machineCode=...&status=...&info=...` | 心跳，上报资源信息并获取维护指令 |
| `/robot/client/log` | multipart 文件上传，字段名 `file` |

本机接口为 `http://127.0.0.1:<port>/api/robot/start/status`，返回 `0` 空闲、`1` 执行中、`2` 请求重启。

心跳状态值与旧版兼容：`New=0`、`Runnable=1`、`Running=2`、`Closed=3`、`RobotError=4`、`ClientError=5`、`Upgrading=6`、`UpgradeFailed=7`。

支持的心跳指令：`start`、`stop`、`restart`、`clearDriver`、`cleandb`、`file=logs/robot.log`。文件上传仅允许工作目录内不经过符号链接/目录联接的相对路径，单文件不超过 100 MB；配置及证书文件不可上传。不会执行服务端返回的任意 Shell 命令。

### 发布组件更新

组件 metadata 示例（放在标准响应的 `data` 中）：

```json
{
  "version": "1.2.26",
  "fileName": "rpa-runtime-1.2.26-setup.exe",
  "fileUrl": "https://downloads.example.com/rpa-runtime-1.2.26-setup.exe",
  "sha256": "可选的文件 SHA-256 十六进制摘要",
  "comment": "更新说明"
}
```

**Electron 客户端使用新组件名 `rpa-runtime`。** 服务端须发布本项目生成的 NSIS 安装包。旧的 `rpa-client.exe` 属于 C# 客户端，不兼容；运行端会拒绝将其安装为自身更新。服务端尚未发布该组件时，可返回 404，其他机器人组件仍可检查和更新。开发模式不执行自身安装更新。

其他组件名保持兼容：

```text
rpa-robot       → rpa-robot-0.0.1.jar
rpa-robot-hub   → rpa-robot-hub-0.0.1.jar
jre            → 解压后的 bin、lib 放入工作目录根部
tpl, python, opencv, libs → 解压到同名目录
chrome, chrome-plugins, 360SE, firefox → 解压到 browser/<component>
```

JRE 压缩包须直接包含 `bin/java.exe` 和 `lib`，其他 ZIP 须直接包含组件目录下的内容。更新 metadata 的 `fileUrl` 支持普通下载和带签名的 OSS URL；跨源下载不会附带服务端令牌。不要在安装清单中发布旧客户端的 EXE；客户端会跳过 `robot.exe`、`rpa-client.exe` 以及共享配置文件。

自身更新下载完成后会停止机器人并退出，由独立辅助进程等待当前客户端退出、执行 NSIS 静默安装，再重新打开新版本。安装失败时会尝试重新打开原客户端，并在启动后显示失败原因。

## 目录结构

```text
electron/   Electron 主进程、托盘、对话框、受限 IPC、preload
src/        配置、HTTP、Windows 进程、机器人状态、安装更新、维护调度
renderer/   本地静态界面，无构建步骤、无远程脚本
assets/     应用图标
test/       本地模拟服务与功能回归测试
scripts/    语法检查、真实 Electron 界面验证、图标生成
```

界面使用 `contextIsolation`、沙盒和 CSP；只有白名单操作可通过 preload 调用主进程。[Electron 官方说明](https://www.electronjs.org/docs/latest/tutorial/context-isolation/)

自动测试使用临时工作目录与本地模拟服务，不连接真实业务服务器。真实业务服务、CA/U 盾工具、管理员权限启动与生产 JAR 的联调需在有对应环境的执行机上完成。

账号维护统一位于「设置 → RPA云后台服务」。运行概览提供启动、停止和重启；云服务账号通过右上角切换。

## Agent 远程接管（1.2.4）

RPA Runtime 新增 Agent 接管接口，默认关闭。它由 Runtime 自己停止并重启工作目录内的执行器，将 `developer.auto.task`、`developer.auto.sync` 设为 `off`，并持久保留调试模式；正常启动、配置保存和健康恢复不会重新开启生产任务。接管期间暂停自动升级。

配置方式：

1. 在远端工作目录 `application.properties` 中配置至少 16 位的 `rpa.debug.access-token`，或给 Runtime 进程配置环境变量 `RPA_DEBUG_ACCESS_TOKEN`。此令牌与 Agent 中的执行器调试令牌一致。
2. Runtime 设置中开启“允许 Agent 远程接管”，接管端口默认 `19090`；机器识别码需与监控任务中的设备编号一致。允许 Agent 所在机器访问此端口。
3. Agent 执行器管理配置远程执行器地址和调试令牌。Runtime 地址可单独填写；不填写时使用执行器同主机的 `19090` 端口。
4. Agent 在任务监控点击“Agent接管”。设备和流程明确时自动继续；流程不明确或缺少设备编号时先选择并核对执行器。执行器正在执行业务时拒绝切换，等待空闲后重试。
5. 完成调试后，在 Runtime 的“运维工具”点击“恢复生产模式”。关闭 Agent 不会自动恢复生产，避免审阅补丁期间又开始自动任务。

接口使用 `X-RPA-Debug-Token` 鉴权：`GET /api/agent/status` 查询设备与模式，`POST /api/agent/takeover` 接受 `requestId / machineCode / appCode / taskCode / flowCode`。接管请求幂等；相同请求不会重复重启，失败或超时不会报告成功。启动失败时保持调试隔离并要求人工在 Runtime 核对。不同接管请求不能覆盖已有接管。

验收均使用临时目录、模拟机器人及本地 HTTP 服务，不控制生产设备。新版包输出 `dist/agent-takeover-installer`。

打包备注：当前环境对 Electron 45 可执行文件的 ASAR 资源原位更新持续返回文件写入错误。本次发布采用 Electron 支持的 `resources/app` 目录布局（打包参数 `--config.asar=false`），不修改鉴权、数据加密或业务行为。安装包路径为 `dist/agent-takeover-installer/rpa-runtime-1.2.15-setup.exe`，目录版与安装包所含程序均经过隔离 UI 验证，源码逐文件一致性记录位于 `artifacts/takeover-package-check.json`。

添加RPA云后台服务时选择 SaaS 或独立部署：SaaS 默认地址为 https://rpa.seebon.com/api；独立部署需填写地址。旧账号保留原地址，默认云地址识别为 SaaS，其他地址识别为独立部署。

应用图标源图为 assets/app-source.png，使用 scripts/create-icon.ps1 生成 app.png 和包含 16、20、24、32、48、64、128、256 像素的 app.ico。窗口、托盘、安装程序与侧栏统一使用新版图标。

## CA驱动管理

新增独立CA驱动管理模块，列表显示地区、适用系统、官方地址、自动安装能力、安装状态及安装/卸载操作。支持多个地区、一个地区多个组件、ZIP双层校验、按序安装、逆序卸载、残留复查、清单导入导出和需重启提示。已接入青岛住房公积金官方SDCA.zip；青岛驱动已启用安装及卸载向导自动确认，自动选择稍后重启；未知步骤暂停，不会主动重启系统。安装/卸载前需停止机器人。具体清理范围和适配方式见 [CA驱动说明](docs/ca-drivers.md)。

苏州公积金：新增官方苏州CA助手1.0.2026.0126，支持Inno静默安装/卸载及向导自动确认，显式/NORESTART和进程禁止重启保护。安装前会提示关闭浏览器并拔出USBKey；通过官方卸载器处理共享组件，清理专用程序目录、SZGXCA用户缓存及已适配注册表项。升级时自动补入新内置地区，保留已有清单自定义内容。

1.2.3修复青岛NSIS欢迎页“无需重新启动”说明被误判为重启询问的问题；欢迎页下一步正常继续，实际重启确认仍选择稍后。加入青岛真实文案的六步控件回归，以及CA DLL被浏览器占用的明确提示。

1.2.4：CA安装包按SHA-256缓存，安装失败重试、卸载后重装及程序重启后复用已校验缓存。EXE/MSI缓存失效时优先从有效ZIP恢复，相关缓存均不可用才重新下载；驱动卸载保留下载缓存。

1.2.15：修复青岛末页“安装(I)”确认的兼容问题，按钮快捷键支持中英文括号及全角字符；原生对话框发送单次按钮通知，避免窗口未激活时BM_CLICK无效；禁用父窗口下的按钮不会被操作。新增真实NSIS全角/半角按钮控件测试，并保留稍后重启与下载缓存策略。

开发调试（1.2.22）：在“设置 → 常规设置 → 开发调试”选择开发调试模式，填写后台MySQL的JDBC地址、账号和密码，保存后自动启用直连，无需额外开关。模式及数据库变更要求机器人已停止，并检查本机执行器端口；保存后下次启动生效。开发调试关闭自动同步、自动任务、自动关闭及自动更新，运行概览显示开发调试模式。

直连配置写入执行器的developer.mysql.activated/url/username/password，并使用mapper.identity=JDBC；生产模式将activated改为off、移除运行配置中的数据库连接和密码，恢复本机SQLite的自增配置，保留设置里的数据库信息供再次进入调试使用。配置保存到JAR同目录的application.properties，其中developer.mysql.activated=on；启动前会再次同步该配置。Agent接管未指定后台数据库时仍使用本机数据。

数据库密码在运行助手settings.json中使用Windows安全存储加密，界面快照不返回密文或明文；密码框留空保留原值，可勾选清除。执行器需要从application.properties读取解密后的JDBC密码，因此运行配置中包含供执行器使用的明文密码；请按执行器配置文件管理。保存不会自动连接后台数据库，也不表示连接已验证。

开发模式UKey（1.2.23）：常规设置的开发调试区新增“运行时挂载UKey”，默认关闭，修改前要求机器人已停止。保存及启动时写入developer.ukey.enabled=true/false；只在开发调试且勾选时写true，生产模式仍执行原有硬件流程。此配置需要配套新版执行器JAR，仅升级运行助手无法让旧JAR识别。

执行器将开发模式的硬件跳过判断集中到RobotContext.skipUkeyOperations：开发环境且未开启时保留跳过；开启后允许CA证书激活/远程挂载、USB端口控制、点按器、登录子流程的端口重新激活，以及CA配套程序启停。原有登录类型、UKey后台绑定、设备可用状态和挂载结果检查保留，自动任务和数据同步仍关闭。此开关不是插入USB设备后无条件自动挂载，需执行相应CA登录流程并配置可用设备。

本次UKey功能未修改pom.xml、未新增依赖，不要求更新libs。现有依赖完整时，仅替换rpa-robot-0.0.1.jar即可；配套ZIP中的libs只供缺失依赖时补齐，无需整目录覆盖。停止机器人并备份后替换JAR，保留原application.properties及本机数据，再在运行助手保存设置并启动。developer.ukey.enabled支持on/off和true/false；开启时仅取消开发模式下的提前跳过，继续执行原有挂载路径。验证覆盖开关默认值、生产模式行为、开发模式关闭时硬件动作跳过、配置落盘和界面持久化；未连接实际UKey设备测试。
### 通过 FRP 连接远程调试执行器

在 Runtime 的「设置 → 开发调试」选择「调试模式」，勾选「开启内网穿透」，填写 FRP 服务端 IP 和端口。安装版使用自带的 `frpc.exe`。远程调试端口固定为 `19091`，须在 FRP 服务端允许的范围内，且在同一服务端上未被其他客户端占用。如果 FRP 服务端使用令牌认证，为 Runtime 进程设置 `RPA_FRP_AUTH_TOKEN`，然后重新打开 Runtime。

保存设置并启动机器人，连接成功后，将页面显示的远程执行器地址和调试令牌填写到 IDE 的远程执行器连接中，再从流程设计界面发起 DSL 调试。查询申报账户需要使用本次同步更新后的 IDE。界面显示的 HTTP 地址适用于受信网络，在跨公网部署时应从受信的 HTTPS 入口访问。FRP 客户端与服务端之间使用 TLS。

打包前将 [FRP v0.55.1 官方发布](https://github.com/fatedier/frp/releases/tag/v0.55.1) 中 Windows x64 归档的 `frpc.exe` 放入 `vendor/frp/`。打包会检查产物中的客户端及其 SHA-256，缺少客户端或校验失败时终止构建。

### Cloud Proxy代理服务（1.2.56）

设置中的云后台服务可选择代理连接，填写带API前缀的Cloud Proxy地址及连接密钥，不在本机登录云后台。获取的账号、Token及代理服务地址会应用到执行器；UKey菜单支持通过代理执行设备控制与USB/IP数据转发。配置、版本配套、更新包说明及验证范围见 [代理服务说明](docs/proxy-service.md)。

缺少FRP组件时，可运行 `node scripts/build-code-update.js` 生成仅替换现有安装 `resources/app.asar` 的代码更新包；原生资源、执行器及用户配置保留，完整安装包仍执行原有FRP校验。
