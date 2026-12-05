/**
 * Client half of the ComfyUI monitor: a resident live panel docked under the
 * composer (slot `conversation.composer.dock`). Data comes from the Host half
 * through the Host-half HTTP routes (`/api/comfy-monitor/*`), polled once per
 * second while the panel is mounted. A gear button opens an inline settings
 * dialog that reads/saves plugin configuration through
 * `/api/comfy-monitor/config` (host side persists via configEditor; volatile
 * fields apply in place, no restart). No side effects at module scope; styles
 * are inline so unmounting removes them.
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
      const hasBody = body !== undefined
      const res = await fetch(`${API}/${method}`, {
        method: hasBody ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json' },
        body: hasBody ? JSON.stringify(body || {}) : undefined,
      })
      if (!res.ok) {
        let detail = 'HTTP ' + res.status
        try {
          const j = await res.json()
          if (j && j.error) detail = j.error
        } catch { /* keep status-code detail */ }
        throw new Error(detail)
      }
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

    function SettingsDialog({ onClose, onSaved }) {
      const [form, setForm] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        ;(async () => {
          try {
            const f = await rpc('config')
            if (alive) setForm(f)
          } catch (err) {
            if (alive) setMsg({ kind: 'err', text: '读取配置失败: ' + err.message })
          }
        })()
        return () => { alive = false }
      }, [])

      React.useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

      const save = async () => {
        if (!form) return
        setBusy(true)
        setMsg(null)
        try {
          await rpc('config', {
            comfyBase: form.comfyBase,
            comfyUser: form.comfyUser,
            comfyPassword: form.comfyPassword,
            intervalSec: Number(form.intervalSec),
            tempWarn: Number(form.tempWarn),
            tempCrit: Number(form.tempCrit),
          })
          setMsg({ kind: 'ok', text: '已保存，设置即时生效' })
          if (onSaved) onSaved()
          setTimeout(() => { onClose() }, 900)
        } catch (err) {
          setMsg({ kind: 'err', text: '保存失败: ' + err.message })
        } finally {
          setBusy(false)
        }
      }

      const backdrop = {
        position: 'fixed', inset: 0, zIndex: 10000,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }
      const card = {
        width: 360, maxWidth: '92vw', maxHeight: '80vh', overflow: 'auto',
        background: 'rgba(28,32,40,0.97)', color: '#e8eaed',
        borderRadius: 10, padding: '14px 16px', fontSize: 12,
        boxShadow: '0 8px 30px rgba(0,0,0,0.5)', lineHeight: 1.5,
      }
      const input = {
        width: '100%', boxSizing: 'border-box', padding: '4px 8px',
        borderRadius: 6, border: '1px solid rgba(127,127,127,0.45)',
        background: 'rgba(127,127,127,0.12)', color: '#e8eaed', fontSize: 12,
        outline: 'none',
      }
      const fieldRow = { marginTop: 10 }
      const hint = { fontSize: 10, opacity: 0.55, marginTop: 2 }
      const btnRow = { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }
      const button = {
        cursor: 'pointer', border: '1px solid rgba(127,127,127,0.45)',
        borderRadius: 6, padding: '4px 14px', fontSize: 12,
        background: 'transparent', color: '#e8eaed',
      }
      const primary = { ...button, background: '#247bbf', borderColor: '#247bbf', color: '#fff' }

      const F = (label, key, opts = {}) => h('div', { style: fieldRow },
        h('div', { style: { fontWeight: 600 } }, label),
        h('input', {
          style: input, value: form[key] ?? '', onChange: set(key),
          type: opts.type || 'text', placeholder: opts.placeholder || '',
          disabled: busy,
        }),
        opts.hint ? h('div', { style: hint }, opts.hint) : null)

      return h('div', {
        style: backdrop,
        onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() },
      },
        h('div', { style: card },
          h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 2 } }, 'ComfyUI 监控设置'),
          h('div', { style: hint }, '保存在 DSH 配置中，即时生效，无需重启'),
          !form && !msg
            ? h('div', { style: { opacity: 0.6, marginTop: 14 } }, '读取配置中…')
            : null,
          form ? [
            F('服务地址', 'comfyBase', { placeholder: 'http://192.168.1.10:8188', hint: 'ComfyUI 或其反代地址，http(s):// 开头' }),
            F('用户名（可选）', 'comfyUser', { hint: '仅当服务器需要 HTTP Basic Auth 时填写' }),
            F('密码（可选）', 'comfyPassword', { type: 'password' }),
            F('采样间隔（秒）', 'intervalSec', { type: 'number', hint: '2–120，默认 5' }),
            F('GPU 温度告警（°C）', 'tempWarn', { type: 'number', hint: '40–120，默认 80，达到后橙色提醒' }),
            F('GPU 温度严重（°C）', 'tempCrit', { type: 'number', hint: '50–130，默认 88，达到后红色告警' }),
          ] : null,
          msg ? h('div', {
            style: {
              marginTop: 10, padding: '6px 10px', borderRadius: 6, fontSize: 11,
              background: msg.kind === 'ok' ? 'rgba(76,175,80,0.15)' : 'rgba(244,67,54,0.15)',
              color: msg.kind === 'ok' ? '#7bd47f' : '#ff8a80',
            },
          }, msg.text) : null,
          h('div', { style: btnRow },
            h('button', { style: button, onClick: onClose, disabled: busy }, '取消'),
            h('button', { style: primary, onClick: save, disabled: busy || !form }, busy ? '保存中…' : '保存'))))
    }

    function Panel() {
      const [snap, setSnap] = React.useState(null)
      const [fails, setFails] = React.useState(0)
      const [settingsOpen, setSettingsOpen] = React.useState(false)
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
        flex: '0 0 auto', cursor: 'pointer',
        border: '1px solid rgba(127,127,127,0.4)', borderRadius: 6,
        padding: '1px 10px', fontSize: 11, background: 'transparent',
        color: 'inherit', opacity: 0.85,
      }
      const gearBtn = { ...btn, marginLeft: 'auto', padding: '1px 7px', fontSize: 13, lineHeight: 1.2 }
      const rightBtn = { ...btn, marginLeft: 6 }

      let rowEl
      if (offline) {
        rowEl = h('div', { style: row },
          h(Dot, { color: '#9e9e9e' }),
          h('span', { style: { opacity: 0.6 } }, 'ComfyUI 监控离线（HTTP 不可达）'),
          h('button', { style: gearBtn, onClick: () => setSettingsOpen(true), title: '监控设置' }, '⚙'))
      } else if (snap && !enabled) {
        rowEl = h('div', { style: row },
          h(Dot, { color: '#9e9e9e' }),
          h('span', { style: { opacity: 0.6 } }, 'ComfyUI 监控已关闭'),
          h('button', { style: btn, onClick: toggle, title: '开启实时采样' }, '开启'),
          h('button', { style: rightBtn, onClick: () => setSettingsOpen(true), title: '监控设置' }, '⚙'))
      } else {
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

        children.push(h('button', { style: gearBtn, onClick: () => setSettingsOpen(true), title: '监控设置' }, '⚙'))
        children.push(h('button', { style: rightBtn, onClick: toggle, title: '开/关后台实时采样' },
          snap ? (enabled ? 'ON' : 'OFF') : '—'))
        rowEl = h('div', { style: row }, ...children.filter(Boolean))
      }

      return h(React.Fragment, null,
        rowEl,
        settingsOpen ? h(SettingsDialog, {
          onClose: () => setSettingsOpen(false),
          onSaved: () => { /* next 1s poll picks up the new status */ },
        }) : null)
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
