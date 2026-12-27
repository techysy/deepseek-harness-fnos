import http from 'node:http'
import { join } from 'node:path'

export const name = 'fnos-host-shell'
export const inject = ['webServer', 'connection']

const HOST_RESTART_PATH = '/plugins/fnos-host-shell/restart'
const OAUTH_RELAY_PATH = '/plugins/fnos-host-shell/oauth-relay'

function resolveControlSocket() {
  if (process.env.FNOS_CONTROL_SOCK) return process.env.FNOS_CONTROL_SOCK
  if (process.env.DSH_FNOS_DATA_DIR) return join(process.env.DSH_FNOS_DATA_DIR, 'host-shell.sock')
  return ''
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        req.destroy()
        reject(new Error('request body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function requestControlRestart(socketPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath,
      path: '/restart',
      method: 'POST',
      timeout: 8000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': '2' },
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { raw += chunk })
      res.on('end', () => {
        let parsed
        try { parsed = raw ? JSON.parse(raw) : {} } catch { parsed = { ok: false, error: raw || 'invalid response' } }
        resolve({ status: res.statusCode || 500, body: parsed })
      })
    })
    req.on('timeout', () => { req.destroy(new Error('control socket timeout')) })
    req.on('error', reject)
    req.end('{}')
  })
}

export function validateLoopbackOAuthUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || '').trim())
  } catch {
    return { ok: false, error: '无效的 URL 格式' }
  }
  if (u.protocol !== 'http:') {
    return { ok: false, error: '仅支持 http:// 回环回调地址' }
  }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    return { ok: false, error: '仅允许转发 127.0.0.1 或 localhost 回调' }
  }
  const port = Number(u.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: '回调端口必须在 1024–65535 之间' }
  }
  if (u.pathname !== '/oauth/callback') {
    return { ok: false, error: '仅允许转发 /oauth/callback 路径' }
  }
  return { ok: true, port, path: u.pathname + u.search }
}

function relayLoopbackOAuth(rawUrl) {
  const checked = validateLoopbackOAuthUrl(rawUrl)
  if (!checked.ok) return Promise.resolve({ status: 400, body: checked })
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port: checked.port,
      path: checked.path,
      method: 'GET',
      timeout: 8000,
      headers: { Host: `127.0.0.1:${checked.port}` },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { if (text.length < 4096) text += chunk })
      res.on('end', () => {
        const code = res.statusCode || 500
        resolve({
          status: code >= 200 && code < 400 ? 200 : 502,
          body: {
            ok: code >= 200 && code < 400,
            callbackStatus: code,
            location: res.headers.location || null,
            error: code >= 400 ? (text.trim().slice(0, 200) || `HTTP ${code}`) : undefined,
          },
        })
      })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 504, body: { ok: false, error: '连接本机 OAuth 回调端口超时（登录会话可能已过期，请重新点击登录）' } })
    })
    req.on('error', (err) => {
      resolve({ status: 502, body: { ok: false, error: `无法连接本机回调端口 127.0.0.1:${checked.port}（${err.message}），请确认未关闭插件登录流程` } })
    })
    req.end()
  })
}

export function buildClientScript() {
  return `(function(){
if(window.__dshHostShell)return;
function apiUrl(p){return new URL(String(p||"").replace(/^\\/+/,""),document.baseURI).pathname;}
function showBanner(msg,allowReload){
  var id="fnos-shell-banner";
  var el=document.getElementById(id);
  if(!el){
    el=document.createElement("div");
    el.id=id;
    el.style.cssText="position:fixed;top:14px;right:14px;z-index:99999;max-width:420px;background:#18181b;color:#fafafa;border:1px solid rgba(255,255,255,.16);border-radius:12px;padding:12px 14px;font:13px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)";
    document.body.appendChild(el);
  }
  el.textContent="";
  var txt=document.createElement("div");
  txt.textContent=msg;
  el.appendChild(txt);
  var row=document.createElement("div");
  row.style.cssText="display:flex;gap:8px;margin-top:8px;justify-content:flex-end";
  if(allowReload){
    var rb=document.createElement("button");
    rb.textContent="刷新页面";
    rb.style.cssText="padding:4px 10px;border-radius:7px;border:none;background:#22c55e;color:#052e16;font-weight:600;cursor:pointer;font-size:12px";
    rb.onclick=function(){location.reload();};
    row.appendChild(rb);
  }
  var cb=document.createElement("button");
  cb.textContent="关闭";
  cb.style.cssText="padding:4px 10px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:transparent;color:#e4e4e7;cursor:pointer;font-size:12px";
  cb.onclick=function(){el.remove();};
  row.appendChild(cb);
  el.appendChild(row);
}
window.__dshHostShell={
  restart:function(){
    var bootPromise=fetch(apiUrl("dsh-market/status"),{cache:"no-store"})
      .then(function(r){return r.ok?r.json():null;})
      .then(function(d){return d&&typeof d.boot==="string"?d.boot:null;})
      .catch(function(){return null;});
    bootPromise.then(function(previousBoot){
      fetch(apiUrl("${HOST_RESTART_PATH.slice(1)}"),{
        method:"POST",
        headers:{"content-type":"application/json"},
        body:"{}"
      }).then(function(r){
        return r.json().catch(function(){return {};}).then(function(body){
          if(!r.ok||!body||body.ok!==true){
            var reason=(body&&body.error)?body.error:("HTTP "+r.status);
            showBanner("飞牛应用中心重启未就绪："+reason+"（请到 28001 面板「设置 → sudo 授权」检查 appcenter-cli stop/start 授权）",true);
            return;
          }
          var deadline=Date.now()+90000;
          var sawDown=false;
          function poll(){
            fetch(apiUrl("dsh-market/status"),{cache:"no-store"})
              .then(function(sr){
                if(!sr.ok){sawDown=true;throw new Error("HTTP "+sr.status);}
                return sr.json();
              })
              .then(function(next){
                if(next&&next.recovery===true){location.reload();return;}
                if(next&&typeof next.boot==="string"&&(previousBoot?next.boot!==previousBoot:sawDown)){
                  location.reload();return;
                }
                retry();
              })
              .catch(function(){sawDown=true;retry();});
          }
          function retry(){
            if(Date.now()>deadline){
              showBanner("应用中心重启等待超时，请手动刷新页面确认服务状态。",true);
              return;
            }
            setTimeout(poll,1500);
          }
          setTimeout(poll,2000);
        });
      }).catch(function(err){
        showBanner("发送重启指令失败："+(err&&err.message?err.message:String(err)),true);
      });
    });
  }
};
function isLoopbackOAuth(u){
  if(typeof u!=="string")return false;
  return /redirect_uri=http(?:%3A|:)(?:%2F|\\/){2}(?:127\\.0\\.0\\.1|localhost)/i.test(u);
}
function showOAuthRelayHelper(){
  var id="fnos-oauth-relay-box";
  if(document.getElementById(id))return;
  var box=document.createElement("div");
  box.id=id;
  box.style.cssText="position:fixed;bottom:16px;right:16px;z-index:99998;width:360px;max-width:calc(100vw - 32px);background:#18181b;color:#fafafa;border:1px solid rgba(255,255,255,.16);border-radius:12px;padding:12px 14px;font:12.5px/1.55 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.4)";
  box.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center;font-weight:700;margin-bottom:6px"><span>fnOS OAuth 回调转发助手</span><button type="button" id="fnos-oauth-close" style="background:none;border:none;color:#a1a1aa;cursor:pointer;font-size:15px;line-height:1">✕</button></div>'+
    '<div style="color:#d4d4d8;font-size:12px;margin-bottom:8px">外部浏览器授权后若跳转到 <code>http://127.0.0.1:...</code> 显示无法连接，请复制该页面地址栏完整 URL 粘贴到此处完成绑定：</div>'+
    '<input type="text" id="fnos-oauth-url" placeholder="http://127.0.0.1:xxxxx/oauth/callback?code=..." style="width:100%;box-sizing:border-box;padding:6px 8px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:#09090b;color:#fafafa;font-size:12px;margin-bottom:8px">'+
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span id="fnos-oauth-msg" style="font-size:11.5px;color:#a1a1aa;flex:1"></span><button type="button" id="fnos-oauth-send" style="padding:5px 11px;border-radius:7px;border:none;background:#fafafa;color:#09090b;font-weight:600;cursor:pointer;font-size:12px;white-space:nowrap">完成登录</button></div>';
  document.body.appendChild(box);
  document.getElementById("fnos-oauth-close").onclick=function(){box.remove();};
  document.getElementById("fnos-oauth-send").onclick=function(){
    var inp=document.getElementById("fnos-oauth-url");
    var msg=document.getElementById("fnos-oauth-msg");
    var btn=document.getElementById("fnos-oauth-send");
    var val=(inp.value||"").trim();
    if(!val){msg.style.color="#f87171";msg.textContent="请先粘贴回调 URL";return;}
    btn.disabled=true;
    msg.style.color="#a1a1aa";msg.textContent="正在转发到 NAS…";
    fetch(apiUrl("${OAUTH_RELAY_PATH.slice(1)}"),{
      method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({url:val})
    }).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})
    .then(function(res){
      btn.disabled=false;
      if(res.ok&&res.d&&res.d.ok){
        msg.style.color="#4ade80";msg.textContent="已转发回调，正在完成连接…";
        setTimeout(function(){var b=document.getElementById(id);if(b)b.remove();},4000);
      }else{
        msg.style.color="#f87171";msg.textContent=(res.d&&res.d.error)||"转发失败";
      }
    }).catch(function(e){
      btn.disabled=false;
      msg.style.color="#f87171";msg.textContent="请求失败："+(e&&e.message?e.message:String(e));
    });
  };
}
var origOpen=window.open;
window.open=function(u){
  try{if(isLoopbackOAuth(u))setTimeout(showOAuthRelayHelper,100);}catch(e){}
  return origOpen.apply(this,arguments);
};
document.addEventListener("click",function(e){
  try{
    var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
    if(a&&isLoopbackOAuth(a.getAttribute("href")||""))setTimeout(showOAuthRelayHelper,100);
  }catch(err){}
},true);
})();`
}

function admitPluginRequest(ctx, req, res, peer) {
  if (typeof ctx.connection?.isTrustedRequest === 'function' && !ctx.connection.isTrustedRequest(req)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' })
    return false
  }
  // 0.3.0+ 中 webServer.register 已先经过 authorize() 并传入 peer；
  // 避免再次调用 connection.admit(req) 触发未注入 connection.authentication 的 Cordis 异常。
  if (!peer && typeof ctx.connection?.admit === 'function') {
    const admission = ctx.connection.admit(req)
    if ('rejection' in admission) {
      sendJson(res, admission.rejection, {
        ok: false,
        error: admission.rejection === 403 ? 'forbidden' : 'unauthorized',
      })
      return false
    }
  }
  return true
}

export function apply(ctx) {
  const clientScript = buildClientScript()

  const untap = ctx.webServer.tapIndex((html) => {
    if (typeof html !== 'string' || html.includes('__dshHostShell')) return html
    const tag = `<script>${clientScript}</script>`
    if (html.includes('</head>')) return html.replace('</head>', `${tag}</head>`)
    if (html.includes('</body>')) return html.replace('</body>', `${tag}</body>`)
    return html + tag
  })

  const unregRestart = ctx.webServer.register({
    kind: 'exact',
    path: HOST_RESTART_PATH,
    handler: async (req, res, peer) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      if (!admitPluginRequest(ctx, req, res, peer)) return
      try { await readBody(req, 4096) } catch {}
      const sock = resolveControlSocket()
      if (!sock) {
        sendJson(res, 503, { ok: false, error: 'host control socket not configured' })
        return
      }
      try {
        const result = await requestControlRestart(sock)
        sendJson(res, result.status, result.body)
      } catch (err) {
        sendJson(res, 502, {
          ok: false,
          error: `dashboard control socket unavailable: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    },
  })

  const unregOAuth = ctx.webServer.register({
    kind: 'exact',
    path: OAUTH_RELAY_PATH,
    handler: async (req, res, peer) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      if (!admitPluginRequest(ctx, req, res, peer)) return
      let payload = {}
      try {
        const raw = await readBody(req, 16384)
        payload = raw ? JSON.parse(raw) : {}
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid json body' })
        return
      }
      const result = await relayLoopbackOAuth(payload && payload.url)
      sendJson(res, result.status, result.body)
    },
  })

  // dsh 0.3.0+ 将浏览器鉴权拆为 dsh-host-authentication-token + connection:authentication
  // (0.4.0 起 Cordis 服务键分隔符由 . 改为 :，点号别名仍映射到同一服务)。
  // 在已有 token provider 之后注册兜底 provider（仅在未命中 cookie 时返回 browserPeer），
  // 确保信任围栏内的飞牛桌面静态入口 (/app/dsh/ 或 :28000) 仍免 401；0.2.x 无此服务时自动跳过。
  ctx.inject(['connection:authentication'], (authCtx) => {
    const authSvc = authCtx['connection:authentication']
    if (authSvc && typeof authSvc.register === 'function') {
      authSvc.register({
        authenticate() {
          return authCtx.connection?.browserPeer
        },
      })
    }
  })

  ctx.effect(() => () => {
    unregOAuth()
    unregRestart()
    untap()
  })
}
