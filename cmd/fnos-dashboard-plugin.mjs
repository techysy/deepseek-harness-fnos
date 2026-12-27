/**
 * fnos-dashboard-plugin — 把 fnOS 管理面板 (:28001) 作为 dsh 内置插件挂载。
 *
 * 形态: 入口插件 + 复用 28001。本插件不复制 dashboard.js 的 HTTP 服务与鉴权逻辑,
 * 也不向 Cordis 暴露任何 fnOS 特权操作, 只做三件事:
 *   1. 在 dsh 主界面注入「管理面板」入口按钮 (经 webServer.tapIndex);
 *   2. 注册 exact /plugins/fnos-dashboard 路由, 按当前访问入口计算管理面板地址并给出跳转页;
 *   3. 支持插件页启用/禁用 — 禁用时 Cordis 调用 effect 清理函数, 入口与路由一并移除。
 */

export const name = 'fnos-dashboard-plugin'
export const inject = ['webServer']

const PLUGIN_PATH = '/plugins/fnos-dashboard'
const DASH_PORT = Number(process.env.DASH_PORT) || 28001
const DASH_VERSION_PATH = '/api/version'

function dashboardOrigin(hostHeader) {
  // 经 fnOS 统一网关 /app/dsh 访问时 host 可能是 fnOS 站点域名, 而 28001 面板
  // 监听在 NAS 本机, 因此优先用本机 LAN IP (FNOS_HOST), 否则退回浏览器 host 的主机名 + DASH_PORT。
  // 局域网直连 NAS_IP:28000 时, 同源换端口即可。
  const host = String(hostHeader || '')
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const nasHost = process.env.FNOS_HOST || process.env.DSH_FNOS_HOST || ''
  const targetHost = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) ? hostname : (nasHost || hostname)
  if (!targetHost) return ''
  const colon = targetHost.includes(':') ? `[${targetHost}]` : targetHost
  return `http://${colon}:${DASH_PORT}`
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function buildClientScript() {
  return `(function(){
if(window.__fnosDashboardEntry)return;
window.__fnosDashboardEntry=true;
var PATH=${JSON.stringify(PLUGIN_PATH)};
var VERSION=${JSON.stringify(DASH_VERSION_PATH)};
var PORT=${DASH_PORT};
function relative(p){return new URL(String(p||"").replace(/^\\/+/,""),document.baseURI).pathname;}
function dashHref(){return relative(PATH);}
function cmpVer(a,b){
  var pa=String(a||"").replace(/^v/i,"").split(/[.+-]/),pb=String(b||"").replace(/^v/i,"").split(/[.+-]/);
  var n=Math.max(pa.length,pb.length);
  for(var i=0;i<n;i++){
    var x=pa[i]||"",y=pb[i]||"",nx=parseInt(x,10),ny=parseInt(y,10);
    if(!isNaN(nx)&&!isNaN(ny)){if(nx!==ny)return nx>ny?1:-1;}
    else if(x!==y){var order=["alpha","beta","rc"];var ix=order.findIndex(function(k){return x.indexOf(k)>=0;}),iy=order.findIndex(function(k){return y.indexOf(k)>=0;});
      if(ix>=0||iy>=0){if(ix!==iy)return (ix<0?1:iy<0?-1:ix>iy?1:-1);}
      else return x>y?1:-1;}
  }
  return 0;
}
function isNewer(latest,cur){
  if(!latest||!cur)return false;
  if(latest===cur)return false;
  return cmpVer(latest,cur)>0;
}
function showUpdateText(txt,title){
  var el=entryBadge();if(!el)return;
  var b=document.createElement("span");
  b.style.cssText="display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:#ef4444;color:#fff;font:700 10px/1.3 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap";
  b.textContent=txt;
  b.title=title;
  el.appendChild(b);
}
function pollVersion(){
  var base="";
  try{base=new URL(dashHref(),location.href).origin;}catch(e){return;}
  fetch(base+VERSION,{cache:"no-store"}).then(function(r){return r.ok?r.json():null;}).then(function(v){
    if(!v)return;
    var latest=null,label="",url="";
    if(v.projectRelease&&v.projectRelease.tag){latest=v.projectRelease.tag.replace(/^v/,"");label=v.projectRelease.tag;url=v.projectRelease.url||"";}
    else if(v.upstreamDsh){latest=v.upstreamDsh;label=v.upstreamTag||("v"+latest);url=v.upstreamUrl||"";}
    var cur=v.fpk||v.dshInstalled||"";
    var hasNew=isNewer(latest,cur);
    var el=document.getElementById("fnos-dashboard-entry");
    if(el){
      el.title="DeepSeek Harness 管理面板 (:"+PORT+")"+(hasNew?" · 发现新版 "+label:"");
      if(hasNew)showUpdateText("新", "发现新版 "+label+" (当前 "+cur+")");
    }
    if(hasNew&&url){
      var msg=document.getElementById("fnos-dashboard-update");
      if(!msg){
        msg=document.createElement("a");
        msg.id="fnos-dashboard-update";
        msg.target="_blank";msg.rel="noopener";
        msg.style.cssText="display:flex;align-items:center;gap:6px;padding:6px 12px;border-radius:9px;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.45);color:#ef4444;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;text-decoration:none;white-space:nowrap";
        var slot=document.querySelector("[data-fnos-dashboard-slot]");
        if(slot)slot.appendChild(msg);
      }
      msg.href=url;
      msg.textContent="发现新版 "+label+" · 更新日志";
    }
  }).catch(function(){});
}
function addEntry(){
  if(document.getElementById("fnos-dashboard-entry"))return;
  var slot=document.querySelector("[data-fnos-dashboard-slot]")||document.body;
  if(!slot)return;
  var a=document.createElement("a");
  a.id="fnos-dashboard-entry";
  a.href=dashHref();
  a.title="DeepSeek Harness 管理面板 (:"+PORT+")";
  a.setAttribute("aria-label","管理面板");
  a.style.cssText="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:9px;border:1px solid rgba(127,127,127,.28);background:rgba(127,127,127,.1);color:inherit;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;text-decoration:none;cursor:pointer;white-space:nowrap";
  a.innerHTML='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg><span>管理面板</span><span id="fnos-dashboard-badge"></span>';
  slot.appendChild(a);
  pollVersion();
  setInterval(pollVersion,300000);
}
function injectStyle(){
  if(document.getElementById("fnos-dashboard-style"))return;
  var st=document.createElement("style");
  st.id="fnos-dashboard-style";
  st.textContent='[data-fnos-dashboard-slot]{display:flex;align-items:center;gap:8px;flex-wrap:wrap}';
  document.head.appendChild(st);
}
function boot(){
  injectStyle();
  // 对齐 dsh 顶栏右上角 (headerActions), 避免左上角与退出/账号菜单重叠
  var candidates=[".wSkVaW_headerActions","[data-slot=\\"conversation.session.header.actions\\"]","header [class*=actions]","header","[class*=topbar]","[class*=TopBar]"];
  var target=null;
  for(var i=0;i<candidates.length;i++){
    try{var el=document.querySelector(candidates[i]);if(el&&el.offsetWidth>0){target=el;break;}}catch(e){}
  }
  if(target){
    target.setAttribute("data-fnos-dashboard-slot","");
    addEntry();
    return;
  }
  var box=document.createElement("div");
  box.id="fnos-dashboard-float";
  box.setAttribute("data-fnos-dashboard-slot","");
  box.style.cssText="position:fixed;top:12px;right:12px;z-index:99990";
  document.body.appendChild(box);
  addEntry();
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot,{once:true});
else boot();
})();`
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
<p>管理面板运行在独立的 <code>:${DASH_PORT}</code> 端口, 由本入口插件跳转到该服务。</p>
<p>目标地址: <code>${safeTarget}</code><br>当前 Host: <code>${escapeHtml(host)}</code></p>
<a class="btn" href="${safeTarget}">打开管理面板 →</a>
</div></body></html>`
}

export function apply(ctx) {
  const script = buildClientScript()
  const untap = ctx.webServer.tapIndex((html) => {
    if (typeof html !== 'string' || html.includes('__fnosDashboardEntry')) return html
    const tag = `<script>${script}</script>`
    if (html.includes('</head>')) return html.replace('</head>', `${tag}</head>`)
    if (html.includes('</body>')) return html.replace('</body>', `${tag}</body>`)
    return html + tag
  })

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

  ctx.effect(() => () => {
    unreg()
    untap()
  })
}
