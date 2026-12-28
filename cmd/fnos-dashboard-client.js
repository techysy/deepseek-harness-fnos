window.__ModuleLoader__.load({
  id: '@techysy/dsh-fnos-dashboard',
  factory: function (require) {
    var React = require('react')
    var jsx = require('react/jsx-runtime')

    function cmpVer(a, b) {
      var pa = String(a || '').replace(/^v/i, '').split(/[.+-]/)
      var pb = String(b || '').replace(/^v/i, '').split(/[.+-]/)
      var n = Math.max(pa.length, pb.length)
      for (var i = 0; i < n; i++) {
        var x = pa[i] || '', y = pb[i] || '', nx = parseInt(x, 10), ny = parseInt(y, 10)
        if (!isNaN(nx) && !isNaN(ny)) { if (nx !== ny) return nx > ny ? 1 : -1 }
        else if (x !== y) {
          var order = ['alpha', 'beta', 'rc']
          var ix = order.findIndex(function (k) { return x.indexOf(k) >= 0 })
          var iy = order.findIndex(function (k) { return y.indexOf(k) >= 0 })
          if (ix >= 0 || iy >= 0) { if (ix !== iy) return ix < 0 ? 1 : iy < 0 ? -1 : ix > iy ? 1 : -1 }
          else return x > y ? 1 : -1
        }
      }
      return 0
    }

    function DashboardTab() {
      var state = React.useState({ src: '', update: null, vh: vh })
      var setState = function (patch) { state[1](function (prev) { return Object.assign({}, prev, patch) }) }
      var src = state[0].src
      var update = state[0].update
      React.useEffect(function () {
        function onResize() {
          var h = Math.max(420, (window.innerHeight || 800) - 120)
          setState({ vh: h })
        }
        window.addEventListener('resize', onResize)
        onResize()
        return function () { window.removeEventListener('resize', onResize) }
      }, [])

      var target = React.useMemo(function () {
        // 走官方 /plugins/fnos-dashboard 路由解析 28001 地址 (网关/直连自适应),
        // 再以 ?embed=1 加载紧凑内嵌模式。
        var base = new URL('plugins/fnos-dashboard', document.baseURI).href
        return fetch(base, { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.text() : '' })
          .then(function (html) {
            var m = html.match(/href="(http:\/\/[^"]+:28001)"/)
            var url = m ? m[1] : base
            return { url: url + '?embed=1', api: url }
          })
          .catch(function () { return { url: base + '?embed=1', api: base } })
      }, [])

      React.useEffect(function () {
        var alive = true
        target.then(function (res) {
          if (!alive) return
          setState({ src: res.url })
          // 新版联动: 轮询 28001 /api/version, 发现项目新版时在 tab 标题与页内提示
          function check() {
            fetch(res.api + '/api/plugin-version', { cache: 'no-store' })
              .then(function (r) { return r.ok ? r.json() : null })
              .then(function (v) {
                if (!alive || !v) return
                var latest = null, tag = ''
                if (v.release) { latest = v.release.replace(/^v/, ''); tag = v.release }
                var cur = v.fpk || ''
                var hasNew = !!(latest && cur && latest !== cur && cmpVer(latest, cur) > 0)
                setState({ update: hasNew ? tag : null })
                try { localStorage.setItem('fnos-dashboard-update', hasNew ? tag : '') } catch (e) {}
              })
              .catch(function () {})
          }
          check()
          var timer = setInterval(check, 300000)
          return function () { alive = false; clearInterval(timer) }
        })
        return function () { alive = false }
      }, [target])

      return jsx.jsx('div', {
        ref: function (el) { rootEl = el },
        style: { display: 'flex', flexDirection: 'column', gap: 6, height: state[0].vh + 'px', minHeight: 420 },
        children: [
          jsx.jsx('div', {
            style: {
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 8, fontSize: 11.5, color: 'var(--dsh-text-secondary, #666)'
            },
            children: [
              jsx.jsx('span', { children: '管理面板 (:28001)' }),
              jsx.jsx('span', {
                style: { display: 'flex', alignItems: 'center', gap: 10 },
                children: [
                  update ? jsx.jsx('a', {
                    href: 'https://github.com/techysy/DeepSeek%E2%80%8B-Harness-fnos/releases',
                    target: '_blank', rel: 'noopener',
                    style: { color: '#ef4444', fontWeight: 600, textDecoration: 'none' },
                    children: '● 发现新版 ' + update
                  }) : null,
                  jsx.jsx('a', {
                    href: 'javascript:void(0)',
                    onClick: function (e) {
                      e.preventDefault()
                      target.then(function (res) { window.open(res.api, '_blank', 'noopener') })
                    },
                    style: { color: 'inherit', textDecoration: 'underline' },
                    children: '独立窗口 ↗'
                  })
                ]
              })
            ]
          }),
          src ? jsx.jsx('iframe', {
            title: 'DeepSeek Harness 管理面板',
            src: src,
            style: {
              flex: 1, width: '100%', minHeight: 400, border: '1px solid var(--dsh-border, #e5e5e5)',
              borderRadius: 10, background: '#fff'
            }
          }) : jsx.jsx('div', { style: { padding: 20, color: 'var(--dsh-text-secondary, #666)' }, children: '正在加载管理面板…' })
        ]
      })
    }

    var NS = 'fnosDashboard'
    var inject = ['slots', 'locale']
    var rootEl = null
    var vh = Math.max(420, (window.innerHeight || 800) - 120)

    function apply(ctx) {
      ctx.effect(function () {
        return ctx.locale.register(NS, {
          zh: { title: '管理面板' },
          en: { title: 'Console' }
        })
      })
      var t = ctx.locale.bind(NS)
      ctx.slots.inject('plugins.tab', function () {
        return ctx.slots.register({
          name: 'plugins.tab',
          id: 'fnos-dashboard',
          label: function () {
            var ver = ''
            try { ver = localStorage.getItem('fnos-dashboard-update') || '' } catch (e) {}
            return t('title') + (ver ? ' ●' : '')
          },
          locale: NS,
          order: 20
        }, DashboardTab)
      })
    }

    return { apply: apply, inject: inject }
  }
})
