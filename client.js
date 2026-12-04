/**
 * Client half of the ComfyUI monitor: a resident live panel docked under the
 * composer (slot `conversation.composer.dock`). Data comes from the Host half
 * through the Host-half HTTP routes (`/api/comfy-monitor/*`), polled once per second while
 * the panel is mounted. No side effects at module scope; styles are inline so
 * unmounting removes them.
 */
window.__ModuleLoader__.load({
  id: 'dsh-comfy-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const POLL_MS = 1000
    const CYAN = '#247bbf'
    const API = '/api/comfy-monitor'

    // Installed-bundle channel: plain fetch to the Host-half webServer routes
    // (same pattern as dsh-qwen-studio; `host.call` is dynamic-sandbox only).
    async function rpc(method, body) {
      const res = await fetch(`${API}/${method}`, {
        method: method === 'toggle' ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json' },
        body: method === 'toggle' ? JSON.stringify(body || {}) : undefined,
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res.json()
    }

    function tempColor(c) {
      if (c == null) return 'rgba(127,127,127,0.8)'
      if (c >= 88) return '#f44336'
      if (c >= 80) return '#ff9800'
      if (c >= 75) return '#ffc107'
      return '#4caf50'
    }

    function Bar({ pct, color }) {
      return h('span', {
        style: {
          display: 'inline-block', width: 54, height: 6, borderRadius: 3,
          background: 'rgba(127,127,127,0.25)', overflow: 'hidden', verticalAlign: 'middle',
        },
      },
        h('span', {
          style: {
            display: 'block', width: Math.max(0, Math.min(100, pct ?? 0)) + '%',
            height: '100%', background: color || CYAN, transition: 'width .4s',
          },
        }))
    }

    function Dot({ color, pulse }) {
      return h('span', {
        title: 'connection',
        style: {
          display: 'inline-block', width: 8, height: 8, borderRadius: '50%',
          background: color, marginRight: 6, flex: '0 0 auto',
          animation: pulse ? 'comfyMonPulse 1s infinite' : 'none',
        },
      })
    }

    function Metric({ label, value, title }) {
      return h('span', { title: title || label, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
        h('span', { style: { opacity: 0.65, fontSize: 11 } }, label),
        h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 600 } }, value))
    }

    function Panel() {
      const [snap, setSnap] = React.useState(null)
      const [fails, setFails] = React.useState(0)
      const alive = React.useRef(true)

      React.useEffect(() => {
        alive.current = true
        const tick = async () => {
          try {
            const s = await rpc('status')
            if (alive.current) { setSnap(s); setFails(0) }
          } catch (err) {
            if (alive.current) setFails((n) => n + 1)
          }
        }
        tick()
        const t = setInterval(tick, POLL_MS)
        return () => { alive.current = false; clearInterval(t) }
      }, [])

      const toggle = async () => {
        try {
          const s = await rpc('toggle', {})
          if (s) setSnap(s)
        } catch (err) {
          console.error('comfy-monitor toggle failed', err)
        }
      }

      const offline = fails >= 3
      const enabled = !!(snap && (snap.switch?.enabled ?? snap.enabled))
      const g0 = snap && snap.gpus && snap.gpus[0]
      const pr = snap && snap.progress
      const wsUp = !!snap && ['open', 'connected'].includes(String((snap.connection && snap.connection.ws) || snap.ws))
      const ram = snap && snap.ram
      const queue = snap && snap.queue

      const row = {
        display: 'flex', alignItems: 'center', gap: 12,
        margin: '0 16px 6px', padding: '5px 12px', borderRadius: 8,
        background: 'rgba(127,127,127,0.08)', fontSize: 12, lineHeight: 1.4,
        userSelect: 'none', overflow: 'hidden', whiteSpace: 'nowrap',
      }
      const btn = {
        marginLeft: 'auto', flex: '0 0 auto', cursor: 'pointer',
        border: '1px solid rgba(127,127,127,0.4)', borderRadius: 6,
        padding: '1px 10px', fontSize: 11, background: 'transparent',
        color: 'inherit', opacity: 0.85,
      }

      if (offline) {
        return h('div', { style: row },
          h(Dot, { color: '#9e9e9e' }),
          h('span', { style: { opacity: 0.6 } }, 'ComfyUI 监控离线（HTTP 不可达）'))
      }

      if (snap && !enabled) {
        return h('div', { style: row },
          h(Dot, { color: '#9e9e9e' }),
          h('span', { style: { opacity: 0.6 } }, 'ComfyUI 监控已关闭'),
          h('button', { style: btn, onClick: toggle, title: '开启实时采样' }, '开启'))
      }

      const children = [
        h(Dot, { color: snap ? (wsUp ? '#4caf50' : '#ff9800') : '#9e9e9e', pulse: snap ? !wsUp : false }),
        h('span', { style: { fontWeight: 700, opacity: 0.75 } }, 'ComfyUI'),
      ]

      if (!snap) {
        children.push(h('span', { style: { opacity: 0.5 } }, '连接中…'))
      } else {
        if (g0 && g0.tempC != null) {
          children.push(h(Metric, {
            label: 'GPU',
            value: h('span', { style: { color: tempColor(g0.tempC), fontWeight: 700 } },
              g0.tempC + '°C'),
            title: 'GPU 温度（≥80 告警 / ≥88 严重）',
          }))
          if (g0.utilPercent != null) {
            children.push(h(Metric, { label: 'util', value: g0.utilPercent + '%' }))
          }
          if (g0.vramUsedPercent != null) {
            children.push(h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
              h('span', { style: { opacity: 0.65, fontSize: 11 } }, 'VRAM'),
              h(Bar, { pct: g0.vramUsedPercent, color: CYAN }),
              h('span', { style: { opacity: 0.6, fontSize: 11, fontVariantNumeric: 'tabular-nums' } },
                (g0.vramUsedGiB != null ? g0.vramUsedGiB + 'G' : g0.vramUsedPercent + '%'))))
          }
        }
        if (snap.cpuPercent != null) {
          children.push(h(Metric, { label: 'CPU', value: snap.cpuPercent + '%' }))
        }
        if (ram && ram.usedPercent != null) {
          children.push(h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
            h('span', { style: { opacity: 0.65, fontSize: 11 } }, 'RAM'),
            h(Bar, { pct: ram.usedPercent, color: CYAN }),
            h('span', { style: { opacity: 0.6, fontSize: 11, fontVariantNumeric: 'tabular-nums' } },
              (ram.usedGiB != null ? ram.usedGiB + 'G' : ram.usedPercent + '%'))))
        }
        const prog = pr
          ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 } },
              h(Bar, { pct: pr.pct, color: '#4caf50' }),
              h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 600 } },
                (pr.pct != null ? pr.pct + '%' : ''),
                pr.node != null ? ' · node ' + pr.node : ''),
              pr.value != null && pr.max != null
                ? h('span', { style: { opacity: 0.55, fontSize: 11 } }, '(' + pr.value + '/' + pr.max + ')')
                : null)
            : queue && (queue.remaining ?? 0) > 0
              ? h('span', { style: { opacity: 0.7 } }, '队列 ' + queue.remaining)
              : h('span', { style: { opacity: 0.45 } }, '空闲')
        children.push(h('span', {
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0,
            paddingLeft: 8, borderLeft: '1px solid rgba(127,127,127,0.25)', overflow: 'hidden',
          },
        }, prog))
      }

      children.push(h('button', { style: btn, onClick: toggle, title: '开/关后台实时采样' },
        snap ? (enabled ? 'ON' : 'OFF') : '—'))

      return h('div', { style: row }, ...children.filter(Boolean))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const removeStyles = (typeof styles !== 'undefined' && styles && styles.insert)
            ? styles.insert('@keyframes comfyMonPulse{0%,100%{opacity:1}50%{opacity:.25}}')
            : () => {}
          ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock', id: 'comfy-monitor', order: 5,
          }, Panel))
          return removeStyles
        }, 'comfy-monitor client panel')
      },
    }
  },
})
