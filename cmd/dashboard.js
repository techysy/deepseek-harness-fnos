#!/usr/bin/env node
/**
 * dashboard.js — dsh 独立管理面板 (端口 28001)
 * ---------------------------------------------------------------
 * 零依赖单文件, 由 cmd/main 启动 (也可手动 node dashboard.js).
 * 功能: 服务状态 / 版本与热更新 (下载进度条 + 出站代理 + sudo 授权探测) /
 *       插件管理 (官方实验性 + 第三方, bundles ∪ dependencies 合并视图) /
 *       日志查看 (关键字过滤 / 自动刷新) / 重启 dsh.
 * UI/UX: 设计语言对齐 CreditDaddy 面板 (techysy/CreditDaddy) — panel+toolbar
 *       布局、视图导航、胶囊状态、黑白主按钮、亮暗双主题.
 * 安全: Host/Origin 信任围栏 (与 dsh 一致: 回环 + 本机 IP + fnos.net /
 *       5ddd.com + trusted_hosts.conf), 围栏外一律 403. 勿暴露到不受信网络.
 */
"use strict";
const http = require("http");
const https = require("https");
const tls = require("tls");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, execFileSync, execSync, spawn, spawnSync } = require("child_process");

// ---- 配置: 环境变量优先, 否则自动探测 ----
function detectDataDir() {
  if (process.env.DATA_DIR && fs.existsSync(process.env.DATA_DIR)) return process.env.DATA_DIR;
  for (const v of fs.readdirSync("/").filter(d => /^vol\d+$/.test(d))) {
    const cand = path.join("/", v, "@appdata/dsh");
    if (fs.existsSync(path.join(cand, "dsh_home"))) return cand;
  }
  return null;
}
// 工作空间落点 (issue #2 收敛方案): 单一事实源是 cmd/main 每次 start 落盘的
// workspace.active; 环境变量/路径探测只作该文件缺失时的兜底. 工作区本身不可切换 —
// 目录选择统一走 fnOS 原生「应用设置 → 授权目录」, 面板经开放 API 读取.
function detectSharedHome(dataDir) {
  try {
    const active = fs.readFileSync(path.join(dataDir, "workspace.active"), "utf8").trim();
    if (active && path.isAbsolute(active) && fs.existsSync(active)) return active;
  } catch {}
  const marker = path.join(dataDir, "dsh_home", ".migrated-to-share");
  if (!fs.existsSync(marker)) return null;   // 未迁移 → 仍用 @appdata
  const cands = [];
  if (process.env.WORK_HOME) cands.push(process.env.WORK_HOME);
  if (process.env.TRIM_DATA_SHARE_PATHS) cands.push(path.join(process.env.TRIM_DATA_SHARE_PATHS.split(":")[0], "dsh_home"));
  const appDir = process.env.APP_DIR || "/var/apps/dsh";
  cands.push(path.join(appDir, "share", "dsh", "dsh_home"));
  for (const v of (() => { try { return fs.readdirSync("/").filter(d => /^vol\d+$/.test(d)); } catch { return []; } })())
    cands.push(path.join("/", v, "@appshare/dsh/dsh_home"));
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}
const DATA_DIR = detectDataDir();
// 优先级: workspace.active (cmd/main 落盘的事实源) > DSH_HOME 环境变量 (可能只是
// 数据区路径, 共享布局下不准) > 兜底数据区. 顺序颠倒会让面板定位回数据区 → 插件 API ENOENT.
const DSH_HOME = (DATA_DIR ? detectSharedHome(DATA_DIR) : null)
  || process.env.DSH_HOME
  || (DATA_DIR ? path.join(DATA_DIR, "dsh_home") : null);
const APP_DIR = process.env.APP_DIR || "/var/apps/dsh";
const DSH_PORT = process.env.DSH_PORT || "28000";
const DASH_PORT = process.env.DASH_PORT || "28001";
const CMD_MAIN = process.env.CMD_MAIN || path.join(APP_DIR, "cmd", "main");
const MANIFEST = process.env.MANIFEST || path.join(APP_DIR, "manifest");
const UPDATE_DIR = DSH_HOME ? path.join(DSH_HOME, "update") : null;
const UPD_DIR_CONF = DATA_DIR ? path.join(DATA_DIR, "update-dir.conf") : null;

// ---- fnOS 开放平台 API (developer.fnnas.com/api): unix socket + Bearer TRIM_API_TOKEN.
// 用于查询管理员在「应用设置 → 授权目录」里授权的目录, 作为可选下载目录 (issue #4).
// Scope 需在 config/resource 声明: "api-scope": ["trim.file.sharedAccess"].
// 老版本 fnOS 无 socket/token 时返回 null, 面板优雅回退默认目录.
const TRIM_API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket";
function trimApi(req, data = {}) {
  const token = process.env.TRIM_API_TOKEN;
  if (!token) return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const r = http.request({
        socketPath: TRIM_API_SOCKET, path: "/api/v1/trimapp", method: "POST",
        timeout: 4000, headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      }, res => {
        let d = ""; res.on("data", c => (d += c)); res.on("end", () => {
          try { const j = JSON.parse(d); resolve(j.code === 0 ? j : null); } catch { resolve(null); }
        });
      });
      r.on("timeout", () => { r.destroy(); resolve(null); });
      r.on("error", () => resolve(null));
      r.end(JSON.stringify({ reqId: String(Date.now()), req, appName: process.env.TRIM_APPNAME || "dsh", data }));
    } catch { resolve(null); }
  });
}
let dirCache = { at: 0, val: null, ok: false };
function authorizedDirs() {
  if (dirCache.val && Date.now() - dirCache.at < 60000) return Promise.resolve(dirCache.val);
  return trimApi("trim.file.getSharedAccessibleFolders").then(j => {
    const list = Array.isArray(j && j.data) ? j.data.filter(x => typeof x === "string" && x.startsWith("/")) : [];
    dirCache = { at: Date.now(), val: list, ok: !!j };
    return list;
  });
}
function selectedUpdateDir() {
  // 用户选择的下载目录 (持久化在数据区); 必须已存在, 否则回退默认
  try {
    const v = fs.readFileSync(UPD_DIR_CONF, "utf8").trim();
    if (v.startsWith("/") && fs.existsSync(v)) return v;
  } catch {}
  return UPDATE_DIR;
}
function updateDirName(dir) { return dir === UPDATE_DIR ? UPDATE_DIR : dir; }
const PROFILE = () => path.join(DSH_HOME, "profiles", "web");
const PKG_JSON = () => path.join(PROFILE(), "package.json");
const ARCH = process.arch === "arm64" ? "arm" : "x86";
const NODE_BIN = process.env.NODE_BIN || path.join("/var/apps/nodejs_v24/target/bin", "node");
// corepack shims (pnpm) 注入 PATH — 与 cmd/main start() 同源逻辑. 面板经
// restart-dashboard / hot-apply 拉起时不经过 start 的注入段, 裸 PATH 里没有
// pnpm → 插件安装/删除 spawn ENOENT (2026-11-19 真机实测). 谁拉起都能自愈.
(() => {
  const binDir = path.dirname(NODE_BIN);
  for (const p of [binDir,
                   path.join(path.dirname(binDir), "lib", "node_modules", "corepack", "shims"),
                   path.join(binDir, "lib", "node_modules", "corepack", "shims")]) {
    if (p && fs.existsSync(p) && !(process.env.PATH || "").split(path.delimiter).includes(p))
      process.env.PATH = p + path.delimiter + (process.env.PATH || "");
  }
  for (const cand of [path.join(path.dirname(binDir), "lib", "node_modules", "corepack", "shims"),
                      path.join(binDir, "lib", "node_modules", "corepack", "shims")]) {
    if (!fs.existsSync(cand)) continue;
    if (DSH_HOME && !process.env.COREPACK_HOME) {
      process.env.COREPACK_HOME = path.join(DSH_HOME, ".corepack");
      process.env.COREPACK_DEFAULT_TO_LATEST = "0";
    }
    process.env.COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"; // 面板非 TTY: 首次拉新 pnpm 版本不能卡在确认
    break;
  }
})();

// pnpm 调用方式: profile 由哪个大版本创建, 就必须用哪个大版本装/删 ——
// node_modules/.modules.yaml 的 packageManager 记录 (如 pnpm@11.24.0) 对应 store v11,
// corepack 默认拉的新版 (12.x → store v10/v3) 会报 store 不匹配直接失败 (2026-11-19 实测).
// 有记录版本时经 corepack 钉版本调用, 否则回退裸 pnpm (PATH 里已注入 shim).
function pnpmInvoke(subArgs) {
  let ver = "";
  try {
    const yaml = fs.readFileSync(path.join(PROFILE(), "node_modules", ".modules.yaml"), "utf8");
    const m = yaml.match(/pnpm@[\d.]+/);
    if (m) ver = m[0];
    else if (/^storeDir:.*\/v10['"]?\s*$/m.test(yaml)) ver = "pnpm@10";
  } catch {}
  const corepack = path.join(path.dirname(NODE_BIN), "corepack");
  // 显式用 NODE_BIN 跑 corepack 脚本: 其 shebang 是 #!/usr/bin/env node, 面板经
  // restart-dashboard 拉起时 PATH 可能没有 node 目录, 直接执行会 ENOENT
  if (ver && fs.existsSync(corepack)) return { cmd: NODE_BIN, args: [corepack, ver, ...subArgs] };
  return { cmd: "pnpm", args: subArgs };
}
// pnpm 调用环境: HOME 必须与 dsh 主进程一致 (=DSH_HOME, cmd/main 的 HOME_DIR) ——
// pnpm 按 HOME 推导 store 路径 (~/.local/share/pnpm/store/vN), 面板裸 HOME=/home/dsh
// 会算出另一处 store, 触发误导性的 "installed with a different major version" 报错
// (2026-11-19 实测). 其余 corepack/npm 变量与 cmd/main start() 注入同源.
// pnpm store 必须与 node_modules/.modules.yaml 记录的一致 (issue #22): 老装机
// 的 store 在 @appdata/.pnpm-store, 共享工作区后 HOME 改到 @appshare, pnpm 默认
// 推导出的新 store 与链接记录不符 → ERR_PNPM_UNEXPECTED_STORE. 从 modules.yaml
// 的 storeDir 字段读回安装时记录, 显式传给 pnpm; 老文件没写时回退推断旧 store
// (DATA_DIR 是 @appdata 数据区; node_modules 的 links 指向它).
function pnpmStoreDir() {
  if (process.env.NPM_CONFIG_STORE_DIR) return process.env.NPM_CONFIG_STORE_DIR;
  try {
    const m = fs.readFileSync(path.join(PROFILE(), "node_modules", ".modules.yaml"), "utf8")
      .match(/^storeDir:\s*(.+)$/m);
    if (m && m[1].trim()) return m[1].trim().replace(/^['"]|['"]$/g, "");
  } catch {}
  if (DATA_DIR) {
    const legacy = path.join(DATA_DIR, ".pnpm-store");
    if (fs.existsSync(legacy)) return legacy;
  }
  return "";
}
function pnpmEnv() {
  const env = { ...process.env };
  if (DSH_HOME) {
    env.HOME = DSH_HOME;
    env.COREPACK_HOME = env.COREPACK_HOME || path.join(DSH_HOME, ".corepack");
    env.npm_config_prefix = env.npm_config_prefix || path.join(DSH_HOME, ".npm-global");
  }
  const store = pnpmStoreDir();
  if (store) {
    // pnpm@10 读 npm_config_store_dir, pnpm@11/12 读 pnpm_config_store_dir 且会自动拼接 /vN
    env.NPM_CONFIG_STORE_DIR = store;
    env.npm_config_store_dir = store;
    env.pnpm_config_store_dir = store.replace(/[\\/]v\d+$/, "");
  }
  return env;
}

// ---- 信任围栏: 与 dsh/cmd/main 同一信任面 ----
function localIps() {
  const out = new Set(["127.0.0.1", "::1", "localhost"]);
  for (const ifs of Object.values(os.networkInterfaces()).flat())
    if (ifs && ifs.address) out.add(ifs.address);
  return out;
}
function trustedHosts() {
  // 内置两条飞牛 FN Connect 域名后缀 (issue #7); 其余来自用户的 trusted_hosts.conf
  const out = new Set(["fnos.net", "5ddd.com"]);
  try {
    const f = path.join(DSH_HOME, "trusted_hosts.conf");
    if (fs.existsSync(f))
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        let h = line.replace(/^https?:\/\//, "").replace(/\/$/, "").trim();
        if (h && !h.startsWith("#")) out.add(h);
      }
  } catch {}
  return out;
}
function hostAllowed(host) {
  if (!host) return false;
  const h = host.split(":")[0].toLowerCase();
  if (localIps().has(h)) return true;
  for (const t of trustedHosts()) {
    if (h === t || h.endsWith("." + t)) return true;
  }
  return false;
}

// ---- 工具 ----
function sh(cmd, args, opts = {}) {
  try { return execFileSync_sh(cmd, args, opts); } catch (e) { return (e.stdout || "") + (e.stderr || String(e.message || "")); }
}
function execFileSync_sh(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: opts.timeout || 10000, ...opts });
  if (r.error) throw r.error;
  return (r.stdout || "") + (r.stderr || "");
}
function tail(file, lines = 200, date = "") {
  try {
    const st = fs.statSync(file);
    // 读取上限按需放大: 当天日志可能超过 512KB (安装/下载密集时段), 2MB 覆盖绝大多数场景
    const maxBytes = date ? 2 * 1024 * 1024 : 512 * 1024;
    const size = Math.min(st.size, maxBytes);
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, st.size - size);
    fs.closeSync(fd);
    let all = buf.toString("utf8").split("\n").filter(Boolean);
    // 按天过滤: 有日期戳的行开启一个"日期块", 无日期戳的行 (grep 管道折行的续行 / 普通消息)
    // 归属上一个有日期戳的行 — 否则折行续行会被误分到错误日期
    if (date) {
      const dateRe = /\b(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2})(?=[T\s\]\-,;:]|$)/;
      let cur = null;
      all = all.filter(l => {
        const m = l.match(dateRe);
        if (m) cur = m[1].length === 8 ? "20" + m[1] : m[1];
        return cur === null || cur === date;
      });
    }
    return all.slice(-lines).join("\n");
  } catch (e) { return "(日志不存在: " + file + ")"; }
}
function manifestField(k) {
  try {
    const m = fs.readFileSync(MANIFEST, "utf8");
    const l = m.split("\n").find(l => l.startsWith(k));
    return l ? l.split("=").slice(1).join("=").trim() : "";
  } catch { return ""; }
}
function pidAlive(pid) {
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}
function humanSize(n) {
  if (!n && n !== 0) return "?";
  if (n < 1024) return n + "B";
  const u = ["KB", "MB", "GB", "TB"]; let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n >= 100 ? 0 : 1) + u[i];
}

// ---- 出站代理 (issue #4): 与 dsh 主进程共用 proxy.conf (PROXY=http://IP:PORT),
// 面板对 GitHub/Gitee 的 API 探测与 fpk 下载经 HTTP 代理 CONNECT 隧道转发.
// 仅代理公网地址; 回环/局域网直连, 不影响健康检查与 NAS 内部通信.
function readProxyConf() {
  try {
    const f = path.join(DATA_DIR, "dsh_home", "proxy.conf");
    const line = fs.readFileSync(f, "utf8").split("\n").find(l => l.startsWith("PROXY="));
    if (line) { const v = line.slice(6).trim(); if (/^https?:\/\/.+/.test(v)) return v; }
  } catch {}
  return null;
}
function needsProxy(host) {
  if (!host) return false;
  if (/^(127\.|localhost|\[::1\]|::1)/i.test(host)) return false;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  return true;
}
function proxyConnect(proxyUrl, host, port, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const u = new URL(proxyUrl);
    const req = http.request({
      host: u.hostname, port: Number(u.port) || 80, method: "CONNECT",
      path: host + ":" + port, headers: { Host: host + ":" + port, "User-Agent": "dsh-dashboard" }, timeout,
    });
    req.on("connect", (res, socket) => {
      if (res.statusCode === 200) return resolve(socket);
      socket.destroy(); reject(new Error("proxy CONNECT HTTP " + res.statusCode));
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("proxy timeout")); });
    req.on("error", reject);
    req.end();
  });
}
async function makeRequest(url, options = {}) {
  const u = new URL(url);
  const proxy = readProxyConf();
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  if (proxy && needsProxy(u.hostname)) {
    const rawSocket = await proxyConnect(proxy, u.hostname, port, options.timeout || 15000);
    if (u.protocol === "https:") {
      // 关键修复: HTTP CONNECT 建立明文 TCP 隧道后, HTTPS 必须经由 tls.connect 完成 TLS 握手
      // (此前将 rawSocket 直传给 https.request 导致明文 HTTP 打入 443 端口被挂断，走代理下载全失败)
      const tlsSocket = tls.connect({
        socket: rawSocket,
        servername: u.hostname,
      });
      return https.request(url, { ...options, agent: false, createConnection: () => tlsSocket });
    }
    return http.request(url, { ...options, agent: false, createConnection: () => rawSocket });
  }
  const mod = u.protocol === "https:" ? https : http;
  return mod.request(url, options);
}
function httpGet(url, timeout = 6000) {
  return new Promise(async resolve => {
    try {
      const req = await makeRequest(url, { timeout, headers: { "User-Agent": "dsh-dashboard" } });
      req.on("response", res => {
        let d = ""; res.on("data", c => (d += c)); res.on("end", () => resolve({ ok: true, status: res.statusCode, body: d }));
      });
      req.on("timeout", () => { req.destroy(); resolve({ ok: false }); });
      req.on("error", () => resolve({ ok: false }));
      req.end();
    } catch { resolve({ ok: false }); }
  });
}

// ---- API handlers ----
function installedDshVersion() {
  const cands = [
    path.join(APP_DIR, "server/node_modules/@deepseek-ai/dsh/package.json"),
    path.join(APP_DIR, "target/server/node_modules/@deepseek-ai/dsh/package.json"),
  ];
  try { for (const v of fs.readdirSync("/")) { if (/^vol\d+$/.test(v)) cands.push(path.join("/", v, "@appcenter/dsh/server/node_modules/@deepseek-ai/dsh/package.json")); } } catch {}
  for (const c of cands) { try { return JSON.parse(fs.readFileSync(c, "utf8")).version; } catch {} }
  return null;
}
// 磁盘占用 (issue #8 P2): du 慢, 10 分钟缓存
let diskCache = { at: 0, val: null };
function diskUsage() {
  if (diskCache.val && Date.now() - diskCache.at < 600000) return diskCache.val;
  const du = dir => { try { return execFileSync("du", ["-sh", dir], { timeout: 60000 }).toString().split("\t")[0].trim(); } catch { return null; } };
  const out = {};
  if (DATA_DIR) out.dataDir = du(DATA_DIR);
  if (DSH_HOME) out.speech = du(path.join(DSH_HOME, "speech-to-text"));
  const upd = UPDATE_DIR && selectedUpdateDir();
  if (upd && fs.existsSync(upd)) out.update = du(upd);
  diskCache = { at: Date.now(), val: out };
  return out;
}
async function apiStatus() {
  const pid = (() => { try { return fs.readFileSync(path.join(DATA_DIR, "dsh.pid"), "utf8").trim(); } catch { return ""; } })();
  const running = pid && pidAlive(pid);
  let uptime = "";
  if (running) { try { uptime = execSync(`ps -o etime= -p ${Number(pid)}`).toString().trim(); } catch {} }
  const h = await httpGet(`http://127.0.0.1:${DSH_PORT}/`, 3000);
  const proxyPid = (() => { try { return fs.readFileSync(path.join(DATA_DIR, "proxy.pid"), "utf8").trim(); } catch { return ""; } })();
  return {
    fpkVersion: manifestField("version"),
    dshPkgVersion: installedDshVersion() || "?",
    dsh: { pid, running: !!running, uptime, health: h.ok && h.status === 200 ? "OK" : "不可达", port: DSH_PORT },
    proxy: { running: !!(proxyPid && pidAlive(proxyPid)), conf: readProxyConf() },
    dashboard: process.pid,
    dataDir: DATA_DIR,
    dshHome: DSH_HOME,
    disk: diskUsage(),
  };
}
async function apiVersion() {
  const st = await apiStatus();
  const out = { fpk: st.fpkVersion, dshInstalled: st.dshPkgVersion, upstreamDsh: null, upstreamTag: null, upstreamUrl: null, projectRelease: null };

  // 上游 dsh 版本探测: 优先查询 GitHub deepseek-ai/deepseek-harness Releases 的 tag。
  // 过滤掉 alpha/beta 预发布 tag, 只认 rc / 正式版 (项目只跟进 rc 及以上, alpha 不发版);
  // releases[0] 是 alpha 时向后继续找最近的非 alpha 条目, 全是 alpha 才留空走 npm 兜底。
  const ghUpstream = await httpGet("https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=30", 6000);
  if (ghUpstream.ok && ghUpstream.status === 200) {
    try {
      const list = JSON.parse(ghUpstream.body);
      if (Array.isArray(list)) {
        const stable = list.find((r) => r && r.tag_name && !/-alpha|-alpha\.|-beta|-beta\./i.test(r.tag_name));
        if (stable) {
          const rawTag = stable.tag_name;
          out.upstreamTag = rawTag;
          out.upstreamDsh = rawTag.replace(/^(dsh-)?v?/, "");
          out.upstreamUrl = stable.html_url || ("https://github.com/deepseek-ai/deepseek-harness/releases/tag/" + rawTag);
        }
      }
    } catch {}
  }

  // 兜底: 若 GitHub 探测不到上游 tag, 则从 npmmirror / npmjs 探测
  if (!out.upstreamDsh) {
    for (const reg of ["https://registry.npmmirror.com/@deepseek-ai/dsh", "https://registry.npmjs.org/@deepseek-ai/dsh"]) {
      const r = await httpGet(reg + "/latest", 6000);
      if (r.ok) {
        try {
          const v = JSON.parse(r.body).version;
          out.upstreamDsh = v;
          out.upstreamTag = "v" + v;
          out.upstreamUrl = "https://github.com/deepseek-ai/deepseek-harness/releases";
          break;
        } catch {}
      }
    }
  }

  // 本项目 Release 探测: 取全量后按语义版本排序, 避免 API 默认按创建时间
  // 把历史 v0.1.7-rc.2 排到 0.4.0-rc.1 前面; /releases/latest 对纯 prerelease 恒 404。
  // 回退链: GitHub REST API → Gitee API → GitHub releases.atom (网页源, 不受 API 限流影响)。
  const releases = await fetchProjectReleases();
  out.projectReleases = releases.slice(0, 30).map(x => ({
    tag: x.tag_name,
    url: x.html_url || ("https://github.com/techysy/DeepSeek-Harness-fnos/releases/tag/" + x.tag_name),
    prerelease: !!x.prerelease,
  }));
  if (releases[0]) out.projectRelease = out.projectReleases[0];
  return out;
}

// apiVersion 缓存与并发去重: 页面 loadVersion / 更新日志 / 插件红点轮询都会调它,
// 不缓存时一次页面打开会并发打 3~4 次 GitHub API, 极易触发未认证限流 (60 次/小时/IP)。
const VERSION_CACHE_TTL = 5 * 60 * 1000;
let versionCache = { at: 0, data: null };
let versionInflight = null;
async function getApiVersion(force = false) {
  const now = Date.now();
  if (!force && versionCache.data && now - versionCache.at < VERSION_CACHE_TTL) {
    return withApplySkip(Object.assign({}, versionCache.data));
  }
  if (!versionInflight) {
    versionInflight = apiVersion().then(data => {
      versionCache = { at: Date.now(), data };
      return data;
    }).finally(() => { versionInflight = null; });
  }
  const data = await versionInflight;
  return withApplySkip(Object.assign({}, data));
}
function withApplySkip(out) {
  // 标准安装静默跳过 (fnOS 判已安装): 5 分钟内有效, 前端读一次即引导热安装。
  // 放在缓存之外消费, 避免一次性标记被缓存吞掉或被缓存重复吐出。
  if (applySkipDetected && Date.now() - applySkipDetected < 5 * 60 * 1000) {
    out.applySkipped = true;
    applySkipDetected = 0;
  }
  return out;
}

const RELEASES_PAGE = "https://github.com/techysy/DeepSeek-Harness-fnos/releases";
// 解析 GitHub releases.atom (Atom XML): <title>vX</title>, <updated>...</updated>,
// <link rel="alternate" ... href=".../releases/tag/vX"/>。Atom 按发布时间倒序, 无需 API 配额。
function parseReleasesAtom(xml) {
  const out = [];
  const entries = String(xml || "").match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const e of entries) {
    const tm = e.match(/<title>([^<]+)<\/title>/);
    const tag = tm ? tm[1].trim() : "";
    if (!tag || !/^v?[\d]/.test(tag)) continue;
    const hm = e.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/) || e.match(/href="([^"]*\/releases\/tag\/[^"]+)"/);
    const um = e.match(/<updated>([^<]+)<\/updated>/);
    const cleanTag = tag.replace(/^v/, "");
    out.push({
      tag_name: tag.startsWith("v") ? tag : "v" + tag,
      html_url: hm ? hm[1].replace(/&amp;/g, "&") : (RELEASES_PAGE + "/tag/" + encodeURIComponent(tag)),
      created_at: um ? um[1].trim() : "",
      prerelease: /-(alpha|beta|rc|next|dev)/i.test(cleanTag),
    });
  }
  return out;
}
function sortReleasesByVer(list) {
  return (list || []).filter(x => x && x.tag_name)
    .sort((a, b) => verCmp(b.tag_name, a.tag_name) || String(b.created_at || "").localeCompare(String(a.created_at || "")));
}
async function fetchProjectReleases() {
  let releases = [];
  const h = await httpGet("https://api.github.com/repos/techysy/DeepSeek-Harness-fnos/releases?per_page=100", 6000);
  if (h.ok && h.status === 200) { try { const l = JSON.parse(h.body); if (Array.isArray(l)) releases = l; } catch {} }
  if (!releases.length) {
    const g = await httpGet("https://gitee.com/api/v5/repos/techysy/DeepSeek-Harness-fnos/releases?per_page=100", 6000);
    if (g.ok && g.status === 200) { try { const l = JSON.parse(g.body); if (Array.isArray(l)) releases = l; } catch {} }
  }
  if (!releases.length) {
    const a = await httpGet(RELEASES_PAGE + ".atom", 6000);
    if (a.ok && a.status === 200) releases = parseReleasesAtom(a.body);
  }
  return sortReleasesByVer(releases);
}
// ---- 插件 (issue #8 P1): 数据源取 bundles ∪ dependencies.
// 仅过滤 DSH 内置底层运行时底座包 (BASE_BUNDLES); 其他 @deepseek-ai 官方扩展包
// (实验性插件 dsh-experimental-* / 子智能体 dsh-subagent-* / 按需包 dsh-cua-* 等) 与第三方插件均正常展示
const BASE_BUNDLES = new Set([
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@deepseek-ai/dsh-headless",
  "@deepseek-ai/dsh-sdk-app",
  "@deepseek-ai/dsh-acp-app",
  "@deepseek-ai/dsh-sdk-minimal",
  "@deepseek-ai/dsh-experimental-terminal-bundle",
  "@deepseek-ai/dsh-experimental-tool-worktree"
]);
const isBaseBundle = n => BASE_BUNDLES.has(n);
function pluginModuleVersion(name) {
  const cands = [
    path.join(PROFILE(), "node_modules", name, "package.json"),
    path.join(APP_DIR, "target/server/node_modules", name, "package.json"),
    path.join(APP_DIR, "server/node_modules", name, "package.json"),
  ];
  try {
    for (const v of fs.readdirSync("/")) {
      if (/^vol\d+$/.test(v)) cands.push(path.join("/", v, "@appcenter/dsh/server/node_modules", name, "package.json"));
    }
  } catch {}
  for (const c of cands) {
    try {
      const v = JSON.parse(fs.readFileSync(c, "utf8")).version;
      if (v) return v;
    } catch {}
  }
  return null;
}
function detectIncompatiblePlugins() {
  const out = new Map();
  if (!DATA_DIR) return out;
  const logPath = path.join(DATA_DIR, "dsh.log");
  let fd = null;
  try {
    const st = fs.statSync(logPath);
    const len = Math.min(st.size, 65536);
    if (len <= 0) return out;
    fd = fs.openSync(logPath, "r");
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    const text = buf.toString("utf8");
    // 支持带作用域的 npm 包名，例如 @deepseek-ai/dsh-experimental-auto-review@0.2.2-rc.5
    const re = /Plugin ((?:@[^/\s]+\/)?[^\s@]+)@([^\s:]+) is incompatible with dsh ([^\s:]+):/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      out.set(m[1], { installedVersion: m[2], targetDsh: m[3] });
    }
  } catch {}
  finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
  }
  return out;
}
function apiPlugins() {
  const pkg = JSON.parse(fs.readFileSync(PKG_JSON(), "utf8"));
  const bundles = (pkg.dsh && pkg.dsh.profile && pkg.dsh.profile.bundles) || [];
  const deps = pkg.dependencies || {};
  const dshVer = installedDshVersion();
  const incomp = detectIncompatiblePlugins();
  const map = new Map();
  for (const [n, v] of Object.entries(deps)) {
    if (isBaseBundle(n)) continue;
    map.set(n, { name: n, version: v, source: "dep" });
  }
  for (const b of bundles) {
    if (isBaseBundle(b) || map.has(b)) continue;
    map.set(b, { name: b, version: pluginModuleVersion(b), source: "bundle" });
  }
  const plugins = [...map.values()].map(p => {
    const official = p.name.startsWith("@deepseek-ai/");
    const modVer = pluginModuleVersion(p.name) || p.version;
    const inc = incomp.get(p.name);
    // 仅当日志记录的插件版本与当前已装版本一致且目标 dsh 与当前版本一致时才报警，防旧日志误报
    const incompatible = !!(inc && modVer === inc.installedVersion && (!dshVer || inc.targetDsh === dshVer));
    return {
      name: p.name,
      version: modVer || "?",
      source: p.source,
      official,
      enabled: bundles.includes(p.name),
      // 版本一致性 (issue #8 P1.3): 官方插件安装时钉到已装 dsh 版本, 不等即警示
      mismatch: official && modVer && dshVer ? modVer !== dshVer : false,
      incompatible,
      dshVersion: official ? dshVer : undefined,
    };
  }).sort((a, b) => (a.official === b.official ? a.name.localeCompare(b.name) : a.official ? 1 : -1));
  return {
    profile: "web",
    packageJsonPath: PKG_JSON(),
    dshVersion: dshVer,
    plugins,
    coreBundles: bundles.filter(n => isBaseBundle(n)),
  };
}
function savePlugins(mut) {
  const p = PKG_JSON();
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  pkg.dsh = pkg.dsh || {}; pkg.dsh.profile = pkg.dsh.profile || {};
  pkg.dsh.profile.bundles = mut(pkg.dsh.profile.bundles || [], pkg) || pkg.dsh.profile.bundles;
  fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
}
function readBody(req) {
  return new Promise(res => { let d = ""; req.on("data", c => (d += c)); req.on("end", () => { try { res(JSON.parse(d || "{}")); } catch { res({}); } }); });
}
// 上传 fpk (Web UI 一键安装): 原始二进制 PUT 流式落盘, 不整包进内存 (fpk 约 180MB).
// 先写 .uploading 临时名, 校验通过才 rename → 中断/超限不会留下可被误装的半成品.
// 限制: 仅 .fpk 后缀; 大小上限 UPLOAD_MAX; 写入停滞 60s 视为中断 (与下载看门狗同一思路).
const UPLOAD_MAX = 600 * 1024 * 1024;
const UPLOAD_IDLE_MS = 60000;
function uploadFpk(req, res, dir) {
  const raw = req.headers["x-filename"] || "";
  let name = "";
  try { name = decodeURIComponent(raw); } catch { name = raw; }
  // 只取 basename, 拒绝路径穿越与非常规文件名
  name = path.basename(String(name)).replace(/[\x00-\x1f<>:"|?*\\/]/g, "");
  // 提前拒绝时必须把请求体读完 (resume), 否则客户端还在发数据而服务端已回包,
  // Node 会直接 RST → 浏览器只看到「传输中断」而不是下面的友好错误
  const rejectNow = (code, err) => { try { req.resume(); } catch {} return Promise.resolve({ ok: false, code, err }); };
  if (!name) return rejectNow(400, "缺少文件名 (X-Filename 头)");
  if (!/\.fpk$/i.test(name)) return rejectNow(400, "仅支持 .fpk 文件");
  const declared = Number(req.headers["content-length"]) || 0;
  if (declared > UPLOAD_MAX) return rejectNow(413, "文件过大 (上限 " + humanSize(UPLOAD_MAX) + ")");
  const dest = path.join(dir, name);
  const tmp = dest + ".uploading";
  return new Promise(resolve => {
    let settled = false, received = 0, idle = null, overflow = false;
    const out = fs.createWriteStream(tmp);
    const done = (r) => {
      if (settled) return; settled = true;
      clearInterval(idle);
      try { req.unpipe(out); } catch {}
      if (!r.ok) { try { out.destroy(); } catch {} try { fs.rmSync(tmp, { force: true }); } catch {} }
      resolve(r);
    };
    const arm = () => { clearInterval(idle); idle = setInterval(() => done({ ok: false, code: 408, err: "上传停滞 (60 秒无数据), 已中止" }), UPLOAD_IDLE_MS); };
    arm();
    req.on("data", c => {
      received += c.length;
      if (received > UPLOAD_MAX) {
        // 超出上限: 停止落盘, 但继续排空请求体让客户端拿到 413 (而非 socket 被掐断)
        overflow = true;
        try { req.unpipe(out); out.destroy(); fs.rmSync(tmp, { force: true }); } catch {}
        return;
      }
      arm();
    });
    out.on("error", () => { if (!overflow) done({ ok: false, code: 500, err: "写入失败" }); });
    req.on("aborted", () => done({ ok: false, code: 499, err: "上传已中断" }));
    req.on("error", () => done({ ok: false, code: 499, err: "上传已中断" }));
    req.on("end", () => {
      if (overflow) return done({ ok: false, code: 413, err: "文件过大 (上限 " + humanSize(UPLOAD_MAX) + ")" });
      // 空请求体时 pipe 可能不触发 out finish (无数据可写), 在此兜底
      if (!received) return done({ ok: false, code: 400, err: "文件为空" });
    });
    out.on("finish", () => {
      out.close(() => {
        if (overflow) return;
        if (!received) return done({ ok: false, code: 400, err: "文件为空" });
        // fpk 是 gzip (tar.gz) 容器或 zip 容器: 校验魔数 (0x1f,0x8b 或 0x50,0x4b), 防止误传其他文件
        let magicOk = false;
        try {
          const fd = fs.openSync(tmp, "r");
          const b = Buffer.alloc(4);
          fs.readSync(fd, b, 0, 4, 0);
          fs.closeSync(fd);
          magicOk = (b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x50 && b[1] === 0x4b);
        } catch {}
        if (!magicOk) return done({ ok: false, code: 400, err: "不是有效的 fpk 归档文件" });
        try { fs.renameSync(tmp, dest); } catch (e) { return done({ ok: false, code: 500, err: "保存失败: " + (e.message || e) }); }
        done({ ok: true, code: 200, name, size: received });
      });
    });
    req.pipe(out);
  });
}
// 代理环境变量列表 (issue #14)
const PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];

// 面板子进程所需的完整环境: cmd/main 依赖 TRIM_PKGVAR 推导 DATA_DIR, 面板可能是被
// 显式 DATA_DIR 启动而未继承, 统一在这里补齐, 避免子进程写到错误路径.
// 同时严格以最新的 proxy.conf 为准同步代理变量 (issue #14: 清空代理后不继承旧代理环境变量).
function childEnv() {
  const env = { ...process.env, DATA_DIR, DSH_HOME, APP_DIR, CMD_MAIN, DASH_PORT: String(DASH_PORT) };
  if (!env.TRIM_PKGVAR && DATA_DIR) env.TRIM_PKGVAR = DATA_DIR;
  const curProxy = readProxyConf();
  if (curProxy) {
    for (const k of PROXY_KEYS) env[k] = curProxy;
  } else {
    for (const k of PROXY_KEYS) delete env[k];
  }
  return env;
}
// 重启 dsh (issue #14 用户反馈 / issue #21 插件市场宿主联动): 优先走应用中心官方生命周期 stop+start —— fnOS 依据
// 自身记录渲染「启用/停用」按钮, 内部 restart 会让按钮状态与实际进程脱节 (重启后
// 按钮仍停在"启用", 判活被误导). 面板与插件市场共享单飞重启锁, 避免重复触发竞态.
let lifecycleRestartBusy = false;
let lifecycleRestartTimer = null;
function runAppCenterRestart({ requireAuthorized = false, source = "panel" } = {}) {
  const canStop = sudoMayRun(["/usr/local/bin/appcenter-cli", "stop", "dsh"]);
  const canStart = sudoMayRun(["/usr/local/bin/appcenter-cli", "start", "dsh"]);
  if (requireAuthorized && (!canStop || !canStart)) {
    const missing = [!canStop ? "stop dsh" : "", !canStart ? "start dsh" : ""].filter(Boolean).join(", ");
    const msg = `appcenter lifecycle not authorized (${missing})`;
    console.error(`[${new Date().toISOString()}] host-shell(${source}): ${msg}`);
    return { ok: false, status: 403, error: msg };
  }
  if (lifecycleRestartBusy) {
    return { ok: false, status: 409, error: "restart already in progress" };
  }
  lifecycleRestartBusy = true;
  clearTimeout(lifecycleRestartTimer);
  lifecycleRestartTimer = setTimeout(() => { lifecycleRestartBusy = false; }, 90000);
  lifecycleRestartTimer.unref();

  const log = fs.openSync(path.join(DATA_DIR, "dashboard.log"), "a");
  const script = canStop && canStart
    ? 'AC=/usr/local/bin/appcenter-cli; echo "[host-shell] stopping dsh via appcenter-cli..."; sudo -n "$AC" stop dsh; rc1=$?; echo "[host-shell] stop rc=$rc1, starting dsh..."; sudo -n "$AC" start dsh; rc2=$?; echo "[host-shell] start rc=$rc2"; exit $rc2'
    : 'echo "appcenter stop/start not authorized, fallback to internal restart"; bash "$1" restart';
  const child = spawn("bash", ["-c", script, "dsh-restart", CMD_MAIN], {
    detached: true,
    stdio: ["ignore", log, log],
    env: childEnv(),
  });
  const release = () => {
    lifecycleRestartBusy = false;
    clearTimeout(lifecycleRestartTimer);
    lifecycleRestartTimer = null;
    try { fs.closeSync(log); } catch {}
  };
  child.on("exit", release);
  child.on("error", (err) => {
    console.error(`[${new Date().toISOString()}] host-shell(${source}): spawn error ${err.message}`);
    release();
  });
  child.unref();
  console.log(`[${new Date().toISOString()}] host-shell(${source}): restart dispatched (appcenter=${canStop && canStart})`);
  return { ok: true, status: 202, msg: "restart dispatched", appcenter: canStop && canStart };
}
function restartDsh() {
  return runAppCenterRestart({ requireAuthorized: false, source: "panel" });
}
// 重启面板自身 (hot-apply 覆盖 cmd/dashboard.js 后, 运行中的 node 仍是旧代码).
// 不能直接 kill 自己再拉起 —— 进程死了没人负责重启; 故委托 cmd/main restart-dashboard
// 在 detached 子进程里先杀旧 pid 再拉起新面板, 本进程稍后自行退出.
function restartDashboard() {
  const log = fs.openSync(path.join(DATA_DIR, "dashboard.log"), "a");
  // 延迟 1.2s: 先让本次 HTTP 响应回到浏览器, 再让子进程动手杀本进程.
  // 参数直接传给 bash (不经 shell 拼接), 避免路径含空格/反斜杠被二次转义.
  const child = spawn("bash", ["-c", 'sleep 1.2; bash "$1" restart-dashboard', "dsh-restart", CMD_MAIN],
    { detached: true, stdio: ["ignore", log, log], env: childEnv() });
  child.unref();
  // 兜底: 由本进程主动「先让出端口再退出」——比等待外部 kill 更可靠 (跨平台一致).
  // 时序: 1.2s 后 cmd/main 子进程开始处理; 2.0s 时本进程停止监听端口;
  // cmd/main 固定等 3s 再拉起新面板, 因此不会 EADDRINUSE.
  const t = setTimeout(() => {
    try { server.close(); } catch {}
    try { controlServer.close(); } catch {}
    // 不等待存量连接, 立即释放端口并退出 (keep-alive 连接会拖住 server.close)
    try { server.closeAllConnections?.(); } catch {}
    setTimeout(() => process.exit(0), 200).unref();
  }, 2000);
  t.unref();
}

// ---- 更新下载 / 热安装 ----
// 下载进度 (issue #4): 全局状态供 /api/update/state 轮询, 前端渲染进度条.
// req / proc 引用用于「停止下载」: destroy 请求或 kill 进程 → downloadToFile reject → 清理 .part
// reqs 收纳全部在途连接 (含 302 跳转链), connecting/cancelling 供建连阶段取消 (issue #11)
const dlState = { busy: false, file: null, received: 0, total: 0, speed: 0, startedAt: 0, err: null, req: null, reqs: [], proc: null, connecting: false, cancelling: false, lastDataAt: 0 };

function hasAria2() {
  try {
    execFileSync("aria2c", ["--version"], { stdio: "ignore", timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

function parseAria2Size(num, unit) {
  const n = parseFloat(num);
  const u = (unit || "").toUpperCase();
  if (u.startsWith("K")) return Math.round(n * 1024);
  if (u.startsWith("M")) return Math.round(n * 1024 * 1024);
  if (u.startsWith("G")) return Math.round(n * 1024 * 1024 * 1024);
  return Math.round(n);
}

// 引擎 1: aria2 多线程分段加速下载 (16 线程, 断点续传, 支持代理, 速度数倍于单线程)
function downloadWithAria2(url, dest) {
  return new Promise((resolve, reject) => {
    const partFile = dest + ".part";
    const aria2File = partFile + ".aria2";
    const dir = path.dirname(dest);
    const outName = path.basename(partFile);
    const proxy = readProxyConf();

    const args = [
      "-c",
      "-s", "16",
      "-x", "16",
      "-k", "1M",
      "--file-allocation=none",
      "--summary-interval=1",
      "--console-log-level=notice",
      "--user-agent=dsh-dashboard",
      "--connect-timeout=30",
      "--timeout=60",
      "--dir=" + dir,
      "--out=" + outName,
    ];
    if (proxy && needsProxy(new URL(url).hostname)) {
      args.push("--all-proxy=" + proxy);
    }
    args.push(url);

    let settled = false, watchdog = null;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      if (watchdog) { clearInterval(watchdog); watchdog = null; }
      dlState.proc = null;
      fn(v);
    };
    const fail = e => done(reject, e);

    dlState.startedAt = Date.now();
    dlState.lastDataAt = Date.now();
    dlState.received = 0;
    dlState.total = 0;
    dlState.speed = 0;

    watchdog = setInterval(() => {
      if (Date.now() - dlState.lastDataAt > 60000) {
        if (dlState.proc) { try { dlState.proc.kill("SIGTERM"); } catch {} }
        fail(new Error("stalled"));
      }
    }, 5000);

    let proc = null;
    try {
      proc = spawn("aria2c", args, { stdio: ["ignore", "pipe", "pipe"] });
      dlState.proc = proc;
    } catch (e) {
      return fail(e);
    }

    if (dlState.cancelling) {
      try { proc.kill("SIGTERM"); } catch {}
      return fail(new Error("cancelled"));
    }

    let buf = "";
    const onData = (chunk) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        // 例: [#332152 27MiB/174MiB(15%) CN:4 DL:1.8MiB]
        const m = line.match(/\[#\w+\s+([\d.]+)([KMGT]?i?B)\/([\d.]+)([KMGT]?i?B)(?:\((\d+)%\))?\s+CN:\d+\s+DL:([\d.]+)([KMGT]?i?B)/i);
        if (m) {
          dlState.received = parseAria2Size(m[1], m[2]);
          dlState.total = parseAria2Size(m[3], m[4]);
          dlState.speed = parseAria2Size(m[6], m[7]);
          dlState.lastDataAt = Date.now();
        }
      }
    };

    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);

    proc.on("error", fail);
    proc.on("close", (code) => {
      if (dlState.cancelling) return fail(new Error("cancelled"));
      if (code === 0 && fs.existsSync(partFile)) {
        try { if (fs.existsSync(aria2File)) fs.unlinkSync(aria2File); } catch {}
        try { fs.renameSync(partFile, dest); } catch (e) { return fail(e); }
        done(resolve, fs.statSync(dest).size);
      } else {
        fail(new Error(`aria2c exited with code ${code}`));
      }
    });
  });
}

// 引擎 2: Node 原生单线程下载 (后备兜底: 当系统无 aria2 时使用, 带 TLS 握手与代理隧道)
function downloadWithNode(url, dest, depth = 0) {
  return new Promise(async (resolve, reject) => {
    if (depth > 5) return reject(new Error("too many redirects"));
    const partFile = dest + ".part";
    let settled = false, watchdog = null, req = null;
    const done = (fn, v) => { if (settled) return; settled = true; if (watchdog) { clearInterval(watchdog); watchdog = null; } fn(v); };
    const fail = e => done(reject, e);
    try {
      dlState.connecting = true;
      req = await makeRequest(url, { timeout: 120000, headers: { "User-Agent": "dsh-dashboard" } });
      dlState.connecting = false;
      dlState.reqs.push(req);
      dlState.req = req;
      if (dlState.cancelling) { try { req.destroy(); } catch {} return fail(new Error("cancelled")); }
      req.on("response", res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          return downloadWithNode(new URL(res.headers.location, url).href, dest, depth + 1).then(v => done(resolve, v), fail);
        }
        if (res.statusCode !== 200) { res.resume(); return fail(new Error("HTTP " + res.statusCode)); }
        dlState.total = Number(res.headers["content-length"]) || 0;
        dlState.received = 0; dlState.startedAt = Date.now(); dlState.lastDataAt = Date.now();
        watchdog = setInterval(() => {
          if (Date.now() - dlState.lastDataAt > 60000) { try { req.destroy(); } catch {} fail(new Error("stalled")); }
        }, 5000);
        let lastT = Date.now(), lastR = 0;
        const out = fs.createWriteStream(partFile);
        res.on("data", c => {
          dlState.received += c.length;
          dlState.lastDataAt = Date.now();
          const now = Date.now();
          if (now - lastT >= 500) { dlState.speed = Math.round((dlState.received - lastR) / ((now - lastT) / 1000)); lastT = now; lastR = dlState.received; }
        });
        res.on("error", fail);
        res.pipe(out);
        out.on("finish", () => {
          out.close(() => {
            try { fs.renameSync(partFile, dest); } catch (e) { return fail(e); }
            done(resolve, fs.statSync(dest).size);
          });
        });
        out.on("error", fail);
      });
      req.on("timeout", () => { try { req.destroy(); } catch {} fail(new Error("timeout")); });
      req.on("error", fail);
      req.on("close", () => { if (!settled && dlState.cancelling) fail(new Error("cancelled")); });
      req.end();
    } catch (e) { dlState.connecting = false; fail(e); }
  });
}

function downloadToFile(url, dest) {
  if (hasAria2()) {
    return downloadWithAria2(url, dest);
  }
  return downloadWithNode(url, dest);
}
async function fetchLatestRelease() {
  // GitHub 优先: 0.1.7-rc.1 起 fpk >100MB 超 Gitee 附件上限, Release 附件只在 GitHub;
  // GitHub API 失败时依次尝试 Gitee API 与 GitHub releases.atom (网页源, 不受 API 限流影响)。
  const gh = await httpGet("https://api.github.com/repos/techysy/DeepSeek-Harness-fnos/releases?per_page=100", 8000);
  if (gh.ok && gh.status === 200) {
    try {
      const l = JSON.parse(gh.body);
      if (Array.isArray(l) && l.length) {
        const sorted = sortReleasesByVer(l);
        if (sorted[0]) return sorted[0];
      }
    } catch {}
  }
  const g = await httpGet("https://gitee.com/api/v5/repos/techysy/DeepSeek-Harness-fnos/releases?per_page=100", 8000);
  if (g.ok && g.status === 200) {
    try {
      const l = JSON.parse(g.body);
      if (Array.isArray(l) && l.length) return sortReleasesByVer(l)[0] || null;
    } catch {}
  }
  const a = await httpGet(RELEASES_PAGE + ".atom", 8000);
  if (a.ok && a.status === 200) {
    const list = sortReleasesByVer(parseReleasesAtom(a.body));
    if (list.length) return Object.assign({}, list[0], { _assetsFromHtml: true });
  }
  return null;
}
// GitHub API 未返回 assets (如 Atom 兜底) 时, 从 releases/expanded_assets/<tag> 网页片段补齐附件直链
async function fetchReleaseAssetsFromHtml(release) {
  if (!release || !release.tag_name) return [];
  const r = await httpGet(RELEASES_PAGE + "/expanded_assets/" + encodeURIComponent(release.tag_name), 8000);
  if (!r.ok || r.status !== 200) return [];
  const out = [], seen = new Set();
  const re = /href="([^"]*\/releases\/download\/[^"]+\.fpk)"/g;
  let m;
  while ((m = re.exec(r.body)) !== null) {
    const href = m[1].replace(/&amp;/g, "&");
    const full = href.startsWith("http") ? href : ("https://github.com" + href);
    const name = decodeURIComponent(href.split("/").pop() || "");
    if (name && !seen.has(name)) { seen.add(name); out.push({ name, url: full, size: 0 }); }
  }
  return out;
}
async function assetsForRelease(release) {
  if (!release) return [];
  const existing = (release.assets || []).map(a => ({ name: a.name, url: a.browser_download_url || a.path || "", size: a.size || 0 }));
  if (existing.length) return existing;
  return fetchReleaseAssetsFromHtml(release);
}
function assetFor(release, arch, variant, preloadedList) {
  const list = preloadedList || (release.assets || []).map(a => ({ name: a.name, url: a.browser_download_url || a.path || "", size: a.size || 0 }));
  // Gitee assets: browser_download_url; 无则拼 raw 下载 (attachments 需登录, 用 release 页面下载链接兜底)
  return list.find(a => a.name.includes(arch) && a.name.includes(variant) && a.name.endsWith(".fpk") && !a.name.includes("tar.gz"))
      || list.find(a => a.name.includes(arch) && a.name.endsWith(".fpk") && !a.name.includes("dashboard") && !a.name.includes("iframe"));
}
function updateFiles() {
  const dir = selectedUpdateDir();
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith(".fpk")).map(f => {
    let size = 0, mtime = 0;
    try { const st = fs.statSync(path.join(dir, f)); size = st.size; mtime = st.mtimeMs; } catch {}
    return { name: f, size, mtime };
  });
}
// sudo 授权探测 (issue #4): sudo -n -l 只列规则不执行命令, 安全.
// 按**实际文件路径**校验: sudoers 白名单路径必须覆盖当前下载目录里的 fpk.
// install-fpk 与 hot-apply 两条命令分别判定, 页面据此明确提示还缺哪一条授权.
function sudoRules() {
  const r = spawnSync("sudo", ["-n", "-l"], { encoding: "utf8", timeout: 5000 });
  if (r.error || r.status !== 0) return "";
  return (r.stdout || "") + (r.stderr || "");
}
function ruleCovers(out, cmd, probe) {
  if (!out) return false;
  // sudo -l 长规则输出时会自动折行(换行+空格缩进), 必须先将延续行合并回单行, 否则路径被截断到下一行导致误判未授权
  const unwrapOut = out.replace(/\n\s+/g, " ");
  for (const chunk of unwrapOut.split(/NOPASSWD:/i).slice(1)) {
    for (const entry of chunk.split(/[,\n]/)) {
      const seg = entry.trim();
      if (!seg.includes(cmd)) continue;
      const pat = seg.split(/\s+/).pop();
      if (!pat || !pat.startsWith("/")) continue;
      const ESC = /[.+^${}()|[\]\\]/g;
      const re = new RegExp("^" + pat.replace(ESC, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
      if (re.test(probe)) return true;
    }
  }
  return false;
}
function sudoMayRun(argv) {
  // sudo -n -l <args>: NOPASSWD 放行时退出码 0, 未授权/需密码时非 0 — 直接验证,
  // 不受 sudo -l 显示格式影响 (0.2.2-rc.2 实测长规则会从 token 中间折行)
  const r = spawnSync("sudo", ["-n", "-l", ...argv], { encoding: "utf8", timeout: 5000 });
  return !r.error && r.status === 0;
}
function sudoAuthStatus() {
  const dir = selectedUpdateDir();
  const files = updateFiles();
  const probe = path.join(dir, files.map(f => f.name).sort().pop() || "probe.fpk");
  const out = sudoRules();
  let install = ruleCovers(out, "install-fpk", probe);
  let hot = ruleCovers(out, "hot-apply", probe);
  // 兜底探测: sudo -l 的长规则输出会从 token 中间折行 (实测 `hot-apply` 被切成 ho / t-apply 两行),
  // 折行合并 (\n\s+ → 空格) 只能处理 token 边界折行, 词中切断会在 token 里插入空格 → 文本解析
  // 误判未授权. 文本解析命中时跳过探测 (轮询零额外开销), 未命中时用退出码探测兜底.
  if (!install) install = sudoMayRun(["/usr/local/bin/appcenter-cli", "install-fpk", probe]);
  if (!hot) hot = sudoMayRun([CMD_MAIN, "hot-apply", probe]);
  const appStop = sudoMayRun(["/usr/local/bin/appcenter-cli", "stop", "dsh"]);
  const appStart = sudoMayRun(["/usr/local/bin/appcenter-cli", "start", "dsh"]);
  const lifecycle = appStop && appStart;
  let sudoUser = "";
  try { sudoUser = os.userInfo().username; } catch {}
  return { install, hot, lifecycle, authorized: install && hot && lifecycle, sudoUser, probe };
}
function sudoAuthorized(cmd = "install-fpk") {
  const st = sudoAuthStatus();
  return cmd === "hot-apply" ? st.hot : st.install;
}
// sudoers 白名单跟随所选目录生成: 卷号通配 (/vol4 → /vol*), 支持官方 install-fpk、
// 热覆盖 hot-apply, 以及「重启 dsh」所需的应用中心 stop/start (生命周期同步, issue #14 / #20 / #21)
function sudoHintFor(dir) {
  const pat = dir.replace(/^\/(vol\d+)/, "/vol*").replace(/ /g, "\\ ") + "/*";
  const mainCmd = (CMD_MAIN || "/var/apps/dsh/cmd/main").replace(/ /g, "\\ ");
  return "echo 'dsh ALL=(root) NOPASSWD: /usr/local/bin/appcenter-cli install-fpk " + pat + ", /usr/local/bin/appcenter-cli stop dsh, /usr/local/bin/appcenter-cli start dsh, " + mainCmd + " hot-apply " + pat + "' | sudo tee /etc/sudoers.d/dsh-hotfix\nsudo chmod 440 /etc/sudoers.d/dsh-hotfix";
}

// ---- OAuth 回环回调转发 (issue #23): NAS 场景下浏览器在用户电脑运行, 插件生成的
// redirect_uri=http://127.0.0.1:<port>/oauth/callback 在电脑端无法连通 NAS 本机监听.
// 严格限制仅允许本机 127.0.0.1 / localhost 的 /oauth/callback 路径, 防止 SSRF.
function validateLoopbackOAuthUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || "").trim()); } catch { return { ok: false, err: "无效的 URL 格式" }; }
  if (u.protocol !== "http:") return { ok: false, err: "仅支持 http:// 回环回调地址" };
  if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return { ok: false, err: "仅允许转发 127.0.0.1 或 localhost 回调" };
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, err: "回调端口必须在 1024–65535 之间" };
  if (u.pathname !== "/oauth/callback") return { ok: false, err: "仅允许转发 /oauth/callback 路径" };
  return { ok: true, port, path: u.pathname + u.search };
}
function relayLoopbackOAuth(rawUrl) {
  const checked = validateLoopbackOAuthUrl(rawUrl);
  if (!checked.ok) return Promise.resolve(checked);
  return new Promise(resolve => {
    const req = http.request({
      host: "127.0.0.1",
      port: checked.port,
      path: checked.path,
      method: "GET",
      timeout: 8000,
      headers: { Host: `127.0.0.1:${checked.port}` },
    }, res => {
      let body = "";
      res.on("data", c => { if (body.length < 4096) body += c; });
      res.on("end", () => {
        const code = res.statusCode || 500;
        if (code >= 200 && code < 400) resolve({ ok: true, status: code, location: res.headers.location || null });
        else resolve({ ok: false, status: code, err: body.trim().slice(0, 200) || ("HTTP " + code) });
      });
    });
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, err: "连接本机回调端口超时（登录可能已超时，请重新点击登录）" }); });
    req.on("error", e => resolve({ ok: false, err: `无法连接 127.0.0.1:${checked.port} (${e.message})，请确认插件仍处于等待登录状态` }));
    req.end();
  });
}
let updateBusy = false;
async function updateDownload(force = false) {
  if (updateBusy || dlState.busy) return { ok: false, err: "已有下载在进行" };
  const rel = await fetchLatestRelease();
  if (!rel) return { ok: false, err: "无法获取最新 Release (GitHub/Gitee 均不可达)" };
  const cur = manifestField("version");
  const tag = (rel.tag_name || "").replace(/^v/, "");
  const assetList = await assetsForRelease(rel);
  const asset = assetFor(rel, ARCH, "iframe", assetList) || assetFor(rel, ARCH, "", assetList);
  if (!asset || !asset.url) return { ok: false, err: "Release 未含 " + ARCH + " 架构 fpk 附件 (0.1.7 起 Gitee 超 100MB 上限停传, 需 GitHub 可达)" };
  if (!force && tag === cur && !rel.prerelease) return { ok: false, err: "当前已是最新版本 " + cur, same: true };
  updateBusy = true; dlState.busy = true; dlState.err = null; dlState.file = asset.name; dlState.received = 0; dlState.total = 0; dlState.speed = 0;
  dlState.reqs = []; dlState.req = null; dlState.connecting = false; dlState.cancelling = false; dlState.lastDataAt = Date.now();
  let dest = null;
  try {
    const dir = selectedUpdateDir();
    fs.mkdirSync(dir, { recursive: true });
    // 清理旧下载
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".fpk") || f.endsWith(".part") || f.endsWith(".aria2")) fs.unlinkSync(path.join(dir, f));
    dest = path.join(dir, asset.name);
    const size = await downloadToFile(asset.url, dest);
    return { ok: true, file: dest, size, tag: rel.tag_name };
  } catch (e) {
    dlState.err = String(e.message || e);
    // 清掉 .part 及 .aria2 半成品 (取消/失败都不残留)
    try { if (dest) { fs.rmSync(dest + ".part", { force: true }); fs.rmSync(dest + ".part.aria2", { force: true }); } } catch {}
    const msg = dlState.err === "cancelled" ? "下载已停止" : dlState.err === "stalled" ? "下载停滞 (60 秒无数据), 已中止" : "下载失败: " + (e.message || e);
    return { ok: false, stopped: dlState.err === "cancelled", err: msg };
  } finally {
    updateBusy = false; dlState.busy = false; dlState.connecting = false;
    dlState.reqs = []; dlState.req = null; dlState.proc = null;
  }
}
// 选定要装的 fpk: 显式指定名字时校验必须真实存在于 update 目录; 否则沿用「排序最后一个」
function pickUpdateFile(name) {
  const files = updateFiles();
  if (!files.length) return null;
  const list = files.map(f => f.name);
  if (name && list.includes(name)) return path.join(selectedUpdateDir(), name);
  return path.join(selectedUpdateDir(), list.sort().pop());
}
function updateApply(name) {
  // sudo -n: 未授权时立即失败 (不挂起), 返回一次性授权命令
  const files = updateFiles();
  if (!files.length) return { ok: false, err: "update 目录没有已下载的 fpk" };
  if (!sudoAuthorized("install-fpk")) return { ok: false, err: "sudo 白名单未覆盖当前下载目录 (授权命令见下方, 路径跟随所选目录)" };
  const file = pickUpdateFile(name);
  const verBefore = manifestField("version");
  const log = fs.openSync(path.join(DATA_DIR, "dashboard.log"), "a");
  const child = spawn("sudo", ["-n", "/usr/local/bin/appcenter-cli", "install-fpk", file], { detached: true, stdio: ["ignore", log, log] });
  child.on("error", () => {});
  child.unref();
  // fnOS 对预发布号 (0.2.2-rc.1 → rc.2) 会判"已安装"静默跳过 (2026-11-13 实测):
  // Verifying files + is installed 但版本不变. 后台轮询版本 90s, 未变则告知前端引导热安装.
  let polls = 0;
  const timer = setInterval(() => {
    polls++;
    const verNow = manifestField("version");
    if (verNow !== verBefore) { clearInterval(timer); return; } // 版本变了 → 安装成功, 前端正常刷新
    if (polls >= 18) { // 90s (5s 间隔) 版本仍没变
      clearInterval(timer);
      try {
        const logTail = tail(path.join(DATA_DIR, "dashboard.log"), 40);
        if (logTail.includes("is installed")) applySkipDetected = Date.now();
      } catch {}
    }
  }, 5000);
  return { ok: true, dispatched: true, file };
}
// 标准安装静默跳过检测 (上述轮询落标记): /api/version 消费, 前端据此弹热安装引导
let applySkipDetected = 0;
function updateHotApply(name) {
  // 原地解包覆盖热更新: 绕过 fnOS 版本号必须递增的限制, 适合同版本修复与重装
  const files = updateFiles();
  if (!files.length) return { ok: false, err: "update 目录没有已下载的 fpk" };
  if (!sudoAuthorized("hot-apply") && !sudoAuthorized(CMD_MAIN)) return { ok: false, err: "sudo 白名单未覆盖 hot-apply 命令 (请在终端执行下方授权命令)" };
  const file = pickUpdateFile(name);
  const log = fs.openSync(path.join(DATA_DIR, "dashboard.log"), "a");
  const child = spawn("sudo", ["-n", CMD_MAIN, "hot-apply", file], { detached: true, stdio: ["ignore", log, log] });
  child.on("error", () => {});
  child.unref();
  return { ok: true, dispatched: true, file };
}
// ---- 定时强制更新 (每日计划任务) ----
// 面板是常驻进程 (server.listen), 本仓库不管理系统 cron, 故调度用进程内 tick:
// 每分钟检查一次, 到点 (或面板停机跨过时点、启动后补跑) 且该档今日未执行 →
// updateDownload(false) 判是否有新版 → 有则 updateHotApply() 强制覆盖热安装.
// 安装只走 hot-apply: 标准 install-fpk 对 rc 版本号会被 fnOS 静默跳过 (见上方注释),
// 无人值守链路必须绕开该限制. 计划持久化在数据区 auto-update.conf (JSON, 模式同 update-dir.conf).
const AUTO_UPD_CONF = DATA_DIR ? path.join(DATA_DIR, "auto-update.conf") : null;
function readAutoUpd() {
  const def = { enabled: false, hour: 3, minute: 30, lastRun: 0, lastResult: "" };
  if (!AUTO_UPD_CONF) return def;
  try { return Object.assign(def, JSON.parse(fs.readFileSync(AUTO_UPD_CONF, "utf8"))); } catch { return def; }
}
function writeAutoUpd(cfg) {
  if (!AUTO_UPD_CONF) return false;
  try { fs.writeFileSync(AUTO_UPD_CONF, JSON.stringify(cfg), { mode: 0o600 }); return true; } catch { return false; }
}
let autoUpdRunning = false;
// 版本号比较 (docs/packaging-fpk.md §1): "0.2.2-rc.5.1" > "0.2.2-rc.5" > "0.2.2-rc.4";
// 核心号相同时, 无预发布段 (0.2.2) 高于其预发布 (0.2.2-rc.5) — 与 SemVer 一致.
// 按 "." 分段, 数字段按数值比, 其余按字符串; 前缀相同段多者大. 只用于无人值守链路防降级.
function verCmp(a, b) {
  const split = v => {
    const s = String(v || "");
    const i = s.indexOf("-");
    return { core: i < 0 ? s : s.slice(0, i), pre: i < 0 ? "" : s.slice(i + 1) };
  };
  const segCmp = (x, y) => {
    const nx = Number(x), ny = Number(y);
    const bothNum = Number.isFinite(nx) && Number.isFinite(ny);
    if (bothNum ? nx !== ny : x !== y) return bothNum ? (nx > ny ? 1 : -1) : (x > y ? 1 : -1);
    return 0;
  };
  const pa = split(a), pb = split(b);
  const ca = pa.core.split("."), cb = pb.core.split(".");
  for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
    const r = segCmp(ca[i] || "0", cb[i] || "0");
    if (r) return r;
  }
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1;   // 同核心号: 正式版 > 预发布
  if (!pb.pre) return -1;
  const qa = pa.pre.split("."), qb = pb.pre.split(".");
  for (let i = 0; i < Math.max(qa.length, qb.length); i++) {
    if (qa[i] === undefined) return -1;
    if (qb[i] === undefined) return 1;
    const r = segCmp(qa[i], qb[i]);
    if (r) return r;
  }
  return 0;
}
async function autoUpdateTick() {
  const cfg = readAutoUpd();
  if (!cfg.enabled || autoUpdRunning || updateBusy || dlState.busy) return; // 手动下载在途时避让
  const slot = new Date(); slot.setHours(cfg.hour, cfg.minute, 0, 0);
  const now = Date.now();
  if (now < slot.getTime() || cfg.lastRun >= slot.getTime()) return; // 未到点 / 本档已执行 (lastRun 持久化, 面板重启不重复跑)
  autoUpdRunning = true;
  let result;
  try {
    // 防降级: 本地构建段 (如 0.2.2-rc.5.1) 高于 Release 同号 (0.2.2-rc.5) 时,
    // updateDownload 的 same 短路 (tag===cur) 拦不住, 会把本地修复覆盖回旧产物.
    const rel = await fetchLatestRelease();
    const tag = rel && (rel.tag_name || "").replace(/^v/, "");
    const cur = manifestField("version");
    if (!rel) result = "检查失败: GitHub/Gitee 均不可达";
    else if (verCmp(tag, cur) <= 0) result = "已是最新版本 " + cur + " (最新 Release " + tag + "), 无需更新";
    else {
      const dl = await updateDownload(false); // 非强制: 已是最新则 same 短路, 不白耗 200MB+ 流量
      if (dl.same) result = "已是最新版本, 无需更新";
      else if (!dl.ok) result = "下载失败: " + (dl.err || "未知");
      else {
        const ap = updateHotApply();
        result = ap.ok ? "已下载 " + tag + " 并下发强制覆盖热安装" : "下载完成, 热安装未下发: " + (ap.err || "未知");
      }
    }
  } catch (e) { result = "执行异常: " + (String(e && e.message || e)); }
  const c2 = readAutoUpd();
  c2.lastRun = now; c2.lastResult = result;
  writeAutoUpd(c2); // 先落盘再打日志: 热安装成功后本进程会被 hot-apply 重启, 不能丢结果
  console.log(`[${new Date().toISOString()}] dashboard: auto-update ${slot.toLocaleString()} → ${result}`);
  autoUpdRunning = false;
}
setInterval(() => { autoUpdateTick().catch(e => console.error(`[${new Date().toISOString()}] dashboard: auto-update tick ${e.message}`)); }, 60000);
// 代理设置 (issue #4 / issue #14): 写回 proxy.conf 与 dsh 主进程共用, 同步更新面板自身进程环境与 Git 代理
function writeProxyConf(value) {
  const f = path.join(DATA_DIR, "dsh_home", "proxy.conf");
  let lines = [];
  try { lines = fs.readFileSync(f, "utf8").split("\n"); } catch {}
  lines = lines.filter(l => !l.startsWith("PROXY="));
  if (value) lines.push("PROXY=" + value);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, lines.filter((l, i, a) => l !== "" || i < a.length - 1).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n", { mode: 0o600 });

  // 同步更新面板当前进程的 process.env 与 Git 全局配置 (issue #14)
  if (value) {
    for (const k of PROXY_KEYS) process.env[k] = value;
    try { execFileSync("git", ["config", "--global", "http.proxy", value], { stdio: "ignore" }); } catch {}
    try { execFileSync("git", ["config", "--global", "https.proxy", value], { stdio: "ignore" }); } catch {}
  } else {
    for (const k of PROXY_KEYS) delete process.env[k];
    try { execFileSync("git", ["config", "--global", "--unset", "http.proxy"], { stdio: "ignore" }); } catch {}
    try { execFileSync("git", ["config", "--global", "--unset", "https.proxy"], { stdio: "ignore" }); } catch {}
  }
}
// pnpm 失败可读化 (issue #8 P1.2)
function pnpmHint(errTail) {
  const t = (errTail || "").toLowerCase();
  if (/spawn.*enoent|command not found|not recognized/.test(t)) return "pnpm 不可用: 请确认依赖应用 nodejs_v24 已安装, 并重启一次 dsh (corepack shim 随启动注入)";
  if (/unexpected.?store|different major version|store location/.test(t)) return "pnpm store 路径与旧 node_modules 不一致: 面板已按 .modules.yaml 记录自动对齐, 若刚升级请点「重启面板」后再装; 仍失败可在数据区执行一次 pnpm install 重建链接";
  if (/enotfound|etimedout|econnrefused|econnreset|socket hang up|network|certificate/.test(t)) return "网络不通或超时: 可在「总览 → 出站代理」配置代理后重试 (面板已自动回退 npmmirror 源)";
  if (/no match|404|not found/.test(t)) return "包或版本不存在: 检查名称/版本号; @deepseek-ai/* 插件会自动钉到已装 dsh 版本, 该版本的插件包可能尚未发布";
  return "";
}

// ---- HTML (单页, 无外部依赖; 设计语言对齐 CreditDaddy) ----
const HTML_403 = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>403 — DeepSeek Harness</title>
<style>
:root{--bg:#f5f6f8;--surface:#fff;--border:#e5e5e5;--text:#1f1f1f;--text-3:#999;--warn:#d97706}
@media (prefers-color-scheme: dark){:root{--bg:#0a0a0c;--surface:#131316;--border:rgba(255,255,255,.13);--text:#e6e6e9;--text-3:rgba(230,230,233,.5);--warn:#ffb03a}}
body{font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text);display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.box{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:28px 32px;max-width:520px}
h1{font-size:16px;margin:0 0 10px}code{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:1px 6px;font-size:12px}
.dim{color:var(--text-3);font-size:12px}.w{color:var(--warn)}
</style></head><body><div class="box">
<h1>⛔ 403 — 被信任围栏拦截</h1>
<p>管理面板仅信任 <b>本机 / 局域网 IP</b>、<code>fnos.net</code> / <code>5ddd.com</code> 及 <code>trusted_hosts.conf</code> 中配置的自定义信任域。</p>
<p>当前访问来源 Host: <code>__HOST__</code></p>
<p class="w">若这是你的合法入口 (如自定义 DDNS 域名), 请在 fnOS 应用设置页把它加入信任域 (FN Connect ID 或自定义域名), 保存后重启 dsh 生效。</p>
<p class="dim">请勿把 28001 端口暴露到不受信任的网络。</p>
</div></body></html>`;

const HTML_TMPL = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeepSeek Harness</title>
<style>
:root{--bg:#f5f6f8;--surface:#ffffff;--surface-2:#fafafa;--tertiary:#f0f0f0;--hover:#f5f6f8;--active:#eef0f3;--border-subtle:#eeeeee;--border:#e5e5e5;--border-strong:#cccccc;--text:#1f1f1f;--text-2:#5f6368;--text-3:#999999;--btn-bg:#1f1f1f;--btn-fg:#ffffff;--accent:#22c55e;--ok:#16a34a;--warn:#d97706;--err:#dc2626;--warn-soft:rgba(245,158,11,.12);--err-soft:rgba(239,68,68,.1);--shadow:0 10px 40px rgba(0,0,0,.12);--toast-shadow:0 6px 24px rgb(0 0 0 / 14%);--mask:rgba(0,0,0,.4)}
html[data-theme="dark"]{--bg:#0a0a0c;--surface:#131316;--surface-2:#17171b;--tertiary:#1b1b20;--hover:rgba(255,255,255,.06);--active:rgba(255,255,255,.1);--border-subtle:#202025;--border:rgba(255,255,255,.13);--border-strong:#3a3a42;--text:#e6e6e9;--text-2:rgba(230,230,233,.72);--text-3:rgba(230,230,233,.5);--btn-bg:rgba(255,255,255,.92);--btn-fg:#0a0a0c;--accent:#7f77dd;--ok:#2ee59d;--warn:#ffb03a;--err:#ff6b6b;--warn-soft:rgba(255,176,58,.12);--err-soft:rgba(255,107,107,.12);--shadow:0 10px 40px rgba(0,0,0,.5);--toast-shadow:0 6px 24px rgb(0 0 0 / 45%);--mask:rgba(0,0,0,.55)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-size:13px;color:var(--text);background:var(--bg);min-height:100vh;-webkit-font-smoothing:antialiased}
button,input,select{font-family:inherit;font-size:inherit;color:inherit}
.wrap{max-width:1120px;margin:0 auto;padding:18px 22px 40px}
.num{font-variant-numeric:tabular-nums}
.head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 2px 16px}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.logo{width:36px;height:36px;flex-shrink:0;display:block;border-radius:9px;object-fit:cover}
svg{width:15px;height:15px;flex-shrink:0;vertical-align:middle}
.ic{display:inline-flex;align-items:center}
.ic svg,.btn svg{width:14px;height:14px}
.busy svg{animation:spin 1s linear infinite}
/* 刷新类按钮点击反馈: 图标转一圈 (无网络往返耗时的按钮原本零反馈, 像没点上) */
svg.clickspin{animation:spin .55s cubic-bezier(.4,0,.2,1)}
.title{font-size:17px;font-weight:750;letter-spacing:-.5px;line-height:1.15}
.ver{color:var(--text-3);font-size:11px;line-height:1.3;font-variant-numeric:tabular-nums}
.head-right{display:flex;align-items:center;gap:10px;color:var(--text-3);font-size:12px}
.notice{margin:0 0 14px;padding:9px 12px;border-radius:10px;background:var(--warn-soft);color:var(--warn);font-size:12px;line-height:1.6;display:none}
.notice a{color:inherit;font-weight:600}
.nav{display:flex;gap:4px;padding:4px;margin-bottom:14px;background:var(--surface);border:1px solid var(--border-subtle);border-radius:12px;width:fit-content;max-width:100%;overflow-x:auto}
.nav-feishu{display:none;align-items:center;gap:5px;margin-left:auto;padding:6px 10px;border-radius:9px;color:var(--text-2);font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;flex-shrink:0}
.nav-feishu:hover{color:var(--text);background:var(--hover)}
.nav-feishu svg{width:14px;height:14px}
html[data-embed="1"] .nav{width:100%}
html[data-embed="1"] .nav-feishu{display:inline-flex}
.nav button{display:inline-flex;align-items:center;gap:6px;border:none;background:transparent;color:var(--text-2);font-size:13px;font-weight:600;padding:7px 14px;border-radius:9px;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s}
.nav button:hover{color:var(--text);background:var(--hover)}
.nav button.active{background:var(--btn-bg);color:var(--btn-fg)}
.nav .cnt{font-size:11px;font-weight:600;padding:1px 6px;border-radius:999px;background:var(--tertiary);color:var(--text-3);font-variant-numeric:tabular-nums}
.nav button.active .cnt{background:rgba(255,255,255,.18);color:inherit}
html[data-theme="dark"] .nav button.active .cnt{background:rgba(0,0,0,.12)}
.view{display:none}.view.active{display:block}
.panel{background:var(--surface);border:1px solid var(--border-subtle);border-radius:18px;box-shadow:0 1px 2px rgba(0,0,0,.03);overflow:hidden}
.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--border-subtle);flex-wrap:wrap}
.summary{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.stat{display:flex;align-items:baseline;gap:5px;white-space:nowrap}
.stat span{color:var(--text-3);font-weight:500}
.stat strong{font-weight:700;font-variant-numeric:tabular-nums}
.divider{width:1px;height:16px;background:var(--border-subtle)}
.actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:6px 11px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text-2);font-size:12px;font-weight:600;cursor:pointer;transition:all .15s;line-height:1.2;white-space:nowrap}
.btn:hover{background:var(--hover);border-color:var(--border-strong);color:var(--text)}
.btn.primary{background:var(--btn-bg);color:var(--btn-fg);border-color:var(--btn-bg)}
.btn.primary:hover{opacity:.88}
.btn.danger{background:#c62828;border-color:#c62828;color:#fff}
.btn:disabled{opacity:.5;cursor:not-allowed}
.icon-btn{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;background:var(--hover);color:var(--text-2);cursor:pointer;transition:all .15s;padding:0}
.icon-btn:hover{background:var(--active);color:var(--text)}
.icon-btn.del:hover{background:var(--err-soft);color:var(--err)}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes indet{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}
.pcard{margin-top:14px;background:var(--surface);border:1px solid var(--border-subtle);border-radius:14px;padding:12px 14px}
.sudo-card{margin-top:12px;padding:12px 14px;border-radius:12px;background:var(--warn-soft);border:1px solid rgba(217,119,6,.28)}
.sudo-title{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;color:var(--warn)}
.sudo-steps{margin-top:6px;font-size:12px;line-height:1.7;color:var(--text-2);white-space:pre-wrap}
.sudo-cmd{margin-top:8px;padding:9px 11px;border-radius:8px;background:var(--surface);border:1px solid var(--border);font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-all;max-height:120px;overflow:auto;user-select:all}
.sudo-foot{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}
.sudo-foot .hint{flex:1;min-width:180px}
.sudo-missing{margin-top:12px;padding:9px 12px;border-radius:10px;background:var(--warn-soft);color:var(--warn);font-size:12px;line-height:1.6}
.sudo-details>summary{cursor:pointer;font-size:12px;color:var(--text-2);list-style:none}
.sudo-details>summary::-webkit-details-marker{display:none}
.sudo-details>summary .chev{color:var(--text-3)}
.sudo-details[open]>summary .chev{transform:rotate(90deg)}
.pcard-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:700}
.hint{color:var(--text-3);font-size:11px;font-weight:500}
.list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(400px,100%),1fr));gap:12px;padding:12px 14px}
.card{position:relative;padding:14px 16px;border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:0 1px 3px rgba(0,0,0,.03);transition:border-color .15s,box-shadow .15s;min-width:0}
.card:hover{border-color:var(--border-strong);box-shadow:0 3px 10px rgba(0,0,0,.06)}
/* issue #13: 名称与操作区分两行 —— 名称独占首行可完整显示, 徽章与按钮第二行右对齐,
   避免长插件名把按钮挤成换行/高低不齐 */
.row1{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-bottom:7px}
.row1-top{display:flex;align-items:center;gap:8px;min-width:0}
.name{font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto}
.row1-ops{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.badge{display:inline-flex;align-items:center;height:22px;box-sizing:border-box;font-size:10px;line-height:1;padding:0 7px;border-radius:999px;font-weight:500;background:var(--tertiary);color:var(--text-2);white-space:nowrap}
.badge.official{color:#7c3aed;background:rgba(124,58,237,.1)}
html[data-theme="dark"] .badge.official{color:#b8a4ff}
.pill{display:inline-flex;align-items:center;height:22px;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;border:1px solid var(--border);background:transparent;color:var(--text-2)}
.pill.ok{color:var(--ok);border-color:rgba(22,163,74,.5)}
html[data-theme="dark"] .pill.ok{color:var(--ok);border-color:rgba(46,229,157,.4)}
.pill.off{color:var(--text-3)}
.pill.warnp{color:var(--warn);border-color:var(--warn-soft)}
.pill.errp{color:var(--err);border-color:var(--err-soft)}
/* 现代化滑动开关 (隐藏原生 checkbox, 纯 CSS track+knob; 主题变量自适应) */
.switch{position:relative;display:inline-flex;align-items:center;cursor:pointer;user-select:none}
.switch input{position:absolute;opacity:0;width:0;height:0}
.switch .trk{position:relative;width:38px;height:22px;border-radius:999px;background:var(--border-strong);transition:background .2s;flex-shrink:0}
.switch .trk::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s}
.switch input:checked+.trk{background:var(--accent)}
.switch input:checked+.trk::after{transform:translateX(16px)}
.switch input:focus-visible+.trk{outline:2px solid var(--accent);outline-offset:2px}
.switch .slabel{margin-left:8px;font-size:12px;color:var(--text-2)}
.ops{display:flex;align-items:center;gap:6px;flex-shrink:0}
/* 插件卡操作区内各元素高度统一为 22px, 避免 pill/badge/btn 基线错位 (issue #13) */
.ops .btn{height:22px;padding:0 9px;font-size:11px}
.ops .icon-btn{width:22px;height:22px;border-radius:7px}
.meta{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px;font-size:12px}
.mi{display:flex;align-items:center;gap:6px;min-width:0}
.lbl{color:var(--text-3);flex-shrink:0;white-space:nowrap}
.val{color:var(--text);font-variant-numeric:tabular-nums;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dim{color:var(--text-3)}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.logs{margin-top:8px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.65;max-height:420px;overflow-y:auto;background:var(--tertiary);border-radius:9px;padding:8px 10px;white-space:pre-wrap;word-break:break-all}
.logs .errl{color:var(--err)}.logs .warnl{color:var(--warn)}.logs .diml{color:var(--text-3)}
.kv{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px dashed var(--border-subtle);font-size:12.5px}
.kv:last-child{border-bottom:none}
.kv b{font-weight:normal;color:var(--text-3)}
.kv .val{flex-shrink:1}
.row{display:flex;gap:8px;align-items:center;margin:6px 0;flex-wrap:wrap}
input,select{background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:6px 9px;font-size:12.5px;outline:none}
input:focus,select:focus{border-color:var(--border-strong)}
.bar{display:flex;width:100%;height:5px;background:var(--tertiary);border-radius:3px;overflow:hidden}
.bar-in{height:100%;background:var(--accent);border-radius:3px;transition:width .4s}
.bar-ind{position:relative;width:100%}
.bar-ind::after{content:"";position:absolute;top:0;left:0;width:30%;height:100%;background:var(--accent);border-radius:3px;animation:indet 1.2s ease-in-out infinite}
.seg-ctl{display:inline-flex;gap:2px;padding:2px;border-radius:9px;background:var(--hover)}
.seg-ctl button{border:none;background:transparent;color:var(--text-2);font-size:12px;font-weight:600;padding:4px 10px;border-radius:7px;cursor:pointer}
.seg-ctl button.active{background:var(--surface);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.08)}
html[data-theme="dark"] .seg-ctl button.active{background:rgba(255,255,255,.1)}
.empty{text-align:center;color:var(--text-3);padding:32px 12px;font-size:13px}
a{color:inherit;text-decoration:none}
.mask{position:fixed;inset:0;z-index:50;background:var(--mask);display:none;align-items:center;justify-content:center;padding:16px}
.mask.show{display:flex}
.modal{width:460px;max-width:100%;max-height:90vh;overflow-y:auto;background:var(--surface);border-radius:14px;padding:16px 18px;box-shadow:var(--shadow)}
.modal-title{display:flex;align-items:center;justify-content:space-between;font-size:14px;font-weight:700;margin-bottom:12px}
.modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
#toast{position:fixed;bottom:24px;left:50%;transform:translate(-50%,8px);z-index:60;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:9px 14px;font-size:12px;box-shadow:var(--toast-shadow);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;max-width:80vw;white-space:pre-wrap}
#toast.show{opacity:1;transform:translate(-50%,0)}
#toast.err{border-color:var(--err);color:var(--err)}
.changelog{padding:14px 18px 20px;line-height:1.75;font-size:13px;overflow-wrap:anywhere;word-break:break-word}
.changelog h1,.changelog h2,.changelog h3{margin:14px 0 6px;line-height:1.35;font-weight:700}
.changelog h1:first-child,.changelog h2:first-child{margin-top:0}
.changelog h1{font-size:17px}.changelog h2{font-size:15px}.changelog h3{font-size:13.5px}
.changelog p,.changelog ul,.changelog ol{margin:6px 0}
.changelog ul,.changelog ol{padding-left:20px}
.changelog li{margin:3px 0}
.changelog blockquote{margin:8px 0;padding:6px 10px;border-left:3px solid var(--accent);background:var(--tertiary);color:var(--text-2);border-radius:0 6px 6px 0}
.changelog code{background:var(--tertiary);padding:1px 5px;border-radius:4px;font-size:11.5px}
.changelog pre{background:var(--tertiary);padding:8px 10px;border-radius:8px;overflow-x:auto;margin:8px 0}
.changelog a{color:var(--accent);text-decoration:underline}
.changelog hr{border:none;border-top:1px solid var(--border-subtle);margin:16px 0}
/* 内嵌模式 (?embed=1): 在 dsh 插件 tab 的 iframe 内紧凑展示, 去掉重复标题与多余留白 */
html[data-embed="1"] .wrap{padding:10px 12px 20px;max-width:100%}
html[data-embed="1"] .head{display:none}
html[data-embed="1"] .notice{margin-bottom:10px}
html[data-embed="1"] .nav{margin-bottom:10px}
html[data-embed="1"] .panel,html[data-embed="1"] .pcard{border-radius:12px;box-shadow:none}
html[data-embed="1"] .toolbar{padding:10px 12px}
html[data-embed="1"] #statusDetail{padding:8px 12px 10px!important}
html[data-embed="1"] .list{padding:10px;gap:10px}
html[data-embed="1"] .logs{max-height:320px}
/* 窄屏适配: 插件卡片单列、标题与徽章/操作分行、长名可换行、提示文字不裁切 */
@media (max-width:640px){
  .wrap{padding:12px 10px 28px}
  .head{padding:2px 2px 12px;gap:8px}
  .title{font-size:15px}
  #backDshBtn{display:none}
  .head-right{gap:6px}
  .changelog{padding:12px 14px 16px;font-size:12.5px}
  .head-right{gap:6px}
  .nav{width:100%;justify-content:space-between;gap:2px;padding:3px}
  .nav button{flex:1 1 0;justify-content:center;padding:7px 6px;font-size:12px;gap:4px}
  .nav-feishu{padding:6px 8px}
    .toolbar{padding:10px 12px;gap:8px}
  .summary{gap:8px 12px}
  .actions{width:100%;gap:6px}
  #newpkg{flex:1 1 160px;width:auto;min-width:0}
  .list{grid-template-columns:minmax(0,1fr);padding:10px;gap:10px}
  .card{padding:12px}
  .row1{gap:8px}
  .row1-top{align-items:flex-start}
  .name{font-size:13.5px;line-height:1.35;white-space:normal;overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .row1-ops{justify-content:flex-start}
  .ops{flex-wrap:wrap;flex-shrink:1;min-width:0;row-gap:6px}
  .meta{flex-wrap:wrap;gap:6px}
  .mi{flex-wrap:wrap;row-gap:4px}
  .card .dim,.card [style*="color:var(--err"],.card [style*="color:var(--warn)"]{overflow-wrap:anywhere;word-break:break-word;line-height:1.55}
}
</style></head><body data-theme="dark">
<div class="wrap">
  <header class="head">
    <div class="brand">
      <img class="logo" src="/logo.png" alt="dsh" onerror="this.style.display='none'">
      <div><div class="title">DeepSeek Harness</div><div class="ver" id="sub"></div></div>
    </div>
    <div class="head-right">
      <a class="btn" id="backDshBtn" href="/app/dsh/" title="dsh"><span class="ic" data-ic="external"></span><span data-i="backToDsh"></span></a>
      <a class="icon-btn" id="feishuBtn" href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=608l754d-2b69-44be-ad73-81b2cf005da1&amp;qr_code=true" target="_blank" rel="noopener" title="DeepSeek Harness 交流群" data-it="feishuGroup"><span data-ic="feishu"></span></a>
      <button class="icon-btn" id="langBtn" onclick="toggleLang()" title="Language">EN</button>
      <a class="icon-btn" href="https://github.com/techysy/deepseek-harness-fnos" target="_blank" rel="noopener" title="GitHub"><span data-ic="home"></span></a>
      <button class="icon-btn" id="themeBtn" onclick="toggleTheme()" title="Theme"></button>
    </div>
  </header>
  <div class="notice" id="upgradeBanner"></div>
  <nav class="nav">
    <button data-view="dash" class="active"><span data-i="navDash"></span></button>
    <button data-view="plugins"><span data-i="navPlugins"></span><span class="cnt" id="cnt-plugins">0</span></button>
    <button data-view="logs"><span data-i="navLogs"></span></button>
    <button data-view="set"><span data-i="navSet"></span></button>
    <button data-view="changelog"><span data-i="navChangelog"></span></button>
    <a class="nav-feishu" id="navFeishuBtn" href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=608l754d-2b69-44be-ad73-81b2cf005da1&amp;qr_code=true" target="_blank" rel="noopener" title="DeepSeek Harness 交流群" data-it="feishuGroup"><span data-ic="feishu"></span><span data-i="feishuNav"></span></a>
  </nav>

  <!-- 总览 -->
  <section class="view active" id="view-dash">
    <div class="panel">
      <div class="toolbar">
        <div class="summary" id="statSummary"><span class="dim">…</span></div>
        <div class="actions">
          <button class="btn" onclick="loadAll(true)"><span class="ic" data-ic="refresh"></span><span data-i="refreshAll"></span></button>
          <button class="btn" onclick="restartDashboard(this)"><span class="ic" data-ic="refresh"></span><span data-i="restartPanel"></span></button>
          <button class="btn primary" onclick="restartDsh(this)"><span class="ic" data-ic="refresh"></span><span data-i="restart"></span></button>
        </div>
      </div>
      <div style="padding:10px 16px 14px" id="statusDetail"><span class="dim">…</span></div>
    </div>
    <section class="pcard"><div class="pcard-title"><span data-i="versionCard"></span><span class="hint" id="verHint"></span></div>
      <div id="version" style="margin-top:8px"><span class="dim">…</span></div>
    </section>
  </section>

  <!-- 设置: 定时强制更新 + sudo 授权 + 出站代理 -->
  <section class="view" id="view-set">
    <section class="pcard"><div class="pcard-title"><span data-i="autoUpdTitle"></span></div>
      <div id="setAutoUpd" style="margin-top:8px"><span class="dim">…</span></div>
    </section>
    <section class="pcard"><div class="pcard-title"><span data-i="sudoCard"></span><span id="setSudoBadge"></span></div>
      <div id="setSudo" style="margin-top:8px"><span class="dim">…</span></div>
    </section>
    <section class="pcard"><div class="pcard-title"><span data-i="proxyCard"></span><span class="hint" data-i="proxyCardHint"></span></div>
      <div class="row" style="margin-top:8px">
        <input id="proxyInput" data-ip="proxyPh" style="flex:1;min-width:200px" class="mono">
        <button class="btn primary" onclick="saveProxy(this)" data-i="proxySave"></button>
        <span id="proxyState" class="hint"></span>
      </div>
    </section>
  </section>

  <!-- 插件 -->
  <section class="view" id="view-plugins">
    <div class="panel">
      <div class="toolbar">
        <div class="summary" id="plugSummary"><span class="dim">…</span></div>
        <div class="actions">
          <input id="newpkg" data-ip="newpkgPh" style="width:230px">
          <button class="btn primary" id="addBtn" onclick="addPlugin(this)"><span class="ic" data-ic="plus"></span><span data-i="installPlugin"></span></button>
          <button class="btn" onclick="loadPlugins()"><span class="ic" data-ic="refresh"></span><span data-i="refresh"></span></button>
        </div>
      </div>
      <div id="plugins" class="list"><span class="dim">…</span></div>
    </div>
    <div class="row" style="color:var(--text-3);font-size:11.5px;margin-top:10px"><span data-i="pluginsHint"></span></div>
    <details class="pcard" style="margin-top:10px">
      <summary style="cursor:pointer;font-weight:600;font-size:12.5px" data-i="oauthRelayTitle"></summary>
      <div class="hint" style="margin-top:6px;line-height:1.6" data-i="oauthRelayDesc"></div>
      <div class="row" style="margin-top:8px">
        <input id="oauthRelayInput" data-ip="oauthRelayPh" class="mono" style="flex:1;min-width:220px">
        <button class="btn primary" onclick="relayOAuthCallback(this)" data-i="oauthRelayBtn"></button>
      </div>
      <div id="oauthRelayMsg" class="hint" style="margin-top:4px"></div>
    </details>
  </section>

  <!-- 更新日志 -->
  <section class="view" id="view-changelog">
    <div class="panel">
      <div class="toolbar">
        <div class="summary"><span style="font-weight:700" data-i="changelogTitle"></span><span class="hint" id="changelogSrc"></span></div>
        <div class="actions"><button class="btn" onclick="loadChangelog()"><span class="ic" data-ic="refresh"></span><span data-i="refresh"></span></button></div>
      </div>
      <div id="changelogBody" class="changelog"><span class="dim">…</span></div>
    </div>
  </section>

  <!-- 日志 -->
  <section class="view" id="view-logs">
    <div class="panel">
      <div class="toolbar">
        <div class="summary">
          <select id="logfile"><option value="app" data-i="logApp"></option><option value="dsh" data-i="logDsh"></option><option value="dashboard" data-i="logPanel"></option></select>
          <select id="logdate" style="max-width:130px"></select>
          <select id="lines"><option>100</option><option selected>300</option><option>800</option></select>
          <div class="seg-ctl" id="grepSeg">
            <button class="active" data-grep="">ALL</button>
            <button data-grep="error">error</button>
            <button data-grep="EADDRINUSE">EADDRINUSE</button>
            <button data-grep="patch">patch</button>
            <button data-grep="share:">share:</button>
          </div>
          <input id="customGrep" data-ip="customGrepPh" style="width:130px;padding:3px 7px;font-size:11.5px">
        </div>
        <div class="actions">
          <label class="switch"><input type="checkbox" id="auto" onchange="autoLogs()"><span class="trk"></span><span class="slabel" data-i="autoRefresh"></span></label>
          <button class="btn" onclick="scrollLogsBottom()" title="Scroll to bottom"><span class="ic" data-ic="download"></span></button>
          <button class="btn" onclick="loadLogs()"><span class="ic" data-ic="refresh"></span><span data-i="refresh"></span></button>
        </div>
      </div>
      <div class="logs" id="logview"><span class="dim">…</span></div>
    </div>
  </section>
</div>

<div id="toast"></div>
<div class="mask" id="modalMask">
  <div class="modal">
    <div class="modal-title"><span id="modalTitle"></span><button class="icon-btn" id="modalX" onclick="modalCleanup(false)"><span data-ic="x"></span></button></div>
    <div id="modalBody" style="font-size:12.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word"></div>
    <div class="modal-actions">
      <button class="btn" id="modalCancelBtn" data-i="cancel">取消</button>
      <button class="btn primary" id="modalConfirmBtn" data-i="confirm">确定</button>
    </div>
  </div>
</div>

<script>
const $=id=>document.getElementById(id);
const I18N={
zh:{sudoFoot:"授权命令仅限所选目录内的 fpk 安装与热覆盖; 更换下载目录后需重新授权",sudoRecheck:"重新检测",sudoPartial:"部分授权",sudoAlready:"已完成授权",cmdInstall:"标准安装",cmdHot:"热覆盖安装",cmdLifecycle:"应用中心停启",sudoPartialTip:"还缺少这些命令的授权: {cmds}（缺失项会导致对应安装/重启功能不可用）",oauthRelayTitle:"外部浏览器 OAuth 回调转发（Agents Anywhere 等插件）",oauthRelayDesc:"远程使用外部浏览器授权后，若页面跳转到 http://127.0.0.1:.../oauth/callback 显示无法访问，请复制浏览器地址栏完整 URL 粘贴到此处由 NAS 本机转发完成登录。",oauthRelayBtn:"转发回调",oauthRelayPh:"http://127.0.0.1:xxxxx/oauth/callback?code=...",oauthRelayDone:"已转发到 NAS 本机，请切回 DSH 页面查看连接状态",oauthRelayEmpty:"请先粘贴 http://127.0.0.1:... 回调链接",applyNeedInstall:"尚未授权 install-fpk, 请先执行下方授权命令",applyNeedHot:"尚未授权 hot-apply, 请先执行下方授权命令",ver:"版本",notInstalled:"未安装",uploadFpk:"上传 fpk 安装",uploadHint:"NAS 拉不到 GitHub 时: 在电脑上下载 Release 的 fpk, 上传到此处 {arr} 自动出现在下方列表 {arr} 点「标准安装」或「强制覆盖热安装」",uploading:"上传中… 正在写入 NAS",uploadDone:"上传完成, 可在下方列表安装",uploadFail:"上传失败",uploadBadType:"仅支持 .fpk 文件",dlFailHint:"若 NAS 无法直连 GitHub: 用电脑下载 Release 的 fpk 后点「上传 fpk 安装」, 或配置下方出站代理",installThis:"装这个",title:"DeepSeek Harness 管理面板",panelSub:"管理面板",navDash:"总览",navSet:"设置",wsLabel:"工作区",dlStop:"停止",dlStopped:"已停止下载",copyLink:"复制直链",customGrepPh:"实时过滤日志…",scrollToBottom:"滚到底部",restarting:"重启中…",navPlugins:"插件",navLogs:"日志",restart:"重启 dsh",restartPanel:"重启面板",panelRestartTitle:"确认重启管理面板",panelRestartMsg:"面板进程会退出并由新进程接管 (约 3~5 秒), 期间页面短暂离线。热安装或覆盖 cmd/dashboard.js 后需重启面板才能加载新版本。确认继续?",panelRestartDone:"面板已重启, 正在重新加载…",refreshAll:"刷新全部",refresh:"刷新",loading:"加载中…",running:"运行中",notRunning:"未运行",health:"健康",uptime:"运行",statDsh:"dsh web",statFpk:"fpk 版本",statDisk:"数据区",statModel:"语音模型",statProxy:"网关代理",versionCard:"版本 / 更新",sudoCard:"sudo 授权 (安装前置)",proxyCard:"出站代理 (GitHub / Gitee)",proxyCardHint:"与 dsh 主进程共用 proxy.conf; 面板立即生效, dsh 重启后生效",proxyPh:"http://IP:端口 (留空保存 = 恢复直连)",proxySave:"保存代理",proxySaved:"已保存; dsh 主进程重启后同样生效",proxyBad:"格式无效, 需 http:// 开头",proxyCurrent:"当前代理",proxyNone:"未配置 (直连)",dirDefault:"默认 (dsh_home/update)",dirRefresh:"刷新目录列表",dirApiNA:"自定义目录需 fnOS ≥ 1.34.0: 在 应用设置 {arr} 授权目录 添加后点刷新 (官方开放 API)",dirSaved:"下载目录已保存",fpkVer:"fpk 版本",dshInstalled:"已装 dsh 版本",upstreamVer:"上游官方版本",projectRel:"本项目最新 Release",isLatest:"已是最新",hasNew:"发现新版",detectFail:"探测失败",hotDownload:"一键下载到 NAS",forceDownload:"强制重新下载本版",autoUpdTitle:"定时强制更新",autoUpdEnable:"启用",autoUpdNext:"下次",autoUpdLast:"上次",autoUpdSaved:"定时更新设置已保存",autoUpdHint:"到点自动检查新版, 有更新则强制覆盖热安装并重启服务 (需已授权 hot-apply; 面板需保持运行)",hotHint:"GitHub 直链",downloading:"下载中…",dlDone:"下载完成",dlFail:"下载失败",dlEta:"剩余",dlSpeed:"速度",updateFilesTitle:"已下载的更新",noUpdateFiles:"update 目录为空",installUpdate:"标准安装 (appcenter-cli)",hotApplyUpdate:"强制覆盖热安装 (解包替换)",applySkipTitle:"fnOS 跳过了安装",applySkipMsg:"fnOS 应用中心把这次安装判为「已安装」直接跳过 (对 rc 预发布版本号的已知行为), 版本没有变化。\\n\\n改用「强制覆盖热安装」可以绕过版本校验, 原地解包覆盖并自动重启服务。现在执行吗?",sudoNeed:"首次使用前需配置一次 sudo 白名单（永久生效，仅放行所选目录内的 fpk 安装与热覆盖）",sudoAuthorized:"已授权",sudoNotAuthorized:"未授权",copy:"复制",copied:"已复制",delUpdQ:"删除已下载的 {name} ?",updateWays:"更新方式: ① 面板一键下载 {arr} 安装更新 (标准安装或同版本强制覆盖) ② 下载 GitHub Release fpk {arr} 应用中心手动安装",pluginsHint:"安装 @deepseek-ai/* 自动钉到已装 dsh 版本 · bundles 开关重启 dsh 生效 · 官方实验性插件也可在 dsh 内置插件页管理 (组件级开关)",thirdParty:"第三方插件",officialExp:"官方实验性插件",officialHintLine:"也可在 dsh 内置插件页管理 (组件级开关)",badgeThird:"第三方",badgeOfficial:"官方实验",badgeOfficialFormal:"官方",badgeBundleOnly:"仅 bundles",enabled:"启用中",disabled:"已禁用",enableQ:"启用",disableQ:"禁用",noPlugins:"未安装第三方 / 官方实验性插件",coreBundles:"核心 bundles: ",versionMismatch:"与 dsh 版本不一致",incompatibleBadge:"日志提示不兼容",incompatibleTip:"dsh.log 检测到该插件当前版本与已装 dsh 不兼容而被禁用，请升级插件或重装对齐当前 dsh 版本",mismatchTip:"版本不一致: 可在本面板重装该插件 (自动钉到当前 dsh 版本), 或在 dsh 插件页升级",installPlugin:"安装",newpkgPh:"@scope/plugin-name 或 包名",installing:"安装中… 最长 5 分钟",pinConfirmTitle:"安装官方插件",pinConfirmMsg:"将安装 {name}@{ver} (自动钉到已装 dsh 版本)。确认继续?",pluginCount:"插件",consistencyWarn:"版本不一致",restartConfirmTitle:"确认重启服务",restartConfirmMsg:"确定要重启 dsh 吗? 将通过应用中心停用+启用 (状态与实际进程保持一致), 管理面板会短暂离线, 约 1 分钟内自动恢复连接。若未授权 appcenter stop/start 则回退内部重启。",restartSent:"重启指令已发送…",restartDone:"重启完成",restartTimeout:"重启超时, 请刷新页面检查",fence403:"被信任围栏拒绝 (403)",reqFail:"请求失败: ",opFail:"操作失败",enableConfirmTitle:"启用插件确认",disableConfirmTitle:"禁用插件确认",enableConfirmMsg:"确定要启用插件 {name} 吗? 修改配置后需重启 dsh 才能生效。",disableConfirmMsg:"确定要禁用插件 {name} 吗? 禁用后此插件将被移出活动 bundles, 需重启 dsh 生效。",removeConfirmTitle:"删除插件确认",removeConfirmMsg:"确定要彻底删除插件 {name} 吗? 将从 profiles/web/package.json 彻底移除并清理依赖。此操作无法撤销!",deleteConfirmTitle:"删除文件确认",enableDone:"已启用, 重启 dsh 生效",disableDone:"已禁用, 重启 dsh 生效",removeDone:"已删除",removeDonePnpm:"已删除 (pnpm remove 完成)",removeDoneNo:"已删除 (pnpm 不可用, 仅移出 bundles)",removeFail:"删除失败",addDone:"已安装并启用, 重启 dsh 生效",addFail:"安装失败",applyConfirmTitle:"确认标准安装",applyConfirmMsg:"确定使用 appcenter-cli 覆盖安装此版本吗? 安装期间系统会自动重启 dsh 服务, 管理面板将短暂离线约 1 分钟。",hotApplyConfirmTitle:"确认强制覆盖热安装",hotApplyConfirmMsg:"将直接解包 fpk 内置的产物原地覆盖当前应用 (无需经过系统版本递增校验, 适合同版本补丁修复或重装), 覆盖后会自动重启服务。确认继续?",applySent:"安装指令已下发, App Center 安装中… 约 1 分钟后刷新页面",hotApplySent:"热安装指令已下发, 正在原地覆盖并重启服务… 约 20 秒后刷新页面",applyFail:"安装失败: 可能未授权 sudo",applyNeedAuth:"尚未授权 sudo, 请先执行下方授权命令",logApp:"app.log (生命周期)",logDsh:"dsh.log (dsh 输出)",logPanel:"dashboard.log (本面板)",autoRefresh:"自动刷新(5s)",emptyLog:"(空)",logToday:"今天",logAllDays:"全部日期",upgradedTitle:"🎉 fpk 已升级: {old} {arrow} {new}",viewNotes:"查看更新说明",confirm:"确定",cancel:"取消",dataDirLabel:"数据区",navChangelog:"更新日志",feishuGroup:"DeepSeek Harness 交流群",feishuNav:"飞书交流群",backToDsh:"返回 dsh 主面板",changelogTitle:"更新日志",changelogEmpty:"安装包未附带 CHANGELOG.md，更新日志请查看 GitHub Releases",changelogFull:"查看完整更新日志",sudoSteps:"操作步骤：\\n1. 用 SSH 登录 NAS（管理员账号）\\n2. 复制下方命令并粘贴执行\\n3. 回到本页点「重新检测」"},
en:{sudoFoot:"Command is limited to installing/overlaying fpk from the selected dir; re-authorize after changing the dir",sudoRecheck:"Re-check",sudoPartial:"Partial",sudoAlready:"Authorized",cmdInstall:"Standard install",cmdHot:"Hot overlay",cmdLifecycle:"App Center stop/start",sudoPartialTip:"Missing authorization for: {cmds} (the corresponding action will fail)",oauthRelayTitle:"External Browser OAuth Callback Relay (Agents Anywhere, etc.)",oauthRelayDesc:"When authorizing from a remote PC browser, if redirect lands on http://127.0.0.1:.../oauth/callback and fails to connect, copy the full URL from the browser address bar and paste it here to complete login on the NAS.",oauthRelayBtn:"Relay callback",oauthRelayPh:"http://127.0.0.1:xxxxx/oauth/callback?code=...",oauthRelayDone:"Relayed to NAS localhost, switch back to DSH to check connection status",oauthRelayEmpty:"Paste the http://127.0.0.1:... callback URL first",applyNeedInstall:"install-fpk not authorized yet, run the grant command below first",applyNeedHot:"hot-apply not authorized yet, run the grant command below first",ver:"Version",notInstalled:"Not installed",uploadFpk:"Upload fpk",uploadHint:"When the NAS cannot reach GitHub: download the Release fpk on your computer, upload it here {arr} it appears in the list below {arr} click Standard Install or Force Overlay Hot Install",uploading:"Uploading… writing to NAS",uploadDone:"Upload complete, install it from the list below",uploadFail:"Upload failed",uploadBadType:"Only .fpk files are supported",dlFailHint:"If the NAS cannot reach GitHub: download the Release fpk on your PC and use Upload fpk, or configure the outbound proxy below",installThis:"Install this",title:"DeepSeek Harness Console",panelSub:"Console",navDash:"Overview",navSet:"Settings",wsLabel:"Workspace",dlStop:"Stop",dlStopped:"Download stopped",copyLink:"Copy link",customGrepPh:"Filter logs in real-time…",scrollToBottom:"Scroll to bottom",restarting:"Restarting…",navPlugins:"Plugins",navLogs:"Logs",restart:"Restart dsh",restartPanel:"Restart panel",panelRestartTitle:"Restart Console",panelRestartMsg:"The panel process will exit and a new one takes over (~3-5s); the page goes offline briefly. Restart after a hot install or when cmd/dashboard.js was replaced. Continue?",panelRestartDone:"Panel restarted, reloading…",refreshAll:"Refresh all",refresh:"Refresh",loading:"Loading…",running:"Running",notRunning:"Stopped",health:"Health",uptime:"Uptime",statDsh:"dsh web",statFpk:"fpk version",statDisk:"Data dir",statModel:"Voice model",statProxy:"Gateway proxy",versionCard:"Version / Update",sudoCard:"sudo Grant (install prerequisite)",proxyCard:"Outbound proxy (GitHub / Gitee)",proxyCardHint:"Shared proxy.conf with dsh main process; effective for panel immediately, for dsh after restart",proxyPh:"http://IP:port (save empty = direct)",proxySave:"Save proxy",proxySaved:"Saved; also applies to dsh main process after restart",proxyBad:"Invalid format, must start with http://",proxyCurrent:"Current proxy",proxyNone:"Not configured (direct)",dirDefault:"Default (dsh_home/update)",dirRefresh:"Refresh dir list",dirApiNA:"Custom dir needs fnOS ≥ 1.34.0: add it in App Settings {arr} Authorized dirs, then refresh (official open API)",dirSaved:"Download dir saved",fpkVer:"fpk version",dshInstalled:"Installed dsh",upstreamVer:"Upstream official",projectRel:"Latest project Release",isLatest:"Up to date",hasNew:"New version",detectFail:"Not detected",hotDownload:"Download to NAS",forceDownload:"Force Re-download",autoUpdTitle:"Scheduled Force Update",autoUpdEnable:"Enable",autoUpdNext:"Next",autoUpdLast:"Last",autoUpdSaved:"Schedule saved",autoUpdHint:"At the scheduled time, check for a new Release and, if any, force overlay hot install + service restart (requires hot-apply sudo grant; panel must stay running)",hotHint:"GitHub direct link",downloading:"Downloading…",dlDone:"Download complete",dlFail:"Download failed",dlEta:"ETA",dlSpeed:"Speed",updateFilesTitle:"Downloaded updates",noUpdateFiles:"update dir is empty",installUpdate:"Standard Install (appcenter-cli)",hotApplyUpdate:"Force Overlay Hot Install",applySkipTitle:"fnOS skipped the install",applySkipMsg:"fnOS App Center judged this install as 'already installed' and skipped it (known behavior with rc pre-release version numbers) — the version did not change.\\n\\nUse 'Force Overlay Hot Install' to bypass the version check: unpack in place, overlay, and restart automatically. Run it now?",sudoNeed:"One-time sudo whitelist setup required (persistent; only allows installing/overlaying fpk from the selected dir)",sudoAuthorized:"Authorized",sudoNotAuthorized:"Not authorized",copy:"Copy",copied:"Copied",delUpdQ:"Delete downloaded {name} ?",updateWays:"Update paths: ① panel download {arr} install update (standard or force overlay) ② download GitHub Release fpk {arr} App Center manual install",pluginsHint:"Installing @deepseek-ai/* pins to installed dsh version · bundle toggles take effect after dsh restart · official experimental plugins can also be managed in dsh built-in plugin page",thirdParty:"Third-party plugins",officialExp:"Official experimental",officialHintLine:"Also manageable in the dsh built-in plugin page (component toggles)",badgeThird:"3rd-party",badgeOfficial:"Official exp.",badgeOfficialFormal:"Official",badgeBundleOnly:"bundles only",enabled:"Enabled",disabled:"Disabled",enableQ:"Enable",disableQ:"Disable",noPlugins:"No third-party or official experimental plugins installed",coreBundles:"Core bundles: ",versionMismatch:"Version mismatch",incompatibleBadge:"Incompatible",incompatibleTip:"dsh.log reports this plugin version is incompatible with the installed dsh runtime and was disabled; please upgrade or reinstall it",mismatchTip:"Version mismatch: reinstall this plugin here (pins to current dsh version) or upgrade it in the dsh plugin page",installPlugin:"Install",newpkgPh:"@scope/plugin-name or name",installing:"Installing… up to 5 min",pinConfirmTitle:"Install official plugin",pinConfirmMsg:"Will install {name}@{ver} (pinned to installed dsh version). Continue?",pluginCount:"Plugins",consistencyWarn:"Mismatch",restartConfirmTitle:"Restart Service",restartConfirmMsg:"Restart dsh via App Center disable+enable (keeps UI state in sync)? The panel goes offline briefly and auto-recovers within ~1 min. Falls back to internal restart if appcenter stop/start is not authorized.",restartSent:"Restart command sent…",restartDone:"Restart complete",restartTimeout:"Restart timed out, please refresh",fence403:"Blocked by trust fence (403)",reqFail:"Request failed: ",opFail:"Operation failed",enableConfirmTitle:"Enable Plugin",disableConfirmTitle:"Disable Plugin",enableConfirmMsg:"Enable plugin {name}? Takes effect after restarting dsh.",disableConfirmMsg:"Disable plugin {name}? Removed from active bundles, takes effect after restarting dsh.",removeConfirmTitle:"Remove Plugin",removeConfirmMsg:"Permanently delete {name}? Removed from profiles/web/package.json with dependencies cleaned. Cannot be undone!",deleteConfirmTitle:"Delete File",enableDone:"Enabled, takes effect after dsh restart",disableDone:"Disabled, takes effect after dsh restart",removeDone:"Deleted",removeDonePnpm:"Deleted (pnpm remove done)",removeDoneNo:"Deleted (pnpm unavailable, bundles only)",removeFail:"Delete failed",addDone:"Installed & enabled, takes effect after dsh restart",addFail:"Install failed",applyConfirmTitle:"Confirm Standard Update",applyConfirmMsg:"Install this fpk update via appcenter-cli? dsh will restart automatically and the panel will be offline for about 1 minute.",hotApplyConfirmTitle:"Confirm Force Overlay Update",hotApplyConfirmMsg:"Directly unpack and overlay the application artifacts from fpk (bypasses fnOS version increment check, ideal for same-version hotfixes). The service will restart automatically. Continue?",applySent:"Install dispatched, App Center installing… refresh in ~1 min",hotApplySent:"Hot overlay dispatched, restarting service… refresh in ~20s",applyFail:"Install failed: sudo not granted?",applyNeedAuth:"sudo not granted yet, run the grant command below first",logApp:"app.log (lifecycle)",logDsh:"dsh.log (dsh output)",logPanel:"dashboard.log (panel)",autoRefresh:"Auto (5s)",emptyLog:"(empty)",logToday:"Today",logAllDays:"All days",upgradedTitle:"🎉 fpk upgraded: {old} {arrow} {new}",viewNotes:"Release notes",confirm:"Confirm",cancel:"Cancel",dataDirLabel:"data dir",navChangelog:"Changelog",feishuGroup:"DeepSeek Harness Group",feishuNav:"Feishu Group",backToDsh:"Back to dsh",changelogTitle:"Release Notes",changelogEmpty:"CHANGELOG.md is not bundled; see GitHub Releases for full notes",changelogFull:"Full changelog",sudoSteps:"Steps:\\n1. SSH into the NAS as admin\\n2. Copy the command below and run it\\n3. Click Re-check here"},
};
let LANG=localStorage.getItem("dsh-lang")||((navigator.language||"").toLowerCase().indexOf("zh")===0?"zh":"en");
function t(k){const d=I18N[LANG]||I18N.zh;return d[k]!==undefined?d[k]:(I18N.zh[k]!==undefined?I18N.zh[k]:k)}
function tHtml(k){return t(k).replace(/\{arr\}/g,'<svg class="ic-svg" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-1px;margin:0 2px"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>')}
function applyStaticLang(){document.documentElement.lang=LANG==="zh"?"zh-CN":"en";document.title=t("title");
document.querySelectorAll("[data-i]").forEach(e=>e.textContent=t(e.dataset.i));
document.querySelectorAll("[data-ip]").forEach(e=>e.placeholder=t(e.dataset.ip));
$("langBtn").textContent=LANG==="zh"?"EN":"中";
$("feishuBtn").title=t("feishuGroup");$("navFeishuBtn").title=t("feishuGroup")}
function dshMainUrl(){
  // 经 fnOS 统一网关 /app/dsh 访问时保留当前 origin 并回到 /app/dsh/;
  // 直连 NAS_IP:28001 时用同源 28000 (若配置了 FNOS_HOST 则用它, 便于与 28000 信任围栏一致)
  if(location.pathname.indexOf("/app/dsh")===0) return location.origin + "/app/dsh/";
  const p=Number(location.port);
  if(p===28001) return location.protocol + "//" + location.hostname + ":28000/";
  return location.origin + "/app/dsh/";
}
function renderChangelog(md){
  const lines=md.split("\\n"), out=[]; let inList=false, inCode=false;
  const inline=s=>esc(s).replace(/\\*\\*([^*]+)\\*\\*/g,"<strong>$1</strong>").replace(/\`([^\`]+)\`/g,"<code>$1</code>").replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g,(m,a,u)=>u.indexOf("http://")===0||u.indexOf("https://")===0?'<a href="'+esc(u)+'" target="_blank" rel="noopener">'+a+"</a>":a);
  const closeList=()=>{if(inList){out.push("</ul>");inList=false}};
  for(const raw of lines){
    const l=raw.trimEnd();
    if(/^\`\`\`/.test(l)){closeList();inCode=!inCode;out.push(inCode?"<pre><code>":"</code></pre>");continue}
    if(inCode){out.push(esc(l));continue}
    if(!l.trim()){closeList();continue}
    const h=l.match(/^(#{1,4})\\s+(.*)$/);
    if(h){closeList();out.push("<h"+h[1].length+">"+inline(h[2])+"</h"+h[1].length+">");continue}
    if(/^>\\s?/.test(l)){closeList();out.push("<blockquote>"+inline(l.replace(/^>\\s?/,""))+"</blockquote>");continue}
    if(/^[-*]\\s+/.test(l)){if(!inList){out.push("<ul>");inList=true}out.push("<li>"+inline(l.replace(/^[-*]\\s+/,""))+"</li>");continue}
    closeList();out.push("<p>"+inline(l)+"</p>");
  }
  closeList();return out.join("");
}
async function loadChangelog(){
  const d=await api("/api/changelog"); if(!d)return;
  $("changelogSrc").innerHTML=(d.file?esc(d.file):"")+(d.fullUrl?' · <a href="'+esc(d.fullUrl)+'" target="_blank" rel="noopener" style="text-decoration:underline">'+t("changelogFull")+" "+svg(ICONS.external)+"</a>":"");
  $("changelogBody").innerHTML=d.ok&&d.text?renderChangelog(d.text):'<div class="empty">'+t("changelogEmpty")+"</div>";
}
function toggleLang(){LANG=LANG==="zh"?"en":"zh";localStorage.setItem("dsh-lang",LANG);applyStaticLang();loadAll()}
let THEME=localStorage.getItem("dsh-theme")||(window.matchMedia&&matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");
function applyTheme(){document.documentElement.dataset.theme=THEME;applyIcons()}
function toggleTheme(){THEME=THEME==="dark"?"light":"dark";localStorage.setItem("dsh-theme",THEME);applyTheme()}
let toastTimer=null;
function toast(m,bad){const el=$("toast");el.textContent=m;el.classList.toggle("err",!!bad);el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),3200)}
function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
function copyText(txt,btn){
  const done=()=>{if(btn){const sp=btn.querySelector("span");const tgt=sp||btn;const o=tgt.textContent;tgt.textContent=t("copied");setTimeout(()=>tgt.textContent=o,1500)}else toast(t("copied"))};
  if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(txt).then(done,()=>fallback())}else fallback();
  function fallback(){const ta=document.createElement("textarea");ta.value=txt;ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");done()}catch(e){}document.body.removeChild(ta)}
}
function pad2(n){return (n<10?"0":"")+n}
// 定时强制更新控件 (渲染于 loadVersion): 开关 + 每日时间 + 下次/上次
function renderAutoUpd(a){
  const en=!!a.enabled, hh=pad2(a.hour||0), mm=pad2(a.minute||0);
  let next="";
  if(en){
    const slot=new Date(); slot.setHours(a.hour,a.minute,0,0);
    if(a.lastRun>=slot.getTime()) slot.setDate(slot.getDate()+1);
    next=pad2(slot.getMonth()+1)+"-"+pad2(slot.getDate())+" "+pad2(slot.getHours())+":"+pad2(slot.getMinutes());
  }
  let last="";
  if(a.lastRun){const d=new Date(a.lastRun);last=pad2(d.getMonth()+1)+"-"+pad2(d.getDate())+" "+pad2(d.getHours())+":"+pad2(d.getMinutes())+(a.lastResult?(" · "+esc(a.lastResult)):"");}
  return '<div class="row" style="margin-top:10px;align-items:center;gap:10px">'+svg(ICONS.clock)+
    '<label class="switch"><input type="checkbox" id="autoUpdEn"'+(en?" checked":"")+' onchange="saveAutoUpd()"><span class="trk"></span><span class="slabel">'+t("autoUpdEnable")+"</span></label>"+
    '<input type="time" id="autoUpdTime" value="'+hh+":"+mm+'" onchange="saveAutoUpd()" style="padding:3px 7px;font-size:12px">'+
    (en&&next?('<span class="dim num">'+t("autoUpdNext")+" "+next+"</span>"):"")+
    (last?('<span class="dim num">'+t("autoUpdLast")+" "+last+"</span>"):"")+
    '</div><div class="hint" style="margin-top:2px">'+t("autoUpdHint")+"</div>";
}
async function saveAutoUpd(){
  const en=$("autoUpdEn"), tv=$("autoUpdTime"); if(!en||!tv)return;
  const p=(tv.value||"").split(":");
  const d=await api("/api/update/schedule",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled:en.checked,hour:Number(p[0]),minute:Number(p[1])})});
  d&&d.ok?(toast(t("autoUpdSaved")),loadSet()):toast((d&&d.err)||t("opFail"),1);
}
async function saveUpdDir(dir){
  const d=await api("/api/update/dir",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({dir})});
  d&&d.ok?(toast(t("dirSaved")),loadVersion()):toast((d&&d.err)||t("opFail"),1);
}
// 视图导航 (CreditDaddy 式)
document.querySelectorAll(".nav button").forEach(b=>b.addEventListener("click",()=>{
  document.querySelectorAll(".nav button").forEach(x=>x.classList.remove("active"));b.classList.add("active");
  document.querySelectorAll(".view").forEach(v=>v.classList.remove("active"));
  $("view-"+b.dataset.view).classList.add("active");
  // 切到日志页立即拉最新日志 (隐藏状态下 scrollHeight 为 0, 必须在可见后渲染才能正确滚到底)
  if(b.dataset.view==="logs")loadLogs();
  if(b.dataset.view==="set")loadSetAll();
  if(b.dataset.view==="changelog")loadChangelog();
}));
// 现代友好的异步模态确认弹窗 (CreditDaddy mask/modal 样式)
let modalResolve=null;
function modalConfirm({title, text, okText, danger, warn}){
  return new Promise(resolve=>{
    modalResolve=resolve;
    $("modalTitle").textContent=(danger?"⚠️ ":"")+(title||t("confirm"));
    $("modalBody").textContent=text||"";
    const ok=$("modalConfirmBtn");
    ok.textContent=okText||t("confirm");
    ok.className="btn "+(danger?"danger":(warn?"primary":"primary"));
    $("modalMask").classList.add("show");
    ok.focus();
  });
}
function modalCleanup(res){$("modalMask").classList.remove("show");if(modalResolve){modalResolve(res);modalResolve=null}}
$("modalConfirmBtn").addEventListener("click",()=>modalCleanup(true));
$("modalCancelBtn").addEventListener("click",()=>modalCleanup(false));
$("modalMask").addEventListener("click",e=>{if(e.target===$("modalMask"))modalCleanup(false)});
window.addEventListener("keydown",e=>{if(e.key==="Escape")modalCleanup(false)});
async function api(p,opt){try{const r=await fetch(p,opt);if(r.status===403){toast(t("fence403"),1);return null}return await r.json()}catch(e){toast(t("reqFail")+e.message,1);return null}}
function stat(label,val,cls){return '<div class="stat"><span>'+label+'</span><strong'+(cls?' class="'+cls+'"':'')+'>'+val+"</strong></div>"}
function kv(k,v){return '<div class="kv"><b>'+k+'</b><span class="val">'+v+"</span></div>"}
function pill(text,cls){return '<span class="pill '+(cls||"")+'">'+text+"</span>"}
let lastPlugins=null;
// ---- 总览 ----
async function loadStatus(){const d=await api("/api/status");if(!d)return;
$("sub").textContent=t("panelSub")+" · fpk "+d.fpkVersion+" · "+t("dataDirLabel")+" "+d.dataDir;
const disk=d.disk||{};
$("statSummary").innerHTML=
stat(t("statDsh"),d.dsh.running?t("running"):t("notRunning"),d.dsh.running?"":"errp")+
'<div class="divider"></div>'+
stat(t("health"),d.dsh.health==="OK"?"OK":d.dsh.health,d.dsh.health==="OK"?"":"errp")+
stat(t("uptime"),esc(d.dsh.uptime||"-"))+
'<div class="divider"></div>'+
stat(t("statFpk"),esc(d.fpkVersion))+
stat(t("statDisk"),disk.dataDir||"-")+
stat(t("statModel"),disk.speech||"-")+
stat(t("statProxy"),d.proxy&&d.proxy.running?t("running"):t("notRunning"),d.proxy&&d.proxy.running?"":"");
$("statusDetail").innerHTML=
kv("pid",esc(d.dsh.pid||"-")+" · panel "+esc(d.dashboard))+
kv(t("dshInstalled"),esc(d.dshPkgVersion))+
kv(t("wsLabel"),esc(d.dshHome||"-"))+
kv(t("statDisk"),esc(disk.dataDir||"-")+" · "+t("statModel")+" "+esc(disk.speech||"-")+" · update "+esc(disk.update||"0"));
// 升级横幅 (issue #8 P2): fpk 版本变化时提示 changelog
const KEY="dsh-fpk-ver",stored=localStorage.getItem(KEY);
if(stored&&stored!==d.fpkVersion){
  $("upgradeBanner").style.display="block";
  $("upgradeBanner").innerHTML=t("upgradedTitle").replace("{old}",esc(stored)).replace("{new}",esc(d.fpkVersion)).replace("{arrow}",svg(ICONS.arrowRight))+' <a href="https://github.com/techysy/deepseek-harness-fnos/releases/tag/v'+esc(d.fpkVersion)+'" target="_blank" rel="noopener">'+t("viewNotes")+"</a>";
}
localStorage.setItem(KEY,d.fpkVersion);
}
// ---- 版本 / 更新 ----
let dlPoll=null;
let SUDO_CMD="";

async function recheckSudo(btn){
  // 「重新检测」按钮: 带加载态与结果反馈 — 此前 onclick 直接复用 loadVersion() 整页重渲染,
  // 按钮无任何响应表现, 用户无法确认点击生效 (issue #17 反馈)
  if(btn){btn.disabled=true;const old=btn.querySelector("span");const oldTxt=old?old.textContent:"";if(old)old.textContent=t("loading")}
  const st=await api("/api/update/state");
  if(btn){btn.disabled=false;const sp=btn.querySelector("span");if(sp)sp.textContent=t("sudoRecheck")}
  if(!st) return;
  // 重渲染授权卡片与徽标 (授权区已迁至设置页, 只重渲染设置页即可)
  await loadSet();
  if(st.authorized) toast(t("sudoAuthorized"));
  else if(st.install||st.hot||st.lifecycle) toast(t("sudoPartialTip").replace("{cmds}",[!st.install?t("cmdInstall"):"",!st.hot?t("cmdHot"):"",!st.lifecycle?t("cmdLifecycle"):""].filter(Boolean).join("、")),1);
  else toast(t("sudoNotAuthorized"),1);
}
async function loadVersion(force){const el0=$("version");if(el0&&force)el0.innerHTML='<span class="dim">'+t("loading")+'</span>';let d=null;try{d=await api(force?"/api/version?force=1":"/api/version")}catch(e){d=null}if(!d){if(el0)el0.innerHTML='<span class="dim">'+t("detectFail")+'</span>';return;}
try{
let up="";
if(d.upstreamDsh){
  const tagDisplay=d.upstreamTag||("v"+d.upstreamDsh);
  const tagLink=d.upstreamUrl?('<a href="'+d.upstreamUrl+'" target="_blank" rel="noopener" style="text-decoration:underline">'+esc(tagDisplay)+"</a>"):esc(tagDisplay);
  // 已是最新判定兼容本地构建段 (docs/packaging-fpk.md §1): fpk 版本 = 上游版本 + 纯数字构建段
  // (如 0.2.0-rc.2.1), 等于上游号或以其为前缀加 "." 即视为最新; 上游真出新版时正常提示。
  // 上游 alpha 预发布 (如 0.4.1-alpha.1) 不算新版: 探测端已过滤 alpha, 此处再兜底
  // 一次 — 上游号本身是 alpha 时按「已是最新」显示, 不打「发现新版」红标
  const inst=d.dshInstalled||"";
  const upIsAlpha=/-alpha\b|-alpha\./i.test(d.upstreamDsh||"");
  const isLatest=upIsAlpha||(inst===d.upstreamDsh||(d.upstreamDsh&&inst.startsWith(d.upstreamDsh+".")));
  if(isLatest) up=pill(t("isLatest"),"ok")+" "+tagLink;
  else up=pill(t("hasNew"),"warnp")+" "+tagLink;
} else up='<span class="dim">'+t("detectFail")+"</span>";
let pr=d.projectRelease?('<a href="'+d.projectRelease.url+'" target="_blank" rel="noopener" style="text-decoration:underline">'+esc(d.projectRelease.tag)+"</a>"):'<span class="dim">'+t("detectFail")+"</span>";
let html=kv(t("fpkVer"),esc(d.fpk))+kv(t("upstreamVer"),up)+kv(t("projectRel"),pr);
// 上传置于最前: NAS 直连 GitHub 常失败, 本地上传是更可靠的路径; 下载/复制直链作为补充
html+='<div class="row" style="margin-top:10px">'+
  '<button class="btn primary" id="uploadBtn" onclick="triggerUpload()">'+svg(ICONS.upload)+"<span>"+t("uploadFpk")+"</span></button>"+
  '<input type="file" id="fpkInput" accept=".fpk" style="display:none" onchange="uploadFpk(this)">'+
  '<button class="btn" id="dlBtn" onclick="hotUpdate(this,false)">'+svg(ICONS.download)+"<span>"+t("hotDownload")+'</span></button>'+
  '<button class="btn" id="forceDlBtn" onclick="hotUpdate(this,true)" title="'+t("forceDownload")+'">'+svg(ICONS.refresh)+"<span>"+t("forceDownload")+'</span></button>'+
  '<button class="btn" id="linkBtn" onclick="copyLink(this)">'+svg(ICONS.copy)+"<span>"+t("copyLink")+"</span></button>"+
  '<span class="hint" id="hotHint">'+t("hotHint")+"</span></div>";
// hotHint 尺寸动态化: Release 资产 size 已随 /api/version 探测? 该接口不取资产 — 异步拉一次直链接口补齐 (失败静默保持文案)
api("/api/update/url").then(u=>{const el=$("hotHint");if(el&&u&&u.ok&&u.size>0)el.textContent=t("hotHint")+" · "+humanSize(u.size)}).catch(()=>{});
// 上传说明: 明确这是「NAS 拉不到 GitHub 时」的离线通道, 上传后直接走下方安装按钮
html+='<div class="hint" style="margin-top:4px">'+tHtml("uploadHint")+"</div>";
html+='<div id="upArea"></div>';
html+='<div id="dlArea"></div>';
// 已下载的更新 + 授权状态 + 下载目录选择
const st=await api("/api/update/state");
if(st){
  const files=st.files||[];
  // 下载目录 (issue #4): 默认 + fnOS 官方授权目录 (应用设置 → 授权目录)
  const dirs=[[st.defaultDir,t("dirDefault")]].concat((st.authorizedDirs||[]).filter(x=>x!==st.defaultDir).map(x=>[x,x]));
  html+='<div class="row" style="margin-top:10px">'+svg(ICONS.folder)+'<select id="updDir" onchange="saveUpdDir(this.value)" style="flex:1;min-width:220px">';
  for(const dv of dirs) html+='<option value="'+esc(dv[0])+'"'+(dv[0]===st.updateDir?" selected":"")+">"+esc(dv[1])+"</option>";
  html+='</select><button class="btn" onclick="loadVersion(true)" title="'+t("dirRefresh")+'">'+svg(ICONS.refresh)+"</button></div>";
  if(!st.dirApiAvailable) html+='<div class="hint" style="margin-top:2px">'+tHtml("dirApiNA")+"</div>";
  html+='<div class="pcard-title" style="margin-top:12px"><span>'+t("updateFilesTitle")+"</span></div>";
  if(!files.length) html+='<div class="dim" style="margin-top:6px">'+t("noUpdateFiles")+"</div>";
  else{
    // 多个 fpk 时每行提供「装这个」, 避免只能装排序最后一个; 单个时无需冗余按钮
    (files.length>1)&&(files.sort((a,b)=>a.name<b.name?-1:1));
    for(const f of files) html+='<div class="row"><span class="mono val" style="flex:1;overflow:hidden;text-overflow:ellipsis">'+esc(f.name)+'</span><span class="dim num">'+humanSize(f.size)+" · "+new Date(f.mtime).toLocaleString()+'</span>'+
      (files.length>1?'<button class="btn" onclick="applyUpdate(this)" data-name="'+esc(f.name)+'" title="'+t("installThis")+'">'+t("installThis")+"</button>":"")+
      '<button class="icon-btn del" onclick="delUpdate(this)" data-name="'+esc(f.name)+'" title="delete">'+svg(ICONS.x)+"</button></div>";
    // 一键安装: 针对最新(排序最后)的 fpk; 有多个时列表行内可单独安装指定文件
    html+='<div class="row" style="gap:8px">'+
      '<button class="btn primary" onclick="applyUpdate()">'+t("installUpdate")+'</button>'+
      '<button class="btn" onclick="applyHotUpdate()" style="border-color:var(--accent);color:var(--accent)" title="无需系统递增版本号">'+svg(ICONS.refresh)+"<span>"+t("hotApplyUpdate")+'</span></button>'+
    '</div>';
  }
}
$("version").innerHTML=html;
// 恢复轮询: 页面加载时若后端正在下载, 继续显示进度
if(st&&st.downloading){$("dlBtn")&&($("dlBtn").disabled=true);renderProgress(st);startDlPoll()}

}catch(e){const el=$("version");if(el)el.innerHTML='<span class="dim">'+t("detectFail")+'</span>'}
}
// ---- 设置页: 定时强制更新 + sudo 授权 (数据同走 /api/update/state) ----
async function loadSet(){
  const st=await api("/api/update/state");if(!st)return;
  SUDO_CMD=st.sudoHint||"";
  const sa=$("setAutoUpd");if(sa)sa.innerHTML=renderAutoUpd(st.autoUpdate||{});
  // sudo 授权卡片: 标题 + 分步说明 + 可复制命令 (授权区整体从版本卡迁入设置页)
  const sudoBlock='<div class="sudo-card">'+
    '<div class="sudo-title">'+svg(ICONS.copy)+" <span>"+t("sudoNeed")+'</span></div>'+
    '<div class="sudo-steps">'+t("sudoSteps")+'</div>'+
    '<div class="sudo-cmd mono">'+esc(st.sudoHint||"")+'</div>'+
    '<div class="sudo-foot"><span class="hint">'+t("sudoFoot")+'</span>'+
    '<button class="btn primary" onclick="copyText(SUDO_CMD,this)">'+svg(ICONS.copy)+"<span>"+t("copy")+"</span></button>"+
    '<button class="btn" onclick="recheckSudo(this)">'+svg(ICONS.refresh)+"<span>"+t("sudoRecheck")+"</span></button></div>"+
    '</div>';
  // 授权状态细分: 绿色=三条规则均已放行; 黄色=部分放行(明确标出缺哪条); 灰色=未授权
  const badge=$("setSudoBadge");
  if(badge)badge.innerHTML=st.authorized?pill(t("sudoAuthorized"),"ok"):(st.install||st.hot||st.lifecycle)?pill(t("sudoPartial"),"warnp"):pill(t("sudoNotAuthorized"),"warnp");
  const ss=$("setSudo");
  if(ss){
    let sh="";
    if(!st.authorized){
      if(st.install||st.hot||st.lifecycle){
        const missing=[!st.install?(t("cmdInstall")+" (install-fpk)"):"", !st.hot?(t("cmdHot")+" (hot-apply)"):"", !st.lifecycle?(t("cmdLifecycle")+" (stop/start dsh)"):""].filter(Boolean).join("、");
        sh+='<div class="sudo-missing" style="margin-bottom:8px">⚠ '+t("sudoPartialTip").replace("{cmds}",esc(missing))+'</div>';
      }
      sh+=sudoBlock;
      if(st.sudoUser||st.probe) sh+='<div class="hint mono" style="margin-top:6px">user='+esc(st.sudoUser||"?")+' · probe='+esc(st.probe||"?")+'</div>';
    }else{
      sh+='<div class="row dim">'+pill(t("sudoAuthorized"),"ok")+' '+t("sudoAlready")+'</div>'+
        '<details class="sudo-details" style="margin-top:8px"><summary>'+\'<svg class="chev" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin-right:4px;transition:transform .15s"><polyline points="9 18 15 12 9 6"/></svg>\'+t("sudoRecheck")+' / '+t("copy")+'</summary>'+sudoBlock+'</details>';
    }
    ss.innerHTML=sh;
  }
}
function humanSize(n){if(!n&&n!==0)return"-";if(n<1024)return n+"B";const u=["KB","MB","GB","TB"];let i=-1;do{n/=1024;i++}while(n>=1024&&i<u.length-1);return n.toFixed(n>=100?0:1)+u[i]}
// Feather 风格内联 SVG (对齐 CreditDaddy): stroke=currentColor, 无外部依赖
const ICONS={
moon:'<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
sun:'<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>',
home:'<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
x:'<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
upload:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
copy:'<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
refresh:'<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
plus:'<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
trash:'<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
folder:'<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
feishu:'<path d="M8.5 14.5c2 0 4-1.03 5.5-2.8C18 7 20.71 8.41 22 9c-2.75 1.5-1.75 5.81-5.5 9c-2.31 1.96-4.75 2.51-7 2.5c-3.24-.01-6.07-1.62-7.5-2.8V8.5"/><path d="M2 8.5c1.38 2 4.05 4.8 7 6.8c2.95 2 6.25 3 8.5 1.7"/><path d="M16.8 8.5c-.38-1.15-1.37-3.53-3-5h-8C7.61 5.34 11.5 8 13.5 12"/>',
list:'<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
external:'<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
arrowRight:'<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>'
};
function svg(p){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+p+'</svg>'}
function applyIcons(){
  document.querySelectorAll("[data-ic]").forEach(e=>{e.innerHTML=svg(ICONS[e.dataset.ic]||"")});
  $("themeBtn").innerHTML=svg(ICONS[THEME==="dark"?"moon":"sun"]);
}
// 刷新类按钮点击反馈: 图标转一圈. 委托监听覆盖模板与 JS 动态生成的全部按钮
// (以 ICONS.refresh 内容精确识别, 目录刷新/重新检测等无耗时反馈的按钮不再像没点上;
// 重启/下载等自管 busy 的按钮重建 innerHTML 后由 .busy 持续旋转接管, 互不冲突)
document.addEventListener("click",e=>{
  const btn=e.target.closest("button");if(!btn)return;
  const ic=btn.querySelector("svg");
  if(ic&&ic.innerHTML===ICONS.refresh){
    ic.classList.remove("clickspin");void ic.offsetWidth;ic.classList.add("clickspin");
    ic.addEventListener("animationend",()=>ic.classList.remove("clickspin"),{once:true});
  }
});
function renderProgress(s){
  const area=$("dlArea");if(!area)return;
  const pct=s.total?Math.min(100,Math.round(s.received/s.total*100)):0;
  const spd=s.speed?(s.speed/1048576).toFixed(2)+"MB/s":"-";
  const eta=(s.total&&s.speed)?Math.max(0,Math.round((s.total-s.received)/s.speed))+"s":"-";
  const bar=s.total?'<div class="bar"><div class="bar-in" style="width:'+pct+'%"></div></div>':'<div class="bar"><div class="bar-ind"></div></div>';
  area.innerHTML='<div style="margin-top:8px">'+bar+
  '<div class="row num" style="justify-content:space-between;color:var(--text-2);font-size:12px"><span>'+(s.total?pct+"% · ":"")+humanSize(s.received)+(s.total?" / "+humanSize(s.total):"")+"</span><span>"+t("dlSpeed")+" "+spd+(s.total?" · "+t("dlEta")+" "+eta:"")+'</span><button class="btn" onclick="stopDownload(this)"'+(s.cancelling?' disabled':'')+'>'+svg(ICONS.x)+"<span>"+t("dlStop")+"</span></button></div></div>";
}
async function stopDownload(btn){
  btn.disabled=true;
  const d=await api("/api/update/stop",{method:"POST"});
  if(d&&d.ok){toast(t("dlStopped"))}
  else{btn.disabled=false;toast((d&&d.err)||t("opFail"),1)}
}
// 本地上传 fpk: XHR (带上传进度, fetch 不支持 upload progress); 完成后刷新列表
function triggerUpload(){const el=$("fpkInput");if(el)el.click()}
function uploadFpk(input){
  const f=input.files&&input.files[0];if(!f)return;
  if(!/\.fpk$/i.test(f.name)){toast(t("uploadBadType"),1);input.value="";return}
  const btn=$("uploadBtn"),area=$("upArea");
  btn.disabled=true;btn.classList.add("busy");
  const xhr=new XMLHttpRequest();
  xhr.open("POST","/api/update/upload");
  xhr.setRequestHeader("Content-Type","application/octet-stream");
  xhr.setRequestHeader("X-Filename",encodeURIComponent(f.name));
  const draw=(pct,done)=>{
    const bar=pct===null?'<div class="bar"><div class="bar-ind"></div></div>':'<div class="bar"><div class="bar-in" style="width:'+pct+'%"></div></div>';
    area.innerHTML='<div style="margin-top:8px">'+bar+'<div class="row num" style="justify-content:space-between;color:var(--text-2);font-size:12px"><span>'+(pct!==null?pct+"% · ":"")+humanSize(done)+(pct!==null?" / "+humanSize(f.size):"")+'</span><span>'+t("uploading")+'</span></div></div>';
  };
  draw(0,0);
  xhr.upload.onprogress=e=>{if(e.lengthComputable)draw(Math.round(e.loaded/e.total*100),e.loaded)};
  xhr.upload.onload=()=>draw(null,f.size); // 传完等 NAS 落盘校验
  const reset=()=>{btn.disabled=false;btn.classList.remove("busy");input.value=""};
  xhr.onload=()=>{
    let d=null;try{d=JSON.parse(xhr.responseText)}catch{}
    reset();
    if(d&&d.ok){area.innerHTML='<div class="row dim">'+t("uploadDone")+" · "+esc(d.name)+"</div>";toast(t("uploadDone"));loadVersion()}
    else{area.innerHTML='<div class="row" style="color:var(--err)">'+t("uploadFail")+": "+esc((d&&d.err)||("HTTP "+xhr.status))+"</div>"}
  };
  xhr.onerror=()=>{reset();area.innerHTML='<div class="row" style="color:var(--err)">'+t("uploadFail")+": "+t("reqFail")+"</div>"};
  xhr.send(f);
}
async function copyLink(btn){
  btn.disabled=true;
  const d=await api("/api/update/url");
  btn.disabled=false;
  if(d&&d.ok&&d.url){copyText(d.url,btn)}else toast((d&&d.err)||t("opFail"),1);
}
function startDlPoll(){if(dlPoll)return;dlPoll=setInterval(async()=>{
  const s=await api("/api/update/state");if(!s)return;
  if(s.downloading)renderProgress(s);
  else{clearInterval(dlPoll);dlPoll=null;loadVersion()}
},1000)}
async function hotUpdate(btn,force=false){
  btn.disabled=true;btn.classList.add("busy");btn.innerHTML=svg(ICONS.refresh)+"<span>"+t("downloading")+"</span>";
  $("dlArea").innerHTML='<div style="margin-top:8px"><div class="bar"><div class="bar-ind"></div></div><div class="dim" style="margin-top:4px">'+t("downloading")+"</div></div>";
  startDlPoll();
  const d=await api("/api/update/download",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({force})});
  clearInterval(dlPoll);dlPoll=null;
  if(d&&d.ok){toast(t("dlDone"));loadVersion();loadStatus()}
  else if(d&&d.stopped){$("dlArea").innerHTML='<div class="row dim">'+t("dlStopped")+"</div>";btn.disabled=false;btn.classList.remove("busy");btn.innerHTML=svg(ICONS.download)+"<span>"+(force?t("forceDownload"):t("hotDownload"))+"</span>"}
  else{$("dlArea").innerHTML='<div class="row" style="color:var(--err)">'+t("dlFail")+": "+esc((d&&d.err)||t("opFail"))+"</div>"+'<div class="hint" style="margin-top:2px">'+t("dlFailHint")+"</div>";btn.disabled=false;btn.classList.remove("busy");btn.innerHTML=svg(ICONS.download)+"<span>"+(force?t("forceDownload"):t("hotDownload"))+"</span>"}
}
async function delUpdate(btn){
  const name=btn.dataset.name;
  const ok=await modalConfirm({title:t("deleteConfirmTitle"),text:t("delUpdQ").replace("{name}",name),okText:"✕",danger:true});
  if(!ok)return;
  const d=await api("/api/update/delete",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});
  d&&d.ok?(toast(t("removeDone")),loadVersion()):toast(t("removeFail"),1);
}
// btnOrName: 列表行内按钮(带 data-name) 或 undefined(装最新一个)
function applyTarget(btnOrName){return (btnOrName&&btnOrName.dataset&&btnOrName.dataset.name)||undefined}
async function applyUpdate(btnOrName){
  const name=applyTarget(btnOrName);
  const st=await api("/api/update/state");
  if(st&&!st.install){toast(t("applyNeedInstall"),1);loadVersion();return}
  const ok=await modalConfirm({title:t("applyConfirmTitle"),text:(name?name+"\\n\\n":"")+t("applyConfirmMsg"),okText:t("installUpdate"),warn:true});
  if(!ok)return;
  const d=await api("/api/update/apply",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});
  if(d&&d.ok){
    toast(t("applySent"));
    // 轮询版本: 60s 起每 15s 查一次, 后端检测到 fnOS 静默跳过 (applySkipped) 时弹热安装引导;
    // 弹出引导即取消定时 reload (否则模态弹窗会被整页刷新打断); 正常升级路径 90s 后照旧 reload
    let reloadTimer=setTimeout(()=>location.reload(),90000);
    const poll=async()=>{
      const v=await api("/api/version");if(!v)return;
      if(v.applySkipped){
        clearTimeout(reloadTimer);
        const go=await modalConfirm({title:t("applySkipTitle"),text:t("applySkipMsg"),okText:t("hotApplyUpdate"),warn:true});
        if(go)applyHotUpdate(btnOrName);
      } else setTimeout(poll,15000);
    };
    setTimeout(poll,60000);
  }
  else toast((d&&d.err)?(d.err+" · "+t("applyFail")):t("applyFail"),1);
}
async function applyHotUpdate(btnOrName){
  const name=applyTarget(btnOrName);
  const st=await api("/api/update/state");
  if(st&&!st.hot){toast(t("applyNeedHot"),1);loadVersion();return}
  const ok=await modalConfirm({title:t("hotApplyConfirmTitle"),text:(name?name+"\\n\\n":"")+t("hotApplyConfirmMsg"),okText:t("hotApplyUpdate"),warn:true});
  if(!ok)return;
  const d=await api("/api/update/hot-apply",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});
  if(d&&d.ok){toast(t("hotApplySent"));setTimeout(()=>location.reload(),20000)}
  else toast((d&&d.err)?((d.err)+" · "+t("applyFail")):t("applyFail"),1);
}
async function loadProxy(){const d=await api("/api/status");if(!d)return;
$("proxyInput").value=(d.proxy&&d.proxy.conf)||"";
$("proxyState").textContent=d.proxy&&d.proxy.conf?t("proxyCurrent")+": "+d.proxy.conf:t("proxyNone")}
async function saveProxy(btn){
  const v=$("proxyInput").value.trim();
  if(v&&!(v.startsWith("http://")||v.startsWith("https://"))){toast(t("proxyBad"),1);return}
  btn.disabled=true;
  const d=await api("/api/proxy",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({proxy:v})});
  btn.disabled=false;
  if(d&&d.ok){toast(t("proxySaved"));$("proxyState").textContent=v?t("proxyCurrent")+": "+v:t("proxyNone")}
  else toast(t("opFail"),1);
}
// ---- 插件 ----
async function loadPlugins(){const d=await api("/api/plugins");if(!d)return;lastPlugins=d;
const third=d.plugins.filter(p=>!p.official),official=d.plugins.filter(p=>p.official);
const mism=d.plugins.filter(p=>p.mismatch).length;
$("cnt-plugins").textContent=d.plugins.length;
$("plugSummary").innerHTML=
stat(t("pluginCount"),d.plugins.length)+
stat(t("thirdParty"),third.length)+
stat(t("officialExp"),official.length)+
(mism?stat(t("consistencyWarn"),mism,"errp"):"");
$("plugins").innerHTML=d.plugins.length?d.plugins.map(p=>{
  const status=p.enabled?pill(t("enabled"),"ok"):pill(t("disabled"),"off");
  const offBadgeText = p.name.includes("experimental") ? t("badgeOfficial") : t("badgeOfficialFormal");
  const badges=(p.official?'<span class="badge official">'+offBadgeText+"</span>":'<span class="badge">'+t("badgeThird")+"</span>")+
    (p.source==="bundle"?'<span class="badge">'+t("badgeBundleOnly")+"</span>":"");
  // 版本缺失 (bundles 里登记了但 node_modules 没装, 且依赖表无声明) 显示「未安装」而非裸 "?"
  const verCell = (p.version && p.version !== "?")
    ? '<span class="val mono">'+esc(p.version)+"</span>"
    : '<span class="val" style="color:var(--warn)">'+t("notInstalled")+"</span>";
  let meta='<div class="meta"><div class="mi"><span class="lbl">'+t("ver")+'</span>'+verCell+(p.incompatible?pill(t("incompatibleBadge"),"errp"):(p.mismatch?pill(t("versionMismatch"),"warnp"):""))+"</div></div>";
  let tip="";
  if(p.official) tip+='<div class="dim" style="font-size:11px;margin-top:2px">'+(p.dshVersion?"dsh "+esc(p.dshVersion)+" · ":"")+t("officialHintLine")+"</div>";
  if(p.incompatible) tip+='<div style="font-size:11px;margin-top:2px;color:var(--err,#dc2626)">'+t("incompatibleTip")+"</div>";
  else if(p.mismatch) tip+='<div style="font-size:11px;margin-top:2px;color:var(--warn)">'+t("mismatchTip")+"</div>";
  // 名称独占首行, 操作区(状态/徽章/开关/删除)统一放第二行右对齐 (issue #13)
  return '<div class="card"><div class="row1">'+
  '<div class="row1-top"><div class="name mono" title="'+esc(p.name)+'">'+esc(p.name)+"</div></div>"+
  '<div class="row1-ops"><div class="ops">'+status+badges+
  (p.enabled?'<button class="btn" data-act="dis" data-name="'+esc(p.name)+'">'+t("disableQ")+"</button>":'<button class="btn" data-act="en" data-name="'+esc(p.name)+'">'+t("enableQ")+"</button>")+
  '<button class="icon-btn del" data-act="rm" data-name="'+esc(p.name)+'" title="delete">'+svg(ICONS.x)+"</button></div></div></div>"+meta+tip+"</div>";
}).join(""):'<div class="empty" style="grid-column:1/-1">'+t("noPlugins")+"</div>";
}
document.addEventListener("click",e=>{const b=e.target.closest("[data-act]");if(!b)return;const n=b.dataset.name,a=b.dataset.act;
if(a==="dis")plug(n,false);else if(a==="en")plug(n,true);else if(a==="rm")plugRemove(n)});
async function plug(name,enable){
  const ok=await modalConfirm({title:enable?t("enableConfirmTitle"):t("disableConfirmTitle"),text:(enable?t("enableConfirmMsg"):t("disableConfirmMsg")).replace("{name}",name),okText:enable?t("enableQ"):t("disableQ"),warn:!enable});
  if(!ok)return;
  const d=await api("/api/plugins/toggle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name,enable})});
  d&&d.ok?(toast(enable?t("enableDone"):t("disableDone")),loadPlugins()):toast(t("opFail"),1);
}
async function plugRemove(name){
  const ok=await modalConfirm({title:t("removeConfirmTitle"),text:t("removeConfirmMsg").replace("{name}",name),okText:"✕",danger:true});
  if(!ok)return;
  const d=await api("/api/plugins/remove",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});
  d&&d.ok?(toast(d.pnpm?t("removeDonePnpm"):t("removeDoneNo")),loadPlugins()):toast(t("removeFail"),1);
}
async function addPlugin(btn){
  const n=$("newpkg").value.trim();if(!n)return;
  // 官方插件钉版本提示 (issue #8 P1.2): 后端会自动钉, 前端明示
  let spec=n;
  if(n.startsWith("@deepseek-ai/")&&lastPlugins&&lastPlugins.dshVersion&&!n.replace(/^@/,"").includes("@")){
    const ok=await modalConfirm({title:t("pinConfirmTitle"),text:t("pinConfirmMsg").replace("{name}",n).replace("{ver}",lastPlugins.dshVersion),okText:t("installPlugin")});
    if(!ok)return;
  }
  btn.disabled=true;btn.classList.add("busy");btn.innerHTML=svg(ICONS.refresh)+"<span>"+t("installing")+"</span>";
  const d=await api("/api/plugins/add",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:n})});
  btn.disabled=false;btn.classList.remove("busy");btn.innerHTML=svg(ICONS.plus)+"<span>"+t("installPlugin")+"</span>";
  if(d&&d.ok){toast(t("addDone"));$("newpkg").value="";loadPlugins()}
  else{let m=t("addFail")+": "+((d&&d.err)||t("opFail"));if(d&&d.hint)m+="\\n💡 "+d.hint;toast(m,1)}
}
async function relayOAuthCallback(btn){
  const inp=$("oauthRelayInput"),msg=$("oauthRelayMsg");
  const url=(inp&&inp.value||"").trim();
  if(!url){toast(t("oauthRelayEmpty"),1);return}
  if(btn)btn.disabled=true;
  if(msg){msg.style.color="var(--text-3)";msg.textContent=t("loading");}
  const d=await api("/api/plugins/oauth-relay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url})});
  if(btn)btn.disabled=false;
  if(d&&d.ok){toast(t("oauthRelayDone"));if(msg){msg.style.color="var(--ok)";msg.textContent=t("oauthRelayDone");}if(inp)inp.value="";}
  else{const err=(d&&d.err)||t("opFail");toast(err,1);if(msg){msg.style.color="var(--err)";msg.textContent=err;}}
}
// ---- 服务控制 (issue #10) ----
async function restartDsh(btn){
  const ok=await modalConfirm({
    title:t("restartConfirmTitle"),
    text:t("restartConfirmMsg"),
    okText:t("restart"),
    warn:true
  });
  if(!ok)return;
  const oldBtnHtml=btn?btn.innerHTML:"";
  if(btn){
    btn.disabled=true;
    btn.classList.add("busy");
    btn.innerHTML=svg(ICONS.refresh)+"<span>"+t("restarting")+"</span>";
  }
  toast(t("restartSent"));
  let oldPid="";
  try{const cur=await api("/api/status");if(cur&&cur.dsh)oldPid=String(cur.dsh.pid||"");}catch(e){}
  try{await fetch("/api/dsh/restart",{method:"POST"})}catch(e){}
  let success=false;
  // 应用中心 stop+start 全程约 30~60s, 轮询窗口相应放宽
  for(let i=0;i<40;i++){
    await new Promise(r=>setTimeout(r,2000));
    try{
      const d=await api("/api/status");
      if(d&&d.dsh&&d.dsh.running&&d.dsh.health==="OK"){
        const newPid=String(d.dsh.pid||"");
        if(!oldPid||(newPid&&newPid!==oldPid)){success=true;break;}
      }
    }catch(e){}
  }
  if(btn){
    btn.disabled=false;
    btn.classList.remove("busy");
    btn.innerHTML=oldBtnHtml;
  }
  if(success){
    toast(t("restartDone"));
    loadAll();
  }else{
    toast(t("restartTimeout"),1);
    loadStatus();
  }
}
// 重启面板自身: 旧进程退出后新进程接管 28001, 用面板 pid 变化判定成功.
// 面板重启期间页面会短暂离线 (1~3s), 恢复后自动刷新以加载新版本 UI.
async function restartDashboard(btn){
  const ok=await modalConfirm({title:t("panelRestartTitle"),text:t("panelRestartMsg"),okText:t("restartPanel"),warn:true});
  if(!ok)return;
  const oldBtnHtml=btn?btn.innerHTML:"";
  if(btn){btn.disabled=true;btn.classList.add("busy");btn.innerHTML=svg(ICONS.refresh)+"<span>"+t("restarting")+"</span>";}
  let oldPid="";
  try{const cur=await api("/api/status");if(cur)oldPid=String(cur.dashboard||"");}catch(e){}
  try{await fetch("/api/dashboard/restart",{method:"POST"})}catch(e){}
  let success=false;
  // 面板离线期间 fetch 会失败 → api() 弹 toast; 这里用裸 fetch 静默轮询
  for(let i=0;i<24;i++){
    await new Promise(r=>setTimeout(r,1000));
    try{
      const r=await fetch("/api/status",{cache:"no-store"});
      if(r.ok){
        const d=await r.json();
        const newPid=String(d.dashboard||"");
        if(newPid&&newPid!==oldPid){success=true;break;}
      }
    }catch(e){}
  }
  if(btn){btn.disabled=false;btn.classList.remove("busy");btn.innerHTML=oldBtnHtml;}
  if(success){
    toast(t("panelRestartDone"));
    // 新进程可能已加载新前端资源: 整页刷新确保拿到新 UI
    setTimeout(()=>location.reload(),400);
  }else{
    toast(t("restartTimeout"),1);
  }
}
// ---- 日志 ----
let curGrep="";
$("grepSeg").addEventListener("click",e=>{
  const b=e.target.closest("[data-grep]");if(!b)return;
  $("grepSeg").querySelectorAll("button").forEach(x=>x.classList.remove("active"));
  b.classList.add("active");
  curGrep=b.dataset.grep;
  if($("customGrep")) $("customGrep").value="";
  loadLogs();
});
if($("customGrep")){
  let grepDebounce=null;
  $("customGrep").addEventListener("input",e=>{
    clearTimeout(grepDebounce);
    grepDebounce=setTimeout(()=>{
      curGrep=e.target.value.trim();
      $("grepSeg").querySelectorAll("button").forEach(x=>x.classList.remove("active"));
      if(!curGrep){$("grepSeg").querySelector("[data-grep='']").classList.add("active");}
      loadLogs();
    },300);
  });
}
function scrollLogsBottom(){
  const lv=$("logview");if(lv)lv.scrollTop=lv.scrollHeight;
}
// 日期选择: 默认今天; dates 来自后端扫描的可用日期; "" = 全部日期
let logDates=[];
function todayStr(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function renderDateOptions(){
  const sel=$("logdate");if(!sel)return;
  const prev=sel.value;
  const today=todayStr();
  const hasToday=logDates.includes(today);
  let html='<option value="'+today+'">'+t("logToday")+" · "+today.slice(5)+"</option>";
  for(const d of logDates){if(d===today)continue;html+='<option value="'+d+'">'+d+"</option>"}
  html+='<option value="">'+t("logAllDays")+"</option>";
  sel.innerHTML=html;
  // 保持用户已选的值; 首次默认选中今天 (今天无日志时回退全部)
  if(prev&&[...sel.options].some(o=>o.value===prev))sel.value=prev;
  else sel.value=hasToday?today:"";
}
// 日志视图切换/文件切换时立即重新拉取 (修: 之前只切换 UI 不刷新, 且首屏渲染早于数据返回)
async function loadLogs(){
  const f=$("logfile").value,n=$("lines").value,dt=$("logdate")?$("logdate").value:"";
  const isAtBottom=(()=>{const lv=$("logview");return !lv||lv.scrollHeight-lv.scrollTop-lv.clientHeight<40})();
  const d=await api("/api/logs?file="+f+"&lines="+n+(curGrep?"&grep="+encodeURIComponent(curGrep):"")+(dt?"&date="+encodeURIComponent(dt):""));
  if(!d||!d.ok)return;
  // 后端返回可用日期列表 (文件尾部扫描), 变化时重建下拉; 自动刷新时不闪动选项
  if(Array.isArray(d.dates)&&d.dates.join("|")!==logDates.join("|")){logDates=d.dates;renderDateOptions()}
  const lines=(d.text||"").split("\\n");
  $("logview").innerHTML=lines.map(l=>{
    const cls=/error|fail|exception|eaddrinuse|eacces/i.test(l)?"errl":(/warn/i.test(l)?"warnl":(/^[\\s]*$/.test(l)?"diml":""));
    return cls?'<span class="'+cls+'">'+esc(l)+"</span>":esc(l);
  }).join("\\n")||t("emptyLog");
  // 默认滚到底部展示最新日志; 用户上翻查看历史时不打断
  if(isAtBottom)scrollLogsBottom();
}
$("logfile").addEventListener("change",()=>{logDates=[];renderDateOptions();loadLogs()});
$("logdate").addEventListener("change",()=>loadLogs());
$("lines").addEventListener("change",()=>loadLogs());
let timer=null;function autoLogs(){clearInterval(timer);if($("auto").checked)timer=setInterval(loadLogs,5000)}
let setLoaded=false;
// 设置页内容 (定时强制更新 + sudo 授权 + 出站代理): 首次切入才拉取;
// setLoaded 后语言切换/刷新全部会一并重渲染 (版本卡已回总览, 随 loadAll 常刷).
function loadSetAll(){setLoaded=true;loadSet();loadProxy()}
function loadAll(force){loadStatus();loadVersion(!!force);loadPlugins();loadLogs();if(setLoaded)loadSetAll();if($("view-changelog").classList.contains("active"))loadChangelog()}
if(new URLSearchParams(location.search).get("embed")==="1")document.documentElement.dataset.embed="1";
$("backDshBtn").href=dshMainUrl();
applyTheme();applyStaticLang();loadAll();
</script></body></html>`;

// 授权命令改为运行时从 /api/update/state 获取 (跟随所选下载目录), 不再静态注入
const HTML = HTML_TMPL;

// ---- 路由 ----
const server = http.createServer(async (req, res) => {
  // 供 dsh 插件 tab 做新版联动检测 (仅只读版本号, 不含任何敏感信息)
  if (req.method === "GET" && (req.url === "/api/plugin-version" || (req.url || "").startsWith("/api/plugin-version?"))) {
    let fpk = manifestField("version"), rel = "", url = "";
    try {
      const v = await getApiVersion();
      if (v.projectRelease) { rel = v.projectRelease.tag; url = v.projectRelease.url || ""; }
    } catch {}
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    return res.end(JSON.stringify({ fpk, release: rel, url, cache: "no-store" }));
  }
  const host = req.headers.host || "";
  if (!hostAllowed(host)) {
    const body = HTML_403.replace("__HOST__", String(host).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
    res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(body);
  }
  const u = new URL(req.url, "http://x");
  const send = (code, body, type = "application/json; charset=utf-8") => { res.writeHead(code, { "Content-Type": type }); res.end(body); };
  try {
    if (u.pathname === "/" && req.method === "GET") return send(200, HTML, "text/html; charset=utf-8");
    if (u.pathname === "/logo.png") {
      // dsh 应用图标 (DeepSeek 鲸鱼): NAS 上取安装目录, 本地/开发取仓库根
      const cands = [path.join(APP_DIR, "ICON_256.PNG"), path.join(__dirname, "..", "ICON_256.PNG"), path.join(__dirname, "ICON_256.PNG")];
      for (const c of cands) { try { const b = fs.readFileSync(c); res.writeHead(200, { "Content-Type": "image/png" }); return res.end(b); } catch {} }
      return send(404, "not found");
    }
    if (!DATA_DIR) return send(500, JSON.stringify({ error: "未找到 dsh 数据区" }));
    if (u.pathname === "/api/status") return send(200, JSON.stringify(await apiStatus()));
    if (u.pathname === "/api/version") return send(200, JSON.stringify(await getApiVersion(u.searchParams.get("force") === "1")));
    if (u.pathname === "/api/plugins") return send(200, JSON.stringify(apiPlugins()));
    if (u.pathname === "/api/changelog" && req.method === "GET") {
      const c = readChangelog();
      if (c.ok && c.text) {
        const parts = c.text.split(/\n(?=##\s)/);
        const head = parts[0].startsWith("## ") ? "" : parts.shift() + "\n";
        c.text = head + parts.slice(0, 3).join("\n");
        c.truncated = parts.length > 3;
      }
      c.fullUrl = "https://github.com/techysy/DeepSeek-Harness-fnos/blob/main/CHANGELOG.md";
      try {
        const v = await getApiVersion();
        if (v.projectRelease && v.projectRelease.tag) {
          c.fullUrl = "https://github.com/techysy/DeepSeek-Harness-fnos/blob/main/CHANGELOG.md#" + encodeURIComponent(v.projectRelease.tag.toLowerCase());
        }
      } catch {}
      return send(200, JSON.stringify(c));
    }
    if (u.pathname === "/api/logs" && req.method === "GET") {
      const f = u.searchParams.get("file") || "app";
      const n = Math.min(Number(u.searchParams.get("lines")) || 300, 2000);
      const grep = (u.searchParams.get("grep") || "").toLowerCase().slice(0, 64);
      // 按天过滤 (issue #17 后续反馈): date=YYYY-MM-DD, 空表示不过滤; 另附可用日期列表供下拉
      const date = (u.searchParams.get("date") || "").match(/^\d{4}-\d{2}-\d{2}$/) ? u.searchParams.get("date") : "";
      const map = { app: path.join(DATA_DIR, "app.log"), dsh: path.join(DATA_DIR, "dsh.log"), dashboard: path.join(DATA_DIR, "dashboard.log") };
      if (!map[f]) return send(400, JSON.stringify({ ok: false, err: "bad file" }));
      let text = tail(map[f], n, date);
      if (grep) text = text.split("\n").filter(l => l.toLowerCase().includes(grep)).join("\n");
      // 可选日期: 从文件尾部 2MB 扫描行首日期戳 (两种形态 YYYY-MM-DD / YY-MM-DD), 倒序去重, 最多 30 个
      let dates = [];
      try {
        const st = fs.statSync(map[f]);
        const size = Math.min(st.size, 2 * 1024 * 1024);
        const fd = fs.openSync(map[f], "r");
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, st.size - size);
        fs.closeSync(fd);
        const seen = new Set();
        for (const m of buf.toString("utf8").matchAll(/\b(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{2})(?=[T\s\]\-,;:]|$)/g)) {
          let d = m[1];
          if (d.length === 8) d = "20" + d; // 26-11-13 → 2026-11-13
          if (!seen.has(d)) { seen.add(d); dates.push(d); }
        }
        dates = [...seen].sort().reverse().slice(0, 30);
      } catch {}
      return send(200, JSON.stringify({ ok: true, text, dates }));
    }
    if (u.pathname === "/api/dsh/restart" && req.method === "POST") {
      const r = restartDsh();
      return send(r.status === 409 ? 409 : 200, JSON.stringify(r));
    }
    if (u.pathname === "/api/plugins/oauth-relay" && req.method === "POST") {
      const { url } = await readBody(req);
      return send(200, JSON.stringify(await relayLoopbackOAuth(url)));
    }
    if (u.pathname === "/api/dashboard/restart" && req.method === "POST") {
      // 面板热更新后重载自身: 返回后约 1.2s 旧进程退出, 新进程接管 28001
      restartDashboard();
      return send(200, JSON.stringify({ ok: true, msg: "dashboard restart dispatched" }));
    }
    if (u.pathname === "/api/update/download" && req.method === "POST") {
      const { force } = await readBody(req);
      return send(200, JSON.stringify(await updateDownload(!!force)));
    }
    if (u.pathname === "/api/update/apply" && req.method === "POST") {
      const { name } = await readBody(req);
      return send(200, JSON.stringify(updateApply(name)));
    }
    if (u.pathname === "/api/update/hot-apply" && req.method === "POST") {
      const { name } = await readBody(req);
      return send(200, JSON.stringify(updateHotApply(name)));
    }
    if (u.pathname === "/api/update/stop" && req.method === "POST") {
      // 停止下载 (issue #11): 先置 cancelling (建连/跳转阶段也能生效), 再终止 aria2 进程或 destroy 在途 req
      // → downloadToFile reject("cancelled") → updateDownload 清理 .part / .aria2 并复位按钮
      if (!dlState.busy) return send(200, JSON.stringify({ ok: false, err: "无进行中的下载" }));
      dlState.cancelling = true;
      if (dlState.proc) {
        try { dlState.proc.kill("SIGTERM"); } catch {}
      }
      const targets = dlState.reqs.slice();
      if (dlState.req && !targets.includes(dlState.req)) targets.push(dlState.req);
      let n = 0;
      for (const r of targets) { try { r.destroy(); n++; } catch {} }
      return send(200, JSON.stringify({ ok: true, cancelled: n, connecting: dlState.connecting }));
    }
    if (u.pathname === "/api/update/url" && req.method === "GET") {
      // 直链给 IDM/浏览器下载: 用户拿链接自行下载后, 经飞牛文件管理器/SMB 传入
      // 共享区 update 目录, 面板「安装更新」即可识别
      const rel = await fetchLatestRelease();
      if (!rel) return send(200, JSON.stringify({ ok: false, err: "无法获取最新 Release (GitHub/Gitee 均不可达)" }));
      const assetList = await assetsForRelease(rel);
  const asset = assetFor(rel, ARCH, "iframe", assetList) || assetFor(rel, ARCH, "", assetList);
      if (!asset || !asset.url) return send(200, JSON.stringify({ ok: false, err: "Release 未含 " + ARCH + " 架构 fpk 附件" }));
      return send(200, JSON.stringify({ ok: true, url: asset.url, tag: rel.tag_name, size: asset.size || 0 }));
    }
    if (u.pathname === "/api/update/upload" && req.method === "POST") {
      // 本地上传 fpk → update 目录. 供「NAS 拉不到 GitHub」时的离线安装路径.
      const dir = selectedUpdateDir();
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return send(500, JSON.stringify({ ok: false, err: "更新目录不可写: " + (e.message || e) })); }
      const r = await uploadFpk(req, res, dir);
      return send(r.code, JSON.stringify(r.ok ? { ok: true, name: r.name, size: r.size } : { ok: false, err: r.err }));
    }
    if (u.pathname === "/api/update/delete" && req.method === "POST") {
      const { name } = await readBody(req);
      if (!name || /[\/\\]/.test(name) || !name.endsWith(".fpk")) return send(400, JSON.stringify({ ok: false, err: "bad name" }));
      const file = path.join(selectedUpdateDir(), name);
      if (!fs.existsSync(file)) return send(200, JSON.stringify({ ok: false, err: "not found" }));
      fs.unlinkSync(file);
      return send(200, JSON.stringify({ ok: true }));
    }
    if (u.pathname === "/api/update/dir" && req.method === "POST") {
      // 选择下载目录: 仅允许默认目录或官方授权目录列表中的条目 (防任意路径写入)
      const { dir } = await readBody(req);
      const auth = await authorizedDirs();
      if (dir !== UPDATE_DIR && !auth.includes(dir)) return send(200, JSON.stringify({ ok: false, err: "目录不在授权列表中 (fnOS 应用设置 → 授权目录 添加后重试)" }));
      if (dir !== UPDATE_DIR && !fs.existsSync(dir)) return send(200, JSON.stringify({ ok: false, err: "目录不存在" }));
      fs.writeFileSync(UPD_DIR_CONF, dir + "\n", { mode: 0o600 });
      return send(200, JSON.stringify({ ok: true, dir: selectedUpdateDir() }));
    }
    if (u.pathname === "/api/update/schedule" && req.method === "POST") {
      // 定时强制更新设置: {enabled, hour, minute}. 校验范围; lastRun/lastResult 由后端维护不被前端覆盖.
      const { enabled, hour, minute } = await readBody(req);
      const cfg = readAutoUpd();
      const h = Number(hour), m = Number(minute);
      if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59)
        return send(200, JSON.stringify({ ok: false, err: "时间无效" }));
      cfg.enabled = !!enabled; cfg.hour = h; cfg.minute = m;
      if (!writeAutoUpd(cfg)) return send(200, JSON.stringify({ ok: false, err: "保存失败" }));
      return send(200, JSON.stringify({ ok: true, ...cfg }));
    }
    if (u.pathname === "/api/update/state" && req.method === "GET") {
      const cur = selectedUpdateDir();
      const auth = await authorizedDirs();
      return send(200, JSON.stringify({
        ok: true, updateDir: cur, defaultDir: UPDATE_DIR,
        dirApiAvailable: !!(process.env.TRIM_API_TOKEN && dirCache.ok),
        authorizedDirs: auth,
        files: updateFiles(),
        sudoHint: sudoHintFor(cur),
        autoUpdate: readAutoUpd(),
        ...sudoAuthStatus(),
        downloading: dlState.busy, connecting: dlState.connecting, cancelling: dlState.cancelling, file: dlState.file,
        received: dlState.received, total: dlState.total, speed: dlState.speed,
        lastError: dlState.err,
      }));
    }
    if (u.pathname === "/api/proxy" && req.method === "GET") return send(200, JSON.stringify({ ok: true, proxy: readProxyConf() }));
    if (u.pathname === "/api/proxy" && req.method === "POST") {
      const { proxy } = await readBody(req);
      const v = (proxy || "").trim();
      if (v && !/^https?:\/\/\S+$/.test(v)) return send(200, JSON.stringify({ ok: false, err: "bad format" }));
      writeProxyConf(v || null);
      return send(200, JSON.stringify({ ok: true, proxy: readProxyConf() }));
    }
    if (u.pathname === "/api/plugins/toggle" && req.method === "POST") {
      const { name, enable } = await readBody(req);
      if (!/^[@a-zA-Z0-9._\/-]+$/.test(name || "")) return send(400, JSON.stringify({ ok: false, err: "bad name" }));
      savePlugins((bundles) => {
        const set = new Set(bundles);
        if (enable) set.add(name); else set.delete(name);
        return [...set];
      });
      return send(200, JSON.stringify({ ok: true }));
    }
    if (u.pathname === "/api/plugins/remove" && req.method === "POST") {
      const { name } = await readBody(req);
      if (!/^[@a-zA-Z0-9._\/-]+$/.test(name || "")) return send(400, JSON.stringify({ ok: false, err: "bad name" }));
      let pnpm = false;
      try {
        const inv = pnpmInvoke(["remove", name]);
        execFileSync(inv.cmd, inv.args, { cwd: PROFILE(), stdio: "ignore", timeout: 120000, env: pnpmEnv() });
        pnpm = true;
      } catch {}
      savePlugins((bundles) => bundles.filter(b => b !== name));
      const deps = JSON.parse(fs.readFileSync(PKG_JSON(), "utf8")).dependencies || {};
      if (pnpm === false && deps[name]) {
        delete deps[name];
        const pkg = JSON.parse(fs.readFileSync(PKG_JSON(), "utf8")); pkg.dependencies = deps;
        fs.writeFileSync(PKG_JSON(), JSON.stringify(pkg, null, 2) + "\n");
      }
      return send(200, JSON.stringify({ ok: true, pnpm }));
    }
    if (u.pathname === "/api/plugins/add" && req.method === "POST") {
      const { name } = await readBody(req);
      if (!/^[@a-zA-Z0-9._/-]+$/.test(name || "")) return send(400, JSON.stringify({ ok: false, err: "bad name" }));
      // 官方插件版本跟随 dsh: @deepseek-ai/ 作用域且未显式带 @版本/@tag 时,
      // 钉到已装 dsh 版本再装 — 该作用域 dist-tags 的 latest 可能指向 alpha
      // (如 voice-input-bundle latest=0.1.7-alpha.1), 与运行中的 rc 版不匹配
      let spec = name;
      const dshVer = installedDshVersion();
      if (name.startsWith("@deepseek-ai/") && dshVer && !name.replace(/^@/, "").includes("@")) spec = `${name}@${dshVer}`;
      // 默认源失败回退 npmmirror (NAS 无代理时 npmjs 常超时)
      let installed = false, errTail = "";
      const inv = pnpmInvoke(["add", spec]);
      for (const extra of [[], ["--registry=https://registry.npmmirror.com"]]) {
        try {
          execFileSync(inv.cmd, [...inv.args, ...extra], { cwd: PROFILE(), stdio: ["ignore", "pipe", "pipe"], timeout: 300000, env: pnpmEnv() });
          installed = true;
          break;
        } catch (e) { errTail = ((e.stdout || "") + (e.stderr || "")).trim().slice(-300); }
      }
      if (!installed) return send(200, JSON.stringify({ ok: false, err: `pnpm add 失败 (pnpm 不可用、包/版本不存在或网络不通; 可在名称后显式加 @版本): ${errTail || "no output"}`, hint: pnpmHint(errTail) }));
      savePlugins((bundles) => { const s = new Set(bundles); s.add(name); return [...s]; });
      return send(200, JSON.stringify({ ok: true, pinned: spec !== name ? spec : undefined }));
    }
    return send(404, JSON.stringify({ error: "not found" }));
  } catch (e) { return send(500, JSON.stringify({ error: String(e.message || e) })); }
});

if (!DATA_DIR || !DSH_HOME) { console.error(`[${new Date().toISOString()}] dashboard: 未找到 dsh 数据区 (DATA_DIR=${DATA_DIR}), 退出`); process.exit(1); }
// 自行落 pid 文件: 「重启面板」由新进程接管后, cmd/main restart-dashboard / 下次 start 都能据此精确
// 定位并终止旧进程 (不依赖 pkill 的进程名匹配, fnOS 上更可靠; 幂等, 与 cmd/main 写入内容一致).
const DASH_PID_FILE = path.join(DATA_DIR, "dashboard.pid");
server.listen(Number(DASH_PORT), "0.0.0.0", () => {
  // 仅当 pid 文件指向的进程已不存在 (或就是自己) 时才写入, 避免「旧面板还活着、新进程
  // 抢占端口失败」的场景把唯一线索覆盖掉 —— 那会让下一次重启彻底找不到旧进程.
  try {
    let prev = NaN;
    try { prev = Number(fs.readFileSync(DASH_PID_FILE, "utf8").trim()); } catch {}
    let prevAlive = false;
    if (Number.isFinite(prev) && prev > 0 && prev !== process.pid) {
      try { process.kill(prev, 0); prevAlive = true; } catch {}
    }
    if (prevAlive) console.error(`[${new Date().toISOString()}] dashboard: WARN pid 文件指向存活进程 ${prev}, 本次未覆盖 (疑似旧面板未退出)`);
    else fs.writeFileSync(DASH_PID_FILE, String(process.pid));
  } catch {}
  console.log(`[${new Date().toISOString()}] dashboard: 管理面板已启动 http://0.0.0.0:${DASH_PORT}/ (DATA_DIR=${DATA_DIR})`);
});

// ---- 宿主机控制 Unix Socket (issue #21): 接收 dsh web 扩展转发的应用中心停启请求 ----
const HOST_SHELL_SOCK = process.env.FNOS_CONTROL_SOCK || path.join(DATA_DIR, "host-shell.sock");
try { fs.unlinkSync(HOST_SHELL_SOCK); } catch {}
const controlServer = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://unix");
  const send = (code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  };
  if (u.pathname === "/restart" && req.method === "POST") {
    req.resume();
    const r = runAppCenterRestart({ requireAuthorized: true, source: "dsh-market" });
    return send(r.status || (r.ok ? 202 : 500), r);
  }
  if (u.pathname === "/health" && req.method === "GET") {
    return send(200, { ok: true, busy: lifecycleRestartBusy });
  }
  return send(404, { ok: false, error: "not found" });
});
controlServer.on("error", err => console.error(`[${new Date().toISOString()}] dashboard: host-shell.sock error ${err.message}`));
controlServer.listen(HOST_SHELL_SOCK, () => {
  try { fs.chmodSync(HOST_SHELL_SOCK, 0o600); } catch {}
  console.log(`[${new Date().toISOString()}] dashboard: host-shell 控制 socket 就绪 ${HOST_SHELL_SOCK}`);
});
const cleanupControlSock = () => { try { fs.unlinkSync(HOST_SHELL_SOCK); } catch {} };
process.on("exit", cleanupControlSock);
process.on("SIGINT", () => { cleanupControlSock(); process.exit(0); });
process.on("SIGTERM", () => { cleanupControlSock(); process.exit(0); });
process.on("uncaughtException", e => console.error(`[${new Date().toISOString()}] dashboard: uncaught ${e.message}`));

function readChangelog() {
  // 只展示随安装包提供的完整 CHANGELOG.md; 未附带时明确提示, 不拿 manifest 单行敷衍
  const cands = [path.join(APP_DIR, "CHANGELOG.md"), path.join(__dirname, "..", "CHANGELOG.md"), path.join(__dirname, "CHANGELOG.md")];
  for (const c of cands) {
    try { return { ok: true, file: path.basename(c), text: fs.readFileSync(c, "utf8") }; } catch {}
  }
  return { ok: false, file: "", text: "" };
}