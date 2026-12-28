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

      // 左对齐贴左边缘: dsh 插件页 .tabPanel 默认 max-width=1000px + margin-inline:auto,
      // 会把内嵌窗口夹在中间留白。挂载期间把外层 tabPanel 拉满并左对齐, 卸载时恢复原样式。
      React.useEffect(function () {
        function findTabPanel() {
          if (!rootEl || !rootEl.parentElement) return null
          var p = rootEl.parentElement
          for (var i = 0; i < 4 && p; i++) {
            if (p.classList && Array.from(p.classList).some(function (c) { return /tabPanel/.test(c) })) return p
            p = p.parentElement
          }
          return null
        }
        var panel = findTabPanel()
        var saved = null
        if (panel) {
          saved = { maxWidth: panel.style.maxWidth, margin: panel.style.margin, marginLeft: panel.style.marginLeft, marginRight: panel.style.marginRight, alignSelf: panel.style.alignSelf, width: panel.style.width }
          panel.style.maxWidth = 'none'
          panel.style.width = '100%'
          panel.style.margin = '0'
          panel.style.marginLeft = '0'
          panel.style.marginRight = '0'
          panel.style.alignSelf = 'flex-start'
        }
        return function () {
          if (panel && saved) {
            panel.style.maxWidth = saved.maxWidth
            panel.style.margin = saved.margin
            panel.style.marginLeft = saved.marginLeft
            panel.style.marginRight = saved.marginRight
            panel.style.alignSelf = saved.alignSelf
            panel.style.width = saved.width
          }
        }
      }, [])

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
                    href: 'https://github.com/techysy/DeepSeek-Harness-fnos/releases',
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
                    style: { color: 'inherit', textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: 4 },
                    children: [
                      jsx.jsx('span', { children: '独立窗口' }, 'label'),
                      jsx.jsxs('svg', {
                        viewBox: '0 0 24 24', width: 12, height: 12, fill: 'none', stroke: 'currentColor',
                        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
                        children: [
                          jsx.jsx('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }, 'p'),
                          jsx.jsx('polyline', { points: '15 3 21 3 21 9' }, 'pl'),
                          jsx.jsx('line', { x1: 10, y1: 14, x2: 21, y2: 3 }, 'l')
                        ]
                      }, 'ic')
                    ]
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
