# CHANGELOG

## 🚀 0.4.0-rc.2 (2026-12-31)

> 升级上游 `@deepseek-ai/dsh` 至 **0.4.0-rc.2**，版本号对齐上游；同时正式合入自 v0.4.0-rc.1 以来在 main 上的全部改动（插件页内嵌「管理面板」、代理 Host/Origin 透传与信任域补丁、面板更新探测与更新日志、飞书交流群入口等）。

### 上游更新（0.4.0-rc.1 → 0.4.0-rc.2，[上游 Release](https://github.com/deepseek-ai/DeepSeek-Harness/releases/tag/dsh-v0.4.0-rc.2)）

- **权限修复**：`write`、`apply_patch` 等工具新建文件的默认权限由 `0600` 改为 `0644`，避免其他用户/进程无法读取
- **界面修复**：修复已结束或手动停止的轮次在特定结果下不显示「分叉」按钮的问题

### 本地适配与核对（0.4.0-rc.2 实测）

- **补丁锚点核对**：`dsh-host-webserver` `isWildcardAddress`（0.0.0.0 绑定）、`dsh-attachment-local` `ensureDurableDirectory`、`dsh-client-connection` `isTrustedAuthority` 通配符子域匹配、`SettingsDescribeMirror` 非回环原生支持在 rc.2 全部命中或原生兼容；`crypto.randomUUID` polyfill 注入正常
- **依赖与引擎**：顶层依赖包数量与 rc.1 一致（740 个包路径，0 新增 / 0 移除）；`engines.node` 要求仍为 `^24.22.3 || >=26.13.1`
- **本地实测**：Node v24.24.0 下 `npm ci` + polyfill/通配补丁 + `verify-inline-js.js` + `smoke-test.mjs --dsh-root`（含真实启动 dsh web、Host/Origin 信任围栏与 fnos-host-shell 路由断言）全部通过

### 管理面板与入口插件（自 v0.4.0-rc.1 合入）

- **官方 `plugins.tab`「管理面板」入口（`cmd/fnos-dashboard-plugin.mjs` + `cmd/fnos-dashboard-client.js`）**：在 dsh 内置插件页注册独立「管理面板」tab，内嵌 28001 面板；适配网关入口（回环/非 LAN IP 一律回退 `FNOS_HOST` 避免客户端解析 `127.0.0.1`），自动取消插件页 `tabPanel` 居中限宽实现左对齐满宽，iframe 高度随窗口自适应；发现本项目新版 Release 时 tab 标签显示红点并在页内提示；「独立窗口」等箭头统一使用 SVG 图标
- **内嵌模式紧凑适配（`cmd/dashboard.js` `?embed=1`）**：隐藏重复标题、收紧间距，导航 tab 行右侧显示「飞书交流群」入口（图标 + 完整文字，中英双语）；新增只读接口 `/api/plugin-version` 与 `/api/changelog`（带缓存）
- **代理 WebSocket Host/Origin 透传与动态信任域（`cmd/proxy.py` / `cmd/main`）**：代理透传真实 `Host`/`Origin`（优先 Origin → X-Forwarded-Host → Host），`--trusted-host` 支持 `*.fnos.net` / `*.5ddd.com` 通配条目匹配多级动态子域并传 `--public-url`，修复代理域名下 WebSocket 被 `isTrustedApiRequest` 拒绝导致工作区/模型列表卡在「正在加载」的问题
- **面板 Release 探测与更新日志修复（`cmd/dashboard.js`）**：请求 URL 去除零宽空格（U+200B），本项目 Release 支持 GitHub REST → Gitee API → releases.atom 三级回退（Atom 场景从 `expanded_assets` 解析 `.fpk` 直链），`/api/version`、`/api/plugin-version`、`/api/changelog` 统一走 5 分钟缓存与并发去重；版本号改用语义排序修复旧版误报新版的 bug；更新日志默认展示最近 3 个版本并附「查看完整更新日志」链接，随包附带完整 `CHANGELOG.md`（x86/ARM 打包脚本均复制），面板头部右上角新增飞书交流群图标入口

## 🚀 0.4.0-rc.1 (2026-12-28)

> 升级上游 `@deepseek-ai/dsh` 至 **0.4.0-rc.1**（0.3.0 系列跨大版本升级），版本号对齐上游；本地网关、绑定、认证兜底与补丁在 0.4 实测兼容。

### 上游更新（0.3.0-rc.5 → 0.4.0-rc.1，完整见上游 Release：[rc.1](https://github.com/deepseek-ai/DeepSeek-Harness/releases/tag/dsh-v0.4.0-rc.1)）

- **新增功能**：会话全文搜索（标题、正文、思考与工具调用内容）；辅助模型配置（标题、翻译、时间线和自动审查可按任务选择模型）；工作区支持配置多个本地目录
- **体验优化**：长会话加载/滚动/输入/输出/切换流畅度改善；停止后排队消息可通过主按钮恢复；插件管理双栏导航与固定搜索框；MCP 导入新增 Kimi Code / ZCode / Antigravity 来源；LiveShare 支持 PTC 会话与图片/文件上传
- **其他变更**：调整上下文压缩与输出上限策略；Cordis 服务键分隔符由 `.` 改为 `:`（点号旧写法仍兼容映射）；PTC 运行时统一 `scoped-repl` 执行模式；DeepSeek 模型默认启用文本和图片输入

### 本地适配与核对（0.4.0-rc.1 实测）

- **`fnos-host-shell`（`cmd/fnos-host-shell.mjs`）**：认证兜底服务注入键改为 `connection:authentication`（冒号标准名），兼容点号别名；`webServer.register` 回调 `(req, res, peer)`、`tapIndex` 与信任围栏在 0.4.0-rc.1 上行为一致
- **构建与运行时补丁**：`dsh-web-frontend` polyfill、`dsh-host-webserver` 绑定 `0.0.0.0`、`dsh-attachment-local` 持久化边界、`dsh-client-ui-settings` `SettingsDescribeMirror` 均核对通过（0.4 已移除 `PRIVILEGED_METHODS` 回环钉扎，相关旧补丁自动跳过）
- **CLI 与网关**：`--port` / `--trusted-host` / `--patch` 参数未变；RPC 与 WebSocket `/api/remote.mux` 均基于相对 `document.baseURI` 解析，`/app/dsh` 统一网关垫片与 WebSocket 直通逻辑无需改动
- **原生依赖**：SQLite 搜索使用 Node 24 内置 `node:sqlite`；`node-addon-require-builtin` 官方预编译 Linux 包仅依赖 `GLIBC_2.14`/`2.17`（≤ manylinux_2_28 目标）
- **烟雾测试（`scripts/smoke-test.mjs`）**：新增非回环局域网 Host 无 token/cookie 访问首页与插件路由断言；Node 24 下 `npm ci` + 补丁脚本 + live boot 实测通过

## 🚀 0.3.0-rc.5 (2026-12-26)

> 升级上游 `@deepseek-ai/dsh` 至 **0.3.0-rc.5**，版本号对齐上游；同时合入 12-21 留下的一批本地加固（网关代理流式透传、日志轮转、env.conf 自定义环境变量、插件不兼容提示）与自动化烟雾测试。

### 上游更新（0.3.0-rc.4 → 0.3.0-rc.5，完整见上游 Release：[rc.5](https://github.com/deepseek-ai/DeepSeek-Harness/releases/tag/dsh-v0.3.0-rc.5)）

- **pwsh 工具参数兼容性**：执行时支持省略 `description` 参数直接运行命令；优化前台命令超时转入后台时的状态显示

### 本地加固（合入本次版本）

- **统一网关代理（`cmd/proxy.py`）**：非 HTML 响应改为分块流式透传，兼容 SSE（`text/event-stream`）与大文件下载；强制 `Accept-Encoding: identity` 防止 gzip 导致 HTML 垫片漏注；访问无尾斜杠 `/app/dsh` 时 302 补斜杠；垫片兼容 `Request` 对象，并支持数据区 `gateway_prefixes.conf` 追加自定义前缀；客户端中途断开不再刷屏 `proxy.log`
- **日志轮转（`cmd/main`）**：`app.log` / `dsh.log` / `proxy.log` / `dashboard.log` 超过 10MB 时轮转保留 2 份（`.1` / `.2`），防长期运行撑爆 `@appdata`
- **自定义环境变量 `env.conf`（`cmd/main`）**：数据区 `dsh_home/env.conf` 每行 `KEY=VALUE`（`#` 注释），启动时安全解析（不执行 `eval`/`source`）并注入 dsh 进程，屏蔽 `PATH`/`LD_PRELOAD`/`DSH_HOME` 等受保护键
- **面板插件不兼容提示（`cmd/dashboard.js`）**：从 `dsh.log` 识别上游 `Plugin <name>@<ver> is incompatible with dsh <ver>` 日志，对当前版本命中时在插件卡片打「日志提示不兼容」红色徽章
- **在线安装版本对齐（`cmd/install_callback` / `cmd/upgrade_callback`）**：离线包缺失时的在线 `npm install` 改为读取随包 `package.json` 里声明的 dsh 版本，而非写死的 `^0.1.0-rc.6`
- **ARM 构建 Node 对齐（`scripts/build-arm-node-modules.sh`）**：默认 `NODE_FULL` 升至 `v24.24.0`，对齐 dsh 0.3.0+ `engines.node` 与 fnOS `nodejs_v24`
- **自动化烟雾测试（`scripts/smoke-test.mjs` + CI）**：构建前校验 manifest 字段、`dashboard.js` 内联脚本、`fnos-host-shell.mjs` 语法、`proxy.py` 重写逻辑；runner Node ≥ 24 时真实启动 dsh 校验页面注入、宿主接口与信任围栏
- **文档（`README.md`）**：版本示例更新至 `0.3.0-rc.4`，安全机制表补充 `0.3.0+` 模块化认证说明与第三方插件在 fnOS 上的兼容说明

### 构建与补丁核对（0.3.0-rc.5 包已实测核对）

- 依赖树与 0.3.0-rc.4 结构一致：顶层包 738 个，无新增、无移除，388 个包版本变化（dsh 全家桶 0.3.0-rc.5 及 AWS SDK 等小版本升级）；引擎要求仍为 `node ^24.22.3 || >=26.13.1`
- 本地补丁锚点在 rc.5 上全部命中，无需改动：`dsh-web-frontend` `<head>`、`dsh-host-webserver` `isWildcardAddress(parsed)`、`dsh-attachment-local` `ensureDurableDirectory(home, parse(home).root)`、`dsh-client-ui-settings` `SettingsDescribeMirror`、`dsh-client-connection` 的 `connection.authentication` 注册表与 `isTrustedRequest`、`dsh-host-authentication-token` 经 `authentication.register` 注册
- Node 24 下 `scripts/smoke-test.mjs --dsh-root` 实测通过：dsh web 启动、`GET /` 注入、`fnos-host-shell` 路由与 Host/Origin 信任围栏均正常

## 🚀 0.3.0-rc.4 (2026-12-21)

> 升级上游 `@deepseek-ai/dsh` 至 **0.3.0-rc.4**（跨过 `0.3.0-rc.3`），版本号对齐上游；修复 `fnos-host-shell` 在 0.3.0 模块化认证下的宿主重启与 OAuth 回环转发 400 异常。

### 修复

- **宿主重启与 OAuth 回环转发接口（`cmd/fnos-host-shell.mjs`）**：`webServer.register` 路由改用前置 `authorize()` 传入的 `peer` 与 `ctx.connection.isTrustedRequest(req)`，避免在未注入 `connection.authentication` 的上下文中重复调用 `ctx.connection.admit(req)` 触发 Cordis 异常导致 `/plugins/fnos-host-shell/restart` 与 `/plugins/fnos-host-shell/oauth-relay` 返回空体 `400`（同时保留 `!peer` 时对 0.2.x 的兼容回退）

### 上游更新（0.3.0-rc.2 → 0.3.0-rc.4，完整见上游 Release：[rc.3](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3) · [rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4)）

- **自动电脑操作（CUA）默认启用**：默认启用 CUA 插件，并优化智能体和用户引导提醒；投屏预览显示虚拟指针，呈现智能体操作移动轨迹和点击位置
- **聊天模式修复**：修复聊天模式在启用插件时会额外带入非预期工具的问题
- **CUA 修复（macOS / Windows）**：修复 macOS 窗口截图可能选中虚拟指针或流光提示面板；修复 Windows 上操作失败或取消时按键与鼠标按钮未完全释放、把 UWP 临时窗口当作可操作窗口、缩放截图误报尺寸失败
- **Bash 工具参数兼容性**：执行时支持省略 `description` 参数直接运行命令

### 构建与补丁核对（0.3.0-rc.4 包已实测核对）

- 依赖树与 0.3.0-rc.2 结构一致：顶层包 721 个，无新增、无移除，仅 dsh 全家桶升至 0.3.0-rc.4，`cordis` 4.2.0 → 4.2.1、`cosmokit` 1.10.0 → 1.10.1、`schemastery` 3.20.0 → 3.20.1 及 AWS SDK / Babel 运行时小版本升级；引擎要求仍为 `node ^24.22.3 || >=26.13.1`
- 本地补丁锚点在 rc.4 上全部命中，无需改动：`dsh-web-frontend` `<head>`、`dsh-host-webserver` `isWildcardAddress(parsed)`、`dsh-attachment-local` `ensureDurableDirectory(home, parse(home).root)`、`dsh-client-ui-settings` `SettingsDescribeMirror`、`dsh-client-connection` 的 `connection.authentication` 注册表与 `browserPeer`、`dsh-host-authentication-token` 经 `authentication.register` 注册
- `dsh web --trusted-host <authority...>` 参数与 0.3.0-rc.2 一致，`cmd/main` 拼装 `--trusted-host` 的逻辑不变

## 🚀 0.3.0-rc.2.1 (2026-12-16)

> 上游 `@deepseek-ai/dsh` 仍为 **0.3.0-rc.2**（无新 rc），本版为本地修复重发布；版本号按构建段规则递增，确保 fnOS 可正常识别覆盖升级。

### 修复

- **统一网关 `/app/dsh/` 入口下会话管理与提示词建议请求丢失前缀（#24）**：扩展 `cmd/proxy.py` `_rewrite_html()` 注入的 `fetch` / `XMLHttpRequest` 路径垫片，按剥除查询串与锚点后的路径匹配 `/archived-sessions`、`/archived-sessions/*`、`/api/suggest-prompt` 与 `/api/suggest-prompt/generate`，在保留 `/plugins/*` 规则的同时补全 `/app/dsh` 网关前缀；不整体重写 `/api/`（避免误改飞牛系统接口），直连 `:28000` 与已带前缀/外部 URL 行为不变

## 🚀 0.3.0-rc.2 (2026-12-15)

> 升级上游 `@deepseek-ai/dsh` 至 **0.3.0-rc.2**（跨过 `0.3.0-rc.1`），版本号对齐上游；同步集成 #20/#21/#22/#23 本地修复。

### 上游更新（0.2.2-rc.5 → 0.3.0-rc.2，完整见 [上游 Release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2)）

- **代码审阅 / MCP 连接器 / 远程配对**：新增代码审阅页面、MCP 与 CLI 官方连接器管理、Web 远程连接设置与配对管理
- **会话与协同增强**：新增会话状态面板、已读/未读状态、导入 DeepSeek 对话、云端语音输入、语音朗读、时间线/侧栏对话/IM（QQ/Telegram/飞书/Lark）等实验性插件
- **0.3.0-rc.2 修复**：支持在插件页开启 Computer Use、修复旧版 profile 弃用 `agents` 配置启动失败、新增 `cua-mcp` 模板

### 本地补丁与 0.3.0 适配

- **浏览器桌面免 401 适配 0.3.0 模块化认证**：上游 0.3.0 将 token 鉴权拆至 `@deepseek-ai/dsh-host-authentication-token` + `connection.authentication`。随包 `--patch` 扩展 `cmd/fnos-host-shell.mjs` 在 `connection.authentication` 上注册兜底 provider（仅当 cookie 未命中时放行 `browserPeer`，仍受 Host/Origin 信任围栏 403 保护），取代对旧 `isAuthenticated` 源码字符串的脆弱替换
- **构建/运行时补丁锚点预验证（0.3.0-rc.2 包已实测核对）**：
  - `dsh-client-connection`：原生支持 `this.trustedHosts`，fence 补丁自动跳过
  - `dsh-attachment-local`：`ensureDurableDirectory(home, parse(home).root)` 锚点命中
  - `dsh-host-webserver`：`isWildcardAddress(parsed)`、`tapIndex`、`register` 锚点命中
  - `dsh-client-ui-settings`：`SettingsDescribeMirror` 锚点命中
  - `dsh-web-frontend`：`dist/index.html` `<head>` 锚点命中

### 功能与修复（#20 / #21 / #22 / #23）

- **插件市场一键重启联动飞牛应用中心（#21）**：`cmd/main` 以 `--patch` 挂载 `cmd/fnos-host-shell.patch.yml`，向 DSH 页面注入 `window.__dshHostShell.restart` 及同源接口 `/plugins/fnos-host-shell/restart`（经 `connection.admit()` 校验准入）；经 `host-shell.sock` Unix socket 委托独立面板执行 `appcenter-cli stop/start dsh`，并与面板重启共享单飞锁，完成重启后自动刷新页面，保持 `dsh.pid` 与桌面图标同步
- **Agents Anywhere 插件权限与 OAuth 回调转发（#23）**：
  - `install_callback` / `upgrade_callback` / `hot_apply`（root 权限）幂等创建 `/home/dsh`（属主 `dsh:dsh`）并把 `/home/dsh/.agents-anywhere` 软链至 `${DATA_DIR}/.agents-anywhere`（700），解决依赖 `os.userInfo().homedir` 的 `EACCES` 问题且不占系统盘
  - 新增仅限本机 `127.0.0.1`/`localhost` `/oauth/callback` 的转发助手（DSH 页面自动浮窗 + 28001 插件页折叠入口），解决 NAS 远程使用外部浏览器授权后回跳 `127.0.0.1` 无法连通问题
- **sudo 授权检测与面板折叠修复（#20）**：修复 `loadSet()` 中 `st.install||st.hot||!st.authorized` 永真导致已授权仍显示引导卡片的 bug；`sudoAuthStatus()` 补充校验 `appcenter-cli stop/start dsh`；`sudoHintFor()` 跟随 `CMD_MAIN` 并转义路径空格；`start_dashboard()` 在 root 下自动降权为应用用户
- **pnpm store 兼容 pnpm 10/11/12（#22 补全）**：`dashboard.js` 与 `cmd/main` 均剥离 `storeDir` 引号与 `/v\d+` 后缀并同步导出 `pnpm_config_store_dir`，兼容 pnpm 11/12 及插件市场内安装场景

## 🚀 0.2.2-rc.5.1 (2026-12-10)

> 上游 `@deepseek-ai/dsh` 仍为 **0.2.2-rc.5**（无新 rc），本版为本地修复重发布；版本号按构建段规则递增，避免 fnOS 对同版本/rc 号静默跳过。

### 面板新功能

- **「设置」独立标签页**：新增第 4 个 tab「设置」，收纳「定时强制更新」「sudo 授权（安装前置）」「出站代理」三张卡；版本/更新卡保留在总览（总览=状态+更新，设置=低频配置）。设置页首次切入才拉数据，语言切换/刷新全部时一并重渲染；sudo 授权卡从版本卡整体迁出，「重新检测」只重渲染设置页
- **定时强制更新（每日计划任务）**：设置页新增开关 + 每日时间（默认 03:30）+ 下次/上次执行状态。面板为常驻进程，调度用进程内每分钟 tick（不依赖系统 cron）；到点检查最新 Release，**仅当版本号严格大于已装版本**才下载并走 `hot-apply` 强制覆盖热安装（标准 `install-fpk` 对 rc 号会被 fnOS 静默跳过，无人值守不可用）。`lastRun` 持久化在 `DATA_DIR/auto-update.conf`，面板重启/停机跨过时点会补跑一次且当日不重复；手动下载在途时自动避让。前置条件：hot-apply sudo 授权已配置
- **插件页工具栏新增「刷新」按钮**（与日志页对齐，无需靠安装/启停间接刷新）

### 面板修复

- **共享工作区老装机插件安装报 `ERR_PNPM_UNEXPECTED_STORE`（#22）**：面板 `HOME` 对齐共享工作区后，pnpm 默认推导的新 store 与旧 `node_modules` 链接的 `@appdata/.pnpm-store` 不一致。现从 `node_modules/.modules.yaml` 读取 `storeDir` 显式传给 pnpm，老文件未记录时回退数据区旧 store；错误提示同步给出 store 漂移与重建指引
- **统一网关 `/app/dsh` 入口插件绝对路径请求丢失前缀（#19）**：`cmd/proxy.py` 重写 HTML 时注入 fetch/XHR 垫片，把 `/plugins/...` 补为 `/app/dsh/plugins/...`；直连 `:28000` 与其他绝对资源路径不受影响
- **插件「安装」真机验证暴露 3 层既有缺陷并修复**（2026-11-19 NAS 实测，安装链路原状：必失败）：
  1. 面板经 `restart-dashboard`/hot-apply 拉起时不经过 `main start()` 的 PATH 注入段 → `pnpm` ENOENT。dashboard.js 启动时自行注入 node bin + corepack shims（谁拉起都自愈）
  2. corepack 默认拉最新 pnpm（12.x），而 profile 由 pnpm@11 创建（store v11）→ store 大版本不匹配。改为读 `node_modules/.modules.yaml` 的 `packageManager` 记录，经 `corepack pnpm@<ver>` 钉版本调用（显式用 NODE_BIN 执行，规避 shebang 找不到 node）
  3. pnpm 按 HOME 推导 store 路径，面板裸 `HOME=/home/dsh` 与 dsh 主进程 `HOME=DSH_HOME` 不一致 → 误导性 "different major version" 报错。`pnpmEnv()` 对齐 HOME/COREPACK_HOME/npm_config_prefix
- **开关 UI 现代化**：定时强制更新 + 日志自动刷新两处原生 checkbox 换纯 CSS 滑动开关（`.switch`，主题自适应，保留原 onchange 逻辑与键盘可达性）
- **刷新类按钮点击反馈**：图标转一圈（事件委托按 `ICONS.refresh` 精确匹配，模板与动态渲染按钮全覆盖；自管 busy 的按钮由持续旋转无缝接管）

### 面板细节

- `verCmp` 版本比较遵循 SemVer：同核心号下正式版 `0.2.2` > 预发布 `0.2.2-rc.5`，构建段 `rc.5.1` > `rc.5`（防本地构建被 Release 同号包无人值守降级）

## 🚀 0.2.2-rc.5 (2026-11-19)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.2-rc.5**，版本号严格对齐上游，无本地功能改动。

### 上游更新（rc.3 → rc.4 → rc.5，完整见[上游 Release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)）

- **DeepSeek 服务端搜索**：DeepSeek 模型改用服务端搜索，搜索不按次收费；其他模型默认使用 DeepSeek Search API（rc.5）
- **模型请求异常响应优化**（rc.4）
- **LiveShare 桌面端分享修复**（rc.4）

### 本地补丁兼容性（升级前预验证）

5 处补丁锚点已在 rc.5 npm 包上核对，与 rc.3 形态一致全部兼容：

| 补丁 | rc.5 状态 |
| --- | --- |
| settings host-mode（构建期） | 上游原生支持（`SettingsDescribeMirror` 命中），脚本写 native 标记通过 |
| crypto.randomUUID polyfill（构建期） | 注入成功 |
| 特权 API fence（运行时） | 上游原生 `trustedHosts`（4 参签名与 rc.3 相同），无 `[]` 残留，补丁自动跳过 |
| 浏览器 401 放行（运行时） | `old4b` 新签名锚点命中 |
| 附件 EACCES 权限隔离（运行时，#9） | `ensureDurableDirectory(home, parse(home).root)` 锚点命中 |

## 🚀 0.2.2-rc.3 (2026-11-16)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.2-rc.3**（上游 2026-11-13 发布），版本号严格对齐上游。上游本版为小步迭代：一项实验性新功能 + 一项 Windows 桌面端修复。

### 上游主要更新（完整见[上游 Release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.3)）

- **实验性 DeepSeek 会话导入插件**：新增 `@deepseek-ai/dsh-deepseek-chat-import`，把 DeepSeek App / 网页版的历史会话导入指定工作区继续聊（by @imccyu）。该包随 dependencies 全量离线打包，装后可在面板「插件管理」看到
- **Windows 桌面端修复**：应用内更新失败、更新后无法自动重开（by @winewill）
- 依赖树变化：agent-team 包家族去 experimental 前缀改名（`dsh-experimental-agent-team` → `dsh-agent-team` 等），`dsh-office-to-pdf`、`dsh-deepseek-account-platform` 移除

### 本地改动

- **`cmd/main` 特权 fence「上游已原生修复」检测串适配 rc.3**：原生调用升级为 4 参 `isTrustedApiRequest(request, trustedHosts, bindHost, protocol)`（新增监听绑定地址放行），旧检测串（带右括号）失配 → app.log 会误报 "already patched"。检测串放宽后日志恢复准确（仅诊断措辞，不影响任何实际行为）
- **`app/server/package-lock.json` 首次对齐上游版本**：此前停留在 0.1.x 时代的 rc.1，本次按 rc.3 真实依赖树重新生成，全部 resolved URL 锁 registry.npmjs.org（CI 用 `npm install` 不受影响，仅消除隐患）

### 本地补丁兼容性（升级前预验证）

5 处本地补丁的锚点已在 rc.3 npm 包全量依赖树上逐个核对，全部兼容：

| 补丁 | rc.3 状态 |
| --- | --- |
| settings host-mode（构建期） | 上游 0.2.1+ 原生架构不变（`SettingsDescribeMirror` 命中、isLoopback 三元已无）→ patch 脚本写 native 标记通过 |
| crypto.randomUUID polyfill（构建期） | `dsh-web-frontend/dist/index.html` 存在且零引用 randomUUID → 注入照常 |
| 特权 API fence `[]` 钉扎（运行时） | 仍零钉扎无需补丁；围栏语义不变（Host 白名单 + sec-fetch-site + Origin 同源），另新增绑定地址放行 |
| 浏览器 401 放行（运行时） | `isAuthenticated(request, secure = false)` old4b 锚点字节级精确命中 |
| 附件 EACCES 权限隔离（运行时，#9） | `ensureDurableDirectory(home, parse(home).root)` 锚点命中 |

另核对：`--trusted-host` variadic 仍在 `dsh-web-app/lib/startup.js`；全部 87 个 `@deepseek-ai/dsh-*` 子包钉在 0.2.2-rc.3。

## 🚀 0.2.2-rc.2 (2026-11-13)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.2-rc.2**，版本号严格对齐上游。**发布当天面板追加了 4 处修复/改进（已重新打包覆盖 Release 资产，13:43 后下载的包均含）**，见下方「管理面板追加更新」。

### 🛠 管理面板追加更新（发布当天，随同版本 fpk 重新打包）

- **修复 sudo 授权误报未授权**：`sudo -l` 长规则输出会从 token 中间硬折行（实测 `hot-apply` 被切成 `ho`/`t-apply`），文本解析永远匹配不上 → 用户反复授权黄条依旧。现文本解析未命中时改用 `sudo -n -l <命令>` 退出码直接探测，与显示格式彻底解耦；「重新检测」按钮补上加载态与结果 toast（此前点击无任何反馈）。
- **日志按天查看**：新增日期下拉（默认「今天」），后端按"日期块"过滤（无日期戳的折行续行归属上一个日期块，不错分）；可选「全部日期」看完整日志；读取上限 512KB → 2MB。
- **日志默认显示最底部**：首次加载自动滚到最新；自动刷新时用户上翻则保持位置不打断。
- **标准安装静默跳过 → 引导弹窗改走热安装**：fnOS 应用中心对 rc 预发布号（rc.1 → rc.2）会把标准安装判为「已安装」直接跳过（版本不变、进程不重启、无任何报错）。后端在安装派发后轮询版本 90s，检测到未变化时前端弹窗引导改用「强制覆盖热安装」，一键接管。
- **下载尺寸动态显示**：「GitHub 直链」旁的包体积从硬编码 `约 165MB` 改为从 Release 资产实时读取（当前实际 219MB）。
- **修复英文提示内嵌引号转义回归 → 整页 SyntaxError (#18)**：感谢 [Solismuchengxue](https://github.com/Solismuchengxue) 精准定位。面板 i18n 英文 `applySkipMsg` 内嵌双引号经 `HTML_TMPL` 模板字面量消耗一层转义后，浏览器收到裸引号提前终结字符串 → 整个内联脚本 `Unexpected identifier 'already'`，面板停占位骨架（无论界面语言）。修复：内层引用改单引号；并按反馈者建议**新增 `scripts/verify-inline-js.js`**（求值模板 → `vm.Script` 校验渲染后的浏览器脚本），已挂入打包工作流硬校验，"服务端可解析但渲染产物语法错误"的问题今后到不了 Release。

### 上游主要更新（节选，完整见[上游 Release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.2)）

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.2-rc.2**，版本号严格对齐上游，无本地功能改动。

### 上游主要更新（节选，完整见[上游 Release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.2)）

- **SubAgent 具名与多层协作**：AgentTeam 可按会话开启，共用成员与任务面板
- **Git Worktree 审阅增强**：按分支、提交和文件类型审阅改动，直接处理 GitHub 评审、同步已审阅进度和更新分支
- **API Key 掩码管理**：已保存密钥以掩码显示，支持整体替换或清除，不显示完整旧密钥
- **模型请求失败重试设置**：可选重试条件、次数和等待时间；临时请求失败可直接「继续生成」
- **侧栏文件搜索**：按名称或路径查找，可调整排除规则与隐藏文件显示
- **稳定性关键修复**：可选插件加载失败不再拖垮整个 Web 页面（此前跨版本升级第三方插件不兼容会导致崩溃循环，本版大幅缓解）；另有文件树特殊文件名崩溃、聊天更新卡住、消息重复提交、停止任务资源提前释放等修复
- 界面体验：菜单定位重做、暗色模式浮层、侧栏长列表滚动、消息上下文提示、会话首页动画等多处优化

### 本地补丁兼容性（升级前预验证）

5 处本地补丁的锚点已在 rc.2 npm 包上逐个核对，全部兼容：

| 补丁 | rc.2 状态 |
| --- | --- |
| settings host-mode（构建期） | 上游 0.2.1+ 已重构移除 isLoopback 限制、原生放行非回环；补丁脚本写 native 标记通过 |
| crypto.randomUUID polyfill（构建期） | 注入成功 |
| 特权 API fence `[]` 钉扎（运行时） | 上游已原生 `trustedHosts`，补丁自动跳过 |
| 浏览器 401 放行（运行时） | 上游 `isAuthenticated` 签名新增 `secure` 参数，`cmd/main` 的 `old4b` 新签名锚点命中 |
| 附件 EACCES 权限隔离（运行时，#9） | `ensureDurableDirectory(home, parse(home).root)` 锚点命中 |

### 相关

- 账号登录（左下角「登录」）限制与解法见 [docs/dsh-account-login.md](docs/dsh-account-login.md)（#17）

## 🚀 0.2.2-rc.1 (2026-11-05)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.2-rc.1**（0.2.2 系列首个 RC，大版本）。

### 🛠 管理面板更新

#### 本地上传 fpk 一键安装

- **新增「上传 fpk 安装」入口（置于按钮行首位、主按钮样式）**：解决 NAS 直连 GitHub 失败（半死连接 / 无出站代理）时无法获取更新包的场景。用户在本机浏览器选择 Release 的 fpk → 直接上传到 NAS 的 update 目录 → 自动出现在「已下载的更新」列表 → 点「标准安装」或「强制覆盖热安装」即可，全程不依赖 NAS 访问 GitHub。
- **上传实现要点**：
  - **流式落盘**：原始二进制 PUT 流写入 `.uploading` 临时文件，400MB 级 fpk 不整包进内存；
  - **安全校验**：仅 `.fpk` 后缀、`basename` 化防路径穿越、zip 魔数校验（拒绝改名伪装的文件）、600MB 大小上限、60s 空闲看门狗（与下载侧同一思路，卡住自动中止并清理临时文件）；
  - **提前拒绝不掐连接**：超限/类型错误时排空请求体再回包，浏览器能拿到友好错误而非「传输中断」；
  - **中断无残留**：上传中止/失败自动删除 `.uploading` 半成品。
- **多文件逐个安装**：update 目录存在多个 fpk 时，列表每行出现「装这个」按钮，不再只能安装排序最后一个；安装/热安装接口新增可选 `name` 参数（服务端校验必须真实存在于列表内，不存在则安全回退，杜绝任意路径）。

#### 重启面板（热安装后加载新代码）

- **问题**：热安装只重启 dsh/proxy，`stop()` 刻意保留面板进程，`start_dashboard()` 见 pid 存活即跳过 —— 结果面板始终运行覆盖前的旧 `cmd/dashboard.js`，用户看不到新功能，只能重启整个应用。
- **修复**：
  - `cmd/main` 新增 `restart-dashboard` 子命令：优雅终止面板（SIGTERM → 5s 后 SIGKILL），等待端口真正释放后拉起新进程，并校验新 pid 存活；
  - `hot-apply` 成功落地后**自动重启面板**，无需用户手动操作；
  - 面板工具栏新增「重启面板」按钮 + `POST /api/dashboard/restart`，确认弹窗 → 派发 → 轮询 pid 变化 → 成功后整页刷新加载新 UI；
  - 面板启动时自行写入 `dashboard.pid`（仅当文件指向的进程已死才覆盖），避免「旧面板还活着」时丢失唯一线索；
  - 旧面板收到重启指令后 2s 主动关闭监听并退出，`cmd/main` 固定等待 3s 再拉起，规避端口竞争导致的 `EADDRINUSE`；
  - 面板派发的所有子进程统一补齐 `TRIM_PKGVAR` 等环境变量，避免 `cmd/main` 推导出错误的 `DATA_DIR`。
#### 面板原生集成 aria2c 16 线程加速与插件版本/UI 强化

- **下载引擎升级**：面板自动探测系统是否存在 `aria2c`。检测到时（如 fnOS 官方默认集成）自动启用 `aria2c -c -s 16 -x 16 --all-proxy=...` 启动 16 线程断点续传加速下载，并自动走面板配置的出站代理，下载速度可达原单线程的数倍；在无 aria2 环境平滑回退到 Node.js 原生下载；
- **插件卡片边框与层级美化**：为卡片增加明确的 `--border` 边框、独立卡片背景与柔和阴影，hover 时高亮加深边框，彻底解决此前卡片混成一片、无边框线区分的问题；
- **官方实验性插件版本精准识别**：扩充插件版本检索范围至应用内置的 `server/node_modules` 目录，正确读出出厂自带插件版本号（如 `0.2.2-rc.1`），消除官方插件在面板中被误显示为“未安装”的缺陷。
#### 代理隧道 TLS 握手修复与环境变量覆盖修复 (#14)

> 感谢 [cygnushan](https://github.com/cygnushan) 对本缺陷的根因定位、复现与真机验证（PR #15 提供的回归思路已吸收）。

- **面板出站代理下载修复（关键）**：此前面板 `makeRequest` 在 HTTP CONNECT 代理隧道建立后，将原始 TCP socket 直传给 `https.request`，缺少 TLS 握手层，导致明文 HTTP 打入 443 端口被远端挂断，所有走代理的 HTTPS 下载与 API 请求均失败；现引入 `tls.connect` 正确完成 TLS 握手；
- **出站代理环境同步修复 (#14)**：
  - `cmd/main` 改为以 `proxy.conf` 为权威事实源：清空代理时显式 `unset` 全部 6 个代理环境变量并 `--unset` Git 全局代理，不再因继承常驻面板进程环境而跳过清理；
  - 面板保存代理时同步更新自身 `process.env`，并在派生子进程的 `childEnv()` 中严格同步最新代理配置，彻底解决清空/更换代理后「重启 dsh」仍继承旧失效代理的问题。
#### 修复 fpk 上传魔数校验（支持 gzip/tar.gz 与 zip 容器）

- **根因**：fnpack 打包产出的真实 `.fpk` 文件本质是 `gzip (tar.gz)` 归档（魔数 `0x1f, 0x8b`），而此前魔数校验硬编码了 ZIP 的 `0x50, 0x4b`，导致真实有效的 fpk 文件上传后被拒绝并误报“不是有效的 fpk (zip) 文件”；
- **修复**：魔数校验扩充支持 `0x1f, 0x8b` (gzip) 与 `0x50, 0x4b` (zip)，确保无论哪种打包格式的 fpk 均能顺利通过校验并完成上传落盘。
#### 客户端脚本转义修复（彻底解决面板全部变 ... 骨架未渲染问题）

- **根因**：
  1. `applyUpdate` / `applyHotUpdate` 的模态弹窗文本中使用了 `"

"`，在 Node.js 模板字符串求值后直接变成了真实换行符，浏览器在解析双引号字符串时直接触发 `SyntaxError: Invalid or unexpected token`；
  2. `uploadBtn` 原本内嵌了 `onclick="$('fpkInput').click()"`，在模板字符串求值后单引号闭合了外层单引号，浏览器触发 `SyntaxError: Unexpected identifier 'fpkInput'`；
  3. 语法错误导致整个 `<script>` 脚本完全崩溃中断执行，`applyTheme()`、`applyStaticLang()`、`loadAll()` 全未执行，页面停留在静态骨架状态（全部呈现 `...` 和无文本按钮）。
- **修复**：
  - `"

"` 改为 `"\n\n"` 规避模板字符串解析时的非预期断行；
  - 提取 `triggerUpload()` 辅助函数，避免在内联 HTML 属性中拼接转义单引号；
  - 增加自动化端到端测试，验证实际传输给浏览器的 JS 脚本语法 0 报错并通过 Chrome 无头渲染验证。
#### 插件卡片布局优化 (#13)

- **问题**：插件名被限宽 260px 后长名称（如 `@deepseek-ai/dsh-experimental-*`）被截断成 `@deepseek-ai/dsh-experimen...`；右侧状态胶囊、徽章、启用/禁用、删除按钮挤在同一行，元素高度不一致（pill 22px / badge 自适应 / btn padding 撑高），换行后高低错落。
- **修复**：
  - **名称独占首行**：`flex:1` 可伸缩 + `text-overflow:ellipsis`，保留完整 `title` 悬浮提示；
  - **操作区独立第二行并右对齐**：状态 / 徽章 / 开关 / 删除统一排列，长名称不再挤压按钮；
  - **统一控件高度 22px**：`.ops .btn`、`.ops .icon-btn`、`.badge`、`.pill` 基线对齐（`box-sizing:border-box`）；
  - **版本缺失显示「未安装」**：bundles 里登记但 `node_modules` 未安装、依赖表无声明时，原先显示裸 `?`，现明确提示未安装。

#### 元数据修正：maintainer 归还上游

- `manifest` 的 `maintainer` / `maintainer_url` 原先指向本项目（techysy），与 fnOS 语义不符 —— 本包是**二次打包分发**，应用中心「开发者」应显示上游：
  - `maintainer = deepseek-ai`，`maintainer_url = https://github.com/deepseek-ai/deepseek-harness`
  - `distributor` 保留 `techysy`，指向本项目的二次打包与面板增强
- 伴生桌面面板 `dsh-dashboard` 是本项目原创，其 `maintainer` 保持 `techysy` 不变。
- 顺带清理 manifest 中残留的零宽字符（U+200B），避免链接复制后 404。
#### 🐛 修复

- **缺失的 i18n 文案**（截图可见 `sudoAlready` 原文裸露）：`sudoFoot` / `sudoRecheck` / `sudoPartial` / `sudoAlready` / `cmdInstall` / `cmdHot` / `sudoPartialTip` / `applyNeedInstall` / `applyNeedHot` 共 9 个 key 中英文均未定义，已全部补齐（中英各 146 条，完全对齐）。
- **下载失败提示信息量不足**：失败行下方新增引导文案，明确「若 NAS 无法直连 GitHub，可用电脑下载后上传，或配置出站代理」。
- **安装失败原因被吞**：标准安装失败时原先固定显示「安装失败」，现透出服务端具体错误（如「update 目录没有已下载的 fpk」）。

### ✨ 上游主要特性（0.2.1-rc.5 → 0.2.2-rc.1）

- **移动端全面适配**：软键盘交互、导航与窄屏布局优化，菜单与操作入口在手机上保持可用。
- **工作台交互增强**：
  - 统一右键与键盘菜单，覆盖会话、工作区与侧边栏，支持开发者扩展；
  - 文件预览支持常驻目录树与文件定位；
  - 支持将聊天文本作为引用插入输入框；完整历史会话可复制为 Markdown；
  - 工作步骤收起后保留全部助手文字回复，可切换「仅最终回答」。
- **多语言界面**：新增日语、西班牙语、法语、德语、俄语、巴西葡萄牙语文案。
- **插件管理增强**：插件详情支持富文本展示；支持更新第三方插件包，热更新失败时自动回退旧版本。
- **新增实验性能力**：`subagent_oar`（委派给本机 Codex/Claude CLI）、个性化推荐、开发者工具-统计、变更请求与工作树（独立 Git 工作树 + PR 差异查看）。
- **新工具**：默认关闭的 `apply_patch`，一次完成多文件新增/编辑/删除/移动。
- **大量问题修复**：AGENTS.md 预算隔离、子代理/会话分支识别、历史会话打不开、Web Fetch 编码、Markdown 渲染、Trajectory 展示等。

### ⚠️ 不兼容变更（升级需注意）

- **Node.js 最低版本提高至 24.9**：`@deepseek-ai/dsh@0.2.2-rc.1` 的 `package.json` 新增 `engines: node >=24.9.0`。fnOS 的 `nodejs_v24` 依赖应用需提供满足该版本的运行时；本包已在 CI（Node 24）构建验证，若你的 NAS 上 `node -v` 低于 24.9 请先升级依赖应用。
- **PTC 架构调整**：原生/PTC 工具执行拆分为按 Agent 作用域选择的插件，PTC 改由配置 overlay 启用；旧 `tools.mode` 与 `DSH_TOOLS_MODE` 需迁移。SSH helper 协议 2→3。
- **自定义插件迁移**：需适配异步会话投影句柄；`tools.resolve/executable` 与提示词组装接口有变更。
- **「Git 工作树」插件合并**：此前启用独立插件的用户需手动从 profile 的 `dsh.profile.bundles` 移除 `@deepseek-ai/dsh-experimental-tool-worktree`。

### 🔧 本地补丁适配（已逐一实测 0.2.2-rc.1 产物）

- **特权 API 回环钉扎补丁 → 上游原生修复**：0.2.2 重写信任判定为统一的 `isTrusted()`（`isTrustedApiRequest` 增加 `bindHost`/`protocol` 参数），不再有 `PRIVILEGED_METHODS` 回环硬编码，原 A/B/C 三条补丁失去匹配目标属**预期**，运行时自动识别为「已原生修复」，不会误改。局域网访问不再 403。
- **浏览器鉴权绕过补丁 → 继续生效**：`isAuthenticated()` 结构未变（403 围栏仍在其之前执行），补丁正常注入，fnOS 桌面图标免密直连保持。
- **附件 @appshare EACCES 补丁（#9）→ 继续生效**：`ensureDurableDirectory(home, parse(home).root)` 目标串仍精确存在。
- **crypto.randomUUID polyfill → 继续生效**：局域网 HTTP 非安全上下文注入成功。
- **Settings 宿主模式补丁 → 自动跳过**：上游 0.2.1+ 已原生支持非回环，补丁识别架构后平滑跳过。
- `package-lock.json` 保持锁定 npmjs 官方源。

### 🛠 面板修复（沿用 #11）

- 更新下载 60 秒停滞看门狗、停止全阶段生效、Promise 防悬挂、按钮状态由服务端驱动（详见 0.2.1-rc.5 条目）。

## 🚀 0.2.1-rc.5 (2026-11-03)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.1-rc.5**（汇总 rc.3 / rc.4 / rc.5 变更，增量较小）；修复管理面板更新下载卡死与停止无效 (#11)。

### ✨ 上游变更（0.2.1-rc.2 → 0.2.1-rc.5）

- **0.2.1-rc.3**：左侧栏、会话视图与右侧栏新增「更多」菜单，方便浏览和创建插件；修复切换会话后「新会话」找不回未发送草稿；DeepSeek API Key 适配器的模型列表更新方式与账号登录模式对齐。
- **0.2.1-rc.4**：修复 ACP 模式下诊断输出混入 stdout 的问题。
- **0.2.1-rc.5**：优化对话中思考内容的展示效果。

### 🛠 面板修复 (#11)

- **一键下载卡死**：GitHub 直链「半死连接」以零星字节反复重置 120s 空闲超时，进度条永久卡住且页面无法恢复；新增 **60 秒停滞看门狗**（`res.on("data")` 刷新时间戳 + 5s 轮询检查），超时即中止并提示「下载停滞 (60 秒无数据)， 已中止」；持续有字节的慢速下载不受影响。
- **停止按钮无效**：原实现在建连/302 跳转阶段拿不到 req 引用，停止接口直接空转；改为先置 `cancelling` 标志再销毁全部在途连接（含 302 跳转链），任意阶段均可即时取消。
- **Promise 悬挂防护**：`downloadToFile` 收敛为单次 settle（`settled` + `done()/fail()`），并监听 req `close` 作为兜底，避免连接销毁后 Promise 永不返回。
- **前端按钮状态**：停止按钮禁用态改由 `/api/update/state` 的 `cancelling` 字段驱动，不再被每秒进度重绘覆盖；接口失败时自动复位按钮。

### 📦 补丁与打包

- `crypto.randomUUID` polyfill 继续生效（局域网 HTTP 非安全上下文）；
- Settings 宿主模式补丁：上游 0.2.1+ 已原生支持非回环访问，补丁识别新架构并平滑跳过历史替换；
- `package-lock.json` 保持锁定 npmjs 官方源。

### ⚠️ 升级注意

- 数据保留：会话、API Key、代理配置、信任域名均完整保留。

## 🚀 0.2.1-rc.2 (2026-10-19)

> 升级上游 `@deepseek-ai/dsh` 至 **0.2.1-rc.2**（汇总 0.2.1-rc.1 与 rc.2 变更）。

### ✨ 上游主要特性

- **模型与搜索能力**：
  - 适配 **DeepSeek-V4.1-Flash-1017** 模型；
  - 适配 DeepSeek 官方 **Search 与 Fetch API**，可在网页搜索设置中开启；
  - 自定义模型 API 支持在 Web UI 中直接配置各模型推理等级；
  - `pi-ai` 路由更新至 1.0.2，支持会话中动态工具扩展与系统提示词更新。
- **插件体系全生命周期**：
  - 支持从「**自定义插件索引源**」发现并安装插件；
  - 插件管理页新增「让 Agent 创建插件」入口；
  - 完整支持插件的启用、停用、卸载及依赖同步；可热重载插件无需重启直接生效；
  - 新增实验性官方组合包：开发者工具 DevTools（原始会话日志、双向定位、内嵌 Node 调试器）、思考过程机器翻译插件、Git Worktrees 插件。
- **轻量/极简模式与交互增强**：
  - 极简模式支持读取图片与长上下文自动压缩，支持 `/compact` 手动压缩命令；
  - Web 版支持在局域网/本机 HTTP 访问时直接登录 DeepSeek 账号；
  - 自动识别消息中的敏感密钥/Token 并默认遮罩脱敏；
  - 大量 Web 终端、布局、命令输入、会话兼容性 bug 修复。

### 🔧 本地打包与补丁适配

- **管理面板更新能力增强（解决同版本死锁与免手动上传）**：
  - 增加「强制重新下载本版」支持，放宽 `tag === cur` 拦截，允许用户直接重新拉取最新构建包；
  - 增加「强制覆盖热安装 (解包替换)」机制（`cmd/main hot-apply`），直接原地解包 fpk 内置的经过官方打包体系完整构建的产物并安全重启，彻底绕过 fnOS 对相同版本号静默跳过/拒绝安装的限制；
  - 优化 sudo 白名单规则与指令提示，支持同时对 `install-fpk` 与 `hot-apply` 命令授权。
- **放宽 0.0.0.0 局域网绑定限制**：上游 0.2.1-rc.2 在 `dsh-host-webserver` 引入了 `isWildcardAddress` 校验，强制拒绝 `0.0.0.0` 绑定配置；`cmd/main` 增加运行时补丁放宽该限制，确保局域网直接访问 28000 端口。
- **桌面 401 鉴权绕过补丁升级**：适配上游 `isAuthenticated(request, secure = false)` 新函数签名，继续确保 fnOS 桌面图标无感免密直连。
- **Settings 宿主模式补丁升级**：识别上游 0.2.1+ 原生解除非回环限制架构，平滑跳过历史 `isLoopback ? "host" : "memory"` 替换。
- **既有补丁审计**：
  - 0.0.0.0 局域网绑定与 `--trusted-host` 围栏放行机制保持有效；
  - 附件 `@appshare` 跨目录同步边界补丁（issue #9）继续生效；
  - `package-lock.json` 保持锁定 npmjs 官方源（683 项依赖）。

##  dsh-dashboard v1.0.2 (2026-10-09)

> 伴生桌面应用 `dsh-dashboard` 独立修复（主应用 fpk 不变）。修复应用中心"重启应用"后管理面板窗口 `Bad Gateway` / 连接拒绝的问题。

### 🐛 修复

- **应用中心重启后服务被 fnOS 误判回收**：`cmd/main` 末尾恒 `exit 0` 掩盖了 `status` 分支的真实退出码。fnOS 依据 `cmd/main status` 的退出码判定应用运行状态，误判"未运行"后在 start 之后回收刚拉起的 proxy → 网关 `app.sock` / `28003` 无人监听 → 窗口 `Bad Gateway`。改为透传 case 分支退出码（running→0 / 其他→1）。NAS 上 stop→start 全周期 A/B 验证：带 `exit 0` 必现，删除后进程存活。同根因见 HermesAgent v1.2.6。

##  dsh-dashboard v1.0.1 (2026-10-09)

> 伴生桌面应用 `dsh-dashboard` 独立修复（主应用 fpk 不变）。修复 NAS 重启后管理面板窗口显示 `Bad Gateway` 的问题。

### 🐛 修复

- **重启后开机自启被陈旧 pid 文件短路（Bad Gateway）**：`cmd/main` 旧版仅用 `kill -0 <pid>` 判活。NAS 重启后 `@appdata` 中的 `proxy.pid` 残留，若该 pid 恰好被系统其他进程复用，即误判"proxy 已在运行"而跳过启动 → 统一网关 `app.sock` 无人监听 → fnOS 网关直接回 `Bad Gateway`。现在校验 `/proc/<pid>/cmdline` 确属本应用 `proxy.py` 后才认定在跑，陈旧/复用 pid 一律清理重启。
- **启动健康检查与自愈重试**：`start` 后轮询 TCP 端口与 unix socket 端点（最长 20s），进程活着但端点不通（如开机阶段卷/软链未就绪导致 socket 绑定失败的僵尸态）时自动杀掉重试，最多 3 轮；`stop` 只杀 cmdline 确认属于本应用的进程，防 pid 复用误杀无关进程。
- **网关 socket 绑定退避重试**：`proxy.py` 中 `app.sock` 绑定失败（开机时 `/var/apps/<app>/target` 软链或文件系统未就绪）改为带退避的内部重试；绑定最终失败视为致命错误非 0 退出，交给 `cmd/main` 重启重试，不再"进程存活但哪儿都不通"。
- **python3 探测扩展**：兼容 `python3` 装在 `python3`（非 `python312`）依赖包或其他路径的 fnOS 环境，避免开机自启时找不到解释器静默失败。

## 🚀 0.2.0-rc.2.6 (2026-10-02)

> 增加独立伴生桌面窗口应用 `dsh-dashboard`（DSH 管理面板）。上游不变（0.2.0-rc.2），fpk 版本 = 上游 + 构建段 6。

### ✨ 新增

- **DSH 管理面板独立桌面窗口应用（`dashboard-app/`）**：由于 fnOS 架构限制每个 fpk 包仅允许声明一个桌面图标启动入口，为提供独立的 28001 管理面板窗口图标，构建了独立的伴生桌面微应用 `dsh-dashboard`（桌面名称「DSH 管理面板」）。
  - **跨平台通用包（`platform = all`）**：纯 Python 标准库编写的零依赖原生代理，单个 fpk 支持 x86_64 与 ARM64 双架构。
  - **统一网关与安全围栏打通**：对接 fnOS 微应用网关（`microApp: true` / `/app/dsh-dashboard/` / `app.sock`），自动去除请求网关前缀并将 Host 重写为回环地址以规避面板信任围栏，同时完成 HTML 绝对 API 路径动态重写。
  - **独立工作流**：在 `.github/workflows/build-dashboard-app.yml` 中提供独立手动的 GitHub Actions 打包工作流，无需频繁跟随上游 dsh 重构。

## 🚀 0.2.0-rc.2.5 (2026-10-01)

> 管理面板体验再强化。上游不变（0.2.0-rc.2），fpk 版本 = 上游 + 构建段 5。

### 🐛 修复

- **管理面板「重启 dsh」按钮点击无响应（#10）**：UI 重构中遗漏了前端 `restartDsh(btn)` 处理函数导致点击无事件。补齐完整的前端交互逻辑（模态确认弹窗、记录旧 PID、按钮 busy 旋转动画、发送 `/api/dsh/restart`、轮询检测新 PID 产生与健康恢复、超时提示与自动恢复）。

### ✨ 强化

- **日志工具栏增强**：增加自定义实时过滤输入框（支持输入任意关键字防抖过滤），以及一键滚动到底部按钮。

## 🚀 0.2.0-rc.2.4 (2026-10-01)

> 修复图片输入在 `@appshare` 工作区因 EACCES 权限错误被误报 `session/agent-busy`（#9）。上游不变（0.2.0-rc.2），fpk 版本 = 上游 + 构建段 4。

### 🐛 修复

- **图片上传/持久化在共享工作区报 EACCES 权限错误（#9）**：上游 `dsh-attachment-local` 的 `ensureDurableHome` 默认向上遍历同步父目录到文件系统根目录（`parse(home).root`），在共享工作区（`/vol<N>/@appshare/dsh/dsh_home`）下会尝试 open 祖先目录 `/vol<N>/@appshare`，而 fnOS 共享根目录普通应用账户无权读取触发 `EACCES`，进而被包装为误导性的 `prompt rejected (session/agent-busy)`。在 `cmd/main` 增加运行时幂等兼容补丁，将向上同步边界限制在 `dsh_home` 内部，防止越界访问系统目录。

## 🚀 0.2.0-rc.2.3 (2026-10-01)

> 面板下载体验完善（真机使用反馈）。上游不变（0.2.0-rc.2），fpk 版本 = 上游 + 构建段 3。

### ✨ 变更

- **停止下载**：进度条旁新增停止按钮；后端 destroy 进行中的请求并清理半成品
- **复制下载直链**：版本卡片新增「复制直链」按钮，按本机架构返回 Release 直链 —— 用户可用 IDM 等工具全速下载，再经飞牛文件管理器/SMB 把 fpk 放进共享区 update 目录，面板「安装更新」识别安装
- **`.part` 临时文件**：下载先写 `<dest>.part`，完成后改名 —— 中断/取消/失败不再残留可被误装的损坏 fpk（此前直接写最终名）
- **下载超时 30s → 120s**：慢代理 CONNECT 建链超 30s 即误报"下载失败: timeout"（真机两次复现），放宽后首连成功

## 🚀 0.2.0-rc.2.2 (2026-10-01)

> **打通 fnOS 统一网关 `/app/dsh`** —— DDNS / 自定义域名 HTTPS 场景的正解入口。此前文档结论"统一网关不可行"系误判：网关路由一直是通的，是 `cmd/proxy.py` 从不剥离 `/app/dsh` 前缀，dsh 对该路径返回 SPA 404 被误读为路由失败。

### ✨ 变更

- **统一网关入口**：`https://<fnOS访问域名>/app/dsh/`（fnOS 登录保护、HTTPS 同源、无混合内容、免暴露 28000）—— 适用于局域网 5666/5667、DDNS 自定义域名、FN Connect 全部场景
- **桌面入口改走网关**：`app/ui/config` 增加 `microApp` / `gatewaySocket` / `gatewayPrefix` 声明（对齐官方微应用 fygo-browser 的接入方式），fnOS 桌面图标经 `/app/dsh/` 加载；manifest 声明 `micro_app = true`，安装时 appcenter 自动注册网关路由
- `cmd/proxy.py`：剥离 `/app/dsh` 前缀后转发；`Origin`/`Referer` 头同步 rebasing 为回环地址（dsh fence 校验 `Origin.host === Host`，不改写则网关侧 POST 全 403）；**WebSocket 升级走原始 socket 直通**（`Connection: Upgrade` 必须保留才能进后端升级分支，http.client 对 101 处理不可靠 —— 之前 RPC 的 `remote.mux` 连不上即此因）

### 📌 访问方式（本版起）

| 场景 | 入口 |
|------|------|
| 局域网直连 | `http://<NAS_IP>:28000`（不变） |
| fnOS 网页内 | 桌面图标（走网关，与访问 fnOS 的域名/协议无关） |
| DDNS / FN Connect 远程 | 登录 fnOS 后访问 `/app/dsh/` 或点桌面图标 |

28000 直连入口保留，但远程场景推荐网关入口。

## 🚀 0.2.0-rc.2.1 (2026-10-01)

> 处理 0.2.0-rc.2 后提交的 issue：#2 / #5 / #7（已真机验证）；#3 核查后确认修法不成立，保持打开（见下）。**本版起 fpk 版本 = 上游版本 + 纯数字构建段**（`0.2.0-rc.2.1` = 上游 rc.2 + 第 1 次本地修复发布），旧"同版本号重打包"策略废止 —— 同版本号会让 `install-fpk` 静默跳过、面板热更新误判最新（详见 [docs/packaging-fpk.md](docs/packaging-fpk.md) §1）。已装 `v0.2.0-rc.2` 的用户可经面板一键更新升级。

### 🐛 修复

- **`cordis.patch.yml` 启动被覆盖导致 UI 配置丢失（#5）**：`cmd/main` 原来每次 start 都整文件覆盖该文件，而 0.1.7+ 起 UI 设置也写入这里，导致重启即丢。改为**幂等 upsert** —— 只增改 `webserver` 的 `host`/`port`，其余插件配置、注释与空行原样保留；python3 不可用时回退原整文件写入
- **共享布局下的三处落点修正（#2 真机验证中发现）**：① `cordis.patch.yml` 的 upsert 原写在数据区 `DSH_HOME`，而共享布局下 dsh 读的是 `@appshare` 的 HOME —— 绑定配置会被 dsh 判为缺失并以空模板重建，`0.0.0.0` 随之失效，现改写实际生效的 `HOME_DIR`；② upsert 把 `port` 写成带引号字符串（`port: "28000"`），dsh 0.2.0 schema 校验 `$.port expected number` 直接拒绝，webserver 插件激活失败、整个 web 起不来 —— 现按类型写入（host 带引号 / port 裸数字）；③ 新装机时 dsh 会直接在共享 HOME 里现生成 `.credentials.yaml`，启动时自动归位数据区并软链回去，保证凭据始终不落共享目录
- **飞牛 `5ddd.com` 域名无法打开（#7）**：`fnos.net` / `5ddd.com` 两条后缀均内置进信任列表（`cmd/main` 的 `--trusted-host` + 28001 面板围栏），子域自动匹配，用户无需手填

### ✨ 变更

- **版本号策略修订（docs/packaging-fpk.md §1）**：fpk 版本 = 上游版本 + 纯数字本地构建段。首次打包用上游原样号；本地修复重发布追加递增构建段（`0.2.0-rc.2` → `0.2.0-rc.2.1`）；上游升级后构建段清零。替代旧的"同版本号重打包"策略 —— 同版本号会让 fnOS `install-fpk` 静默跳过、面板热更新误判"已是最新"（2026-10-01 实测）。构建段必须用纯数字以保证全场景 SemVer 排序正确；面板上游对比逻辑已兼容构建段
- **管理面板 UI/UX 重构（#4 / #8）**：设计语言对齐 [CreditDaddy](https://github.com/techysy/CreditDaddy) 面板 —— 视图导航（总览/插件/日志）、panel+toolbar 布局、统计摘要行、卡片式插件列表、胶囊状态徽章、Feather 风格内联 SVG 图标、主 logo 换 dsh 应用图标（`/logo.png` 路由）、亮暗双主题与中英双语保留
- **热更新链路体验（#4）**：
  - **下载进度条**：后端记录 received/total/速度，前端 1s 轮询渲染（百分比 + 已下载/总大小 + 速度 + 剩余时间），页面重开自动恢复进度，完成/失败状态明确
  - **sudo 授权文案修正**：「一次性授权」误导 → 改为「一次配置永久生效」并标注白名单边界（仅允许安装所选目录内的 fpk）；授权命令一键复制；`sudo -n -l` 探测并显示已授权/未授权状态
  - **出站代理**：面板可配置 GitHub/Gitee 代理（HTTP CONNECT 隧道，零依赖自实现），与 dsh 主进程共用 `proxy.conf`；仅代理公网地址，回环/局域网直连；面板立即生效，dsh 重启后生效
  - **下载目录可选**：对接 [fnOS 开放平台 API](https://developer.fnnas.com/api/overview/)（`trim.file.getSharedAccessibleFolders`，unix socket + `TRIM_API_TOKEN`），`config/resource` 声明 `api-scope: ["trim.file.sharedAccess"]`；管理员在「应用设置 → 授权目录」添加目录后即可在面板选用，sudo 白名单提示跟随所选目录生成；老版本 fnOS 无开放 API 时优雅回退默认目录
- **插件管理增强（#8 P1）**：数据源合并 `bundles ∪ dependencies`（官方实验性插件此前只在 bundles、表格不可见），版本从 `node_modules/<name>/package.json` 读取，第三方/官方实验性分组展示；安装 `@deepseek-ai/*` 前明示钉版确认 + 安装 loading 态；pnpm 失败按网络/版本/pnpm 缺失给出可操作建议；官方插件与 dsh 版本一致性检查（不一致警示 + 升级路径提示）
- **可观测性（#8 P2）**：fpk 升级后首访显示更新横幅（附 Release 链接）；已下载 fpk 显示大小/时间并支持删除；状态页新增磁盘占用（数据区 + 语音模型缓存，du 结果 10 分钟缓存）；日志关键字一键过滤（error / EADDRINUSE / patch / share:）
- **403 页面引导（#8 P3）**：裸 403 改为说明页 —— 列出信任面、回显被拒 Host、指引到应用设置添加信任域
- **默认工作空间改到共享目录（#2）**：工作空间与会话迁至 `/vol<N>/@appshare/dsh/dsh_home`（飞牛文件管理器可见、可 SMB、**卸载不删**），凭据（`.env` / `.credentials.yaml` / `proxy.conf` / `trusted_hosts.conf`）留在 `@appdata/dsh/dsh_home` 以软链接入 HOME，避免密钥落在共享位置
- 老版本首次启动**自动迁移**：逐文件比对大小校验，任一文件缺失/大小不符即整体回退旧布局且**不动源数据**，下次启动重试（已用真实文件系统验证成功 / 幂等 / 失败回退三条路径）
- 面板与 npm/corepack 缓存、`update/` 热更新目录随工作空间落到共享目录；卸载后工作空间保留，凭据随应用清理（重装重填）

### ✅ 真机验证（2026-10-01，x86 NAS，0.2.0-rc.2）

- **#2 迁移实测通过**：老布局首次启动自动迁移，`app.log` 依次输出 `迁移 dsh_home → @appshare` → `迁移完成`，凭据留数据区并软链入共享 HOME，dsh 正常启动
- **#5 实测通过**：手工写入的 `cordis.patch.yml`（webserver + 第三方模型目录 + 默认模型）跨多次重启完整保留，upsert 只增改 webserver 的 host/port
- **#7 实测通过**：`trusted-host` 启动行包含 `fnos.net 5ddd.com`，飞牛双后缀域名免配置
- **#3 核查结论（未修复，需补充现场）**：依据 issue 报告反推的替换模式**在真实 `dsh-host-webserver/lib/index.js` 中不存在**——该文件只做路由分发，非回环拒绝发生在 `dsh-client-connection` 的 `requestRejection`（403，且已正确使用 `trustedHosts`）；issue 中的空响应体 400 来自 webserver 对插件 handler **异常的兜底 catch**，属插件侧错误而非第二道信任门。报告中的 `no pattern matched` 日志验证了此结论，投机补丁已移除，**#3 保持打开**，需要报告者提供：哪个插件、哪个 URL、回环与非回环各自的状态码

## 🚀 0.2.0-rc.2 (2026-09-30)

> 升级上游 `@deepseek-ai/dsh` 到 0.2.0-rc.2（跨 minor 版本，汇总 0.2.0-rc.1 + rc.2）。**官方语音输入插件兼容落地**：面板放行官方实验性插件 + 安装自动钉 dsh 版本，实测模型经代理下载全链路可用。三处本地补丁已对 0.2.0-rc.2 逐项重新审计。

### ✨ 上游变更（0.1.7-rc.2 → 0.2.0-rc.2）

- **桌面端命令与插件管理**：macOS/Windows 桌面端菜单栏可管理 dsh 命令与插件，无需另装 Node/pnpm（Web 端不涉及）
- **插件管理**：安装引导精简，区分已安装、不兼容和内置插件的升级提示；插件配置保存等待优化
- **模型选择器**：模型较多时提供搜索，支持模糊匹配与键盘选择；第三方模型目录升至 pi-ai 0.87.1（**部分旧模型 ID 移除**，已保存选择可能需重选）
- **修复**：工具调度异常后对话无法继续（未知副作用先核实再重试）；Safari 刷新后恢复回复；计划审阅打不开；PowerShell 完成状态识别；Linux 缺可选原生预构建包时 npm 安装失败
- **实验性**：异步问答模式（需手动开启，等待超时后 Agent 可继续独立工作）；自动化任务改由可选插件包提供
- **体验**：对话实时动画/用时信息优化；无标题历史会话统一「未命名」；侧栏文件页本地应用打开；深色主题开关与样式优化

### 🛠️ fpk 变更（本地）

- **官方语音输入插件兼容**（实测通过）：面板插件管理放行官方实验性插件 `@deepseek-ai/dsh-experimental-*`（此前被归为核心 bundles 不可禁用/删除）；面板安装官方插件自动钉到已装 dsh 版本（该作用域 npm `latest` 标签指向 alpha）+ 默认源失败回退 npmmirror；新增 [语音输入插件兼容指南](docs/dsh-voice-input.md)
- **补丁审计（0.2.0-rc.2 逐项核对）**：settings memory→host 三元表达式 `X.isLoopback ? "host" : "memory"` 仍命中 ✓；特权 API fence 上游原生 ✓；桌面 401 绕过补丁 `isAuthenticated` 模式仍命中（本版出现 2 处，replace 全量覆盖）✓；`--trusted-host` / `--port` CLI 参数不变 ✓；crypto polyfill 继续注入（上游仍无引用，无害）
- package-lock 继续锁定 npmjs 官方源（607 条 resolved）

### ⚠️ 升级注意

- **第三方插件崩溃循环风险**（跨 minor 版本，参考 0.1.2→0.1.5 先例）：升级后 webui 反复重启时，到 `:28001` 管理面板禁用不兼容插件；语音输入插件需**升级到 0.2.0-rc.2 配套版本**（模型缓存保留，无需重下）
- **旧模型 ID 移除**：上游模型目录升级，已保存的第三方模型选择可能需要重选
- **自动化任务**：改由可选插件包提供，升级后需在插件页确认已启用
- 会话数据与 `dsh_home` 升级保留；0.1.7-rc.1 用户若遗留 Web 终端 nologin 问题，本版起安装脚本自动修正服务账号 shell

## 🚀 0.1.7-rc.2 (2026-09-25)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.7-rc.2（npm `next` 标签；rc.1→rc.2 为功能补充与修复批）。**本版起 CI 打包完成后自动上传 fpk 到 GitHub Release**（`release_tag` 输入触发），面板热更新下载走 GitHub 直链（0.1.7 起 fpk 超 Gitee 附件 100MB 上限，Gitee 仅保留 Release 说明）。

### ✨ 上游变更（rc.1 → rc.2）
- **定时任务与提醒**：启用后可创建提醒、查看运行记录，重启后任务保留，最短每分钟重复
- **快捷键管理**：Web/桌面支持查看、搜索、自定义与恢复快捷键
- **对话与审阅**：进行中的对话可直接使用新启用的工具；自动审阅拒绝后可由用户决定是否继续
- **修复**：部分长对话持续无法发送消息；过长工具输出字符残缺导致后续对话失败；应用异常退出后插件安装/配置保存持续失败
- **调整**：Web 默认关闭定时任务与时间上下文（需要时手动启用）；Inspector 不再默认提供；账号任务与 API Key 任务使用独立模型入口

### 🛠️ fpk 变更（本地）
- **CI 自动发布**：`build-fpk.yml` 新增 `release_tag` 输入，打包完成自动创建/补传 GitHub Release 资产（`--clobber` 幂等，双架构共用同一 Release）
- **面板热更新适配**：下载源 Gitee→GitHub 直链优先（含 prerelease 语义与 Gitee 升序列表两处修复），体积提示更新为约 120MB
- **官方语音输入插件兼容**（实测通过）：面板插件管理放行官方实验性插件 `@deepseek-ai/dsh-experimental-*`（此前被归为核心 bundles 不可禁用/删除）；面板安装官方插件自动钉到已装 dsh 版本（该作用域 npm `latest` 标签指向 alpha，直接装会版本错配）+ 默认源失败回退 npmmirror；模型下载经 `proxy.conf` 代理实测可过（插件全局 fetch 走 dsh 的 undici 全局 dispatcher）；新增 [语音输入插件兼容指南](docs/dsh-voice-input.md)（安装 / 模型代理与离线部署 / 麦克风安全上下文 / 故障排查）
- Release 不再标记 prerelease，保证 `/releases/latest` 直链可用（0.1.7-rc.1 已回溯修正）

### ⚠️ 升级注意
- 0.1.7-rc.1 用户的会话已迁移到 V4，本版无新增迁移
- 上游默认关闭定时任务与时间上下文，如需使用请在设置中手动启用

## 🚀 0.1.7-rc.1 (2026-09-24)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.7-rc.1（npm `next` 标签；汇总自 v0.1.5-rc.3 以来的主要功能与重构）。打包方式：GitHub Actions 在线 CI（arm / x86 双架构）+ 离线依赖。fpk 版本号严格跟随上游发行版。

### ✨ 上游主要变更（0.1.5-rc.3 → 0.1.7-rc.1）
- **Web 侧边栏终端**：新增终端，支持多标签、Shell 选择与刷新后恢复
- **管理会话归档**：支持置顶、筛选、恢复，归档运行中会话时确认受影响任务
- **会话文件改动审阅**：卡片与侧边栏支持逐行/左右分栏/高亮/同步滚动/悬停预览，改善明暗配色
- **Office / 多格式预览**：侧边栏预览 Word、Excel（支持工作表、公式与复制）、PPT、CSV、TSV
- **插件管理全面强化**：支持安装、配置、启停与运行时卸载；安装源支持官方源、国内镜像及自定义源
- **MCP 升级至官方 SDK v2**：支持协议协商、工具分页、资源发现与 URI 模板，新增实验性 Playwright MCP / Chrome DevTools MCP
- **Headless 与 Subagent 增强**：支持 stdin 接收任务、`--session-id` 继续会话、`--json` 输出运行事件；侧边栏支持打开 Subagent 会话与浏览器模式
- **体验与性能优化**：首次启动自动创建默认工作区与空白会话；长会话初始化与轮次跳转优化；长时间命令/工作流转入后台任务面板

### 🛠️ fpk 本地特性与自愈加固
- **28001 管理面板**：日夜主题切换、中英双语 i18n、GitHub Release Tag 探测、Scoped 插件禁用正则修复、友好模态弹窗、CI 构建产物一键热更新
- **启动环境自愈**：启动前强制修正 `.credentials.yaml` / `.env` 为 600 权限（防 dsh 安全断言报错）；清理残留占用进程（防 EADDRINUSE）；纠正 `.gitconfig` 权限（防 chokidar EACCES）
- **离线依赖安全**：锁定 npmjs 官方源 package-lock.json，manifest 必需依赖（`nodejs_v24:bunjs`）硬校验

### ⚠️ 升级注意（补丁兼容性审计结论）
- **settings memory→host 补丁**：`ctx.remote.$host.isLoopback ? "host" : "memory"` 逐字节完全匹配，补丁顺利生效 ✓
- **桌面 401 鉴权绕过**：`isAuthenticated(request) {\n\t\tconst authority = requestAuthority(request.headers);` 模式完全命中，桌面入口依然免密直连 ✓
- **Session 格式升级为 V4**：老用户历史会话自动触发升级迁移，保留原始会话记录

## 🚀 0.1.5-rc.2 (2026-09-12)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.5-rc.2（npm `next` 标签；rc.1→rc.2 为小幅体验优化）。**本版起新装机自动安装/启用 nodejs_v24 + bunjs**（恢复被误删的 `install_dep_apps` 声明），并内置 28001 管理面板。

### 🛠️ fpk 新增（本地）
- **28001 管理面板**（`cmd/dashboard.js`，零依赖 node）：服务状态 / dsh 日志查看（app/dsh/dashboard 三通道 tail+自动刷新）/ 插件管理（profile bundles 禁用/启用/删除/安装）/ 版本检查（上游 npm latest + 本项目 Release）/ 一键重启 dsh。信任面与 dsh 一致（回环/本机 IP/fnos.net/trusted_hosts.conf，围栏外 403）。访问 `http://NAS_IP:28001/`
- **恢复 `install_dep_apps = nodejs_v24:bunjs`**（3937309 误删，8/22–9/11 的包新装机不自动装 node；4a7ce62 恢复）
- 补丁加固：browser-auth/privileged-fence 补丁 python3 不可用时 **node 兜底**（朋友环境实证），结果落 app.log 可远程诊断
- 新增 `scripts/fix-browser-auth-401.sh`：401 现场热修脚本（Gitee raw 一条命令）

### ✨ 上游变更（rc.1 → rc.2）
- 反馈提交体验：点赞/点踩弹窗确认，失败保留已填内容
- 交付文件卡片排版与对话间距优化，代码文件图标更新

### 📦 打包链路防护（两条路径）
- CI：manifest 必需字段硬校验（install_dep_apps / appname=dsh / version）
- NAS 脚本：fnpack 版本守卫（1.2.4 拒预发布版本号自动切 1.2.1）+ 自动删构建目录 lock

## 🚀 0.1.5-rc.1 (2026-09-10)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.5-rc.1（npm `latest`，跨 0.1.3/0.1.4 两系列的汇总 rc）。打包方式不变：CI 在线构建（x86 + ARM）+ 补丁注入。fpk 版本号跟随上游、本地修复不抬版。

### ✨ 上游主要变更（0.1.2-rc.1 → 0.1.5-rc.1）
- **新模型**：DeepSeek 适配器新增 `DeepSeek-V41-Flash`（新会话默认模型）
- **通用文件上传**：Web 支持任意类型文件，与图片同预览区混排、后台上传进度/取消/续显
- **Sidebar 多标签**：右侧面板支持多标签/分栏/全屏，Markdown/代码/HTML/PDF/图片预览；Detail 面板移除
- **性能**：改善长会话打开/恢复/持续对话卡顿，降低内存占用（0.1.3-alpha.1 的回退在 0.1.3-alpha.2 修复并延续）
- **子代理消息**：排队/编辑/删除/Steer/停止，发送中状态提示
- **修复**：Web 断线自动恢复、暂停目标立即终止模型轮次、流式工具调用空值覆盖 ID/名称
- **破坏性变更（仅插件/SDK 开发者）**：会话数据格式 V3（旧日志自动迁移保留原文件，不支持降级读取）、SessionHandle 生命周期、默认工具调整（SDK/Headless/ACP 用 read/write/edit）

### ⚠️ 升级注意（补丁核对结论，详见 docs/upstream-sync-checklist.md）
- **settings memory→host 补丁**：目标模式 `ctx.remote.$host.isLoopback ? "host" : "memory"` 在 0.1.5-rc.1 原样保留 ✓；settings-models 仍无此模式
- **privileged-fence**：上游保持原生修复（`requestRejection` 走 `trustedHosts`），patch 自动跳过 ✓
- **桌面 401 补丁**：`isAuthenticated` old4 模式逐字节精确命中 ✓（调用点仍为 GET / 与 requestRejection 401 两个浏览器侧入口）
- **`--trusted-host` CLI（variadic）/ cordis.patch.yml 0.0.0.0 绑定 / CLI 拒绝 `--host 0.0.0.0`** 均不变 ✓
- **crypto polyfill**：前端 `dist/index.html` 存在但 randomUUID 仍零引用，注入保留无害
- 老用户升级后首次打开触发 session V2→V3 迁移（保留原文件），留意迁移耗时

## 🚀 0.1.2-rc.1 (2026-09-06)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.2-rc.1（npm `latest` 标签，0.1.3-alpha.1 未上 npm 且含已知性能回退，暂不跟进）。打包方式不变：x86 npm install 离线打包 + polyfill/补丁注入。同步修正 package-lock.json（此前仍锁在 0.1.0-rc.7）。
>
> 本地修复以补丁覆盖上游发行版，**fpk 版本号跟随上游、不单独抬版**（见 docs/packaging-fpk.md 版本号策略）；下列修复均包含在 0.1.2-rc.1 的 fpk 内。

### 🐛 根因修复：桌面打开 401 `authentication required; reopen the URL printed by dsh web`

上游 0.1.2 给 dsh web 加了浏览器鉴权：每次进程启动铸一次性 launch token（打印在启动日志的 URL 里），浏览器凭 `GET /?token=…` 换 30 天 authority 绑定 cookie，之后裸开 `/` 靠 cookie 通过。fpk 桌面入口是静态 URL（裸 `/`），cookie 一旦过期/换浏览器/换访问地址（IP ↔ fnos.net ↔ Tailscale，cookie 按主机名+端口绑定）就 401，且用户无从拿到新 token。

修复（cmd/main 运行时 patch，幂等）：

- **browser-auth 放行**：`dsh-client-connection` 的 `isAuthenticated()` 早返回 true。安全性由既有的 Host/Origin 信任围栏承担——该检查（403）在鉴权（401）**之前**执行，能走到鉴权的请求必然已属于 loopback / `--trusted-host` 白名单，与特权 API 放行是同一信任决策。副作用：带旧 token 的书签 URL 会被 303 到干净的 `/`（不再 401）。
- **启动 URL 落盘**：启动后台抓取日志中最新一条 `dsh web: …?token=…` 写入 `${DATA_DIR}/dsh-web-url.txt`，作为参考/应急入口（如需在围栏外访问时可手动关掉 patch 用真鉴权）。
- **信任面说明**：此补丁等效于"浏览器免密"，访问控制完全依赖 `--trusted-host` 列表（本机非回环 IP + fnos.net + `trusted_hosts.conf` 自定义条目）。请勿把 28000 端口暴露到不受信任的网络。

### ✨ 上游主要变更（0.1.1-rc.2 → 0.1.2-rc.1）
- **会话流改进**：已完成回答前过程内容默认折叠（含 System prompt）、正文宽度自适应/拖拽调整、回合导航支持预览跳转未载入轮次、回答末尾显示 token 用量与耗时
- **界面**：统一次级文字层级、会话流字号调节、Markdown 表格随字号缩放、支持第三方语言
- **子代理模型选择**：Agent 可在授权范围内自主选择，调用方可指定提供方/模型/推理力度；可为 Claude Code、Codex 配置模型
- **连接稳定性**：界面显示连接状态，支持连接中断自动重试/立即重连；网关 WebSocket 心跳避免空闲断连
- **修复 Node.js 24.0–24.11.1 启动可能失败且 HMR 失效的问题**（与 fnOS nodejs_v24 依赖相关）
- **实验性功能**：Inspector 工具、Web Preview
- **文件/图片**：图片发送后立即显示，压缩上传后台继续；上下文压缩计入图片占用
- 上游 0.1.2 系列破坏性变更（SessionHandle / session v2 格式）仅影响插件与 SDK 开发者，老会话日志自动迁移

### ⚠️ 升级注意（补丁核对结论，详见 docs/upstream-sync-checklist.md）
- **privileged-fence 补丁不再需要**：0.1.2 上游已原生修复（`requestRejection` 统一 `trustedHosts`），`--trusted-host` 原生生效；运行时 patch 自动跳过
- **crypto polyfill 不再需要**：0.1.2 前端 bundle 零引用 `randomUUID`（注入保留，无害幂等）
- **settings memory→host 补丁仍必需且已适配**：三元表达式接收者 `connection.` → `ctx.remote.$host.`，`patch_settings_memory.py` 改正则匹配兼容新旧版，主包未命中 exit 1
- `--trusted-host` CLI（variadic 不变）、cordis.patch.yml 绑 0.0.0.0（CLI 仍拒绝 0.0.0.0）机制均验证有效；新版绑 0.0.0.0 时上游原生派生 LAN IP 信任（resolveLanTrust）
- 老用户升级后首次打开会触发 session v2 迁移，留意历史会话加载速度

## 🚀 0.1.1-rc.2 (2026-08-22)

> 升级上游 `@deepseek-ai/dsh` 到 0.1.1-rc.2。本地 3 处源码补丁 + polyfill 注入，pnpm monorepo 离线打包。

### ✨ 升级 / 新增
- **上游升级**：deepseek-ai/deepseek-harness 0.1.0-rc.7 → 0.1.1-rc.2（pnpm install + pnpm build 重编译，含客户端 `pnpm run build:lib:client`）
- **`--host 0.0.0.0` 补丁**：`packages/bundle/web-app/src/startup.ts` 放开 CLI 层拦截，允许全接口绑定（上游仍拒绝 0.0.0.0）
- **PRIVILEGED_METHODS trustedHosts 补丁**：`packages/client/connection/src/index.ts` 空信任列表改 `trustedHosts`，LAN 访问 settings API 不再 403
- **isLoopback → host mode 补丁**：`packages/client/ui-settings/src/client/index.ts` + `settings-scope.ts` 两处，设置页非 loopback 也读服务器配置
- **crypto.randomUUID polyfill**：注入所有 `@deepseek-ai/*/lib/client.js`（LAN IP 非安全上下文修复）

### 📦 打包流程修复
- **fnpack 不支持 symlink**：打包前 `find . -type l | unlink` 移除，打包后恢复（详见 `docs/fnpack-symlink.md`）
- **pnpm workspace symlink 手动创建**：pnpm 在 NAS 不自动创建，含 `vendor/*` `packages/*/*` `apps/*`（dsh CLI 在 apps/cli）
- **node_modules 权限修复**：`chmod -R a+rX node_modules/`（pnpm 创建的 600 权限文件导致 fnpack/运行失败）
- **cmd/main / upgrade_callback 路径修复**：DSH_JS/CC_LIB/DSH_OFFLINE 加 `target/server/` 路径
- **install/upgrade callback 加 workspace symlink 创建**（幂等，含 apps glob）
- **install_callback 加数据迁移**：从旧路径（`/vol4/@appdata/dsh/` 等）复制 dsh_home 用户数据
- **appname = dsh**：FN Connect 域名自动 `dsh.<user>.fnos.net`

## 🚀 0.1.0-rc.7 (2026-08-20)

> 本日小版本更新：trusted-host 修复 + 自定义域名（DDNS）支持。

### 🔧 修复 / 新增
- **FN ID 字段名修正**：安装向导 / 设置页统一用 FN ID（`wizard_fnos_id` / `fnos_id`，只填 ID 如 `techysy`），回调自动拼 `<id>.fnos.net`、`dsh.<id>.fnos.net`、`fnos.net` 三个信任域写入 `trusted_hosts.conf`。修复先前字段名不一致导致向导填的域名未写入的问题。
- **新增自定义域名（DDNS）字段**：部分用户用自己的域名做 DDNS 远程访问（非 FN Connect），新增 `wizard_custom_domain` / `custom_domain` 字段，完整域名追加到 `trusted_hosts.conf`，dsh 启动时一并加入 `--trusted-host`，域名访问 API 不再 403。
- **cmd/main trusted-host 完善**：支持 `trusted_hosts.conf` 多行读取（每行一个 hostname，`#` 注释，自动清理 `http(s)://` 前缀与结尾 `/`），内置 `fnos.net` + 本机非回环 IP，避免非法条目导致整个 trustedHosts 加载失败。
- **variadic trusted-host**：改用单个 `--trusted-host` flag 拼所有值（空格分隔），避免 commander 后者覆盖只保留最后一个。

## 🚀 0.1.0-rc.7 (2026-08-14)

> 版本号对齐官方 `@deepseek-ai/dsh`（deepseek-ai/deepseek-harness 0.1.0-rc.7）。历史迭代详情（0.0.1~0.0.15，原始 1.0.0~1.0.14）见 `test log.md`。

### ✨ 核心功能
- **dsh web 常驻服务**：`dsh web` 局域网直连 `0.0.0.0:28000`（经 cordis.patch.yml 覆盖，绕过 CLI 0.0.0.0 校验）
- **离线打包**：dsh 随 fpk 内置（app/server/node_modules），NAS 安装免联网
- **桌面入口直连端口**：app/ui/config 用 iframe + http + port 28000（不用统一网关 /app/dsh）
- **统一网关代理**（proxy.py）：Unix socket → 127.0.0.1:28000，重写 HTML 资源路径 + Host

### 🐛 问题修复
- **局域网 API 403**：cmd/main 动态探测局域网 IP 并加 `--trusted-host`，/api 浏览器信任围栏放行局域网访问
- **设置页 API 403**：放宽 dsh 特权 API（settings.describe 等）回环钉扎，允许局域网配置模型/插件/Agent 预设
- **crypto.randomUUID 不可用**：前端 index.html + 39 个 client.js 注入 polyfill（非安全上下文可用）
- **/home/dsh ENOENT**：cmd/main 设置 HOME=DSH_HOME（数据区）+ 确保目录存在
- **空白页**：proxy.py 重写 HTML 绝对资源路径 + 注入 `<base href="/app/dsh/">`
- **native 模块兼容**：app/server node_modules 在 NAS（glibc 2.36 + g++）重编译，解决离线包加载失败
- **显示名修正**：应用中心/桌面显示 **DeepSeek Harness**（非 DSH）

### 🔧 配置与代理
- **安装向导可填 DeepSeek API Key + 网络代理**（代理为 **IP + 端口** 两个输入框，避免冒号输错）
- **fnOS 应用设置页可改代理**（IP + 端口两个输入框；留空保留当前值，不置空；改后重启生效）
- **默认不走代理**：proxy.conf 不存在时不设置；需代理时由用户配置（写入 `DSH_HOME/proxy.conf`，`PROXY=http://IP:端口`）
- dsh 网络请求（git/npm/API）经 HTTP_PROXY/HTTPS_PROXY 走代理

### 🌐 FN Connect 远程访问
- **FN Connect 域名（FN ID）配置**：安装向导 / 设置页可填，写入 `DSH_HOME/trusted_hosts.conf`（单域名），dsh 启动时加入 `--trusted-host`，域名远程访问 API 不再 403
- **修复 settings 前端空白**：非 loopback（FN Connect 域名）访问时，settings 前端改用 host 模式读服务器配置（patch_settings_memory.py），修复插件配置 / 模型配置空白页（上游 loopback-only 设计限制）

### 📦 数据与元数据
- **数据保护**：卸载不再删除工作空间（保留 dsh_home 的 profiles/storages、API Key、代理），只清运行时日志/pid
- **开发者信息**：maintainer = **DeepSeek**（deepseek-ai/deepseek-harness），distributor = techysy/deepseek-harness-fnos
- **图标**：DeepSeek 官方黑色鲸鱼
- **依赖**：nodejs_v24

### ⚠️ 已知限制
- 飞牛移动 App 容器（WebView）有固有限制（SameSite cookie/localStorage/跨源），dsh 复杂前端建议用手机浏览器（Chrome/飞书）访问
