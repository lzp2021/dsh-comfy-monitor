/**
 * ComfyUI monitor plugin for DeepSeek Harness (Host half).
 *
 * Registers one agent tool `comfy_monitor` that toggles a background sampler
 * and reports ComfyUI progress plus CPU / memory / per-GPU utilization and
 * temperature of the user-configured ComfyUI server. All connection settings
 * come from the plugin Config (Settings → Plugins → dsh-comfy-monitor) and are
 * re-resolved on every (re)connect, so edits apply without restarting DSH.
 *
 * @module dsh-comfy-monitor
 */

import z from '@deepseek-ai/schemastery'
import { createMonitor } from './monitor.js'

export const name = 'comfy-monitor'

/** Required services: Tool registry, HTTP routes, request guard. */
export const inject = ['tools', 'webServer', 'connection']

/**
 * Settings-page schema (Settings → Plugins → dsh-comfy-monitor).
 * Defaults here seed the form; the runtime DEFAULTS below remain the fallback,
 * so a fresh install works against a stock 127.0.0.1:8188 ComfyUI.
 */
export const Config = z.object({
  /** ComfyUI base URL (behind a reverse proxy is fine). */
  comfyBase: z.string().default('http://127.0.0.1:8188').description('ComfyUI address, e.g. http://192.168.1.10:8188 (reverse proxy is fine)').volatile(),
  /** Basic Auth user — leave empty when the server has no auth. */
  comfyUser: z.string().default('').description('Optional — leave BOTH user and password empty for a direct, unauthenticated ComfyUI').volatile(),
  /** Basic Auth password. */
  comfyPassword: z.string().default('').role('secret').description('Optional — only needed when your server requires HTTP Basic Auth').volatile(),
  /** Start background sampling as soon as the plugin loads. */
  autoStart: z.boolean().default(true).description('Start background sampling as soon as the plugin loads').volatile(),
  /** Background sampling interval in seconds. */
  intervalSec: z.number().default(5).description('Background sampling interval in seconds (2–120)').volatile(),
  /** GPU temperature warning threshold in °C. */
  tempWarn: z.number().default(80).description('GPU temperature warning threshold in °C').volatile(),
  /** GPU temperature critical threshold in °C. */
  tempCrit: z.number().default(88).description('GPU temperature critical threshold in °C').volatile(),
  /** Upper bound for one watch call in seconds. */
  watchMaxSec: z.number().default(180).description('Upper bound for one watch call in seconds (10–600)').volatile(),
  /** How many snapshots the in-memory ring buffer keeps. */
  historyKeep: z.number().default(360).description('How many snapshots the in-memory ring buffer keeps').volatile(),
})

const DEFAULTS = {
  comfyBase: 'http://127.0.0.1:8188',
  comfyUser: '',
  comfyPassword: '',
  autoStart: true,
  intervalSec: 5,
  tempWarn: 80,
  tempCrit: 88,
  watchMaxSec: 180,
  historyKeep: 360,
}

const description = 'Toggle and read the ComfyUI monitor for the configured server: generation progress, CPU, memory, and per-GPU utilization and temperature (watch GPU temperature closely).'
  + ' Actions: status = one-shot dashboard; toggle = switch the background live sampler on or off (pass enabled, or omit to flip);'
  + ' watch = sample every intervalSec until the running job finishes or maxSeconds elapses, then return the trace;'
  + ' history = last count recorded snapshots. Present the returned numbers compactly and surface any temperature alerts.'

/**
 * Register the monitor tool and own the sampler lifetime.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host composition context.
 * @param {Record<string, unknown>} config - row config from cordis.patch.yml.
 */
export function apply(ctx, config) {
  // Settings-page values may arrive as live values; unwrap once here. The
  // connection target itself is re-resolved per (re)connect inside monitor.js,
  // so host edits apply on the next reconnect without restarting DSH.
  const unwrap = (v) => (v && typeof v === 'object' && 'get' in v ? v.get() : v)
  const incoming = config ?? {}
  const cfg = { ...DEFAULTS }
  for (const key of Object.keys(cfg)) {
    const value = unwrap(incoming[key])
    if (value !== undefined && value !== null && value !== '') cfg[key] = value
  }
  const monitor = createMonitor(cfg)

  ctx.tools.register({
    name: 'comfy_monitor',
    description,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'toggle', 'watch', 'history'],
          description: 'Which monitor operation to run.',
        },
        enabled: { type: 'boolean', description: 'toggle only: target switch state; omit to flip.' },
        maxSeconds: { type: 'number', description: 'watch only: sampling window length, default 60, capped by config.' },
        intervalSec: { type: 'number', description: 'watch only: sampling step, default 3, minimum 2.' },
        count: { type: 'number', description: 'history only: how many recent snapshots to return, default 20.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }],
    },
    timeoutMs: (Number(cfg.watchMaxSec) + 15) * 1000,
    async execute(args, exec) {
      const a = args || {}
      const jsonSafe = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v ?? null)))
      switch (a.action) {
        case 'toggle':
          return jsonSafe(await monitor.toggle(a.enabled))
        case 'watch':
          return jsonSafe(await monitor.watch({ maxSeconds: a.maxSeconds, intervalSec: a.intervalSec, signal: exec?.signal }))
        case 'history':
          return jsonSafe(await monitor.history(a.count))
        case 'status':
        default:
          return jsonSafe(await monitor.status())
      }
    },
  })

  // Client-half channel: the browser panel polls the Host-half webServer
  // routes below (installed-bundle pattern, same as dsh-qwen-studio and
  // dsh-host-open-in-app). `connection.requestRejection` guards the routes.
  const api = '/api/comfy-monitor'
  const safe = (v) => JSON.parse(JSON.stringify(v ?? null))
  const sendJson = (res, status, payload) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  }
  const rejectUnsafe = (req, res) => {
    const rejection = ctx.connection && ctx.connection.requestRejection
      ? ctx.connection.requestRejection(req)
      : undefined
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []
    let n = 0
    req.on('data', (c) => {
      n += c.length
      if (n > 65536) { reject(new Error('body too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${api}/status`,
    handler: async (req, res) => {
      try {
        if (rejectUnsafe(req, res)) return
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only' })
        sendJson(res, 200, safe(await monitor.status()))
      } catch (err) {
        sendJson(res, 500, { error: String((err && err.stack) || err) })
      }
    },
  }), 'comfy-monitor: GET /api/comfy-monitor/status')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${api}/toggle`,
    handler: async (req, res) => {
      try {
        if (rejectUnsafe(req, res)) return
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' })
        let body = {}
        try { body = JSON.parse((await readBody(req)) || '{}') } catch { body = {} }
        sendJson(res, 200, safe(await monitor.toggle(body.enabled)))
      } catch (err) {
        sendJson(res, 500, { error: String((err && err.stack) || err) })
      }
    },
  }), 'comfy-monitor: POST /api/comfy-monitor/toggle')

  ctx.effect(() => {
    if (cfg.autoStart) monitor.start()
    return () => monitor.stop()
  }, 'comfy-monitor sampler')
}
