#!/usr/bin/env node
/**
 * smoke-test.mjs — deepseek-harness-fnos 自动化烟雾测试
 *
 * 用法:
 *   node scripts/smoke-test.mjs
 *   node scripts/smoke-test.mjs --dsh-root <path-to-node_modules/@deepseek-ai> [--node <node-bin>]
 *
 * 默认执行静态与单元校验（manifest、dashboard 内联 JS、fnos-host-shell 语法、proxy.py 重写逻辑）。
 * 传入 --dsh-root 时，会在隔离临时目录真实启动 dsh web，校验页面注入、fnos-host-shell
 * restart / oauth-relay 与 Host/Origin 信任围栏。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(__dirname, '..')

function parseArgs(argv) {
  const out = { dshRoot: '', nodeBin: process.execPath }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dsh-root' && argv[i + 1]) out.dshRoot = path.resolve(argv[++i])
    else if (argv[i] === '--node' && argv[i + 1]) out.nodeBin = argv[++i]
  }
  return out
}

function runCheck(label, cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', ...opts })
  if (res.status !== 0) {
    console.error(`FAIL ${label}`)
    if (res.stdout) console.error(res.stdout.trim())
    if (res.stderr) console.error(res.stderr.trim())
    process.exit(1)
  }
  console.log(`OK   ${label}`)
  return res.stdout
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

function httpReq({ port, reqPath, method = 'GET', body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers, timeout: 4000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('timeout', () => req.destroy(new Error('request timeout')))
    req.on('error', reject)
    if (body !== null) req.write(body)
    req.end()
  })
}

async function runLiveBootTest(dshRoot, nodeBin) {
  const dshBin = path.join(dshRoot, 'dsh', 'lib', 'bin.js')
  assert.ok(fs.existsSync(dshBin), `dsh bin.js not found: ${dshBin}`)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fnos-smoke-'))
  const testHome = path.join(tmp, 'home')
  fs.mkdirSync(path.join(testHome, 'profiles', 'web'), { recursive: true })
  fs.copyFileSync(path.join(REPO, 'cmd', 'fnos-host-shell.patch.yml'), path.join(tmp, 'fnos-host-shell.patch.yml'))
  fs.copyFileSync(path.join(REPO, 'cmd', 'fnos-host-shell.mjs'), path.join(tmp, 'fnos-host-shell.mjs'))

  const dshPort = await pickFreePort()
  const received = []
  const mockOAuth = http.createServer((req, res) => {
    received.push(req.url)
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('ok')
  })
  await new Promise((r) => mockOAuth.listen(0, '127.0.0.1', r))
  const mockPort = mockOAuth.address().port

  const env = { ...process.env, HOME: testHome, USERPROFILE: testHome, DSH_HOME: testHome }
  delete env.DSH_FNOS_DATA_DIR
  delete env.FNOS_CONTROL_SOCK

  const child = spawn(
    nodeBin,
    [dshBin, 'web', '--patch', path.join(tmp, 'fnos-host-shell.patch.yml'), '--no-open', '--port', String(dshPort), '--trusted-host', 'fnos.net', '5ddd.com', '127.0.0.1', '192.168.31.101'],
    { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let logs = ''
  child.stdout.on('data', (c) => { logs += c.toString() })
  child.stderr.on('data', (c) => { logs += c.toString() })

  try {
    let ready = false
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      if (child.exitCode !== null) break
      try {
        const res = await httpReq({ port: dshPort, reqPath: '/' })
        if (res.status === 200) {
          assert.ok(res.body.includes('__dshHostShell'), 'GET / missing __dshHostShell')
          ready = true
          break
        }
      } catch {}
    }
    assert.ok(ready, `dsh web failed to boot:\n${logs.slice(-2000)}`)

    const sameOrigin = { Host: `127.0.0.1:${dshPort}`, Origin: `http://127.0.0.1:${dshPort}`, 'Content-Type': 'application/json' }

    const r405 = await httpReq({ port: dshPort, reqPath: '/plugins/fnos-host-shell/restart', method: 'GET', headers: { Host: `127.0.0.1:${dshPort}` } })
    assert.equal(r405.status, 405, `GET restart expected 405, got ${r405.status}`)

    const r503 = await httpReq({ port: dshPort, reqPath: '/plugins/fnos-host-shell/restart', method: 'POST', body: '{}', headers: sameOrigin })
    assert.equal(r503.status, 503, `POST restart expected 503, got ${r503.status}: ${r503.body}`)
    assert.ok(r503.body.includes('host control socket not configured'), `unexpected restart body: ${r503.body}`)

    const rEvilUrl = await httpReq({
      port: dshPort,
      reqPath: '/plugins/fnos-host-shell/oauth-relay',
      method: 'POST',
      body: JSON.stringify({ url: 'http://evil.example/oauth/callback' }),
      headers: sameOrigin,
    })
    assert.equal(rEvilUrl.status, 400, `oauth-relay evil url expected 400, got ${rEvilUrl.status}`)
    assert.ok(rEvilUrl.body.includes('127.0.0.1'), `oauth-relay evil url missing message: ${rEvilUrl.body}`)

    const rLoopback = await httpReq({
      port: dshPort,
      reqPath: '/plugins/fnos-host-shell/oauth-relay',
      method: 'POST',
      body: JSON.stringify({ url: `http://127.0.0.1:${mockPort}/oauth/callback?code=smoke` }),
      headers: sameOrigin,
    })
    assert.equal(rLoopback.status, 200, `oauth-relay loopback expected 200, got ${rLoopback.status}: ${rLoopback.body}`)
    assert.equal(JSON.parse(rLoopback.body).ok, true)
    assert.deepEqual(received, ['/oauth/callback?code=smoke'])

    const rEvilHost = await httpReq({
      port: dshPort,
      reqPath: '/plugins/fnos-host-shell/restart',
      method: 'POST',
      body: '{}',
      headers: { Host: `evil.example:${dshPort}`, Origin: `http://evil.example:${dshPort}`, 'Content-Type': 'application/json' },
    })
    assert.equal(rEvilHost.status, 403, `untrusted host expected 403, got ${rEvilHost.status}`)

    const rCrossOrigin = await httpReq({
      port: dshPort,
      reqPath: '/plugins/fnos-host-shell/restart',
      method: 'POST',
      body: '{}',
      headers: { Host: `127.0.0.1:${dshPort}`, Origin: `http://evil.example:${dshPort}`, 'Content-Type': 'application/json' },
    })
    assert.equal(rCrossOrigin.status, 403, `cross-origin expected 403, got ${rCrossOrigin.status}`)

    // 局域网非回环 Host (无 token/cookie) 下首页与 fnos-host-shell 路由应直接放行
    const lanHost = `192.168.31.101:${dshPort}`
    const rLanIndex = await httpReq({ port: dshPort, reqPath: '/', headers: { Host: lanHost } })
    assert.equal(rLanIndex.status, 200, `LAN host GET / expected 200 without token, got ${rLanIndex.status}`)
    assert.ok(rLanIndex.body.includes('__dshHostShell'), 'LAN host GET / missing __dshHostShell')
    const rLanPost = await httpReq({
      port: dshPort,
      reqPath: '/plugins/fnos-host-shell/restart',
      method: 'POST',
      body: '{}',
      headers: { Host: lanHost, Origin: `http://${lanHost}`, 'Content-Type': 'application/json' },
    })
    assert.equal(rLanPost.status, 503, `LAN host POST restart expected 503 (admitted, socket unset), got ${rLanPost.status}`)

    console.log('OK   live dsh web boot + fnos-host-shell + trust-fence smoke test')
  } finally {
    child.kill()
    mockOAuth.close()
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  // 1. manifest 校验
  const manifest = fs.readFileSync(path.join(REPO, 'manifest'), 'utf8')
  assert.match(manifest, /^appname\s*=\s*dsh\s*$/m, 'manifest appname must be dsh')
  assert.match(manifest, /^install_dep_apps\s*=.*nodejs_v24/m, 'manifest must declare nodejs_v24')
  const clLine = manifest.split(/\r?\n/).find((l) => /^changelog\s*=/.test(l)) || ''
  assert.ok(!clLine.includes(';'), 'manifest changelog must not contain semicolon (;)')
  console.log('OK   manifest fields & changelog')

  // 2. JS 语法与 dashboard 内联脚本校验
  runCheck('node --check cmd/fnos-host-shell.mjs', process.execPath, ['--check', 'cmd/fnos-host-shell.mjs'])
  runCheck('node --check cmd/dashboard.js', process.execPath, ['--check', 'cmd/dashboard.js'])
  runCheck('verify-inline-js cmd/dashboard.js', process.execPath, ['scripts/verify-inline-js.js', 'cmd/dashboard.js'])
  runCheck('node --check cmd/fnos-dashboard-plugin.mjs', process.execPath, ['--check', 'cmd/fnos-dashboard-plugin.mjs'])
  runCheck('node --check cmd/fnos-dashboard-client.js', process.execPath, ['--check', 'cmd/fnos-dashboard-client.js'])

  // 3. dashboard.js 作用域不兼容插件正则回归测试
  const dashSrc = fs.readFileSync(path.join(REPO, 'cmd', 'dashboard.js'), 'utf8')
  const reMatch = dashSrc.match(/const re = (\/.*\/g);/)
  assert.ok(reMatch, 'incompatible plugin regex not found in cmd/dashboard.js')
  const incompRe = eval(reMatch[1])
  const sampleLog = 'Plugin @deepseek-ai/dsh-experimental-auto-review@0.2.2-rc.5 is incompatible with dsh 0.3.0-rc.4: requirements ...'
  const hit = incompRe.exec(sampleLog)
  assert.ok(hit, 'scoped package incompatibility line did not match')
  assert.equal(hit[1], '@deepseek-ai/dsh-experimental-auto-review')
  assert.equal(hit[2], '0.2.2-rc.5')
  assert.equal(hit[3], '0.3.0-rc.4')
  console.log('OK   dashboard.js scoped incompatible plugin regex')

  // 3b. 版本探测回归: URL 不得含零宽空格 (U+200B) 或编码零宽 (%E2%80%8B), 排序函数 verCmp 已定义,
  // Atom 兜底解析器可解析 GitHub releases.atom, 内嵌左对齐样式覆盖存在
  const ZW = String.fromCharCode(0x200b)
  assert.ok(!dashSrc.includes(ZW), 'dashboard.js must not contain U+200B zero-width space (breaks API URLs)')
  assert.ok(!dashSrc.includes('compareVer('), 'compareVer is undefined; use verCmp')
  assert.ok(dashSrc.includes('function verCmp(') && dashSrc.includes('parseReleasesAtom('), 'missing verCmp or parseReleasesAtom')
  const verCmpFn = new Function('return (' + dashSrc.match(/function verCmp\([\s\S]*?\n\}/)[0] + ')')()
  assert.ok(verCmpFn('0.4.0-rc.1', '0.1.7-rc.2') > 0 && verCmpFn('0.4.0', '0.4.0-rc.1') > 0, 'verCmp semver order wrong')
  const atomFn = new Function('RELEASES_PAGE', 'return (' + dashSrc.match(/function parseReleasesAtom\([\s\S]*?\n\}/)[0] + ')')('https://github.com/techysy/DeepSeek-Harness-fnos/releases')
  const parsedAtom = atomFn('<feed><entry><title>v0.4.0-rc.1</title><updated>2026-12-27T17:14:03Z</updated><link rel="alternate" type="text/html" href="https://github.com/techysy/DeepSeek-Harness-fnos/releases/tag/v0.4.0-rc.1"/></entry></feed>')
  assert.equal(parsedAtom.length, 1)
  assert.equal(parsedAtom[0].tag_name, 'v0.4.0-rc.1')
  assert.equal(parsedAtom[0].prerelease, true)
  const clientSrc = fs.readFileSync(path.join(REPO, 'cmd', 'fnos-dashboard-client.js'), 'utf8')
  assert.ok(!clientSrc.includes(ZW) && !clientSrc.toUpperCase().includes('%E2%80%8B'), 'client URL must not contain zero-width char')
  assert.ok(clientSrc.includes('findTabPanel'), 'embed left-align effect missing in client')
  assert.ok(!clientSrc.includes('独立窗口 ↗') && clientSrc.includes("jsx.jsx('span', { children: '独立窗口' }") && clientSrc.includes("viewBox: '0 0 24 24'"), 'standalone link must use SVG icon, not arrow character')
  assert.ok(!dashSrc.includes('changelogFull:"查看完整更新日志 ↗"') && dashSrc.includes('t("changelogFull")+" "+svg(ICONS.external)'), 'changelog external link must use SVG icon')
  assert.ok(!dashSrc.includes('content:"▸ "') && !dashSrc.includes('content:"▾ "'), 'sudo details summary must use SVG chevron')
  assert.ok(dashSrc.includes('arrowRight:') && dashSrc.includes('function tHtml('), 'arrowRight icon and tHtml helper required')
  assert.ok(dashSrc.includes('feishuNav:"飞书交流群"') && dashSrc.includes('feishuNav:"Feishu Group"'), 'embed feishu nav label must include Feishu name')
  console.log('OK   version probe URLs, semver sort, Atom fallback & embed left-align checks')

  // 4. proxy.py 语法与 _rewrite_html 单元测试
  const pyBin = process.platform === 'win32' ? 'python' : 'python3'
  const pyTest = [
    'import os, socket, sys',
    'if not hasattr(socket, "AF_UNIX"): socket.AF_UNIX = 1',
    'os.environ["GATEWAY_EXTRA_PREFIXES"] = "/custom-plug"',
    'sys.path.insert(0, "cmd")',
    'import proxy',
    'html = b\'  <!DOCTYPE HTML><html><head><base href="./"></head><body></body></html>\'',
    'out = proxy._rewrite_html(html).decode("utf-8")',
    'for needle in ["crypto.randomUUID", "/plugins/", "/archived-sessions", "/api/suggest-prompt", "/custom-plug", "instanceof Request"]:',
    '    assert needle in out, f"missing {needle} in rewritten HTML"',
    '',
    '# Host/Origin 透传回归测试: 不再无条件改写为回环, 且优先用 Origin authority 对齐 Host/Origin',
    'class H(dict):',
    '    def get(self, k, d=None):',
    '        return next((v for kk, v in self.items() if kk.lower() == k.lower()), d)',
    'cases = [',
    '    (H({"Host": "127.0.0.1:28000", "Origin": "https://office.app.5ddd.com:59554"}), "office.app.5ddd.com:59554"),',
    '    (H({"Host": "localhost", "Origin": "https://a.b.techysy.fnos.net"}), "a.b.techysy.fnos.net"),',
    '    (H({"Host": "192.168.31.101:28000"}), "192.168.31.101:28000"),',
    '    (H({"Host": "localhost:28000", "X-Forwarded-Host": "nas.example.com:59554, 10.0.0.1"}), "nas.example.com:59554"),',
    '    (H({"Host": "127.0.0.1:28000", "Origin": "null"}), "127.0.0.1:28000"),',
    '    (H({"Host": "127.0.0.1:28000", "Origin": "https://bad.com\\r\\nX-Evil: 1"}), "127.0.0.1:28000"),',
    ']',
    'for h, want in cases:',
    '    got = proxy._backend_authority(h)',
    '    assert got == want, f"backend authority {got} != {want}"',
    'proxy_src = open("cmd/proxy.py", encoding="utf-8").read()',
    'assert \'headers["Host"] = f"127.0.0.1:{DSH_PORT}"\' not in proxy_src, "HTTP branch must not force loopback Host"',
    'assert \'lines.append(f"Host: 127.0.0.1:{DSH_PORT}")\' not in proxy_src, "WS branch must not force loopback Host"',
    'print("proxy unit OK")',
  ].join('\n')
  runCheck('proxy.py _rewrite_html + Host/Origin passthrough unit test', pyBin, ['-c', pyTest])

  // 4b. cmd/main FN Connect 通配信任与 --public-url 静态检查
  const mainSrc = fs.readFileSync(path.join(REPO, 'cmd', 'main'), 'utf8')
  assert.ok(mainSrc.includes('*.fnos.net') && mainSrc.includes('*.5ddd.com'), 'main must include wildcard FN Connect trusted-host entries')
  assert.ok(mainSrc.includes('entry.startsWith("*.")'), 'main must patch isTrustedAuthority for wildcard entries')
  assert.ok(mainSrc.includes('public_url.conf') && mainSrc.includes('PUBLIC_URL_ARGS='), 'main must wire public-url configuration')
  const bashSyntax = spawnSync('bash', ['-n', 'cmd/main'], { cwd: REPO, encoding: 'utf8' })
  if (!bashSyntax.error) {
    assert.equal(bashSyntax.status, 0, `bash -n cmd/main failed: ${bashSyntax.stderr}`)
    console.log('OK   bash -n cmd/main')
  } else {
    console.log('SKIP bash -n cmd/main (bash not found on this machine)')
  }

  // 5. 可选：真实启动 dsh web 冒烟测试
  if (args.dshRoot) {
    await runLiveBootTest(args.dshRoot, args.nodeBin)
  }
}

main().catch((err) => {
  console.error('FAIL smoke-test:', err)
  process.exit(1)
})
