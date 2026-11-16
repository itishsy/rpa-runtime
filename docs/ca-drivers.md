# CA驱动管理

支持多个地区、每个地区1至20个安装包。通过页面导入/导出JSON清单维护，导入会替换整份清单。完整示例见 [catalog.json](../assets/ca/catalog.json)。

青岛住房公积金官方地址：https://wt.qdgjj.com:1081/files/SDCA.zip （2026-11-07检查）。ZIP内包含公积金证书助手，EXE与旧项目相同。ZIP和EXE分别进行SHA-256校验；官方更新文件后需重新核验清单。

青岛驱动已启用安装、卸载向导自动确认。程序只操作本次安装器Job进程树的已识别窗口，通过标准Windows控件或UI Automation确认下一步、安装、卸载和完成；自动取消立即重启，选择稍后重启。未知提示、控件含糊、无法安全取消重启或超时时暂停，保留窗口供人工处理。UAC管理员授权仍需手动确认。安装结果和卸载清理仍需检测通过才报告成功。

## 清单结构

每条记录包括：`id`、`region`（CA地区）、`system`（适用业务系统）、`name`、`notes`、`packages`。

每个package包括：

- `id`、`name`、`type`：msi或exe。
- `url`、`sha256`：HTTPS官方下载地址及SHA-256，下载不携带管理服务Token。
- `archiveEntry`、`installerSha256`：可选ZIP内EXE/MSI相对路径及内层哈希，仅提取该文件，不批量解压。
- `automatic`：支持静默参数为true，显示向导为false。
- `wizard`：设置enabled:true并填写windowTitles（本安装器窗口标题关键词）、timeoutSeconds（30至1800秒）、ignoreProcessNames（本驱动安装后启动的业务程序，不参与向导确认）。支持静默参数但仍出现向导时也可启用此字段。旧版内置青岛配置自动迁移；显式关闭的配置不覆盖。
- `installArgs`、`uninstallArgs`：参数字符串数组，不允许任意命令脚本。MSI自动添加/i或/x、/norestart，自动模式/qn，非静默模式显示安装向导；始终追加 REBOOT=ReallySuppress。
- `productCode`：MSI的产品GUID，用于检测和卸载。
- `detectFile`、`uninstallFile`：EXE检测标志文件、卸载程序路径，须位于专用清理目录中。
- `cleanupDirs`：专用目录数组，支持APPDATA、LOCALAPPDATA、PROGRAMDATA、PROGRAMFILES、PROGRAMFILES(X86)环境变量前缀。不同组件不得配置重叠目录。
- `cleanupRegistry`：专用厂商产品项，例如 `HKCU:\Software\厂商\产品`。不支持系统项或共享根项。

## 执行和清理范围

所有待安装包先校验本地缓存，必要时下载，再按packages顺序安装；卸载反向执行。调用官方卸载程序成功并通过检测后，停止专用目录下的进程，再清理声明的专用文件、目录、注册表项及驱动运行缓存，并重新检查；RPA Runtime的下载缓存独立保留。未适配的系统服务、INF驱动仓库和共享证书存储不会被泛化强制删除；不宣称清理了清单之外的未知残留。

操作前需停止机器人；即使页面显示停止，仍会再次检查本机机器人端口。取消或失败退出码、仍检测为已安装、权限不足、目录含链接、文件占用、重启尚未完成时均不虚报成功。3010仅提示稍后重启；1641视为异常并停止后续处理，不作为成功结果。部分组件失败即停止后续操作，保留真实状态供刷新重试。

已进行核心流程模拟测试、Windows只读检测、生成的提权脚本语法检查及Electron界面测试；没有在开发机器安装、卸载或清理真实CA驱动。青岛厂商向导在实际安装环境中的覆盖程度及完整残留规则仍需隔离测试机核验。
## 网络与安装参数参考

CA下载使用 [Electron net.fetch](https://www.electronjs.org/docs/latest/api/net/) 的Chromium网络栈，保留HTTPS证书验证，禁用凭据携带；本机已验证官方下载站点可用。开发诊断脚本 `scripts/ca-download-smoke.js` 仅下载校验，不安装驱动。

MSI参数和重启返回码依据 [Microsoft标准安装参数](https://learn.microsoft.com/en-us/windows/win32/msi/standard-installer-command-line-options) 与 [MSI返回码](https://learn.microsoft.com/en-us/windows/win32/msi/error-codes) 处理。

## 禁止重启保护

安装及卸载进程启动前，专用提权助手会移除自身的SeShutdownPrivilege/SeRemoteShutdownPrivilege，并建立带JOB_OBJECT_UILIMIT_EXITWINDOWS限制的Job，后代进程在此Job内启动。保护建立失败时不启动安装器。不调用shutdown、不设置计划重启；安装器提示需重启时选择稍后并保留状态。MSI固定使用/norestart和REBOOT=ReallySuppress，禁止清单配置强制重启参数。

此限制覆盖受管进程及其直接创建的后代，不替代Windows全局策略，不能约束由其他既有系统服务、系统更新或管理员独立发起的重启；特殊厂商安装包如果依赖外部服务执行重启，必须先适配厂商抑制参数，否则不应开放自动部署。

相关依据：[Microsoft Job UI限制](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_ui_restrictions)；[UI Automation控件模式](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-control-patterns-overview)。

运行 npm run test:ca-wizard 可验证独立测试向导的下一步、稍后重启、完成及Job限制，不运行CA安装程序，也不调用重启接口。卸载场景使用 powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File scripts/ca-wizard-smoke.ps1 -Operation uninstall。
## 苏州公积金

官方地址：https://dw.gjj.suzhou.gov.cn/corpor/template/login/ish01/file/ca_drive.zip （2026-11-07检查）。内含 `SZClient1.0.2026.0126.exe` 和安装前注意事项文档。ZIP SHA-256为 `b70294af2e07f28640f50eb369f53c35665eaa9c730dd8431ccda2c85f5137c0`；EXE SHA-256为 `a63ca461135be35d20b04ecc64717c0868956335b064b2c9c08a7d87942d82f0`。下载时数字签名状态Valid，签名主体为江苏省数据集团数字科技有限公司。

静态读取安装元数据确认其为Inno Setup 5.5.0，AppID为 `{93B593D3-B61D-4AB4-BF7F-BB6BD040DAAA}`，默认目录表达式为 `{code:GetInstallPath|{pf}\SZGXCA\SZClient}`，用户缓存目录为 `{userappdata}\SZGXCA`，产品注册表项为 `Software\SZGXCA\App`。

配置的静默安装参数为 `/SP- /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /RESTARTEXITCODE=3010`；卸载为 `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`，都沿用受管进程禁止重启保护。安装时通过 `/DIR` 明确使用 `%PROGRAMFILES(X86)%\SZGXCA\SZClient`；卸载调用该目录内 `unins000.exe`。保留向导自动确认，用于静默参数没有覆盖到的已识别弹窗；未知步骤暂停。安装前需关闭浏览器、拔出USBKey，管理员授权需用户确认。

卸载成功并复查后，清理上述专用程序目录、用户缓存，以及HKCU/HKLM/32位HKLM视图中的 `Software\SZGXCA\App`。共享OCX、USBKey厂商组件及System32文件由官方卸载器管理，不泛化强制删除。已有安装若使用其他自定义目录，需先按原路径卸载或提供路径适配，避免误删其他软件目录。

`installerKind:inno`、`installDirectory`、`uninstallKey` 为本次新增的配置项，目录必须位于已声明专用清理范围；卸载标识只能是GUID_is1。支持专用厂商产品项的WOW6432Node视图，继续禁止系统/公共注册表项。`installNotice` 用于安装前确认框中的必要准备提示。

内置地区升级记录保存在ca-builtins.json；新内置苏州条目在升级时补入一次，自定义条目不覆盖，已主动移除的条目不在每次启动时重新添加。

已验证实际Electron下载、解压、双层校验、安装元数据、生成的安装/卸载命令、配置升级和界面；未在开发机执行真实苏州CA安装/卸载。厂商自定义脚本、USBKey型号和共享组件卸载效果需在隔离Windows环境中核验。

参数依据：[Inno Setup安装命令行](https://jrsoftware.org/ishelp/topic_setupcmdline.htm) 与 [卸载命令行](https://jrsoftware.org/ishelp/topic_uninstcmdline.htm)。官方业务说明：[苏州公积金单位网厅用户手册](https://gjj.suzhou.gov.cn/szgjj/yhscl/202001/c2236e84ee66454a8992f8cdce0b339d.shtml)。
## 青岛向导修复（1.2.3）

用户现场日志显示安装被“重启提示无法安全确认”拦截。静态解包官方NSIS安装器核对到：欢迎页含“不需要重新启动你的计算机”，完成页才含“你的系统需要重新启动……现在要重新启动吗”，并提供“是，现在重新启动(&Y)”与“否，我稍后再自行重新启动(&N)”。原规则仅按任意出现“重启”判定，导致欢迎页下一步也被拦截。

现按重启控制项、确实的重启询问/要求、下一步将发起重启以及完成/确认上下文判断，并排除“无需/不需要重启”的普通说明。欢迎页继续安装，真实重启页面仍取消立即重启；未知且确实要求重启的步骤仍暂停。未降低Job及权限保护。

独立测试向导使用青岛实际文案，覆盖欢迎、许可条款（默认未接受、下一步禁用）、安装、稍后重启、完成六次操作。命令：`powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File scripts/ca-wizard-smoke.ps1 -Qingdao`。只操作测试向导，不运行真实CA安装器。

若SDCASecurityClient.dll被浏览器占用，程序暂停并明确说明应关闭使用CA的浏览器；不会关闭用户的其他程序或连续误点确认。上次失败遗留的向导需关闭后再重试。

## 安装包缓存（1.2.4）

下载文件及解压出的安装程序保存在RPA Runtime用户数据目录的ca-cache中，按清单SHA-256区分版本。每次安装先校验缓存安装程序，校验通过直接使用；若安装程序缺失或损坏，先校验ZIP并从中恢复。无可用缓存时才下载。官方文件哈希变化使用新的缓存路径，不误用旧版本。执行前仍保留提权助手的二次哈希校验。

卸载只清理驱动专用程序、运行残留，保留下载ZIP和安装程序，供再次安装；安装失败或取消后的完整缓存同样保留。程序重启或升级不删除缓存；未完成的.download/.extracting文件不作为有效安装包。缓存损坏时重新校验、恢复或下载，失败不执行。进度和日志分别显示本地校验、使用缓存、解压或实际下载。

旧版用ZIP哈希命名的EXE缓存也会校验并复用，升级后不要求重新下载。同一ZIP内多个EXE按各自内层哈希分别缓存，共用一份ZIP而不相互覆盖。
## 青岛“安装(I)”确认修复（1.2.5）

用户反馈停在“安装(I)”且不确定括号宽度。旧标签归一化只删除ASCII括号快捷键，全角“安装（I）”不能匹配。现在先使用Unicode NFKC归一化，兼容全角括号、全角字母和&、括号内空格，并保留文字语义，包含立即重启的按钮仍不会被当成普通安装按钮。

原先PostMessage(BM_CLICK)只保证消息入队，Windows未激活的对话框可能忽略模拟点击。原生#32770对话框内已校验归属、可见、有效启用的普通按钮，现在只发送一次对应的WM_COMMAND/BN_CLICKED，避免依赖前台激活，也不同时发送两种消息造成连续两次确认。复选框/单选框仍通过原控件处理及状态复查。父窗口被模态提示禁用时，其子按钮也视为禁用，避免操作被遮挡的安装页。

新增NSIS真实控件夹具（scripts/fixtures/ca-nsis-finish.nsi），包含“安装（I）/安装(&I)”、稍后重启和“完成（F）/完成(&F)”；只写测试结果，不执行驱动、注册表或重启操作。scripts/ca-nsis-smoke.ps1验证安装确认标记、三次操作、退出码0和稍后重启结果。与原先WinForms六步测试共同覆盖。真实厂商安装器尚未在开发机执行完整安装。

相关Windows行为依据：[BM_CLICK](https://learn.microsoft.com/en-us/windows/win32/controls/bm-click)。无法自动确认的步骤会附上受管安装窗口标题和可用按钮名称，便于定位具体页面。

## 青岛实机故障处理（1.2.6）

现场操作助手的结果文件已记录 FromHandle 访问已销毁窗口异常，但客户端仍显示安装中。进程检查发现安装器已退出，SDCAWebServer.exe 和 SDCACRWebServer.exe 常驻。提权启动器的 Start-Process -Wait 会等待整个后代树，导致错误结果也无法及时返回。现改为仅等待提权操作助手自身退出，再读取结果文件；安装后的服务无需退出。

原生向导先按窗口句柄取得进程归属并读取原生控件，只有需要 UI Automation 兜底时才创建 AutomationElement。临时窗口已销毁或 ElementNotAvailable 时重新观察，其他异常仍报告。青岛清单补入 SDCACRWebServer.exe，旧用户自动迁移且保留自定义标题、超时与显式手动设置。禁止重启保护保持启用。

代码检查及60项测试通过；真实安装是否完成以本机后续验证为准，不以构建成功替代安装成功。

## 青岛卸载完成页关闭（1.2.7）

用户确认1.2.6真实安装成功，现场日志亦记录全部安装包通过检测。卸载末尾遗留窗口的规则排查发现：NSIS完成页可继续显示进度条，原进度等待规则未包含关闭/Close，导致在按钮已启用时仍等待。现补入中英文关闭及确认按钮，继续排除禁用、不可见按钮，真实重启提示仍需安全处理。已覆盖中文全角关闭、英文Close、禁用/隐藏关闭按钮、关闭后重启，以及关闭后“已经卸载”的确认框。无匹配标题时，仅对受管卸载进程内、明确表示卸载成功且只有一个确定/确认/OK/关闭按钮的窗口兜底；失败、重启、多个按钮及安装操作均不适用。35个策略场景及60项测试通过。新版本的真实卸载关闭效果尚待实机验证。

## 天津公积金、社保（1.2.8）

2026-11-08从用户指定的[天津CA官方下载地址](https://www.tjzhca.com/Home/DownLoad?Id=2512)取得天津CA证书助手3.3.0.0，响应为EXE，文件名为天津CA证书助手.exe，大小44942160字节；SHA-256：dbc6baad90ed6ca9d3a3a94bfdd5226a801fab2f35cc0e61dc6e7925670e7016。Authenticode签名状态Valid，签名主体天津数字认证有限公司。按用户指定用途，将公积金、社保合并为tianjin-gjj-sb一项，共用一个安装包和安装状态，避免重复安装及卸载相互影响。

静态解包确认Inno Setup 5.3.10，AppID对应{8BBF2C06-32E7-49EA-B8BB-CB7E6CABC492}_is1；默认安装目录{pf}\ZHCA\XCAClient2，主程序XCAClient.exe，卸载文件目录{app}，产品键Software\ZHCA\XCAClient。安装器包含飞天、海泰、龙脉、国芯等USBKey组件、签章服务XSignService.exe，用户临时数据目录为ZHCA下的tmp、logs、images。

采用Inno静默参数/SP- /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /RESTARTEXITCODE=3010，卸载使用/VERYSILENT /SUPPRESSMSGBOXES /NORESTART。通过/DIR明确程序专用路径，使用对应unins000.exe卸载。向导自动确认作为兜底，忽略安装后启动的XCAClient/XCARepair/XCAUpdate/XSignService窗口；沿用操作助手仅等待自身退出、SHA校验缓存及Job/权限禁止重启保护。

静态脚本含.NET4.5检测与ndp48-web.exe依赖引导，以及关闭IE和XCAClient、静默处理旧版天津CA/LongmaiCSP_TJS卸载逻辑。安装前提示用户保存网页和关闭浏览器、拔出USBKey。新增minDotNetRelease=378389预检；依赖不足时不启动官方安装器，不自动下载安装.NET，以避免额外安装和重启流程。其他驱动及卸载操作不受此预检影响。

卸载成功后仅清理ZHCA\XCAClient2程序目录、用户tmp/logs/images和Software\ZHCA\XCAClient产品键。System32、共享USBKey/CSP、启动项和签章服务交由官方卸载器处理，不强制删除共享系统文件或系统证书；复查仅覆盖清单声明范围。已有自定义目录安装需先按原路径卸载，不能假定任意安装位置可自动清理。

升级自动补入天津一次，保留已有条目和用户自定义配置；主动移除后不重复补入。64项测试和Electron界面检查通过，覆盖官方元数据配置、依赖预检、命令生成、迁移、列表及共用状态。尚未执行天津官方驱动的真实安装卸载，也未验证USBKey业务登录。

## 东莞公积金（1.2.9）

2026-11-08访问[东莞公积金下载页](https://wb.dggjj.dg.gov.cn/gjjwt/loginDownloadDocumentList)，点击“CA证书驱动（Windows版本）”取得ZIP。页面标注发布时间2026-01-12，按钮实际调用公开接口/gjjwt//online-service-hall/public/excel/downloadZip，参数fileName=CaKeyDriver.zip和fileNameCN=CA证书驱动（Windows版本）。已核对该接口无需登录、无凭据访问返回200和42560039字节。项目直接使用此公开接口，下载仍不携带客户端或平台凭据。

ZIP SHA-256：69cfeceadb15c35e26394cf955b5fb85a45ee676369f6f44c36386ead79b7e65。内含20260327东莞公积金驱动SZCA_Setup_GJJ(3.7.1.9).exe，大小42616215字节，SHA-256：aeb1f279c904550128f118b41f7f3c14881e10e3fd5c31ae44d0cb3a9666351b。主EXE版本3.7.1.9，发布者元数据为深圳市电子商务安全证书管理有限公司，Authenticode状态NotSigned；来源及版本由官网和固定SHA校验确认。

压缩包使用GBK中文文件名且未设置UTF-8标志；新增archiveEntryEncoding:gb18030，按原始文件名严格解码并精确匹配目标，只写入按哈希命名的缓存EXE，不按包内路径解压到系统。重复匹配、非法编码、路径或哈希异常时拒绝执行。真实官网ZIP已通过项目prepare流程的解包及内外层校验。

静态解包主安装器为Inno5.5.0.1，默认目录{pf}\SZCA\SZCA Certificate Management Tool，主程序SZCAMonitor.exe，用户配置位于{localappdata}\SZCA Certificate Management Tool。使用/DIR固定专用安装路径，安装参数/SP- /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /RESTARTEXITCODE=3010，卸载调用该目录unins000.exe并带/VERYSILENT /SUPPRESSMSGBOXES /NORESTART。

主安装器内置CertAppEnv_CACtrl1.0.0.7.exe（NSIS）、SZCA_Driver_GJJ(3.8.0.7).exe（Inno）及NETCA2.0.exe（Inno）。主安装/卸载脚本中包含USBKey驱动及NETCA的安装卸载调用；由官方主安装器统一管理，不重复独立部署这些嵌套组件。主包已声明子组件向导标题及常驻进程，沿用受管进程树的向导自动确认和禁止重启保护。未知页面暂停，不点击未能安全取消的重启确认。

安装器会处理旧版SZCA、IE及CA后台进程，共享组件也可能被其他地区业务使用，安装和卸载确认中均展示准备事项及共用影响。完成官方卸载后，仅清理专用程序目录、LocalAppData产品目录及Software\SZCA\SZCA Certificate Management Tool产品键。共享NETCA/USBKey、CSP、System32文件及系统证书交由官方卸载器管理；RPA Runtime的结果复查范围为清单声明的主程序文件、专用目录及产品键，不承诺检测未声明的共享组件残留。

升级自动补入东莞一次，保留已有地区及自定义配置，主动移除后不重复补入。67项测试和Electron界面检查通过；未执行真实东莞CA安装、卸载，尚未验证现场USBKey业务登录及官方嵌套组件的卸载效果。

## 东莞安装期间蓝屏应急保护（1.2.10）

2026-11-08用户报告东莞安装期间系统重启、桌面窗口丢失。本机只读事件核查发现Kernel-Power 41、EventLog 6008以及WER-SystemErrorReporting 1001；后者记录BugCheck 0x0000003B，异常0xC0000005。系统生成了本机崩溃转储。此证据确认存在系统崩溃后的重启，不能据此认定具体哪个模块/驱动负责，也不能用修改/NORESTART宣称已修复内核崩溃。

已暂停当前东莞3.7.1.9主包及其三个已知内嵌安装文件。新ca-safety.js是独立于可编辑清单的运行时限制，匹配ZIP、主EXE、子EXE的固定哈希，以及受影响产品的卸载器路径。CaManager在任何下载、安装、卸载、清理前拦截；CaWindows适配器自身也检查。旧用户保存清单、导入重命名、复用缓存、单独取出内层EXE均不能重新执行已知问题包。

界面保留东莞地区和只读状态检测，显示已暂停及原因，禁用安装、卸载和下载入口；IPC下载路由同步检查。未通过强行卸载、删除系统驱动、修改蓝屏自动重启设置或再次运行问题安装器验证。青岛、苏州、天津保持原逻辑。当前版本只完成阻止再次执行的应急保护，东莞自动安装/卸载尚未恢复；必须定位出错模块并使用经过兼容性验证的包后再开放。

69项测试通过，覆盖旧清单、重命名导入、缓存与直接适配器调用的前置拦截；界面测试检查禁用入口。崩溃转储未上传；本机无可用调试器，尝试从微软官方地址取得便携分析工具返回HTTP403，未能完成调用栈归因。

错误码含义参见[微软0x3B SYSTEM_SERVICE_EXCEPTION文档](https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x3b--system-service-exception)。现有Job和权限保护约束正常重启请求，不能防止驱动或内核崩溃。

## 严格卸载验证（1.2.11）

卸载器退出码0仅代表该步骤退出，不能直接代表清理完成。每个组件先调用官方卸载器，再按原清单范围清理专用目录和产品键，随后对同一地区的全部组件做整体验证。最终验证在提权助手中连续采样三次，发现残留或任一检查异常即不报告成功。多组件之间重新创建的前一组件残留也会被最终复查发现。

新增ca-cleanup.ps1检查适配的程序/卸载文件、产品卸载标识、专用目录和注册表、归属明确的用户态进程和服务、Run/RunOnce启动项、计划任务，以及原用户和公共桌面/开始菜单快捷方式。关联卸载项可通过InstallLocation、卸载命令或DisplayIcon指向的专用路径识别。HKCU在提权后仍映射回发起操作的原用户SID，快捷方式根目录及环境变量也在原用户上下文解析。路径含链接时拒绝自动处理。

服务先停止再删除；进程仅停止专用目录内的程序。启动项、快捷方式和计划任务只有明确指向适配程序目录才清理；有其他应用动作的混合任务保留并报告残留。内核驱动、系统证书、System32共享组件、其他用户配置及未声明的厂商目录仍由官方卸载器负责，不做跨产品强制删除。无法确认归属的同名进程、权限不足及枚举失败均不能作为“已清理”依据。

最终明细保存在用户数据目录ca-uninstall-last.json；失败详情显示残留类型和对象。检查成功才设置cleanupVerified=true；检查失败后普通状态刷新不能覆盖未确认清理的结果。安装器返回3010或选择稍后重启时状态为卸载待重启，不继续强制清理，不宣称干净，不自动重启。原有下载缓存保留，以满足重复安装不重复下载的要求。

72项测试覆盖残留检测、后续组件重新生成前一组件文件/服务、检查失败及结果缺失、待重启、原用户HKCU、带空格和环境变量的路径、路径边界/链接、保留其他程序及混合任务。测试中的清理操作均使用替身，不卸载本机真实CA。东莞问题包继续拦截；本版本不意味着该蓝屏兼容性问题已解决。

## 东莞兼容模式与实机验证（1.2.12）

用户已明确接受仅安装驱动和接口组件、不启动证书助手的兼容模式。使用微软官方NuGet调试引擎和公开符号在本机读取已有转储；未上传内存。现场进程为SZCAMonitor.exe，故障为win32kbase!ValidateHwndEx+0x1e3的空指针访问，调用栈经过Tooltip窗口创建及NtUserCreateDesktopEx。这确认了崩溃现场进程与桌面创建路径，不能仅凭此认定所有底层驱动均有问题。完整分析保存在本机artifacts/dongguan-crash-analysis.txt，不随安装包分发。

新增独立地区条目dongguan-gjj-compat。原完整3.7.1.9包继续拦截；兼容条目仅允许src/ca-compat-profiles.json固定配置的三个组件：从官网下载包提取的原始SZCA_Driver_GJJ(3.8.0.7).exe、NETCA2.0.exe，以及由原app文件组成的本地接口ZIP。接口ZIP删除SZCAMonitor、更新程序和driver子目录，不部署旧版BJCA ActiveX控件。接口文件部署至当前用户LocalAppData/RpaDongguanCaApi，仅注册RpaDongguanCaApi启动项并启动SZCACertService.exe -open 1。不给桌面助手建立入口，也不执行主整包安装器。

组件内置于assets/ca/dongguan-compat，读取后复制到按SHA命名的下载缓存并二次校验；无需重复下载整包。只有固定哈希、组件类型、内置路径、目标目录、卸载路径、清理范围和静默参数匹配时才放行已提取的USBKey/NETCA组件。导入任意bundle或放宽NETCA清理范围会被拒绝。NETCA共用目录使用vendorOnlyCleanup，只调用官方卸载器并只读复查，不对共用目录强制删除；残留仍按1.2.11规则报告未清理完成。

API ZIP只在专用目录中解压，拒绝越界路径及Monitor/driver内容；部署后检查接口进程实际拥有的9528/23838监听端口。接口退出或未监听时安装不算完成。新增SHA256的.NET实现，避免本机PowerShell环境缺少Get-FileHash函数导致安装前失败。正常重启限制仍启用，未知向导仍暂停。

实机已通过三个组件的安装检测。接口服务进程监听9528和18981端口；按东莞网厅脚本使用的SOAP协议向127.0.0.1:9528/Service1.asmx发送SZCAInit，返回bInit=1。安装前后系统启动时间相同，Explorer PID均为10324，SZCAMonitor进程数为0。厂商安装器返回稍后重启标志，未自动重启；部分组件可能仍需用户在合适时间重启后完全生效。没有读取证书、输入PIN或提交公积金登录，实际USBKey业务登录仍需用户验证。实机结果保存在artifacts/dongguan-compat-install-result.json。

新版需升级后使用“东莞公积金CA（兼容模式）”条目；旧版不支持新bundle类型。原主包条目保留为已暂停，避免旧清单或缓存再次启动桌面助手。

## 东莞RPA向导安装（1.2.13）

按用户要求，将东莞兼容模式的USBKey和NETCA组件由静默安装改为可见安装向导。安装参数移除/VERYSILENT、/SUPPRESSMSGBOXES和/SP-，保留/NORESTART及/RESTARTEXITCODE=3010；automatic=false、wizard.enabled=true，列表显示向导自动确认。接口服务仍按兼容模式独立部署，不执行完整安装器，不部署或启动SZCAMonitor。已安装组件照常跳过，避免重复安装。

运行助手在本次受管安装器的进程树内识别窗口和按钮，通过原生控件消息或UI Automation模拟下一步、接受协议、安装和完成；保持窗口归属、有效启用、可见性及重启选项检查。补入按钮式“我接受/I Agree”许可页，真实重启请求仍选择稍后或暂停。管理员授权由用户确认，未知或有歧义页面暂停。安装日志记录实际自动确认次数。

升级仅将与旧固定兼容配置精确匹配的静默参数迁移为向导配置，保留自定义名称；旧主包、缓存及子组件的约束不放宽，原完整东莞包仍拦截。src/ca-compat-profiles-v1.json仅用于识别旧配置并迁移，不用于运行时放行旧参数。

74项测试及37个向导策略场景通过，覆盖迁移、可见窗口参数、去除静默参数、许可按钮、重启保护和固定组件校验。独立NSIS向导实测完成3次控件点击、选择稍后重启并退出码0，Job禁止重启标记为true；该测试不安装驱动、不调用系统重启。此前兼容模式已完成真实安装，本轮没有为演示点击强制卸载重装本机已安装的东莞组件；真实厂商可见向导全流程仍需在下一次正常安装时验证。

## 移除东莞两条安装项（1.2.14）

按用户要求，从内置CA清单移除dongguan-gjj（原始整包）及dongguan-gjj-compat（兼容模式）。新版启动时在验证旧清单前移除这两个历史标识并持久化，保留其他地区和自定义条目；导入包含这两个标识的清单时明确拒绝，避免恢复。界面只保留青岛、苏州和天津三条内置记录。原问题包执行拦截仍保留，历史配置移到测试夹具，不作为产品安装项发布。本次只调整项目中的管理列表及配置迁移，不执行本机驱动卸载。

74项测试通过，覆盖旧配置同步清理、持久化、其他地区/自定义名称保留及重新导入拦截。

## 东莞单条RPA安装卸载（1.2.15）

按本轮用户要求，重新访问东莞公积金下载页并实际点击Windows版本CA驱动下载。再次取得的ZIP SHA-256仍为69cfeceadb15c35e26394cf955b5fb85a45ee676369f6f44c36386ead79b7e65，与已有固定组件来源一致。新增单条dongguan-gjj-rpa，名称东莞公积金CA驱动；此前移除的dongguan-gjj与dongguan-gjj-compat继续退役，不恢复两条旧入口。

沿用用户此前同意、已实机验证过的分离兼容方案：USBKey驱动、NETCA及独立CA接口服务，不启动完整安装器或SZCAMonitor。USBKey及NETCA的安装和卸载均仅保留禁止重启参数，显示原生向导并通过既有RPA控件识别自动确认。接口服务没有厂商向导，由程序独立部署及清理。子安装器内部行为由厂商控制，不修改厂商二进制。

扩充旧固定配置迁移以兼容1.2.12/1.2.13参数。安装目录参数改为追加到参数副本，避免首次安装修改固定配置后使随后卸载被错误拦截。卸载共享文件删除提示选择否/保留，无法安全识别时暂停，仍按严格复查规则决定是否可报告清理完成。

旧清单升级一次性补入新项；已移除的旧项先清除。已有用户自定义的同一套组件时不重复添加冲突记录，主动删除新项后不反复补入。75项测试和39个向导策略场景通过，覆盖安装卸载均可见、固定参数完整、一次性升级、旧项移除、共享文件保留及真实官网下载包一致性。本轮未强制卸载重装电脑上已有驱动；厂商可见向导安装和卸载的完整实机流程仍需下一次正常操作验证。

## 东莞欢迎页原生控件识别修复（1.2.16）

针对深圳CA数字证书驱动3.8.0.7欢迎页停在“下一步(N) >”的问题，补入Inno Setup使用的Delphi/VCL按钮类：TNewButton/TButton、TNewRadioButton/TRadioButton、TNewCheckBox/TCheckBox，以及TNewStaticText/TStaticText文本。此前原生快照忽略这些按钮，UI Automation回退也不能保证识别，因此会等待60秒后报未适配。快捷键文字本身已经能正确归一化，本次修复控件识别而非重复添加文字规则。

保留安装器进程树归属、可见及启用状态检查；仅允许明确列出的控件类。继续选择稍后重启、取消立即重启勾选，Job和权限限制不变。未知步骤超时错误新增窗口标题及可用按钮，便于定位后续厂商页面。

新增无驱动操作的原生VCL类测试夹具，使用Windows按钮超类注册上述类名，验证7次实际控件动作：欢迎页下一步、接受许可、下一步、稍后重启、完成、取消重启勾选、完成。退出码0、restartDeferred=true、rebootBlocked=true；76项测试、40个策略场景通过。夹具验证控件机制，不代表厂商安装器完整流程已实机验证；本轮未卸载重装已有驱动。

## 东莞卸载中断及子驱动复查（1.2.17）

实机定位NETCA厂商卸载器已移除文件，但留下空的NETCA_Devices目录；vendorOnlyCleanup此前只报告、不清理，因此中止后续USBKey卸载，导致ESKey、数字证书驱动及ePass三条卸载项保留。修复为仅删除共享NETCA树中的空目录，自底向上，删除时不递归；其他产品文件保留，目录链接拒绝处理。已有其他文件的共享目录仍报告残留，不虚报清理成功。

在厂商卸载已成功结束或只需清理残留时，单组件清理失败继续处理其他组件，最终统一保存复查报告并汇总错误；向导异常、未知页面及要求重启仍立即停止，避免并发打开多个卸载向导。USBKey整体验证增加固定ESKey/ePass专用目录、产品卸载键及其关联集成，子目录只扩展复查范围，不强制递归删除文件。安装包缓存保留。

按用户既有授权在本机实际完成卸载，USBKey向导自动确认2次；截图中的三条卸载项及对应专用目录均已移除，NETCA空目录清理成功。扩展子驱动范围后的独立整体验证也通过，三个组件均installed=false、residue=false、remaining=[]。结果见artifacts/dongguan-uninstall-expanded-report.json。

系统启动时间前后相同，没有重启。实机卸载诊断脚本还比较所有Explorer PID集合，因集合从1136,6992变为1136而退出1；因此不将该脚本描述为全部断言通过。卸载操作及残留检查均成功，原Explorer PID1136保留。诊断原始结果见artifacts/dongguan-uninstall-result.json。

## 成都公积金四川CA证书助手（1.2.18）

新增chengdu-gjj，下载用户指定官方https://cdn.scca.com.cn/Files/sccpInstaller.zip。ZIP SHA256为317e30fc6160517fb20bc887321945f499653dfbbcd59255938c2ce7505bc791，内部sccpInstaller.exe SHA256为5c584d2ada6a5166bd4e3c75cc45f37d0345f38acb78c09330b58ede8c8e9eeb，版本1.3.8.806。保留下载与解压双层校验及缓存复用。

安装器为Qt Installer Framework，不是Inno/NSIS。已实际运行--help以及只读--reject-messages search，退出码0，返回com.scca.sccp 1.3.8.806，确认CLI未被厂商禁用。帮助及查询输出见artifacts/chengdu-installer-help.txt、artifacts/chengdu-installer-search.txt。命令语义参照https://doc.qt.io/qtinstallerframework/ifw-cli.html。

新增qt-ifw安装器类型，安装使用--accept-licenses --confirm-command --reject-messages install --root <官方默认目录>；卸载调用该目录uninstaller.exe，参数--confirm-command --reject-messages purge。不传入Qt不支持的/DIR或/NORESTART，不自动接受所有消息，未知询问拒绝而非同意重启。无界面命令不创建控制台窗口，仍运行既有向导监视器处理已适配的可见窗口，未知或失败页面暂停，不在部分安装后盲目重跑另一个安装器。Job及令牌禁止重启保护持续启用。

官方默认目录为%PROGRAMFILES(X86)%\scca\sccp，卸载工具名取自包内config.xml。调用厂商卸载工具处理服务、COM及驱动注册，再清理产品目录和%LOCALAPPDATA%\sccp并复查关联集成；不自行删除系统证书或共用CSP。包内厂商卸载脚本也会处理64位scca目录，产品可供四川其他业务共用，界面明确提示卸载影响。完整业务登录和厂商真实安装/卸载流程本轮未执行，不将只读CLI检查当作安装成功。

82项测试覆盖Qt参数、无控制台、禁止重启与向导监视、升级一次性补入和主动删除不恢复。界面验证增加成都行检查，原有四地区继续保留。

## 南昌公积金单位CA（1.2.25）

新增nanchang-gjj，按用户提供的南昌公积金官方“开发商及单位登录指南.zip”及包内单位用户UKey指南，先安装江西CA海泰用户工具.exe，再安装JITComVCTK_S2.1.13.4.exe，卸载顺序相反。不安装PNXClient专管员客户端，不修改PIN，不操作个人证书。官方ZIP首次下载中断，使用HTTP/1.1断点续传后通过7-Zip完整性校验，大小64984175字节；SHA256为38ce5be890dd2983cca9b4c7e73dc381bc21e6084892f658d90fcb67bb1a496e。ZIP中文名使用GB18030，两个组件共用ZIP缓存。

海泰为NSIS HaiKey CSP 5.0.2015.5251，安装包SHA256为f4876f92bbeae8800e66942ebf5f14a060ab0cde0fcfb298e55de3d810d0c2f0，优先使用/S静默安装与卸载，保留向导监视。包内脚本将组件写入System32/SysWOW64，卸载器为SysWOW64/uninst20052.exe，产品卸载键HaiKey CSP。

JIT为InstallShield InstallScript，安装包SHA256为99f1763cabcf29ccff9ab5a208ce43e397e906c4c139d49e6be179c6f339f1e5。仅运行/extract_all提取元数据，未安装；提取参数依据https://docs.revenera.com/installshield/helplibrary/IHelpSetup_EXECmdLine.htm。ProductGUID为{561B362A-7F71-41E5-A52A-97FE8035EB90}，目标目录元数据为JIT/Client，卸载使用该GUID的InstallShield Installation Information/setup.exe及-removeonly参数。随包setup.iss及unsetup.iss记录版本2.21.11.3，和外部文件名版本不同，本轮不将未验证的静默响应文件直接用于安装，采用向导自动确认；官方单位指南截图的下一步、完成文字已适配。未知维护页或其他未适配提示暂停，不盲目确认。

两组件的系统路径、参数及卸载标识放在固定厂商策略ca-vendor-profiles.json中，导入或修改关键字段会被拒绝。海泰系统路径例外不扩大通用清理目录范围；适配器再次验证固定配置。仅调用厂商卸载器处理系统/共享组件，后处理最多删除声明目录中的空目录；不会递归删除Windows目录或手动清除CSP、系统证书。卸载后只读复查指定20052系统文件、CSP注册项、JIT系统DLL及GUID产品项，发现残留不报告成功。共享组件可能影响其他CA业务，安装前界面提示保存工作、关闭浏览器和拔出UKey。禁止自动重启的Job/令牌限制不变。

90项测试覆盖配置边界、升级补入一次、系统组件只读复查及原有安装/卸载流程。用实际下载ZIP验证两个EXE的解压与SHA256，并验证只下载一次、重复准备复用缓存；界面验证包含南昌双组件入口。完整厂商实机安装卸载及单位CA业务登录本轮未执行。

## CA独立操作及南昌下载恢复（1.2.26）

按用户要求，移除执行器必须停止才允许安装/卸载CA的前后端检查，不再探测或停止执行器；CA页移除停止入口及相应文案。运行、就绪等状态都可操作CA，其他前台操作仍串行执行，校验、禁止重启和卸载复查不变。

修复南昌下载过程net::ERR_CONTENT_LENGTH_MISMATCH：匿名HTTPS下载最多4次尝试，保留.download断点并发送Range续传；服务端忽略Range时从头覆盖，不将整个响应错误拼接到断点。续传响应的Content-Range须匹配请求偏移；校验失败丢弃内容，下载失败不会覆盖正式缓存。连接响应头超时30秒，下载流保留15分钟超时。第一次使用Electron网络栈，重试交替使用Node Fetch备用通道，保持证书校验且不携带服务端Token或Cookie，重定向不允许降级HTTP。

错误Content-Length或传输中断只有在落盘文件与内置SHA256完全一致时才可判为完整；不完整文件不得执行。连续网络错误保留断点，下次操作继续。界面显示正在重试下载。

94项测试及隔离界面验证通过，覆盖中断恢复、Range忽略/错误、哈希不符、旧缓存保留和执行器运行时允许CA操作。实际使用Electron下载南昌官网ZIP，注入一次截图中的网络错误后，后续下载再次发生中断并自动恢复，最终ZIP和两个EXE均通过原固定SHA256校验；未执行驱动安装。验证日志为artifacts/nanchang-download-verify.log。

## 海泰内嵌解压向导修复（1.2.27）

海泰NSIS安装器即使传入/S，仍会启动内嵌的JITCertToolkits.exe（WinRAR SFX）。此前窗口标题不匹配而跳过Install。固定海泰配置增加WinRAR self-extracting archive，升级时补入旧清单；仍必须属于本次受限Job中的安装进程，其他地区不增加此标题。已有Install及进度条策略无需放宽。用隔离模拟窗口实测相同英文标题、Install按钮和进度条，再选择稍后重启并完成；没有执行厂商驱动安装。

## 执行器停止与账号切换（1.2.28）

修复Windows进程清单过期和检查后进程自行退出导致的账号切换失败。Get-Process仅忽略NoProcessFoundForGivenId；Stop-Process使用进程对象，失败后仅在确认HasExited时继续，权限错误仍抛出。结尾清除已捕获错误残留的PowerShell失败状态，避免退出码误报。Runtime.stop原有HTTP存活复查保留，不会将仍响应的服务标记为停止。实测仅操作已退出的测试子进程；模拟停止瞬间退出和权限拒绝两种情况，不操作用户执行器。

## 参考IDE完善平台切换（1.2.29）

对照rpa-ide/platform-service.js及executor-control.js补齐退出等待与启动就绪确认：停止进程后等待实际退出（总预算15秒），切换启动及回滚启动等待本机状态0/1（60秒），超时停止本次进程并沿用原平台回滚，服务未就绪不提示切换成功。保留Runtime现有切换前认证与任务空闲检查，避免认证失败打断原执行器；不复制IDE中与当前客户端无关的固定目录或全局进程操作。开发数据库和UKey配置回归验证未被云账号切换改变。98项测试通过。
