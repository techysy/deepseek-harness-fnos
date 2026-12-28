/**
 * fnos-dashboard-plugin — dsh 内置「管理面板」插件 (Host 半)。
 *
 * 形态: 官方插件独立页面 + 复用 28001。
 * - 完全不注入主界面 DOM、不挂悬浮按钮, 不与退出/账号菜单冲突;
 * - 浏览器半 (fnos-dashboard-client.js) 通过官方 plugins.tab slot 在「插件」页
 *   注册独立「管理面板」标签页, 以 iframe 承载 28001 管理面板;
 * - 本 Host 半通过 webServer.register 注册 /plugins/fnos-dashboard 跳转路由,
 *   供浏览器半计算 iframe 地址 (网关/直连均自适应), 以及直接打开独立页。
 * - 禁用插件时 Cordis 会调用 effect 清理函数, 标签页与路由一并移除。
 */

export const name = 'fnos-dashboard-plugin'
export const inject = ['webServer']

const PLUGIN_PATH = '/plugins/fnos-dashboard'
const DASH_PORT = Number(process.env.DASH_PORT) || 28001

function dashboardOrigin(hostHeader) {
  // 经 fnOS 统一网关 /app/dsh 访问时 host 可能是 fnOS 站点域名, 而 28001 面板
  // 监听在 NAS 本机, 因此优先用本机 LAN IP (FNOS_HOST), 否则退回浏览器 host 的主机名 + DASH_PORT。
  // 局域网直连 NAS_IP:28000 时, 同源换端口即可。
  const host = String(hostHeader || '')
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const nasHost = process.env.FNOS_HOST || process.env.DSH_FNOS_HOST || ''
  // fnOS 统一网关会把 Host 改写成 127.0.0.1:DSH_PORT; 若直接沿用回环地址,
  // 浏览器会把 iframe 指向自己 (手机/电脑) 的 127.0.0.1:28001 而拒绝连接。
  // 因此回环或非 LAN IP 入口一律用 FNOS_HOST (NAS 的 LAN IP)。
  const isLoopback = /^(127\.|localhost$|\[?::1\]?$)/i.test(hostname)
  const isLanIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) && !isLoopback
  const targetHost = isLanIp ? hostname : (nasHost || (isLoopback ? '' : hostname))
  if (!targetHost) return ''
  const colon = targetHost.includes(':') ? `[${targetHost}]` : targetHost
  return `http://${colon}:${DASH_PORT}`
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function dashboardTargetForHost(hostHeader) {
  return dashboardOrigin(hostHeader)
}

function redirectPage(target, host) {
  const safeTarget = escapeHtml(target)
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeepSeek Harness 管理面板</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:#f5f6f8;color:#1f1f1f}
@media(prefers-color-scheme:dark){body{background:#0a0a0c;color:#e6e6e9}}
.box{max-width:520px;width:100%;background:#fff;border:1px solid #e5e5e5;border-radius:16px;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,.08)}
@media(prefers-color-scheme:dark){.box{background:#131316;border-color:rgba(255,255,255,.13);box-shadow:0 10px 40px rgba(0,0,0,.4)}}
h1{font-size:16px;margin:0 0 8px}
p{margin:6px 0;color:#5f6368}
@media(prefers-color-scheme:dark){p{color:rgba(230,230,233,.72)}}
code{background:rgba(127,127,127,.14);padding:2px 6px;border-radius:5px;font-size:12px;word-break:break-all}
a.btn{display:inline-block;margin-top:14px;padding:8px 16px;border-radius:9px;background:#1f1f1f;color:#fff;text-decoration:none;font-weight:600}
@media(prefers-color-scheme:dark){a.btn{background:#fafafa;color:#0a0a0c}}
</style></head><body><div class="box">
<h1>DeepSeek Harness 管理面板</h1>
<p>管理面板运行在独立的 <code>:${DASH_PORT}</code> 端口。</p>
<p>目标地址: <code>${safeTarget}</code><br>当前 Host: <code>${escapeHtml(host)}</code></p>
<a class="btn" href="${safeTarget}" style="display:inline-flex;align-items:center;gap:6px">打开管理面板<svg class="ic-svg" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin:0"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg></a>
</div></body></html>`
}

export function apply(ctx) {
  const unreg = ctx.webServer.register({
    kind: 'exact',
    path: PLUGIN_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      const target = dashboardOrigin(req.headers.host || '')
      if (!target) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('dashboard origin unavailable; set FNOS_HOST or access via LAN IP')
        return
      }
      const body = redirectPage(target, req.headers.host || '')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      })
      res.end(body)
    },
  })

  ctx.effect(() => () => unreg())
}
