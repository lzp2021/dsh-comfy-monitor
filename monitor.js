/**
 * Pure monitor engine for the ComfyUI server (no DSH imports).
 *
 * Data sources:
 * - ComfyUI WebSocket /ws: `crystools.monitor` (CPU/RAM/GPU util + GPU temperature),
 *   `status` (queue_remaining), `progress` / `executing` / `execution_*` (job progress).
 * - HTTP /queue and /system_stats (fallback when the WebSocket is unavailable).
 */

const clamp = (n, lo, hi, dflt) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return dflt
  return Math.min(hi, Math.max(lo, v))
}

const round1 = (n) => (Number.isFinite(+n) ? Math.round(+n * 10) / 10 : null)
const giB = (bytes) => (Number.isFinite(+bytes) ? Math.round((+bytes / 2 ** 30) * 100) / 100 : null)
const hhmmss = (t) => {
  const d = new Date(t)
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const sleepAbort = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const timer = setTimeout(done, ms)
  function done() {
    clearTimeout(timer)
    signal?.removeEventListener('abort', done)
    resolve()
  }
  signal?.addEventListener('abort', done)
})

export function createMonitor(config) {
  // Re-resolved on every connection so Settings edits apply on reconnect.
  const target = () => {
    const unwrap = (v) => (v && typeof v === 'object' && 'get' in v ? v.get() : v)
    const user = String(unwrap(config.comfyUser) ?? '')
    const pass = String(unwrap(config.comfyPassword) ?? '')
    return {
      base: String(unwrap(config.comfyBase) || '').replace(/\/+$/, ''),
      headers: user === '' && pass === ''
        ? {}
        : { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') },
    }
  }
  // Live config: values may be plain defaults or schemastery volatile refs
  // (objects exposing .get()). Re-read on every use so settings edits apply
  // without restarting the plugin.
  const cfgVal = (key, fb) => {
    const v = config ? config[key] : undefined
    const u = v && typeof v === 'object' && typeof v.get === 'function' ? v.get() : v
    return u === undefined || u === null || u === '' ? fb : u
  }
  const tempWarn = () => clamp(cfgVal('tempWarn', 80), 40, 120, 80)
  const tempCrit = () => clamp(cfgVal('tempCrit', 88), 50, 130, 88)
  const intervalSec = () => clamp(cfgVal('intervalSec', 5), 2, 120, 5)
  const historyKeep = () => Math.round(clamp(cfgVal('historyKeep', 360), 10, 2000, 360))
  const watchMaxSec = () => clamp(cfgVal('watchMaxSec', 180), 10, 600, 180)

  const state = {
    enabled: false,
    startedT: 0,
    ws: null,
    wsState: 'idle',
    lastWsError: '',
    lastStatusQueueRemaining: null,
    queue: null,
    lastQueuePoll: 0,
    lastQueueError: '',
    prompts: new Map(),
    lastStatsPoll: 0,
    runningPrompts: new Set(),
    progress: new Map(),
    lastFinished: null,
    monitor: null,
    monitorT: 0,
    systemStats: null,
    history: [],
    alerts: [],
    alertState: new Map(),
    timer: null,
    pingTimer: null,
    reconnectTimer: null,
    tickBusy: false,
  }

  async function httpJson(path, timeoutMs = 6000) {
    const { base, headers } = target()
    const res = await fetch(base + path, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`)
    return res.json()
  }

  function recordAlert(gpuIndex, temp) {
    const level = temp >= tempCrit() ? 'crit' : temp >= tempWarn() ? 'warn' : null
    if (!level) {
      state.alertState.delete(gpuIndex)
      return
    }
    const prev = state.alertState.get(gpuIndex)
    const now = Date.now()
    if (prev && prev.level === level && now - prev.t < 60_000) return
    state.alertState.set(gpuIndex, { level, t: now })
    state.alerts.push({ t: now, level, gpu: gpuIndex, tempC: temp, threshold: level === 'crit' ? tempCrit() : tempWarn() })
    if (state.alerts.length > 50) state.alerts.splice(0, state.alerts.length - 50)
  }

  function handleWsMessage(msg) {
    const d = msg?.data
    switch (msg?.type) {
      case 'status':
        state.lastStatusQueueRemaining = d?.status?.exec_info?.queue_remaining ?? null
        break
      case 'crystools.monitor': {
        state.monitor = d
        state.monitorT = Date.now()
        const gpus = d?.gpus || []
        for (let i = 0; i < gpus.length; i++) recordAlert(i, Number(gpus[i]?.gpu_temperature))
        break
      }
      case 'progress': {
        const pid = d?.prompt_id || 'unknown'
        const max = Number(d?.max)
        const value = Number(d?.value)
        state.progress.set(pid, {
          value: Number.isFinite(value) ? value : null,
          max: Number.isFinite(max) ? max : null,
          node: d?.node ?? null,
          pct: Number.isFinite(value) && Number.isFinite(max) && max > 0 ? round1((value / max) * 100) : null,
          t: Date.now(),
        })
        break
      }
      case 'executing':
        if (d?.prompt_id) {
          if (d.node === null || d.node === undefined) state.runningPrompts.delete(d.prompt_id)
          else state.runningPrompts.add(d.prompt_id)
        }
        break
      case 'execution_start':
        if (d?.prompt_id) state.runningPrompts.add(d.prompt_id)
        break
      case 'execution_success':
        if (d?.prompt_id) {
          state.runningPrompts.delete(d.prompt_id)
          state.lastFinished = { promptId: d.prompt_id, outcome: 'success', t: Date.now() }
        }
        break
      case 'execution_error':
        if (d?.prompt_id) {
          state.runningPrompts.delete(d.prompt_id)
          state.lastFinished = {
            promptId: d.prompt_id,
            outcome: 'error',
            message: String(d?.exception_message || d?.exception_type || '').slice(0, 200) || null,
            t: Date.now(),
          }
        }
        break
      default:
        break
    }
  }

  function scheduleReconnect(delayMs = 5000) {
    if (!state.enabled || state.reconnectTimer) return
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null
      connectWs()
    }, delayMs)
  }

  function connectWs() {
    if (!state.enabled) return
    const WS = globalThis.WebSocket
    if (typeof WS !== 'function') {
      state.wsState = 'unsupported'
      return
    }
    if (state.ws && (state.ws.readyState === 0 || state.ws.readyState === 1)) return
    let ws
    try {
      const { base, headers } = target()
      ws = new WS(`${base.replace(/^http/, 'ws')}/ws?clientId=dsh-comfy-monitor-${Date.now()}`, { headers })
    } catch (err) {
      state.wsState = 'error'
      state.lastWsError = String(err?.message || err)
      scheduleReconnect()
      return
    }
    state.ws = ws
    state.wsState = 'connecting'
    ws.addEventListener('open', () => {
      state.wsState = 'open'
      state.lastWsError = ''
    })
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return
      try {
        handleWsMessage(JSON.parse(ev.data))
      } catch {
        /* ignore malformed frames */
      }
    })
    ws.addEventListener('error', (ev) => {
      state.lastWsError = String(ev?.message || ev?.error?.message || 'websocket error')
    })
    ws.addEventListener('close', () => {
      if (state.ws !== ws) return
      state.ws = null
      state.wsState = state.enabled ? 'closed(reconnecting)' : 'idle'
      clearInterval(state.pingTimer)
      state.pingTimer = null
      scheduleReconnect()
    })
    state.pingTimer = setInterval(() => {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping' }))
      } catch {
        /* ignore send failures, close event will trigger reconnect */
      }
    }, 20_000)
  }

  function closeWs() {
    clearInterval(state.pingTimer)
    state.pingTimer = null
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = null
    const ws = state.ws
    state.ws = null
    state.wsState = 'idle'
    if (ws) {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
  }

  async function fallbackStats() {
    const now = Date.now()
    if (state.systemStats && now - state.lastStatsPoll < 10_000) return state.systemStats
    try {
      const s = await httpJson('/system_stats', 6000)
      state.lastStatsPoll = now
      const sys = s?.system || {}
      const dev = (s?.devices || [])[0] || {}
      state.systemStats = {
        comfyVersion: sys.comfyui_version ?? null,
        python: sys.python_version ? String(sys.python_version).split('|')[0].trim() : null,
        torch: sys.pytorch_version ?? null,
        deviceName: dev.name ?? null,
        ramTotalGiB: giB(sys.ram_total),
        ramFreeGiB: giB(sys.ram_free),
        vramTotalGiB: giB(dev.vram_total),
        vramFreeGiB: giB(dev.vram_free),
      }
    } catch (err) {
      state.lastStatsPoll = now - 5_000
      state.lastQueueError = String(err?.message || err)
    }
    return state.systemStats
  }

  async function snapshot(freshQueue = false) {
    const now = Date.now()
    if (freshQueue || now - state.lastQueuePoll > intervalSec() * 1000) {
      state.lastQueuePoll = now
      try {
        const q = await httpJson('/queue', 6000)
        const runningIds = (q.queue_running || [])
          .map((e) => (Array.isArray(e) ? e[1] : e?.prompt_id))
          .filter(Boolean)
        state.queue = { running: runningIds, pending: (q.queue_pending || []).length }
        for (const id of runningIds) state.runningPrompts.add(id)
      } catch (err) {
        state.lastQueueError = String(err?.message || err)
      }
    }

    // Prompt lifecycle via /history/{pid}: the entry appears only after execution
    // ends, so this detects completion even for browser-queued prompts whose
    // execution WS events are sid-targeted to the queuing client.
    for (const pid of state.queue ? state.queue.running : []) {
      if (!state.prompts.has(pid)) state.prompts.set(pid, { startedT: now })
    }
    for (const pid of [...state.prompts.keys()]) {
      const info = state.prompts.get(pid)
      if (info.finishedT) continue
      const stillRunning = state.queue ? state.queue.running.includes(pid) : false
      if (!stillRunning && info.lastCheck && now - info.lastCheck < 3000) continue
      info.lastCheck = now
      try {
        const h = await httpJson(`/history/${pid}`, 6000)
        const entry = h?.[pid]
        if (!entry) continue
        const msgs = entry.status?.messages || []
        const execErr = msgs.find((m) => m?.[0] === 'execution_error')?.[1]
        info.finishedT = now
        info.statusStr = entry.status?.status_str || (execErr ? 'error' : 'success')
        info.outputsCount = Object.keys(entry.outputs || {}).length
        info.durationSec = Math.round((info.finishedT - info.startedT) / 100) / 10
        state.runningPrompts.delete(pid)
        state.lastFinished = {
          promptId: pid,
          outcome: execErr || entry.status?.status_str === 'error' ? 'error' : 'success',
          durationSec: info.durationSec,
          outputs: info.outputsCount,
          message: execErr
            ? String(execErr?.exception_message || execErr?.exception_type || '').slice(0, 200) || null
            : null,
          t: info.finishedT,
        }
      } catch {
        /* transient history poll failure; retry next tick */
      }
    }
    const queue = state.queue
    const running = queue ? queue.running : [...state.runningPrompts]
    const m = state.monitor
    let fallback = null
    if (!m) fallback = await fallbackStats()

    let progress = null
    for (const pid of running) {
      const p = state.progress.get(pid)
      if (p && (!progress || p.t > progress.t)) progress = { promptId: pid, ...p }
    }

    const remaining = state.lastStatusQueueRemaining
      ?? (queue ? running.length + (queue.pending || 0) : null)

    return {
      t: now,
      enabled: state.enabled,
      ws: state.wsState,
      source: m ? 'crystools-ws' : fallback ? 'http-fallback' : 'none',
      queue: {
        remaining,
        running,
        pending: queue ? queue.pending : null,
      },
      runningDetail: (queue ? queue.running : []).map((pid) => {
        const info = state.prompts.get(pid) || {}
        return {
          promptId: pid,
          startedT: info.startedT || null,
          elapsedSec: info.startedT ? Math.round((now - info.startedT) / 1000) : null,
        }
      }),
      progress,
      cpuPercent: m ? round1(m.cpu_utilization) : null,
      ram: m
        ? { usedPercent: round1(m.ram_used_percent), usedGiB: giB(m.ram_used), totalGiB: giB(m.ram_total) }
        : fallback
          ? {
              usedPercent: fallback.ramTotalGiB
                ? round1(((fallback.ramTotalGiB - (fallback.ramFreeGiB ?? 0)) / fallback.ramTotalGiB) * 100)
                : null,
              usedGiB: fallback.ramTotalGiB != null && fallback.ramFreeGiB != null
                ? round1(fallback.ramTotalGiB - fallback.ramFreeGiB)
                : null,
              totalGiB: fallback.ramTotalGiB,
            }
          : null,
      gpus: m
        ? (m.gpus || []).map((g, i) => ({
            index: i,
            utilPercent: round1(g.gpu_utilization),
            tempC: Number.isFinite(+g.gpu_temperature) ? +g.gpu_temperature : null,
            vramUsedPercent: round1(g.vram_used_percent),
            vramUsedGiB: giB(g.vram_used),
            vramTotalGiB: giB(g.vram_total),
          }))
        : fallback && fallback.vramTotalGiB != null
          ? [{
              index: 0,
              utilPercent: null,
              tempC: null,
              vramUsedPercent: fallback.vramFreeGiB != null && fallback.vramTotalGiB > 0
                ? round1(((fallback.vramTotalGiB - fallback.vramFreeGiB) / fallback.vramTotalGiB) * 100)
                : null,
              vramUsedGiB: fallback.vramFreeGiB != null ? round1(fallback.vramTotalGiB - fallback.vramFreeGiB) : null,
              vramTotalGiB: fallback.vramTotalGiB,
            }]
          : null,
      comfy: fallback
        ? { version: fallback.comfyVersion, torch: fallback.torch, device: fallback.deviceName }
        : null,
      lastFinished: state.lastFinished,
      errors: [
        state.lastWsError ? `ws: ${state.lastWsError}` : null,
        state.lastQueueError ? `http: ${state.lastQueueError}` : null,
      ].filter(Boolean),
    }
  }

  function compactSample(snap) {
    const s = hhmmss(snap.t)
    return {
      t: s,
      cpu: snap.cpuPercent,
      ram: snap.ram?.usedPercent ?? null,
      gpu: (snap.gpus || []).map((g) => ({ util: g.utilPercent, temp: g.tempC, vram: g.vramUsedPercent })),
      queue: snap.queue?.remaining ?? null,
      pct: snap.progress?.pct ?? null,
      node: snap.progress?.node ?? null,
      runSec: snap.runningDetail?.[0]?.elapsedSec ?? null,
    }
  }

  function pushHistory(snap) {
    state.history.push(compactSample(snap))
    if (state.history.length > historyKeep()) state.history.splice(0, state.history.length - historyKeep())
  }

  async function tick() {
    if (!state.enabled || state.tickBusy) return
    state.tickBusy = true
    try {
      // Volatile settings may change at runtime: re-arm the sampler timer when
      // the interval changes, and reconnect the WS when the target moves.
      const wantIv = intervalSec() * 1000
      if (state.timerIv !== wantIv) startTimer()
      const t = target()
      if (state.connectedBase && state.connectedBase !== t.base) {
        closeWs()
        connectWs()
      }
      state.connectedBase = t.base
      pushHistory(await snapshot(true))
    } catch {
      /* snapshot already records its own errors */
    } finally {
      state.tickBusy = false
    }
  }

  function startTimer() {
    clearInterval(state.timer)
    const iv = intervalSec() * 1000
    state.timerIv = iv
    state.timer = setInterval(() => void tick(), iv)
  }

  function start() {
    if (state.enabled) return
    state.enabled = true
    state.startedT = Date.now()
    connectWs()
    startTimer()
    void tick()
  }

  function stop() {
    if (!state.enabled) return
    state.enabled = false
    clearInterval(state.timer)
    state.timer = null
    closeWs()
    state.wsState = 'idle'
  }

  async function toggle(target) {
    const want = typeof target === 'boolean' ? target : !state.enabled
    if (want) start()
    else stop()
    return snapshot(true)
  }

  function trends(windowMs = 5 * 60_000) {
    const cutoff = Date.now() - windowMs
    const recent = state.history.filter((h) => {
      const today = new Date()
      const [hh, mm, ss] = String(h.t).split(':').map(Number)
      const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hh || 0, mm || 0, ss || 0).getTime()
      return dt >= cutoff
    })
    if (!recent.length) return null
    const temps = recent.flatMap((h) => (h.gpu || []).map((g) => g.temp).filter((v) => v != null))
    const cpus = recent.map((h) => h.cpu).filter((v) => v != null)
    return {
      windowMinutes: Math.round(windowMs / 60_000),
      samples: recent.length,
      gpuTempMin: temps.length ? Math.min(...temps) : null,
      gpuTempMax: temps.length ? Math.max(...temps) : null,
      cpuMax: cpus.length ? Math.max(...cpus) : null,
    }
  }

  async function status() {
    const snap = await snapshot(true)
    return {
      switch: { enabled: state.enabled, onSince: state.enabled ? hhmmss(state.startedT) : null },
      connection: { ws: state.wsState, base: target().base, lastWsError: state.lastWsError || null },
      source: snap.source,
      queue: snap.queue,
      progress: snap.progress,
      cpuPercent: snap.cpuPercent,
      ram: snap.ram,
      gpus: snap.gpus,
      comfy: snap.comfy,
      trends: trends(),
      recentAlerts: state.alerts.slice(-5),
      lastFinished: snap.lastFinished,
      runningDetail: snap.runningDetail,
      errors: snap.errors,
      note: !state.enabled
        ? 'Monitor switch is OFF: showing one-shot HTTP data only (no live CPU/GPU temperature). Use toggle to enable live sampling.'
        : snap.source === 'http-fallback'
          ? 'WebSocket data unavailable: no live CPU/GPU temperature. Check server connectivity; will keep retrying.'
          : (snap.queue?.running?.length && !snap.progress)
            ? 'Job running. Progress % is unavailable for prompts queued by another client: this ComfyUI sends execution events only to the queuing client. Metrics, GPU temperature, elapsed time and completion detection (via /history polling) are unaffected.'
            : null,
    }
  }

  async function watch(opts = {}) {
    const wCap = watchMaxSec()
    const stepSec = clamp(opts.intervalSec, 2, 30, 3)
    const maxSec = clamp(opts.maxSeconds, 5, wCap, Math.min(60, wCap))
    const samples = []
    const started = Date.now()
    const hadRunningAtStart = state.runningPrompts.size > 0
    let finished = false
    while (Date.now() - started < maxSec * 1000) {
      const snap = await snapshot(true)
      samples.push(compactSample(snap))
      const runningNow = state.runningPrompts.size > 0
      const finishedDuringWatch = state.lastFinished && state.lastFinished.t > started
      if (finishedDuringWatch || (hadRunningAtStart && !runningNow)) {
        finished = true
        break
      }
      if (!hadRunningAtStart && !runningNow && samples.length >= 3) break
      await sleepAbort(stepSec * 1000, opts.signal)
      if (opts.signal?.aborted) break
    }
    const alertsDuring = state.alerts.filter((a) => a.t >= started)
    const peakTemp = Math.max(-1, ...samples.flatMap((s) => (s.gpu || []).map((g) => g.temp ?? -1)))
    return {
      windowSec: Math.round((Date.now() - started) / 100) / 10,
      finished,
      runningAtStart: hadRunningAtStart,
      samplesCount: samples.length,
      samples: samples.slice(-60),
      summary: {
        peakGpuTempC: peakTemp >= 0 ? peakTemp : null,
        finalProgressPct: samples.length ? samples[samples.length - 1].pct : null,
        alerts: alertsDuring,
      },
    }
  }

  function history(count = 20) {
    const n = Math.round(clamp(count, 1, historyKeep(), 20))
    return { total: state.history.length, items: state.history.slice(-n) }
  }

  return {
    start,
    stop,
    toggle,
    status,
    watch,
    history,
    snapshot,
    get enabled() {
      return state.enabled
    },
  }
}
