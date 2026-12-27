window.__ModuleLoader__.load({
  id: '@techysy/dsh-fnos-dashboard',
  factory: function (require) {
    var React = require('react')
    var jsx = require('react/jsx-runtime')

    function DashboardTab() {
      var state = React.useState({ src: '' })
      var setSrc = function (url) { state[1]({ src: url }) }
      var src = state[0].src
      var target = React.useMemo(function () {
        // 走官方 /plugins/fnos-dashboard 路由获取当前入口对应的 28001 面板地址,
        // 避免硬编码 NAS IP 或丢失网关前缀。
        var base = new URL('plugins/fnos-dashboard', document.baseURI).href
        return fetch(base, { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.text() : '' })
          .then(function (html) {
            var m = html.match(/href="(http:\/\/[^"]+:28001)"/)
            return m ? m[1] : base
          })
          .catch(function () { return base })
      }, [])

      React.useEffect(function () {
        var alive = true
        target.then(function (url) { if (alive) setSrc(url) })
        return function () { alive = false }
      }, [target])

      return jsx.jsx('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          height: '100%',
          minHeight: 480,
          padding: '0 0 8px'
        },
        children: [
          jsx.jsx('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              fontSize: 12,
              color: 'var(--dsh-text-secondary, #666)'
            },
            children: [
              jsx.jsx('span', { children: 'DeepSeek Harness 管理面板（独立 :28001 服务）' }),
              jsx.jsx('a', {
                href: 'javascript:void(0)',
                onClick: function (e) {
                  e.preventDefault()
                  target.then(function (url) { window.open(url, '_blank', 'noopener') })
                },
                style: { color: 'inherit', textDecoration: 'underline' },
                children: '在新窗口打开 ↗'
              })
            ]
          }),
          src ? jsx.jsx('iframe', {
            title: 'DeepSeek Harness 管理面板',
            src: src,
            style: {
              flex: 1,
              width: '100%',
              minHeight: 440,
              border: '1px solid var(--dsh-border, #e5e5e5)',
              borderRadius: 12,
              background: '#fff'
            }
          }) : jsx.jsx('div', { style: { padding: 24, color: 'var(--dsh-text-secondary, #666)' }, children: '正在加载管理面板…' })
        ]
      })
    }

    var NS = 'fnosDashboard'
    var inject = ['slots', 'locale']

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
          label: function () { return t('title') },
          locale: NS,
          order: 20
        }, DashboardTab)
      })
    }

    return { apply: apply, inject: inject }
  }
})
