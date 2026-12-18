
/**
 * dsh-go-phone — DSH 端「手机桥」。
 *
 * 手机（DSH Go App / LSPosed 模块）主动连上 <自定义 ws 地址>?token=<配对码> 后，
 * 电脑上的 agent 可用 phone_exec 在手机上以 root 执行命令，并用
 * phone_status 查看连接与审计概况。协议是 JSON 文本帧，一行一条。
 *
 * 设计取舍（策略 B）：
 * - 默认免确认：命令直接执行，不弹手机确认框；
 * - 可审计：电脑端把每次调用追加到 dsh-go-phone-audit.jsonl，手机端另有本地审计；
 * - 一键断开：App 侧有断开开关，电脑侧断开后不再重连；
 * - 配对：URL 里的 token 必须与配置一致，手机侧也要填同一个配对码。
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createSocket as createUdpSocket } from 'node:dgram'
import { createServer as createHttpServer, request as createHttpRequest } from 'node:http'
import { connect as createNetConnection, createServer as createNetServer } from 'node:net'
import { homedir, networkInterfaces } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'dsh-go-phone'
export const inject = ['webServer', 'tools', 'connection']

const HOME_CONFIG_DIR = join(homedir(), '.dsh')
const DEFAULT_CONFIG = join(HOME_CONFIG_DIR, 'dsh-go-phone.json')
const DEFAULT_AUDIT = join(HOME_CONFIG_DIR, 'dsh-go-phone-audit.jsonl')

/**
 * DSH ships ws inside its own installation; a profile-installed plugin cannot rely on
 * Node's resolver finding it. Walk the host's entry point and cwd so the package works
 * on any machine, not just this checkout.
 */
function resolveWsModule() {
  const candidates = []
  const addRoot = (root) => {
    let path = resolve(root)
    for (let depth = 0; depth < 8; depth += 1) {
      candidates.push(join(path, 'node_modules', 'ws', 'index.js'))
      const parent = dirname(path)
      if (parent === path) break
      path = parent
    }
  }
  if (typeof process.env.DSH_WS_MODULE === 'string' && process.env.DSH_WS_MODULE.length > 0) {
    candidates.unshift(process.env.DSH_WS_MODULE)
  }
  for (const arg of process.argv.slice(1)) {
    if (typeof arg === 'string' && arg.length > 0 && !arg.startsWith('-')) addRoot(arg)
  }
  addRoot(process.cwd())
  addRoot(dirname(fileURLToPath(import.meta.url)))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  try { return createRequire(import.meta.url).resolve('ws') } catch {}
  throw new Error('[dsh-go-phone] cannot find the ws module; set DSH_WS_MODULE to its index.js')
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest()
}

function tokenMatches(expected, actual) {
  if (typeof expected !== 'string' || expected.length === 0) return false
  if (typeof actual !== 'string' || actual.length === 0) return false
  try { return timingSafeEqual(digest(expected), digest(actual)) } catch { return false }
}

function queryParam(req, name) {
  try { return new URL(req.url ?? '/', 'http://phone.invalid').searchParams.get(name) } catch { return null }
}

function textResult(text) {
  return [{ type: 'text', text }]
}

function applyInner(ctx, config = {}) {
  const configFile = typeof config.configFile === 'string' && config.configFile.length > 0
    ? config.configFile
    : DEFAULT_CONFIG
  function readStoredConfig() {
    try {
      const parsed = JSON.parse(readFileSync(configFile, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch { return {} }
  }
  function storedToken() {
    const value = readStoredConfig().token
    return typeof value === 'string' && value.length > 0 ? value : null
  }
  let token = storedToken() ?? (typeof config.token === 'string' && config.token.length > 0 ? config.token : '')
  // 对外 WS 地址：不写死任何域名。用户填自己手机能访问到的地址（反代/公网/局域网都行）。
  let publicEndpoint = (() => {
    const fromFile = readStoredConfig().publicEndpoint
    if (typeof fromFile === 'string' && fromFile.trim().length > 0) return fromFile.trim()
    if (typeof config.publicEndpoint === 'string' && config.publicEndpoint.trim().length > 0) return config.publicEndpoint.trim()
    return ''
  })()
  const auditFile = typeof config.auditFile === 'string' ? config.auditFile : DEFAULT_AUDIT
  if (token.length === 0) {
    // Zero-config install: make a pairing code on first start instead of shipping a
    // personal secret in the published patch file.
    token = randomBytes(18).toString('base64url')
    try {
      persistToken(token)
      console.info('[dsh-go-phone] generated pairing code in', configFile)
    } catch (error) {
      console.warn('[dsh-go-phone] could not save the generated pairing code:', error?.message ?? error)
    }
  }

  /** @type {Set<any>} */
  const sockets = new Set()

  // ── 局域网 WS 入口 ────────────────────────────────────────────────────────
  // DSH Web 默认只监听 127.0.0.1 并校验 Host。这里按需在 0.0.0.0 上起一个小型
  // 反向代理（默认端口 33513），只代理手机桥相关的 HTTP / WS 路径并改写
  // Host/Origin，让同一局域网里的手机能直接连
  // ws://<电脑局域网 IP>:<lanPort>/dsh-go/phone，不需要改 DSH 配置或重启。
  const DEFAULT_LAN_PORT = 33513
  const LAN_PROXY_PATHS = new Set(['/dsh-go/phone', '/dsh-go/phone/download', '/dsh-go/phone/status'])
  const LAN_IFACE_SKIP = /^(lo|virbr|docker|br-|veth|vmnet|vboxnet|tun|tap|wg|tailscale|zt|utun|clash|mihomo|meta|flclash)/i
  const initialLanConfig = readStoredConfig()
  const initialLanPort = Number(initialLanConfig.lanPort)
  const initialLanTarget = Number(initialLanConfig.lanTargetPort)
  const lanBridge = {
    enabled: initialLanConfig.lanEnabled === true,
    server: null,
    port: null,
    targetPort: null,
    portPref: Number.isInteger(initialLanPort) && initialLanPort > 0 && initialLanPort <= 65535 ? initialLanPort : DEFAULT_LAN_PORT,
    targetHint: Number.isInteger(initialLanTarget) && initialLanTarget > 0 && initialLanTarget <= 65535 ? initialLanTarget : null,
    error: null,
    sockets: new Set(),
    lastAutoAttempt: 0,
  }
  // 热重载时旧实例可能还没释放监听；先关掉孤儿 server，避免新实例被迫换端口。
  const orphanLan = globalThis.__dshGoPhoneLanProxy
  if (orphanLan && orphanLan.server) {
    for (const sock of orphanLan.sockets ?? []) { try { sock.destroy() } catch {} }
    try { orphanLan.server.close() } catch {}
    globalThis.__dshGoPhoneLanProxy = null
  }
  let lanQueue = Promise.resolve()
  let lanAutoInFlight = false

  function lanSerial(fn) {
    const run = lanQueue.then(fn, fn)
    lanQueue = run.then(() => {}, () => {})
    return run
  }

  function localPortOf(req) {
    const port = req?.socket?.localPort
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
  }

  function lanAddressList(port) {
    const list = []
    let ifaces = {}
    try { ifaces = networkInterfaces() } catch {}
    const isPrivate = (ip) => {
      const p = ip.split('.').map(Number)
      if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
      return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
    }
    const rank = (name) => /^(wl|wlan|wlp)/i.test(name) ? 0 : /^(en|eth|end)/i.test(name) ? 1 : 2
    // Linux 容器/虚拟机常以 veth 对（名字任意）接入宿主网络；其 iflink 指向另一个
    // 命名空间里的网卡（ifindex != iflink），局域网里的手机无法访问，不能当成候选地址。
    const isVethPeer = (name) => {
      try {
        const ifindex = Number(readFileSync('/sys/class/net/' + name + '/ifindex', 'utf8').trim())
        const iflink = Number(readFileSync('/sys/class/net/' + name + '/iflink', 'utf8').trim())
        return Number.isInteger(ifindex) && Number.isInteger(iflink) && ifindex !== iflink
      } catch { return false }
    }
    for (const [name, entries] of Object.entries(ifaces)) {
      if (LAN_IFACE_SKIP.test(name) || isVethPeer(name)) continue
      for (const entry of entries ?? []) {
        if (!entry || entry.internal) continue
        if (entry.family !== 'IPv4' && entry.family !== 4) continue
        const address = String(entry.address ?? '')
        if (!isPrivate(address)) continue
        if (list.some((item) => item.address === address)) continue
        list.push({ interface: name, address })
      }
    }
    list.sort((a, b) => rank(a.interface) - rank(b.interface) || a.interface.localeCompare(b.interface) || a.address.localeCompare(b.address))
    return list.map((item) => ({ ...item, url: 'ws://' + item.address + ':' + port + '/dsh-go/phone' }))
  }

  function lanSnapshot() {
    const running = lanBridge.server !== null && lanBridge.port !== null
    const entries = running ? lanAddressList(lanBridge.port) : []
    return {
      enabled: lanBridge.enabled === true,
      running,
      port: running ? lanBridge.port : null,
      urls: entries.map((item) => item.url),
      addresses: entries,
      primaryUrl: entries.length > 0 ? entries[0].url : null,
      error: lanBridge.error || null,
    }
  }

  function rewriteProxyHeaders(req, upstreamPort) {
    const headers = { ...req.headers }
    headers.host = '127.0.0.1:' + upstreamPort
    if (typeof headers.origin === 'string' && headers.origin.length > 0) headers.origin = 'http://127.0.0.1:' + upstreamPort
    if (typeof headers.referer === 'string' && headers.referer.length > 0) {
      try {
        const ref = new URL(headers.referer)
        ref.protocol = 'http:'
        ref.host = '127.0.0.1:' + upstreamPort
        headers.referer = ref.toString()
      } catch {}
    }
    const remote = req.socket?.remoteAddress
    if (typeof remote === 'string' && remote.length > 0) headers['x-forwarded-for'] = remote
    headers['x-forwarded-proto'] = 'http'
    return headers
  }

  function handleLanHttpRequest(req, res, upstreamPort) {
    let pathname = ''
    try { pathname = new URL(req.url ?? '/', 'http://phone.invalid').pathname } catch { res.writeHead(400).end(); return }
    if (!LAN_PROXY_PATHS.has(pathname)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const upstream = createHttpRequest({
      host: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers: rewriteProxyHeaders(req, upstreamPort),
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
      upstreamRes.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      try { res.end('bad gateway') } catch {}
    })
    req.on('aborted', () => { try { upstream.destroy() } catch {} })
    res.on('close', () => { try { upstream.destroy() } catch {} })
    req.pipe(upstream)
  }

  function handleLanUpgradeRequest(req, socket, head, upstreamPort) {
    let pathname = ''
    try { pathname = new URL(req.url ?? '/', 'http://phone.invalid').pathname } catch { socket.destroy(); return }
    if (pathname !== '/dsh-go/phone') { socket.destroy(); return }
    const rawHeaders = Array.isArray(req.rawHeaders) ? req.rawHeaders : []
    const lines = ['GET ' + (req.url ?? '/') + ' HTTP/1.1']
    let hasForwardedFor = false
    for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
      const key = rawHeaders[i]
      let value = rawHeaders[i + 1]
      const lower = key.toLowerCase()
      if (lower === 'host') value = '127.0.0.1:' + upstreamPort
      else if (lower === 'origin') value = 'http://127.0.0.1:' + upstreamPort
      else if (lower === 'x-forwarded-for') { hasForwardedFor = true; value = value + ', ' + (req.socket?.remoteAddress ?? '') }
      lines.push(key + ': ' + value)
    }
    if (!hasForwardedFor) lines.push('X-Forwarded-For: ' + (req.socket?.remoteAddress ?? ''))
    lines.push('X-Forwarded-Proto: http')
    const raw = lines.join('\r\n') + '\r\n\r\n'
    const upstream = createNetConnection({ host: '127.0.0.1', port: upstreamPort })
    const track = (sock) => {
      lanBridge.sockets.add(sock)
      sock.on('close', () => lanBridge.sockets.delete(sock))
    }
    track(socket)
    track(upstream)
    upstream.on('connect', () => {
      upstream.write(raw)
      if (head && head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => { try { socket.destroy() } catch {} })
    upstream.on('close', () => { try { socket.destroy() } catch {} })
    socket.on('error', () => { try { upstream.destroy() } catch {} })
    socket.on('close', () => { try { upstream.destroy() } catch {} })
  }

  function listenLanOnce(server, port) {
    return new Promise((resolve, reject) => {
      const onError = (error) => { server.off('listening', onListening); reject(error) }
      const onListening = () => { server.off('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen({ host: '0.0.0.0', port })
    })
  }

  function makeLanServer(targetPort) {
    const server = createHttpServer((req, res) => handleLanHttpRequest(req, res, targetPort))
    server.on('connection', (sock) => {
      lanBridge.sockets.add(sock)
      sock.on('close', () => lanBridge.sockets.delete(sock))
    })
    server.on('upgrade', (req, socket, head) => handleLanUpgradeRequest(req, socket, head, targetPort))
    server.on('clientError', (_error, socket) => {
      try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n') } catch {}
    })
    return server
  }

  async function stopLanProxyServer() {
    const server = lanBridge.server
    lanBridge.server = null
    for (const sock of lanBridge.sockets) { try { sock.destroy() } catch {} }
    lanBridge.sockets.clear()
    if (server !== null) {
      await new Promise((resolve) => {
        try { server.close(() => resolve()) } catch { resolve() }
      })
    }
    if (globalThis.__dshGoPhoneLanProxy?.server === server) globalThis.__dshGoPhoneLanProxy = null
    lanBridge.port = null
    lanBridge.targetPort = null
  }

  async function startLanProxy(targetPort, preferredPort) {
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) throw new Error('upstream-port-invalid')
    if (lanBridge.server !== null && lanBridge.targetPort === targetPort) return lanBridge.port
    await stopLanProxyServer()
    const start = Number.isInteger(preferredPort) && preferredPort > 0 && preferredPort <= 65535 ? preferredPort : DEFAULT_LAN_PORT
    let server = null
    let bound = null
    let lastError = null
    for (let offset = 0; offset <= 16; offset += 1) {
      const candidate = start + offset
      if (candidate > 65535) break
      const attempt = makeLanServer(targetPort)
      try {
        await listenLanOnce(attempt, candidate)
        server = attempt
        bound = candidate
        break
      } catch (error) {
        lastError = error
        try { attempt.close() } catch {}
        if (error?.code !== 'EADDRINUSE') break
      }
    }
    if (bound === null) {
      const attempt = makeLanServer(targetPort)
      try {
        await listenLanOnce(attempt, 0)
        const address = attempt.address()
        if (address && typeof address === 'object' && typeof address.port === 'number') {
          server = attempt
          bound = address.port
        } else {
          try { attempt.close() } catch {}
        }
      } catch (error) {
        lastError = error
        try { attempt.close() } catch {}
      }
    }
    if (server === null || bound === null) throw lastError ?? new Error('lan-listen-failed')
    server.unref?.()
    lanBridge.server = server
    lanBridge.port = bound
    lanBridge.targetPort = targetPort
    lanBridge.error = null
    globalThis.__dshGoPhoneLanProxy = { server, sockets: lanBridge.sockets }
    return bound
  }

  function enableLanProxy(targetPort) {
    return lanSerial(async () => {
      try {
        await startLanProxy(targetPort, lanBridge.portPref)
      } catch (error) {
        lanBridge.error = String(error?.message ?? error)
        if (lanBridge.server === null) {
          lanBridge.enabled = false
          lanBridge.targetHint = null
          try { persistConfig({ lanEnabled: false }) } catch {}
        }
        throw error
      }
      lanBridge.enabled = true
      lanBridge.error = null
      lanBridge.portPref = lanBridge.port
      lanBridge.targetHint = targetPort
      try { persistConfig({ lanEnabled: true, lanPort: lanBridge.port, lanTargetPort: targetPort }) } catch (error) {
        console.warn('[dsh-go-phone] 保存局域网开关失败：', error?.message ?? error)
      }
      return lanBridge.port
    })
  }

  function disableLanProxy() {
    return lanSerial(async () => {
      lanBridge.enabled = false
      lanBridge.error = null
      lanBridge.targetHint = null
      await stopLanProxyServer()
      try { persistConfig({ lanEnabled: false }) } catch (error) {
        console.warn('[dsh-go-phone] 保存局域网开关失败：', error?.message ?? error)
      }
    })
  }

  function autoStartLan(targetPort) {
    return lanSerial(async () => {
      if (!lanBridge.enabled) return null
      try {
        const port = await startLanProxy(targetPort, lanBridge.portPref)
        lanBridge.portPref = port
        lanBridge.targetHint = targetPort
        lanBridge.error = null
        try { persistConfig({ lanEnabled: true, lanPort: port, lanTargetPort: targetPort }) } catch {}
        return port
      } catch (error) {
        lanBridge.error = String(error?.message ?? error)
        return null
      }
    })
  }

  function ensureLanForRequest(req) {
    if (!lanBridge.enabled) return
    const localPort = localPortOf(req)
    if (localPort === null) return
    if (lanBridge.server !== null && lanBridge.targetPort === localPort) return
    if (lanAutoInFlight) return
    if (lanBridge.error && Date.now() - lanBridge.lastAutoAttempt < 5000) return
    lanAutoInFlight = true
    lanBridge.lastAutoAttempt = Date.now()
    void autoStartLan(localPort).finally(() => { lanAutoInFlight = false })
  }

  /**
   * Two independent phone links, one per channel:
   *  - `app`: the App bridge — the full-feature link (exec/screen/applist/appicon/tunnel).
   *  - `ksu`: the KernelSU module bridge — root-only duties (su, /data/adb, adbd, module files).
   * Neither slot evicts the other; `current` is only the default route, recomputed on change.
   * @type {{app: any, ksu: any}}
   */
  const channels = { app: null, ksu: null }
  // 「无弹窗 ADB」的实时状态：决定 phone_adb 这个工具存不存在。
  let adbNoPromptOn = false
  let adbListening = false
  let adbToolDispose = null
  function traceTools(line) {
    try { appendFileSync('/tmp/dsh-go-phone-switch.log', new Date().toISOString() + ' [tool] ' + line + '\n') } catch {}
  }
  /** @type {any} */
  let current = null
  // Tunnel state lives on globalThis: the plugin is reloaded in place during a
  // profile upgrade, and module-level maps left orphaned listeners behind that
  // nobody could stop (EADDRINUSE with nothing to list).
  const tunnelSockets = (globalThis.__dshGoPhoneTunnelSockets ??= new Map())
  const tunnelServers = (globalThis.__dshGoPhoneTunnelServers ??= new Map())
  if (typeof globalThis.__dshGoPhoneTunnelSeq !== 'number') globalThis.__dshGoPhoneTunnelSeq = 0
  let tunnelSeq = globalThis.__dshGoPhoneTunnelSeq

  /** Closes tunnel listeners and live sockets, optionally only one channel's. */
  async function closeTunnelsFor(channel) {
    for (const [key, entry] of [...tunnelServers]) {
      if (channel !== null && entry.channel !== channel) continue
      for (const sock of [...entry.sockets.values()]) {
        try { sock.destroy() } catch {}
      }
      await new Promise((resolve) => {
        try { entry.server.close(() => resolve()) } catch { resolve() }
      })
      tunnelServers.delete(key)
      try { record({ event: 'tunnel-closed', localPort: entry.localPort, proto: entry.proto, channel: entry.channel, reason: 'channel-gone' }) } catch {}
    }
  }

  /** Binary tunnel payload frame shared by TCP and UDP: [1 byte idLen][id][payload]. */
  function sendTunnelFrame(client, id, payload) {
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    const frame = Buffer.alloc(1 + id.length + bytes.length)
    frame[0] = id.length
    frame.write(id, 1)
    bytes.copy(frame, 1 + id.length)
    try { client.send(frame) } catch {}
  }

  /** Drops one tunnel socket and relays the close to the phone. */
  function closeTunnelSocket(id, notifyPhone) {
    const sock = tunnelSockets.get(id)
    if (sock === undefined) return
    if (notifyPhone) {
      const client = channels[sock._channel]
      if (client !== null && client !== undefined) sendRaw(client, { type: 'tunnel', id, op: 'close' })
    }
    try { sock.destroy() } catch {}
    tunnelSockets.delete(id)
    for (const entry of tunnelServers.values()) {
      if (entry.sockets.delete(id)) break
    }
  }
  let device = null
  /** Tier/capabilities the phone reported in hello: {tier, preference, ...} | null. */
  let link = null
  let lastSeen = 0
  /** Identity that ran the most recent command: 'root' | 'privileged' | 'user' | null. */
  let lastMode = null
  /** @type {Map<string, {resolve:Function, timer:any, started:number, command:string}>} */
  const pending = new Map()
  /** @type {Map<string, {resolve:Function, timer:any, started:number, action:string}>} */
  const screenPending = new Map()
  /** Pulls in progress: id -> {entry, chunks, bytes, path}. */
  const adbFiles = new Map()
  /** Files offered to the phone's own downloader: id -> {path, name, size, mime, expires}. */
  const fileTickets = new Map()
  const fileWaiters = new Map()
  const fileJobs = new Map()
  /** Virtual display state plus the newest JPEG frame. */
  const screen = {
    active: false, starting: false, displayId: 0, width: 0, height: 0, packageName: '',
    sequence: 0, error: '', frame: null, frameAt: 0, fps: 60, media: 'h264',
    /** Channel that owns the running display: 'app' | 'ksu' | null. */
    channel: null,
    // When the phone acknowledges watch mode it pushes JPEGs itself; the old
    // request/response pump stays as a fallback for older App builds.
    push: false, lastPushAt: 0,
  }
  let screenWatchSent = false
  let screenFrameBusy = false
  /** Browser consoles viewing the JPEG stream (sidebar and the popped-out page). */
  const screenViewers = new Set()
  let screenPumpTimer = null
  let screenPumpBusy = false
  let screenPumpErrors = 0
  // Inputs are replayed one at a time; two overlapping `input` processes interleave
  // DOWN/MOVE/UP and the second gesture gets dropped by InputDispatcher.
  let screenInputChain = Promise.resolve()
  const audit = []
  loadAudit(audit)

  /** Replay the tail of the audit file so a reload does not blank the console. */
  function loadAudit(target) {
    let text = ''
    try {
      text = readFileSync(auditFile, 'utf8')
    } catch {
      return
    }
    for (const line of text.split('\n').slice(-200)) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (row && typeof row === 'object') target.push(row)
      } catch {
        // A torn final line is expected after a crash; skip it rather than losing the rest.
      }
    }
    while (target.length > 200) target.shift()
  }

  /** Head of a command for the audit trail; full text stays on the wire only. */
  function auditExcerpt(text) {
    const s = typeof text === 'string' ? text : String(text ?? '')
    return s.length <= 400 ? s : `${s.slice(0, 400)}…`
  }

  function record(entry) {
    const row = { at: new Date().toISOString(), ...entry }
    audit.push(row)
    if (audit.length > 200) audit.shift()
    try {
      mkdirSync(dirname(auditFile), { recursive: true })
      appendFileSync(auditFile, JSON.stringify(row) + '\n', { mode: 0o600 })
    } catch (error) {
      console.warn('[dsh-go-phone] 审计写入失败：', error?.message ?? error)
    }
  }

  function persistConfig(patch = {}) {
    mkdirSync(dirname(configFile), { recursive: true })
    const next = {
      ...readStoredConfig(),
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(configFile, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  }

  function persistToken(next) {
    persistConfig({ token: next })
  }

  /** 只接受 ws:// 或 wss:// 的完整地址；允许带路径与查询串。 */
  function normalizeEndpoint(value) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text.length === 0) return ''
    if (!/^wss?:\/\/[^\s/]+/i.test(text)) return null
    try {
      const url = new URL(text)
      if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null
      return url.toString()
    } catch { return null }
  }

  function jsonResponse(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let text = ''
      req.on('data', (chunk) => {
        text += chunk
        if (text.length > 65536) { req.destroy(); reject(new Error('body too large')) }
      })
      req.on('end', () => {
        try { resolve(text.length === 0 ? {} : JSON.parse(text)) } catch (error) { reject(error) }
      })
      req.on('error', reject)
    })
  }

  /** Management routes require the browser's own DSH login Cookie. */
  function gate(req, res) {
    const rejection = ctx.connection.requestRejection(req)
    if (rejection === undefined) return true
    jsonResponse(res, rejection, { ok: false, error: 'unauthorized' })
    return false
  }

  function reject(socket, status, reason) {
    socket.end('HTTP/1.1 ' + status + ' ' + reason + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  }

  function sendRaw(socket, message) {
    if (socket.readyState !== 1 /* OPEN */) return false
    try { socket.send(JSON.stringify(message)); return true } catch { return false }
  }

  /** Binary frame for upload bodies: "ADBC" + seq + raw bytes (no base64, no JSON). */
  function sendBinary(socket, seq, chunk) {
    if (socket.readyState !== 1 /* OPEN */) return false
    const frame = Buffer.allocUnsafe(8 + chunk.length)
    frame.write('ADBC', 0, 'ascii')
    frame.writeUInt32LE(seq >>> 0, 4)
    chunk.copy(frame, 8)
    try { socket.send(frame); return true } catch { return false }
  }

  /** Fail only the requests that were sent on one link; the sibling channel keeps its own. */
  function failPendingFor(client, reason) {
    for (const [id, entry] of pending) {
      if (entry.client !== client) continue
      clearTimeout(entry.timer)
      pending.delete(id)
      entry.resolve({ ok: false, error: reason, id })
    }
    for (const [id, entry] of screenPending) {
      if (entry.client !== client) continue
      clearTimeout(entry.timer)
      screenPending.delete(id)
      entry.resolve({ ok: false, error: reason, id })
    }
  }

  function failPending(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.resolve({ ok: false, error: reason, id })
    }
    pending.clear()
    for (const [id, entry] of screenPending) {
      clearTimeout(entry.timer)
      entry.resolve({ ok: false, error: reason, id })
    }
    screenPending.clear()
    // The phone releases its virtual display when the bridge drops, so the console must
    // not keep showing the old display geometry or a stale frame.
    screen.active = false
    screen.starting = false
    screen.displayId = 0
    screen.width = 0
    screen.height = 0
    screen.packageName = ''
    screen.sequence = 0
    screen.frame = null
    screen.frameAt = 0
    screen.push = false
    screen.lastPushAt = 0
    screenWatchSent = false
    stopScreenPump()
    broadcastScreen({ type: 'screen', connected: false, link: null, screen: screenStatus(), viewers: screenViewers.size })
  }

  function screenStatus() {
    return {
      active: screen.active,
      starting: screen.starting === true,
      channel: screen.channel,
      displayId: screen.displayId,
      width: screen.width,
      height: screen.height,
      packageName: screen.packageName,
      sequence: screen.sequence,
      error: screen.error,
      frameAt: screen.frameAt || null,
      media: screen.media || 'h264',
      fps: screen.fps || 60,
    }
  }

  /**
   * A虚拟屏上没有 Activity = 永远没有首帧。只按 CATEGORY_LAUNCHER 解析会漏掉没有桌面入口的包
   * （实测 be.mygod.vpnhotspot），am 会直接 "unable to resolve"。先找 LAUNCHER，再退到任意 MAIN。
   */
  async function resolveLaunchComponent(packageName, channel) {
    const attempts = [
      '-a android.intent.action.MAIN -c android.intent.category.LAUNCHER',
      '-a android.intent.action.MAIN',
    ]
    for (const extra of attempts) {
      let reply = null
      try {
        reply = await runOnPhone({
          command: `cmd package resolve-activity --brief --user 0 ${extra} ${packageName} 2>/dev/null | tail -n 1`,
          timeoutMs: 8000,
        }, { audit: false, target: channel })
      } catch { continue }
      const line = String(reply?.stdout ?? '').trim().split('\n').pop() ?? ''
      if (line.includes('/') && !/No activity|Error/i.test(line)) return line.trim()
    }
    return null
  }

  /** Bring the target up on the virtual display; report why it could not. */
  async function launchOnScreen(packageName, displayId, channel) {
    let component = null
    try { component = await resolveLaunchComponent(packageName, channel) } catch { component = null }
    if (component === null) return { ok: false, error: 'no-launchable-activity' }
    try {
      const reply = await runOnPhone({
        command: `am start -W --user 0 --display ${displayId} -n ${component}`,
        timeoutMs: 12000,
      }, { audit: false, target: channel })
      const output = `${reply?.stdout ?? ''}\n${reply?.stderr ?? ''}`
      if (/unable to resolve|Error:|Exception/i.test(output) && !/Status:\s*ok/i.test(output)) {
        return { ok: false, error: 'launch-failed' }
      }
      return { ok: true, error: '' }
    } catch {
      return { ok: false, error: 'launch-failed' }
    }
  }

  /** Normalize and start the phone's virtual display; shared by the manage route and the agent tool. */
  async function startVirtualScreen(body = {}) {
    if (screen.starting) {
      return { ok: false, error: 'screen-busy', screen: screenStatus() }
    }
    screen.starting = true
    try {
      const result = await startVirtualScreenInner(body)
      if (result && result.screen && typeof result.screen === 'object') {
        result.screen.starting = false
      }
      return result
    } finally {
      screen.starting = false
      broadcastScreen(screenStreamStatus())
      syncScreenWatch()
    }
  }

  async function startVirtualScreenInner(body = {}) {
    const requestedChannel = body?.target === 'app' || body?.target === 'ksu' ? body.target : null
    // 默认走 KSU 模块：模块内的 dshvd.DshVdMain 用 app_process 直连 DisplayManager，和 DSH Go
    // App 进程是否存活无关。App 通道的虚拟屏要 App 自己的前台/后台服务在线，App 被系统回收后
    // start 会直接 channel-closed/phone-disconnected，表现就是"点了没首帧"。
    // 配置 screenChannel 可改默认；显式 target 始终优先；首选通道不就绪时自动换另一条。
    const screenCapable = (client) => client !== null && hasCap(client, 'screen') && client._link?.virtualScreen !== false
    const wanted = requestedChannel ?? (config.screenChannel === 'app' ? 'app' : 'ksu')
    let owner = null
    for (const candidateName of [wanted, wanted === 'ksu' ? 'app' : 'ksu']) {
      const candidate = linkFor(candidateName)
      if (screenCapable(candidate)) { owner = candidate; break }
    }
    if (owner === null) {
      const fallback = linkFor(null)
      return {
        ok: false,
        error: fallback !== null ? 'tier-unsupported' : 'phone-disconnected',
        channel: channelName(fallback),
        screen: screenStatus(),
      }
    }
    const packageName = typeof body?.packageName === 'string' && body.packageName.trim().length > 0
      ? body.packageName.trim()
      : 'com.android.settings'
    if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(packageName)) {
      return { ok: false, error: 'invalid-package', screen: screenStatus() }
    }
    const requested = Number(body?.shortSide)
    const shortSide = Number.isFinite(requested) ? Math.max(360, Math.min(1080, Math.round(requested))) : 720
    const requestedFps = Number(body?.fps)
    const fps = Number.isFinite(requestedFps) ? Math.max(5, Math.min(60, Math.round(requestedFps))) : 60
    const requestedQuality = Number(body?.quality)
    const quality = Number.isFinite(requestedQuality) ? Math.max(40, Math.min(90, Math.round(requestedQuality))) : 65
    screen.push = false
    screen.lastPushAt = 0
    screenWatchSent = false
    const result = await screenRequest(
      { action: 'start', packageName, shortSide, previewShortSide: shortSide, fps, quality },
      20000,
      // Send to the channel that actually owns the display: a requested 'ksu' that fell back to
      // the App link would otherwise start on 'ksu' and report tier-unsupported while owner is App.
      channelName(owner),
    )
    applyScreenStatus(result)
    if (result.ok === true) {
      screen.channel = channelName(owner)
      if (screen.displayId > 0) {
        // KSU/Shizuku 建出的虚拟屏初始处于 sleep，WindowManager 没有焦点，input 会被丢弃；
        // 更关键的是**必须真把 Activity 拉到这块屏上**，否则 ImageReader 永远拿不到首帧，
        // 界面上就是一直"等待首帧"。拉不起来就直接报错并关掉这块屏，不留僵尸显示。
        const launch = await launchOnScreen(packageName, screen.displayId, screen.channel)
        if (launch.ok !== true) {
          screen.error = launch.error
          try { await stopVirtualScreen() } catch { /* 关不掉也不影响错误上报 */ }
          record({ event: 'screen-launch-failed', packageName, displayId: screen.displayId, error: launch.error })
          return { ok: false, error: launch.error, screen: screenStatus() }
        }
        // 刚完成 am start 时 WindowManager 的焦点还没稳定，立刻注入会被 InputDispatcher 丢掉；
        // 启动动画也会吞掉第一次滑动，留 1.5 秒让首帧和焦点都就绪。
        await new Promise((resolve) => setTimeout(resolve, 1500))
        // 已经拉起来了也可能第一帧还没到（冷启动的包有时要几秒）。这里只标记，
        // 不推翻已经建好的显示：面板会把 screen.error 显示成提示，用户可以再点一次。
        if (screen.sequence <= 0) {
          const probe = await frameVirtualScreen(-1).catch(() => null)
          if (probe === null || probe.image == null) screen.error = 'no-first-frame'
        }
      }
      record({ event: 'screen-start', packageName, shortSide, fps, quality, displayId: screen.displayId })
    }
    broadcastScreen(screenStreamStatus())
    syncScreenPump()
    syncScreenWatch()
    return { ok: result.ok === true, error: result.error ?? '', screen: screenStatus() }
  }

  /** Release the virtual display and clear the cached frame. */
  async function stopVirtualScreen() {
    const result = await screenRequest({ action: 'stop' }, 12000, screen.channel)
    applyScreenStatus(result)
    screen.channel = null
    screen.active = false
    screen.displayId = 0
    screen.width = 0
    screen.height = 0
    screen.packageName = ''
    screen.frame = null
    screen.frameAt = 0
    screen.push = false
    screen.lastPushAt = 0
    screenWatchSent = false
    if (result.ok === true) record({ event: 'screen-stop' })
    broadcastScreen(screenStreamStatus())
    syncScreenPump()
    return { ok: result.ok === true, error: result.error ?? '', screen: screenStatus() }
  }

  /** Capture one JPEG frame; the caller decides where to put the bytes. */
  async function frameVirtualScreen(after = -1) {
    const owner = (screen.channel !== null ? linkFor(screen.channel) : null) ?? link
    if (owner !== null && owner !== undefined && owner._link?.virtualScreen === false) return { ok: false, error: 'tier-unsupported', screen: screenStatus() }
    // The helper takes a real screencap snapshot; it is only used for stills
    // (console preview, initial paint fallback), never for live streaming.
    const result = await screenRequest({ action: 'frame', after: -1 }, 9000, screen.channel)
    applyScreenStatus(result)
    return {
      ok: result.ok === true,
      error: result.error ?? '',
      busy: result.busy === true,
      state: typeof result.state === 'string' ? result.state : '',
      image: typeof result.bytes === 'string' ? result.bytes : null,
      screen: screenStatus(),
    }
  }

  /** Send one gesture or text to the virtual display. */
  async function inputVirtualScreen(body = {}) {
    const owner = (screen.channel !== null ? linkFor(screen.channel) : null) ?? link
    if (owner !== null && owner !== undefined && owner._link?.virtualScreen === false) return { ok: false, error: 'tier-unsupported', screen: screenStatus() }
    if (!screen.active) return { ok: false, error: 'screen-not-started', screen: screenStatus() }
    const gesture = typeof body?.gesture === 'string' ? body.gesture : ''
    if (!['tap', 'long', 'swipe', 'key', 'text', 'back', 'home', 'recents'].includes(gesture)) {
      return { ok: false, error: 'invalid-action', screen: screenStatus() }
    }
    const payload = {
      action: 'input', input: gesture,
      x: Number.isFinite(Number(body?.x)) ? Number(body.x) : null,
      y: Number.isFinite(Number(body?.y)) ? Number(body.y) : null,
      x2: Number.isFinite(Number(body?.x2)) ? Number(body.x2) : null,
      y2: Number.isFinite(Number(body?.y2)) ? Number(body.y2) : null,
      durationMs: Number.isFinite(Number(body?.durationMs)) ? Number(body.durationMs) : null,
      key: typeof body?.key === 'string' ? body.key : null,
      text: typeof body?.text === 'string' ? body.text.slice(0, 512) : null,
    }
    const send = () => screenRequest(payload, 12000, screen.channel)
    const queued = screenInputChain.then(send, send)
    screenInputChain = queued.catch(() => {})
    const result = await queued
    return { ok: result.ok === true, error: result.error ?? '', screen: screenStatus() }
  }

  function linkReady(client) {
    return client !== null && client !== undefined && client.readyState === 1
  }

  /** Capabilities the phone advertised in hello; an older build reports none = assume all. */
  function capsOf(client) {
    const list = client?._link?.capabilities
    return Array.isArray(list) ? list.map(String) : []
  }

  function hasCap(client, capability) {
    const caps = capsOf(client)
    return caps.length === 0 ? true : caps.includes(capability)
  }

  /**
   * Default route. The App channel is the full-feature link, but a user-tier App (no Shizuku,
   * no su) is weaker than the module, so the module wins whenever the App cannot act privileged.
   */
  function pickPrimary() {
    const app = linkReady(channels.app) ? channels.app : null
    const ksu = linkReady(channels.ksu) ? channels.ksu : null
    if (app !== null && (app._link?.tier === 'root' || app._link?.tier === 'privileged')) return app
    return ksu ?? app
  }

  /** `target`: 'app' | 'ksu' | 'auto' (default). KSU is the only channel that can promise root. */
  function linkFor(target) {
    if (target === 'app') return linkReady(channels.app) ? channels.app : null
    if (target === 'ksu') return linkReady(channels.ksu) ? channels.ksu : null
    return linkReady(current) ? current : null
  }

  function channelName(client) {
    if (client === null || client === undefined) return null
    return client._role === 'ksu' ? 'ksu' : 'app'
  }

  function channelSummary() {
    const build = (key) => {
      const client = channels[key]
      if (!linkReady(client)) return { connected: false }
      return {
        connected: true,
        tier: client._link?.tier ?? null,
        capabilities: capsOf(client),
        endpoint: client._link?.endpoint ?? null,
        device: client._device?.name ?? client._device?.model ?? null,
      }
    }
    return { app: build('app'), ksu: build('ksu'), primary: channelName(current) }
  }

  function statusSnapshot() {
    return {
      ok: true,
      connected: linkReady(current),
      channels: channelSummary(),
      device,
      link,
      lastSeen: lastSeen || null,
      lastMode,
      pending: pending.size,
      screen: screenStatus(),
      publicEndpoint: publicEndpoint || null,
      lan: lanSnapshot(),
      audit: audit.slice(-20),
    }
  }

  /** One request to the phone's virtual-screen controller, awaited by id. */
  function screenRequest(payload, timeoutMs = 12000, target = null) {
    const client = linkFor(target)
    if (client === null) {
      return Promise.resolve({ ok: false, error: 'phone-disconnected' })
    }
    if (!hasCap(client, 'screen')) {
      return Promise.resolve({ ok: false, error: 'tier-unsupported', channel: channelName(client) })
    }
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        screenPending.delete(id)
        resolve({ ok: false, error: 'screen-timeout', id })
      }, timeoutMs)
      screenPending.set(id, { resolve, timer, started: Date.now(), action: payload.action ?? '', client })
      if (!sendRaw(client, { type: 'screen', id, ...payload })) {
        clearTimeout(timer)
        screenPending.delete(id)
        resolve({ ok: false, error: 'phone-disconnected', id })
      }
    })
  }

  function applyScreenStatus(result) {
    if (result === null || typeof result !== 'object') return
    screen.error = typeof result.error === 'string' ? result.error : ''
    if (typeof result.active === 'boolean') screen.active = result.active
    // A frame/status reply may omit the display id (or send 0); never let that
    // erase the id learned at start, which the console uses to label the display.
    if (Number.isFinite(result.displayId) && result.displayId > 0) screen.displayId = result.displayId
    if (Number.isFinite(result.width)) screen.width = result.width
    if (Number.isFinite(result.height)) screen.height = result.height
    if (typeof result.packageName === 'string') screen.packageName = result.packageName
    if (Number.isFinite(result.sequence)) screen.sequence = result.sequence
    if (!screen.active) { screen.frame = null; screen.frameAt = 0 }
  }

  /** JSON status shared by HTTP and the browser frame stream. */
  function screenStreamStatus() {
    return {
      type: 'screen',
      connected: current !== null && current.readyState === 1,
      link,
      screen: screenStatus(),
      viewers: screenViewers.size,
    }
  }

  function sendViewer(viewer, message) {
    const socket = viewer && viewer.socket
    if (!socket || socket.readyState !== 1) return false
    // JPEG snapshots are disposable: if the browser cannot drain the socket, skip this frame
    // instead of letting Node's ws buffer grow forever during a long animation.
    if (message && message.type === 'frame' && socket.bufferedAmount > 1024 * 1024) return false
    try { socket.send(JSON.stringify(message)); return true } catch { return false }
  }

  function broadcastScreen(message) {
    for (const viewer of screenViewers) sendViewer(viewer, message)
  }

  /**
   * The phone only sends a JPEG when asked for it (its preview worker is local), so the
   * computer keeps one poll in flight and fans the newest frame out to every browser.
   * This replaces each browser's independent 350 ms polling loop.
   */
  async function screenPumpTick() {
    if (screenPumpBusy || screenViewers.size === 0 || !screen.active) return
    if (current === null || current.readyState !== 1) return
    // A push-mode phone is already producing frames. Poll only if its stream has been
    // silent for over a second, so one slow encoder does not leave the console frozen.
    if (screen.push && Date.now() - screen.lastPushAt < 1200) return
    screenPumpBusy = true
    try {
      const result = await screenRequest({ action: 'frame', after: screen.sequence }, 2500, screen.channel)
      applyScreenStatus(result)
      if (result.ok !== true) {
        screenPumpErrors += 1
        screen.error = typeof result.error === 'string' ? result.error : 'screen-frame-failed'
        if (screenPumpErrors === 1 || screenPumpErrors % 20 === 0) {
          broadcastScreen(screenStreamStatus())
        }
        return
      }
      screenPumpErrors = 0
      screen.error = ''
      if (typeof result.bytes === 'string' && result.bytes.length > 0) {
        // Cache so a viewer that opens while the screen is static still gets a first frame.
        screen.frame = Buffer.from(result.bytes, 'base64')
        screen.frameAt = Date.now()
        broadcastScreen({
          type: 'frame',
          sequence: screen.sequence,
          width: screen.width,
          height: screen.height,
          image: result.bytes,
          at: Date.now(),
        })
      }
      if (!screen.active) {
        broadcastScreen(screenStreamStatus())
        stopScreenPump()
      }
    } catch (error) {
      screenPumpErrors += 1
      screen.error = String(error?.message ?? error)
    } finally {
      screenPumpBusy = false
    }
  }

  function startScreenPump() {
    if (screenPumpTimer !== null) return
    // 50 ms cadence; the phone itself decides the real capture rate (15 fps by default).
    screenPumpTimer = setInterval(() => { void screenPumpTick() }, 50)
    screenPumpTimer.unref?.()
  }

  function stopScreenPump() {
    if (screenPumpTimer !== null) { clearInterval(screenPumpTimer); screenPumpTimer = null }
    screenPumpBusy = false
    screenPumpErrors = 0
  }

  function syncScreenPump() {
    // Live video now arrives as pushed H.264 packets; the JPEG pump is retired.
    stopScreenPump()
  }

  /** Tell the phone whether a console is watching; it only pushes while someone is. */
  function syncScreenWatch() {
    const owner = linkFor(screen.channel)
    const wanted = screenViewers.size > 0 && screen.active && linkReady(owner)
    if (wanted === screenWatchSent) return
    screenWatchSent = wanted
    if (!wanted) {
      screen.push = false
      screen.lastPushAt = 0
      if (linkReady(owner)) {
        void screenRequest({ action: 'watch', enabled: false }, 2000, screen.channel)
      }
      return
    }
    void screenRequest({ action: 'watch', enabled: true }, 3000, screen.channel).then((result) => {
      if (result.ok === true && result.watch === true) {
        screen.push = true
        screen.lastPushAt = Date.now()
        // Ask for an IDR so the newly attached viewer can start decoding at once.
        void screenRequest({ action: 'sync' }, 2000, screen.channel)
      } else {
        screenWatchSent = false
        screen.push = false
      }
    }).catch(() => {
      screenWatchSent = false
      screen.push = false
    })
  }

  /** A frame pushed by the phone, already base64 JPEG. */
  function acceptPushedFrame(message) {
    if (!screen.active) return
    applyScreenStatus(message)
    if (typeof message.bytes !== 'string' || message.bytes.length === 0) return
    screen.push = true
    screen.lastPushAt = Date.now()
    screen.frame = Buffer.from(message.bytes, 'base64')
    screen.frameAt = Date.now()
    screen.error = ''
    broadcastScreen({
      type: 'frame',
      sequence: screen.sequence,
      width: screen.width,
      height: screen.height,
      image: message.bytes,
      at: screen.frameAt,
    })
  }

  /**
   * One encoded H.264 packet pushed by the phone:
   * 30-byte header (0x00 | flags | width | height | ptsUs | sequence | len) + Annex-B payload.
   * Forwarded raw to every viewer so browsers decode with WebCodecs instead of
   * polling JPEG snapshots.
   */
  function acceptVideoFrame(packet, meta) {
    if (!screen.active) return
    if (meta.width > 0) screen.width = meta.width
    if (meta.height > 0) screen.height = meta.height
    if (meta.sequence > 0) screen.sequence = meta.sequence
    screen.push = true
    screen.lastPushAt = Date.now()
    screen.frameAt = Date.now()
    screen.error = ''
    for (const viewer of screenViewers) {
      const socket = viewer.socket
      if (socket.readyState !== 1) continue
      // A viewer that missed frames needs the next keyframe before resuming;
      // otherwise its decoder would be fed P-frames without reference data.
      if (viewer.needsKey && !meta.key) continue
      if (socket.bufferedAmount > 4 * 1024 * 1024) {
        viewer.needsKey = true
        continue
      }
      try {
        socket.send(packet, { binary: true })
        if (meta.key) viewer.needsKey = false
      } catch {
        viewer.needsKey = true
      }
    }
  }


  /** Standalone, full-window console. Shares the same frame stream and manage API as the sidebar. */
  function screenPage() {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>DSH Go 虚拟屏</title>
<style>
:root{color-scheme:dark;--bg:#08090c;--panel:#12141a;--line:#272b35;--text:#e9ecf3;--muted:#8b93a7;--ok:#3ddc97;--warn:#ffb454;--err:#ff6b6b;--accent:#6ea8ff}
*{box-sizing:border-box}html,body{height:100%;margin:0}body{background:radial-gradient(1200px 700px at 50% -10%,#172033 0%,var(--bg) 55%);color:var(--text);font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans SC",sans-serif;display:flex;flex-direction:column;overflow:hidden}
header{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--line);background:rgba(12,14,19,.86);backdrop-filter:blur(12px);flex-wrap:wrap}
header h1{font-size:14px;margin:0;font-weight:650;letter-spacing:.2px}
#badge{font-size:11px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:3px 9px;white-space:nowrap}
#badge.on{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 40%,var(--line))}
#badge.err{color:var(--err);border-color:color-mix(in srgb,var(--err) 40%,var(--line))}
header .spacer{flex:1}
button{appearance:none;border:1px solid var(--line);background:#171b23;color:var(--text);border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}
button:hover{background:#1e2430}button:disabled{opacity:.45;cursor:default}
button.primary{background:#1d3b68;border-color:#2c5f9e}button.danger{background:#3a1b1e;border-color:#6b2b30}
main{flex:1;min-height:0;display:flex;flex-direction:column;padding:12px;gap:10px}
#stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#000;border:1px solid var(--line);border-radius:12px;overflow:hidden;touch-action:none;user-select:none}
#stage.fill{display:block;overflow:auto;touch-action:pan-y}
#stage.fill #screen{width:100%;max-width:none;max-height:none;height:auto;object-fit:fill;touch-action:none}
#screen{display:none;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;cursor:crosshair;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
#placeholder{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--muted);text-align:center;padding:24px;pointer-events:none}
#placeholder strong{color:var(--text);font-size:14px}
.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bar input[type=text]{flex:1 1 220px;min-width:160px;background:#0d1015;border:1px solid var(--line);color:var(--text);border-radius:8px;padding:7px 10px;font:inherit;outline:none}
.bar input[type=text]:focus{border-color:var(--accent)}
#hint{font-size:11px;color:var(--muted);white-space:nowrap}
#error{color:var(--err);font-size:12px;min-height:16px;white-space:pre-wrap}
#fps{font-variant-numeric:tabular-nums;color:var(--muted);font-size:11px}
@media(max-width:640px){header h1{font-size:13px}main{padding:8px}#hint{display:none}}
</style>
</head>
<body>
<header>
  <h1>DSH Go 虚拟屏</h1>
  <span id="badge">连接中…</span>
  <span class="spacer"></span>
  <span id="fps">0 fps</span>
  <button id="fit">填满宽度</button>
  <button id="full">全屏</button>
  <button id="close">关闭</button>
</header>
<main>
  <div class="bar">
    <input id="pkg" type="text" value="com.android.settings" spellcheck="false" autocomplete="off" placeholder="包名，例如 com.android.settings">
    <button id="start" class="primary">启动虚拟屏</button>
    <button id="stop" class="danger">关闭虚拟屏</button>
    <span id="hint">点击/拖动画面即可操作</span>
  </div>
  <div id="stage"><canvas id="screen" aria-label="虚拟屏实时画面"></canvas><div id="placeholder"><strong id="ph-title">等待连接</strong><span id="ph-sub">正在连接手机桥…</span></div></div>
  <div class="bar">
    <button data-key="back">返回</button>
    <button data-key="home">桌面</button>
    <button data-key="recents">多任务</button>
    <input id="text" type="text" placeholder="向虚拟屏输入文字，回车发送">
    <button id="send">发送</button>
  </div>
  <div id="error"></div>
</main>
<script>
(function(){
  var status = { connected:false, link:null, screen:{} };
  var ws = null, retryTimer = null, stopped = false;
  var canvas = document.getElementById('screen');
  var ctx = canvas.getContext('2d', { alpha:false });
  var stage = document.getElementById('stage');
  var placeholder = document.getElementById('placeholder');
  var badge = document.getElementById('badge');
  var phTitle = document.getElementById('ph-title');
  var phSub = document.getElementById('ph-sub');
  var errorBox = document.getElementById('error');
  var pkg = document.getElementById('pkg');
  var startBtn = document.getElementById('start');
  var stopBtn = document.getElementById('stop');
  var fpsLabel = document.getElementById('fps');
  var frameTimes = [], sequence = 0, hasImage = false;
  var decoder = null, codecKey = '', lastFrame = null, gotVideo = false, dimW = 0, dimH = 0;
  var touch = null, snapTimer = null;

  function screenActive(){ return !!(status.screen && status.screen.active && status.screen.starting !== true); }
  function setError(text){ errorBox.textContent = text || ''; }
  function fmtError(code){
    var map = {
      'tier-unsupported':'当前权限档位不支持虚拟屏（需要 root 或 ADB/Shizuku 档）',
      'tierUnsupported':'当前权限档位不支持虚拟屏（需要 root 或 ADB/Shizuku 档）',
      'taskActive':'手机上有正在运行的不打扰模式任务，请先结束任务',
      'channelUnavailable':'后台通道不可用，请检查 root / Shizuku / 无线 ADB 授权',
      'rootUnavailable':'找不到可用的 su',
      'locked':'手机处于锁屏状态，请先解锁',
      'screenNotStarted':'虚拟屏未启动',
      'screen-timeout':'手机响应超时，请重试',
      'phone-disconnected':'手机桥已断开',
      'no-launchable-activity':'这个包没有可启动的界面（没有桌面入口也没有 MAIN Activity），虚拟屏起不来',
      'launch-failed':'把界面拉到虚拟屏上失败了，换一个带界面的包试试',
      'no-first-frame':'显示已建好但还没出首帧，等一两秒再点一次「启动虚拟屏」'
    };
    return map[code] || code || '未知错误';
  }
  function hex2(n){ return ('0' + (n & 255).toString(16)).slice(-2); }
  function closeDecoder(){
    if (decoder) {
      try { if (decoder.state !== 'closed') decoder.close(); } catch(e){}
      decoder = null;
      codecKey = '';
    }
  }
  function clearMedia(){
    closeDecoder();
    if (lastFrame) { try { lastFrame.close(); } catch(e){} lastFrame = null; }
    gotVideo = false; dimW = 0; dimH = 0; hasImage = false; frameTimes.length = 0;
    fpsLabel.textContent = '0 fps';
    canvas.style.display = 'none';
  }
  function drawSource(source, sw, sh){
    if (!(sw > 0 && sh > 0)) return;
    if (canvas.width !== sw) canvas.width = sw;
    if (canvas.height !== sh) canvas.height = sh;
    try { ctx.drawImage(source, 0, 0, sw, sh); } catch(e){}
    if (!hasImage) {
      hasImage = true;
      canvas.style.display = 'block';
      placeholder.style.display = 'none';
    }
  }
  function codecFromAnnexB(bytes){
    var i = 0, n = bytes.length;
    while (i + 4 < n) {
      if (bytes[i] === 0 && bytes[i + 1] === 0) {
        var sc = 0;
        if (bytes[i + 2] === 1) sc = 3;
        else if (bytes[i + 2] === 0 && bytes[i + 3] === 1) sc = 4;
        if (!sc) { i += 1; continue; }
        var start = i + sc;
        if (start + 4 > n) break;
        if ((bytes[start] & 0x1f) === 7) {
          return 'avc1.' + hex2(bytes[start + 1]) + hex2(bytes[start + 2]) + hex2(bytes[start + 3]);
        }
        i = start + 1;
      } else {
        i += 1;
      }
    }
    return '';
  }
  function ensureDecoder(codec){
    if (decoder && codecKey === codec) return decoder;
    closeDecoder();
    decoder = new VideoDecoder({
      output: function(vf){
        var sw = vf.displayWidth || dimW || 720;
        var sh = vf.displayHeight || dimH || 1600;
        drawSource(vf, sw, sh);
        if (lastFrame) lastFrame.close();
        lastFrame = vf.clone();
        vf.close();
        gotVideo = true;
        var now = Date.now();
        frameTimes.push(now);
        while (frameTimes.length && now - frameTimes[0] > 1000) frameTimes.shift();
        fpsLabel.textContent = frameTimes.length + ' fps';
      },
      error: function(){ closeDecoder(); gotVideo = false; requestResync(); syncSnapshotPoll(); }
    });
    decoder.configure({ codec: codec, optimizeForLatency: true, avc: { format:'annexb' } });
    codecKey = codec;
    return decoder;
  }
  function requestResync(){
    if (!ws || ws.readyState !== 1) return;
    var now = Date.now();
    if (now - (requestResync.last || 0) < 800) return;
    requestResync.last = now;
    try { ws.send(JSON.stringify({ type:'resync' })); } catch(e){}
  }
  function handleBinary(buf){
    if (!buf || buf.byteLength < 30) return;
    var view = new DataView(buf);
    if (view.getUint8(0) !== 0) return;
    var flags = view.getUint8(1), key = (flags & 1) === 1;
    var w = view.getUint32(2), h = view.getUint32(6);
    var ptsUs = Number(view.getBigUint64(10));
    var len = view.getUint32(26);
    if (!len || buf.byteLength < 30 + len) return;
    var data = new Uint8Array(buf, 30, len);
    if (typeof VideoDecoder !== 'function') return;
    if (!decoder) {
      if (!key) return;
      var codec = codecFromAnnexB(data);
      if (!codec) return;
      try { ensureDecoder(codec); } catch(e){ closeDecoder(); return; }
    }
    if (!key && decoder.decodeQueueSize > 24) {
      closeDecoder(); gotVideo = false; requestResync();
      return;
    }
    try {
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ptsUs, data: data }));
    } catch(e){ closeDecoder(); gotVideo = false; requestResync(); return; }
    if (w > 0 && h > 0 && (dimW !== w || dimH !== h)) {
      dimW = w; dimH = h;
      status.screen = Object.assign({}, status.screen, { width:w, height:h });
      updateChrome();
    }
  }
  function showSnapshot(msg){
    if (!msg || !msg.image) return;
    var loader = new Image();
    loader.onload = function(){
      if (gotVideo) return;
      var sw = Number(msg.width) > 0 ? Number(msg.width) : loader.naturalWidth;
      var sh = Number(msg.height) > 0 ? Number(msg.height) : loader.naturalHeight;
      dimW = sw; dimH = sh;
      drawSource(loader, sw, sh);
      if (msg.width && msg.height) {
        status.screen = Object.assign({}, status.screen, { width:msg.width, height:msg.height, sequence:msg.sequence });
      }
      if (typeof msg.sequence === 'number') sequence = msg.sequence;
      updateChrome();
    };
    loader.src = 'data:image/jpeg;base64,' + msg.image;
  }
  function syncSnapshotPoll(){
    var noCodec = typeof VideoDecoder !== 'function';
    var need = screenActive() && (noCodec || !gotVideo);
    if (need && !snapTimer) {
      var poll = function(){
        if (!screenActive() || (!noCodec && gotVideo)) return;
        api('/dsh-go/phone/manage/screen/frame').then(function(body){
          if (body && body.image) showSnapshot(body);
        }).catch(function(){});
      };
      poll();
      snapTimer = setInterval(poll, noCodec ? 500 : 1500);
    } else if (!need && snapTimer) {
      clearInterval(snapTimer);
      snapTimer = null;
    }
  }
  function applyStatus(next){
    if (!next || typeof next !== 'object') return;
    status = next;
    if (!screenActive()) clearMedia();
    updateChrome();
  }
  function updateChrome(){
    var active = screenActive();
    var connected = status.connected === true;
    var screen = status.screen || {};
    var via = screen.channel === 'app' ? 'App' : (screen.channel === 'ksu' ? 'KSU' : '');
    badge.textContent = !connected ? '手机未连接' : active ? ('运行中' + (via ? ' · ' + via : '')) : '已连接';
    badge.className = active ? 'on' : (!connected ? 'err' : '');
    startBtn.disabled = !connected || active;
    stopBtn.disabled = !connected || !active;
    if (active) {
      canvas.style.display = hasImage ? 'block' : 'none';
      placeholder.style.display = hasImage ? 'none' : 'flex';
      phTitle.textContent = '等待首帧…';
      phSub.textContent = (screen && screen.error) ? screen.error : '虚拟显示器正在渲染';
    } else {
      placeholder.style.display = 'flex';
      phTitle.textContent = connected ? '虚拟屏未启动' : '手机未连接';
      phSub.textContent = connected ? '默认走 KSU 模块，也可以点「启动虚拟屏」' : '检查 KSU 模块（/data/adb/modules/dsh_phone）或 DSH Go App 是否在线';
      canvas.style.display = 'none';
    }
    syncSnapshotPoll();
  }
  function api(path, options){
    return fetch(path, Object.assign({ credentials:'same-origin', headers:{'content-type':'application/json'} }, options || {})).then(function(res){
      return res.json().catch(function(){ return {}; }).then(function(body){
        if (!res.ok || body.ok === false) throw new Error(body.error || ('HTTP ' + res.status));
        return body;
      });
    });
  }
  function connect(){
    if (stopped) return;
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    try { ws = new WebSocket(proto + location.host + '/dsh-go/phone/screen-stream'); }
    catch (e) { scheduleReconnect(); return; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = function(){
      badge.textContent = '已连接';
      ws.send(JSON.stringify({ type:'viewport', width:window.innerWidth, height:window.innerHeight, dpr:window.devicePixelRatio || 1 }));
      fetchStatus();
    };
    ws.onmessage = function(event){
      var data = event.data;
      if (typeof data !== 'string') {
        if (data instanceof ArrayBuffer) handleBinary(data);
        else if (data && typeof data.arrayBuffer === 'function') data.arrayBuffer().then(handleBinary).catch(function(){});
        return;
      }
      var msg;
      try { msg = JSON.parse(data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'frame' && typeof msg.image === 'string') {
        showSnapshot(msg);
      } else if (msg.type === 'screen') {
        applyStatus(msg);
        if (msg.screen && typeof msg.screen.sequence === 'number') sequence = msg.screen.sequence;
      }
    };
    ws.onclose = function(){ ws = null; if (!stopped) scheduleReconnect(); };
    ws.onerror = function(){ try { ws.close(); } catch (e) {} };
  }
  function scheduleReconnect(){
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(function(){ retryTimer = null; connect(); }, 1500);
  }
  function fetchStatus(){
    api('/dsh-go/phone/manage/status').then(applyStatus).catch(function(err){
      setError(err.message === 'unauthorized' ? '需要先登录 DSH 网页' : ('读取状态失败：' + err.message));
    });
  }
  function startScreen(){
    setError('');
    var side = 720;
    startBtn.disabled = true;
    api('/dsh-go/phone/manage/screen/start', { method:'POST', body:JSON.stringify({ packageName:pkg.value.trim() || 'com.android.settings', shortSide:side, fps:60, quality:65 }) })
      .then(function(body){ applyStatus({ connected:status.connected, link:status.link, screen:body.screen }); })
      .catch(function(err){ setError('启动失败：' + fmtError(err.message)); })
      .then(function(){ startBtn.disabled = false; updateChrome(); });
  }
  function stopScreen(){
    setError('');
    stopBtn.disabled = true;
    api('/dsh-go/phone/manage/screen/stop', { method:'POST', body:'{}' })
      .then(function(body){ clearMedia(); applyStatus({ connected:status.connected, link:status.link, screen:body.screen }); })
      .catch(function(err){ setError('关闭失败：' + fmtError(err.message)); })
      .then(function(){ stopBtn.disabled = false; updateChrome(); });
  }
  var inputQueue = Promise.resolve();
  function sendInput(body){
    if (!screenActive()) return;
    inputQueue = inputQueue.then(function(){
      if (!screenActive()) return;
      return api('/dsh-go/phone/manage/screen/input', { method:'POST', body:JSON.stringify(body) })
        .then(function(){ setError(''); })
        .catch(function(err){ setError('操作失败：' + fmtError(err.message)); });
    });
  }
  function sendTouch(input, x, y){
    if (!screenActive()) return;
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify({
        type:'touch', input:input,
        x:Math.max(0, Math.min(1, x)),
        y:Math.max(0, Math.min(1, y))
      }));
    } catch(e){}
  }
  function localPoint(ev, clamp){
    var rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    var x = (ev.clientX - rect.left) / rect.width;
    var y = (ev.clientY - rect.top) / rect.height;
    if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
    return { x:Math.max(0, Math.min(1, x)), y:Math.max(0, Math.min(1, y)) };
  }
  function flushMove(){
    if (!touch) return;
    touch.raf = 0;
    sendTouch('move', touch.x, touch.y);
  }
  canvas.addEventListener('pointerdown', function(ev){
    if (!screenActive()) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    if (touch) return;
    var p = localPoint(ev, false);
    if (!p) return;
    ev.preventDefault();
    touch = { id:ev.pointerId, x:p.x, y:p.y, raf:0 };
    try { canvas.setPointerCapture(ev.pointerId); } catch(e){}
    sendTouch('down', p.x, p.y);
  });
  canvas.addEventListener('pointermove', function(ev){
    if (!touch || ev.pointerId !== touch.id) return;
    var p = localPoint(ev, true);
    if (!p) return;
    ev.preventDefault();
    touch.x = p.x; touch.y = p.y;
    if (!touch.raf) touch.raf = requestAnimationFrame(flushMove);
  });
  canvas.addEventListener('pointerup', function(ev){
    if (!touch || ev.pointerId !== touch.id) return;
    var t = touch; touch = null;
    if (t.raf) { cancelAnimationFrame(t.raf); t.raf = 0; }
    try { canvas.releasePointerCapture(ev.pointerId); } catch(e){}
    var p = localPoint(ev, true) || { x:t.x, y:t.y };
    sendTouch('up', p.x, p.y);
  });
  canvas.addEventListener('pointercancel', function(ev){
    if (!touch || ev.pointerId !== touch.id) return;
    var t = touch; touch = null;
    if (t.raf) { cancelAnimationFrame(t.raf); t.raf = 0; }
    try { canvas.releasePointerCapture(ev.pointerId); } catch(e){}
    sendTouch('cancel', t.x, t.y);
  });
  pkg.addEventListener('keydown', function(ev){ if (ev.key === 'Enter') startScreen(); });
  startBtn.addEventListener('click', startScreen);
  stopBtn.addEventListener('click', stopScreen);
  document.querySelectorAll('[data-key]').forEach(function(btn){
    btn.addEventListener('click', function(){ sendInput({ action:btn.getAttribute('data-key') }); });
  });
  function sendText(){
    var value = document.getElementById('text').value;
    if (!value) return;
    sendInput({ action:'text', text:value });
    document.getElementById('text').value = '';
  }
  document.getElementById('send').addEventListener('click', sendText);
  document.getElementById('text').addEventListener('keydown', function(ev){ if (ev.key === 'Enter') sendText(); });
  document.getElementById('fit').addEventListener('click', function(){
    var on = stage.classList.toggle('fill');
    this.textContent = on ? '适应高度' : '填满宽度';
    if (on) stage.scrollTop = 0;
  });
  document.getElementById('full').addEventListener('click', function(){
    if (document.fullscreenElement) document.exitFullscreen().catch(function(){});
    else document.documentElement.requestFullscreen().catch(function(){});
  });
  document.getElementById('close').addEventListener('click', function(){ window.close(); });
  window.addEventListener('resize', function(){
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type:'viewport', width:window.innerWidth, height:window.innerHeight, dpr:window.devicePixelRatio || 1 }));
  });
  connect();
  fetchStatus();
})();
</script>
</body>
</html>`
  }

  let WebSocketServer
  const loaded = import(pathToFileURL(resolveWsModule())).then((mod) => {
    WebSocketServer = mod.WebSocketServer ?? mod.default?.WebSocketServer
    if (typeof WebSocketServer !== 'function') throw new Error('ws 模块缺少 WebSocketServer')
  }).catch((error) => {
    console.error('[dsh-go-phone] 载入 ws 失败：', error)
  })


  // ---- 应用列表（LSPosed 模块在 system_server 里生成；DSH Go 通道和 KSU 通道都只读文件） --
  const APPLIST_JSON = '/data/system/dsh-stage/applist.json'
  const APPLIST_ICON_DIR = '/data/system/dsh-stage/icons'
  let appListCache = { at: 0, data: null }
  const appIconCache = new Map()

  async function readAppListOnce() {
    const result = await runOnPhone({ command: `cat ${APPLIST_JSON}`, timeoutMs: 20000 }, { audit: false })
    const line = result.stdout.split('\n').map((v) => v.trim()).filter((v) => v.startsWith('{')).pop()
    if (!line) return null
    try {
      const data = JSON.parse(line)
      return data && data.ok === true && Array.isArray(data.apps) ? data : null
    } catch {
      return null
    }
  }

  // A truncated read (half-written JSON while system_server was refreshing) used to be cached
  // for ten minutes and looked like "only a few apps". Retry once and only cache short when
  // the list looks implausibly small.
  async function readAppList() {
    let data = await readAppListOnce()
    if (data !== null && data.apps.length < 10) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      const retry = await readAppListOnce()
      if (retry !== null && retry.apps.length > data.apps.length) data = retry
    }
    return data
  }

  async function ensureAppList(force = false) {
    const cacheTtl = appListCache.data !== null && appListCache.data.apps.length < 10 ? 60 * 1000 : 10 * 60 * 1000
    if (!force && appListCache.data !== null && Date.now() - appListCache.at < cacheTtl) {
      return appListCache.data
    }
    let data = await readAppList()
    if (data !== null && data.apps.length < 10) {
      // system_server may still be scanning packages right after a reboot; ask it to rebuild
      // instead of serving a four-entry list.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await runOnPhone({
          command: 'am broadcast -a com.dshgo.stage.REFRESH_APPLIST >/dev/null 2>&1; sleep 4',
          timeoutMs: 20000,
        }, { audit: false })
        const next = await readAppList()
        if (next !== null && next.apps.length > data.apps.length) data = next
        if (data.apps.length >= 10) break
      }
    }
    if (data === null) {
      // 模块刚刷入/刚重启还没写完：让 system_server 立刻重建一次
      await runOnPhone({
        command: 'am broadcast -a com.dshgo.stage.REFRESH_APPLIST >/dev/null 2>&1; sleep 3',
        timeoutMs: 20000,
      }, { audit: false })
      data = await readAppList()
    }
    if (data === null) {
      // 没有 root / 没装 LSPosed：让手机 App 自己用 PackageManager 枚举（通道为 App 时可用）
      const reply = await requestPhone('applist', {}, 30000, { preferApp: true }).catch(() => null)
      if (reply !== null && reply.ok === true && Array.isArray(reply.apps)) {
        data = { ok: true, count: reply.count ?? reply.apps.length, generated: Date.now(), source: 'app', apps: reply.apps }
      }
    }
    if (data === null) throw new Error('applist-unavailable')
    data.source = data.source ?? 'module'
    appListCache = { at: Date.now(), data }
    return data
  }

  async function runAppListIcon(pkg) {
    const result = await runOnPhone({
      command: `base64 ${APPLIST_ICON_DIR}/${pkg}.png 2>/dev/null`,
      timeoutMs: 20000,
    }, { audit: false })
    const b64 = result.stdout.replace(/\s+/g, '')
    if (b64) return b64
    const reply = await requestPhone('appicon', { pkg }, 20000).catch(() => null)
    if (reply !== null && reply.ok === true && typeof reply.png === 'string') return reply.png
    throw new Error('icon-missing')
  }

  function sendPng(res, base64) {
    const bytes = Buffer.from(base64, 'base64')
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': bytes.length, 'cache-control': 'public, max-age=86400' })
    res.end(bytes)
  }

  function fileMime(name) {
    const ext = (String(name).match(/\.([A-Za-z0-9]+)$/) ?? [])[1]?.toLowerCase() ?? ''
    return ({
      apk: 'application/vnd.android.package-archive',
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
      pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8',
      zip: 'application/zip', gz: 'application/gzip', mp4: 'video/mp4', mp3: 'audio/mpeg',
      doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    })[ext] ?? 'application/octet-stream'
  }

  function pruneFileTickets() {
    const now = Date.now()
    for (const [id, ticket] of fileTickets) {
      if (ticket.expires <= now) fileTickets.delete(id)
    }
  }

  function phoneHttpOrigin(client) {
    const raw = typeof client?._link?.endpoint === 'string' ? client._link.endpoint : ''
    const candidates = [raw, publicEndpoint]
    for (const candidate of candidates) {
      if (candidate.length === 0) continue
      try {
        const u = new URL(candidate)
        const scheme = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:'
        if (u.host.length > 0) return scheme + '//' + u.host
      } catch {}
    }
    return ''
  }

  function normalizeFileDest(name, rawDest) {
    const requestedDest = typeof rawDest === 'string' ? rawDest.trim() : ''
    if (requestedDest.length === 0) return ''
    let dest = requestedDest.replace(/\\/g, '/')
    if (!dest.startsWith('/')) dest = '/sdcard/' + dest.replace(/^\/+/, '')
    if (dest.endsWith('/')) dest += name
    return dest
  }

  /** Offer one local file to the App or KSU module; it downloads over /dsh-go/phone/download. */
  function sendFileToPhone(input = {}) {
    pruneFileTickets()
    const rawPath = typeof input.path === 'string' ? input.path.trim() : ''
    if (rawPath.length === 0) return { ok: false, error: 'path-required' }
    const expanded = rawPath === '~' ? homedir() : rawPath.startsWith('~/') ? join(homedir(), rawPath.slice(2)) : rawPath
    const absolute = resolve(expanded)
    let st
    try { st = statSync(absolute) } catch { return { ok: false, error: 'file-not-found' } }
    if (!st.isFile()) return { ok: false, error: 'not-a-file' }
    const requestedName = typeof input.name === 'string' ? input.name.trim() : ''
    const name = basename(requestedName.length > 0 ? requestedName : absolute).replace(/[\r\n\0]/g, '').slice(0, 180) || basename(absolute)
    const size = st.size
    const mime = fileMime(name)
    const id = randomUUID()
    const expires = Date.now() + 30 * 60 * 1000
    fileTickets.set(id, { path: absolute, name, size, mime, expires })
    // dest: absolute phone path or path relative to /sdcard. A trailing slash means directory.
    const dest = normalizeFileDest(name, typeof input.dest === 'string' ? input.dest : input.savePath)
    const requestedTarget = input.target === 'app' || input.target === 'ksu' ? input.target : 'auto'
    let client
    if (requestedTarget === 'app') client = linkFor('app')
    else if (requestedTarget === 'ksu') client = linkFor('ksu')
    else {
      const outsideShared = dest.startsWith('/')
        && !/^\/(?:sdcard|storage\/emulated\/0|storage\/self\/primary)(?:\/|$)/.test(dest)
      client = outsideShared ? (linkFor('ksu') ?? linkFor('app')) : linkFor('auto')
    }
    if (client === null) {
      fileTickets.delete(id)
      const error = requestedTarget === 'ksu' ? 'ksu-not-connected'
        : requestedTarget === 'app' ? 'app-not-connected' : 'phone-not-connected'
      return { ok: false, error }
    }
    const channel = channelName(client)
    const url = '/dsh-go/phone/download?id=' + encodeURIComponent(id)
    const offer = { type: 'file-offer', id, name, size, mime, url, dest }
    if (channel === 'ksu') {
      const origin = phoneHttpOrigin(client)
      if (origin.length === 0) {
        fileTickets.delete(id)
        return { ok: false, error: 'download-url-unavailable' }
      }
      offer.downloadUrl = origin + url + '&token=' + encodeURIComponent(token)
    }
    if (!sendRaw(client, offer)) {
      fileTickets.delete(id)
      return { ok: false, error: 'phone-send-failed' }
    }
    record({ event: 'file-offer', id, name, size, dest: dest.length > 0 ? dest : null, channel })
    return { ok: true, id, name, size, mime, url, dest, channel }
  }

  function phonePathSegment(segment) {
    const safe = String(segment).replace(/[\\:*?"<>|\x00-\x1f]/g, '_').trim()
    return safe.length > 0 && safe !== '.' && safe !== '..' ? safe : '_'
  }

  function phoneDestRoot(raw) {
    let dest = String(raw ?? '').trim().replace(/\\/g, '/')
    if (dest.length === 0) return '/sdcard/Download/DSH-Go'
    if (!dest.startsWith('/')) dest = '/sdcard/' + dest.replace(/^\/+/, '')
    dest = dest.replace(/\/+$/, '')
    return dest.length > 0 ? dest : '/sdcard'
  }

  function selectFileClient(requestedTarget, dest) {
    if (requestedTarget === 'app') return linkFor('app')
    if (requestedTarget === 'ksu') return linkFor('ksu')
    const outsideShared = dest.startsWith('/')
      && !/^\/(?:sdcard|storage\/emulated\/0|storage\/self\/primary)(?:\/|$)/.test(dest)
    return outsideShared ? (linkFor('ksu') ?? linkFor('app')) : linkFor('auto')
  }

  function collectFolderFiles(root) {
    const files = []
    const errors = []
    let totalSize = 0
    const walk = (dir, relBase, depth) => {
      if (depth > 64) {
        errors.push(dir)
        return
      }
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        errors.push(dir)
        return
      }
      entries.sort((a, b) => String(a.name).localeCompare(String(b.name)))
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        const name = phonePathSegment(entry.name)
        const rel = relBase.length > 0 ? relBase + '/' + name : name
        const abs = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(abs, rel, depth + 1)
          continue
        }
        if (!entry.isFile()) continue
        let size = 0
        try {
          size = statSync(abs).size
        } catch {
          errors.push(abs)
          continue
        }
        files.push({ path: abs, rel, name, size })
        totalSize += size
      }
    }
    walk(root, '', 0)
    return { files, totalSize, errors }
  }

  function waitForFileResult(id, client, onProgress = null) {
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        fileWaiters.delete(id)
        resolvePromise({ ok: false, error: 'file-timeout' })
      }, 2 * 60 * 60 * 1000)
      fileWaiters.set(id, { resolve: resolvePromise, timer, client, onProgress })
    })
  }

  const TRANSFER_RETRY_ERRORS = new Set([
    'channel-closed', 'app-not-connected', 'ksu-not-connected',
    'phone-not-connected', 'phone-send-failed', 'download-url-unavailable',
  ])

  function sleep(ms) {
    return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
  }

  function calcTransferPercent(doneBytes, currentBytes, totalBytes, doneFiles, totalFiles) {
    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      return Math.max(0, Math.min(100, ((doneBytes + currentBytes) / totalBytes) * 100))
    }
    if (Number.isFinite(totalFiles) && totalFiles > 0) {
      return Math.max(0, Math.min(100, (doneFiles / totalFiles) * 100))
    }
    return 0
  }

  function resolveTransferPath(rawPath) {
    const raw = typeof rawPath === 'string' ? rawPath.trim() : ''
    if (raw.length === 0) return { ok: false, error: 'path-required' }
    const expanded = raw === '~' ? homedir() : raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw
    const absolute = resolve(expanded)
    let st
    try { st = statSync(absolute) } catch { return { ok: false, error: 'file-not-found' } }
    if (!st.isFile() && !st.isDirectory()) return { ok: false, error: 'not-a-file' }
    return { ok: true, raw, absolute, st }
  }

  async function waitForTransferClient(requestedTarget, destPath, timeoutMs, onWait) {
    const deadline = Date.now() + timeoutMs
    let notified = false
    while (true) {
      const client = selectFileClient(requestedTarget, destPath)
      if (linkReady(client)) return { ok: true, client }
      if (!notified && typeof onWait === 'function') {
        notified = true
        onWait()
      }
      if (Date.now() >= deadline) {
        const wanted = requestedTarget === 'app' || requestedTarget === 'ksu' ? requestedTarget : 'auto'
        return {
          ok: false,
          error: wanted === 'ksu' ? 'ksu-not-connected'
            : wanted === 'app' ? 'app-not-connected' : 'phone-not-connected',
        }
      }
      await sleep(250)
    }
  }

  async function transferFileWithRetry(file, destPath, requestedTarget, onProgress, onState) {
    let lastError = ''
    for (let attempt = 0; attempt < 8; attempt++) {
      if (typeof onState === 'function') onState({ phase: 'connecting' })
      const ready = await waitForTransferClient(requestedTarget, destPath, 45000, function () {
        if (typeof onState === 'function') onState({ phase: 'reconnecting' })
      })
      if (!ready.ok) return { ok: false, error: ready.error || lastError || 'phone-not-connected' }
      const offer = sendFileToPhone({ path: file.path, name: file.name, dest: destPath, target: requestedTarget })
      if (offer.ok !== true) {
        lastError = offer.error || 'phone-send-failed'
        if (!TRANSFER_RETRY_ERRORS.has(lastError)) return { ok: false, error: lastError }
        await sleep(300)
        continue
      }
      const usedClient = offer.channel === 'ksu' ? channels.ksu : channels.app
      if (typeof onState === 'function') onState({ phase: 'sending', channel: offer.channel, name: file.name })
      const result = await waitForFileResult(offer.id, usedClient, function (received, total) {
        if (typeof onProgress === 'function') onProgress(received, total, offer)
      })
      if (result.ok === true) {
        return {
          ...result,
          id: offer.id,
          name: file.name,
          size: file.size,
          dest: destPath,
          channel: offer.channel,
        }
      }
      lastError = String(result.error || 'failed')
      if (!TRANSFER_RETRY_ERRORS.has(lastError)) return { ok: false, error: lastError, id: offer.id }
      await sleep(250)
    }
    return { ok: false, error: lastError || 'phone-send-failed' }
  }

  /** Send a local file or a whole folder. Folders are offered one file at a
   *  time so the phone writes them sequentially and preserves the directory
   *  structure under dest/<folder name>/<relative path>. The chosen channel
   *  is resolved for every file, so an App/KSU reconnect or channel switch
   *  resumes the remaining files instead of failing thousands at once. */
  async function sendPathToPhone(input = {}, onProgress = null) {
    const checked = resolveTransferPath(input.path)
    if (!checked.ok) return checked
    const absolute = checked.absolute
    const st = checked.st
    const requestedTarget = input.target === 'app' || input.target === 'ksu' ? input.target : 'auto'
    const requestedDestRaw = typeof input.dest === 'string' ? input.dest
      : typeof input.savePath === 'string' ? input.savePath : ''

    const emit = (state) => {
      state.percent = Math.round(calcTransferPercent(state.bytes, state.currentBytes, state.size, state.sent, state.files) * 10) / 10
      if (typeof onProgress === 'function') {
        try { onProgress({ ...state }) } catch {}
      }
      return state.percent
    }

    if (st.isFile()) {
      const requestedName = typeof input.name === 'string' ? input.name.trim() : ''
      const name = basename(requestedName.length > 0 ? requestedName : absolute).replace(/[\r\n\0]/g, '').slice(0, 180) || basename(absolute)
      const dest = normalizeFileDest(name, requestedDestRaw)
      const state = {
        folder: false, name, files: 1, sent: 0, failedCount: 0, size: st.size, bytes: 0,
        dest, channel: null, phase: 'starting', percent: 0,
        currentName: name, currentBytes: 0, currentTotal: st.size,
      }
      emit(state)
      const result = await transferFileWithRetry(
        { path: absolute, name, size: st.size }, dest, requestedTarget,
        function (received, total, offer) {
          state.phase = 'sending'
          if (offer && typeof offer.channel === 'string') state.channel = offer.channel
          state.currentName = name
          state.currentBytes = typeof received === 'number' ? Math.max(0, received) : 0
          state.currentTotal = typeof total === 'number' && total > 0 ? total : st.size
          emit(state)
        },
        function (info) {
          if (!info) return
          if (typeof info.phase === 'string') state.phase = info.phase
          if (typeof info.channel === 'string') state.channel = info.channel
          emit(state)
        },
      )
      if (result.ok !== true) {
        state.phase = 'failed'
        state.currentBytes = 0
        emit(state)
        return { ok: false, error: result.error || 'phone-send-failed', dest, channel: state.channel }
      }
      state.phase = 'done'
      state.sent = 1
      state.bytes = typeof result.bytes === 'number' ? result.bytes : st.size
      state.currentBytes = 0
      state.currentTotal = 0
      state.channel = result.channel || state.channel
      state.percent = 100
      if (typeof onProgress === 'function') { try { onProgress({ ...state }) } catch {} }
      return {
        ok: true, id: result.id, name, size: st.size, mime: fileMime(name), dest,
        channel: result.channel, path: result.path ?? null, bytes: result.bytes ?? st.size,
      }
    }

    const folderName = phonePathSegment(basename(absolute))
    const destRoot = phoneDestRoot(requestedDestRaw)
    const destBase = requestedDestRaw.replace(/\\/g, '/').endsWith('/') && basename(destRoot) === folderName
      ? destRoot
      : destRoot + '/' + folderName
    const collected = collectFolderFiles(absolute)
    if (collected.files.length === 0) {
      return { ok: false, error: collected.errors.length > 0 ? 'folder-read-failed' : 'empty-folder' }
    }
    const state = {
      folder: true, name: folderName, files: collected.files.length, sent: 0, failedCount: 0,
      size: collected.totalSize, bytes: 0, dest: destBase, channel: null, phase: 'starting', percent: 0,
      currentName: '', currentBytes: 0, currentTotal: 0,
    }
    emit(state)
    let sent = 0
    let bytesSent = 0
    const failed = []
    for (const file of collected.files) {
      state.currentName = file.rel
      state.currentBytes = 0
      state.currentTotal = file.size
      state.phase = 'connecting'
      emit(state)
      const result = await transferFileWithRetry(
        { path: file.path, name: file.name, size: file.size }, destBase + '/' + file.rel, requestedTarget,
        function (received, total, offer) {
          state.phase = 'sending'
          if (offer && typeof offer.channel === 'string') state.channel = offer.channel
          state.currentName = file.rel
          state.currentBytes = typeof received === 'number' ? Math.max(0, received) : 0
          state.currentTotal = typeof total === 'number' && total > 0 ? total : file.size
          emit(state)
        },
        function (info) {
          if (!info) return
          if (typeof info.phase === 'string') state.phase = info.phase
          if (typeof info.channel === 'string') state.channel = info.channel
          emit(state)
        },
      )
      if (result.ok === true) {
        sent += 1
        bytesSent += typeof result.bytes === 'number' ? result.bytes : file.size
        state.sent = sent
        state.bytes = bytesSent
        state.channel = result.channel || state.channel
        state.currentBytes = 0
        state.currentTotal = 0
        emit(state)
      } else {
        failed.push({ name: file.rel, error: String(result.error || 'failed') })
        state.failedCount = failed.length
        state.currentBytes = 0
        state.currentTotal = 0
        emit(state)
      }
    }
    state.phase = 'done'
    state.percent = 100
    if (typeof onProgress === 'function') { try { onProgress({ ...state }) } catch {} }
    return {
      ok: sent > 0 || failed.length === 0,
      folder: true,
      name: folderName,
      files: collected.files.length,
      sent,
      failedCount: failed.length,
      failed: failed.slice(0, 12),
      size: collected.totalSize,
      bytes: bytesSent,
      dest: destBase,
      channel: state.channel,
      ...(failed.length === 0 ? {} : { error: sent > 0 ? 'some-files-failed' : 'phone-send-failed' }),
    }
  }

  function pruneFileJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, job] of fileJobs) {
      if (job.finishedAt && job.finishedAt < cutoff) fileJobs.delete(id)
    }
  }

  function publicFileJob(job) {
    return {
      id: job.id,
      done: job.done === true,
      ok: job.ok === true,
      error: typeof job.error === 'string' ? job.error : '',
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? null,
      folder: job.folder === true,
      name: job.name,
      files: job.files,
      sent: job.sent,
      failedCount: job.failedCount,
      size: job.size,
      bytes: job.bytes,
      dest: job.dest,
      channel: job.channel,
      phase: job.phase,
      percent: typeof job.percent === 'number' ? job.percent : 0,
      currentName: job.currentName,
      currentBytes: job.currentBytes,
      currentTotal: job.currentTotal,
      result: job.done ? job.result : null,
    }
  }

  function startFileJob(input = {}) {
    pruneFileJobs()
    const checked = resolveTransferPath(input.path)
    if (!checked.ok) return checked
    const id = randomUUID()
    const job = {
      id, startedAt: Date.now(), done: false, ok: false, error: '', finishedAt: null,
      folder: checked.st.isDirectory(), name: basename(checked.absolute),
      files: checked.st.isDirectory() ? 0 : 1, sent: 0, failedCount: 0,
      size: checked.st.isDirectory() ? 0 : checked.st.size, bytes: 0,
      dest: '', channel: null, phase: 'starting', percent: 0,
      currentName: '', currentBytes: 0, currentTotal: 0, result: null,
    }
    fileJobs.set(id, job)
    void sendPathToPhone(input, function (snapshot) {
      for (const key of ['folder', 'name', 'files', 'sent', 'failedCount', 'size', 'bytes', 'dest', 'channel', 'phase', 'percent', 'currentName', 'currentBytes', 'currentTotal']) {
        if (snapshot[key] !== undefined) job[key] = snapshot[key]
      }
    }).then(function (result) {
      job.done = true
      job.ok = result.ok === true
      job.error = typeof result.error === 'string' ? result.error : ''
      job.finishedAt = Date.now()
      job.result = result
      for (const key of ['folder', 'name', 'files', 'sent', 'failedCount', 'size', 'bytes', 'dest', 'channel']) {
        if (result[key] !== undefined) job[key] = result[key]
      }
      job.phase = job.ok === true || job.sent > 0 ? 'done' : 'failed'
      if (job.ok === true || job.sent > 0) job.percent = 100
      job.currentBytes = 0
      job.currentTotal = 0
    }).catch(function (error) {
      job.done = true
      job.ok = false
      job.error = String(error?.message ?? error)
      job.finishedAt = Date.now()
      job.phase = 'failed'
    })
    return { ok: true, jobId: id, job: publicFileJob(job) }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-go/phone/download',
    handler: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end()
        return
      }
      if (!tokenMatches(token, queryParam(req, 'token'))) { res.writeHead(401).end(); return }
      pruneFileTickets()
      const id = queryParam(req, 'id') ?? ''
      const ticket = fileTickets.get(id)
      if (ticket === undefined) {
        jsonResponse(res, 404, { ok: false, error: 'file-ticket-not-found' })
        return
      }
      let st
      try { st = statSync(ticket.path) } catch {
        fileTickets.delete(id)
        jsonResponse(res, 404, { ok: false, error: 'file-missing' })
        return
      }
      if (!st.isFile()) {
        fileTickets.delete(id)
        jsonResponse(res, 404, { ok: false, error: 'not-a-file' })
        return
      }
      const headers = {
        'content-type': ticket.mime,
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(ticket.name),
        'cache-control': 'no-store',
        'accept-ranges': 'bytes',
      }
      let start = 0
      let end = st.size - 1
      let status = 200
      const match = typeof req.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim()) : null
      if (match !== null) {
        const from = match[1] === '' ? null : Number(match[1])
        const to = match[2] === '' ? null : Number(match[2])
        if (from === null && to !== null) {
          start = Math.max(0, st.size - to)
        } else if (from !== null) {
          start = from
          if (to !== null) end = Math.min(end, to)
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= st.size) {
          res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end()
          return
        }
        status = 206
        headers['content-range'] = `bytes ${start}-${end}/${st.size}`
      }
      headers['content-length'] = String(end - start + 1)
      res.writeHead(status, headers)
      if (req.method === 'HEAD') { res.end(); return }
      const stream = createReadStream(ticket.path, { start, end })
      stream.on('error', () => { try { res.destroy() } catch {} })
      res.on('close', () => { try { stream.destroy() } catch {} })
      stream.pipe(res)
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-go/phone/status',
    handler: (req, res) => {
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return }
      // 手机桥用自己的配对码认证，不要求浏览器登录 Cookie。
      if (!tokenMatches(token, queryParam(req, 'token'))) { res.writeHead(401).end(); return }
      // 本机 ws 端点：与 Web UI 同一个监听端口，路径固定。前端在 dsh-app:// 壳里
      // window.location.origin 不是 http(s)，自己拼不出来，所以由这里给出真值。
      const localPort = req.socket?.localPort
      const localWs = typeof localPort === 'number' && localPort > 0
        ? 'ws://127.0.0.1:' + localPort + '/dsh-go/phone'
        : null
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ...statusSnapshot(), localWs }))
    },
  }))

  // ── KSU 模块开关（电脑端面板的一枚 HTTP 入口）──────────────────────────────
  // GET 读全部开关，POST {key,value} 落一个。手机侧的实际动作仍由桥执行：
  // adbNoPrompt 走 adbmode 命令，USB/无线调试走 settings put。
  async function readSwitchSnapshot() {
    const out = await requestPhone('exec', {
      command:
        'echo "usb=$(settings get global adb_enabled)";'
        + 'echo "wifi=$(settings get global adb_wifi_enabled)";'
        + 'echo "secure=$(getprop ro.adb.secure)";'
        + 'echo "port=$(getprop service.adb.tcp.port)";'
        + 'echo "mode=$(cat /data/adb/modules/dsh_phone/adb-mode 2>/dev/null)";'
        + 'echo "listen=$(ss -tln 2>/dev/null | grep -c 5555)"',
    }, 15000, { target: 'ksu' })
    const text = String(out?.stdout ?? '')
    const pick = (key) => (text.match(new RegExp('^' + key + '=(.*)$', 'm')) ?? [])[1] ?? ''
    const secure = pick('secure').trim()
    const tcpPort = pick('port').trim()
    const listening = Number(pick('listen').trim()) > 0
    adbListening = listening
    adbNoPromptOn = pick('mode').trim() === 'on'
    syncAdbTool()
    return {
      ok: true,
      usbDebugging: pick('usb').trim() === '1',
      wifiDebugging: pick('wifi').trim() === '1',
      adbNoPrompt: pick('mode').trim() === 'on',
      secure,
      adbPort: tcpPort,
      // 前端卡片读的是这两个：有没有真的在监听，以及模块是否可达
      adb: { secure, port: '5555', tcpPort, listening },
      bridgeAvailable: true,
    }
  }

  async function writeSwitch(key, value) {
    // 现场诊断：每次开关调用和桥的回复都记一行，用来定位「点了没反应」断在哪一环。
    const trace = (line) => {
      try { appendFileSync('/tmp/dsh-go-phone-switch.log', new Date().toISOString() + ' ' + line + '\n') } catch {}
    }
    trace('writeSwitch key=' + key + ' value=' + String(value))
    if (key === 'adbNoPrompt') {
      try {
        // adbmode 只存在于 KSU 模块里：App 桥没有这个命令，走 auto 会落到 App 通道
        // 然后静默超时（看起来就是「点了没反应」）。这里必须钉死 ksu。
        const reply = await requestPhone('adbmode', { value: value ? 'on' : 'off' }, 30000, { target: 'ksu' })
        trace('adbmode reply ' + JSON.stringify(reply).slice(0, 400))
      } catch (error) {
        trace('adbmode ERROR ' + String((error && error.message) || error))
        throw error
      }
      return
    }
    const mapped = key === 'usbDebugging' ? 'adb_enabled'
      : key === 'wifiDebugging' ? 'adb_wifi_enabled' : null
    if (mapped === null) throw new Error('unknown switch: ' + key)
    await requestPhone('exec', {
      command: 'settings put global ' + mapped + ' ' + (value ? 1 : 0),
    }, 15000, { target: 'ksu' })
    trace('settings done ' + mapped + '=' + (value ? 1 : 0))
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-go/phone/settings',
    handler: async (req, res) => {
      if (!tokenMatches(token, queryParam(req, 'token'))) { res.writeHead(401).end(); return }
      if (req.method === 'GET') {
        try {
          const snapshot = await readSwitchSnapshot()
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(snapshot))
        } catch (error) {
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: String(error?.message ?? error) }))
        }
        return
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req).catch(() => ({}))
        try {
          await writeSwitch(String(body?.key ?? ''), Boolean(body?.value))
          const snapshot = await readSwitchSnapshot()
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(snapshot))
        } catch (error) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: String(error?.message ?? error) }))
        }
        return
      }
      res.writeHead(405, { allow: 'GET, POST' }).end()
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-go/phone/screen',
    handler: (req, res) => {
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return }
      if (!gate(req, res)) return
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'SAMEORIGIN',
      })
      res.end(screenPage())
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-go/phone/manage',
    handler: (req, res) => {
      let route = ''
      try { route = new URL(req.url ?? '/', 'http://phone.invalid').pathname } catch {}
      if (!gate(req, res)) return
      ensureLanForRequest(req)
      if (route === '/dsh-go/phone/manage/status' && req.method === 'GET') {
        // 本机 ws 端点由监听端口推出来：前端在 dsh-app:// 壳里拼不出可用地址。
        const port = req.socket?.localPort
        const localWs = typeof port === 'number' && port > 0
          ? 'ws://127.0.0.1:' + port + '/dsh-go/phone'
          : null
        jsonResponse(res, 200, { ...statusSnapshot(), token, localWs })
        return
      }

      if (route === '/dsh-go/phone/manage/lan') {
        if (req.method === 'GET') {
          jsonResponse(res, 200, { ok: true, lan: lanSnapshot() })
          return
        }
        if (req.method === 'POST') {
          void (async () => {
            try {
              const body = await readJsonBody(req).catch(() => ({}))
              const enabled = body?.enabled === true
              if (enabled) {
                const targetPort = localPortOf(req)
                if (targetPort === null) {
                  jsonResponse(res, 500, { ok: false, error: 'local-port-unknown', lan: lanSnapshot() })
                  return
                }
                await enableLanProxy(targetPort)
              } else {
                await disableLanProxy()
              }
              jsonResponse(res, 200, { ok: true, lan: lanSnapshot() })
            } catch (error) {
              jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error), lan: lanSnapshot() })
            }
          })()
          return
        }
        jsonResponse(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }

      if (route === '/dsh-go/phone/manage/send-file' && req.method === 'POST') {
        void (async () => {
          try {
            const body = await readJsonBody(req).catch(() => ({}))
            const result = startFileJob(body)
            jsonResponse(res, result.ok === true ? 200 : 502, result)
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/send-file/status' && req.method === 'GET') {
        pruneFileJobs()
        const id = queryParam(req, 'id') ?? ''
        const job = fileJobs.get(id)
        if (job === undefined) {
          jsonResponse(res, 404, { ok: false, error: 'job-not-found' })
          return
        }
        jsonResponse(res, 200, { ok: true, job: publicFileJob(job) })
        return
      }

      // KSU 模块的开关：GET 读实时状态，POST {key,value} 落一个。
      // 开关本身住在手机模块里（adb-mode / settings），插件只负责下指令。
      if (route === '/dsh-go/phone/manage/switches') {
        if (req.method === 'GET') {
          void (async () => {
            try { jsonResponse(res, 200, await readSwitchSnapshot()) }
            catch (error) { jsonResponse(res, 503, { error: String(error?.message ?? error) }) }
          })()
          return
        }
        if (req.method === 'POST') {
          void (async () => {
            try {
              const body = await readJsonBody(req).catch(() => ({}))
              await writeSwitch(String(body?.key ?? ''), Boolean(body?.value))
              jsonResponse(res, 200, await readSwitchSnapshot())
            } catch (error) {
              jsonResponse(res, 400, { error: String(error?.message ?? error) })
            }
          })()
          return
        }
        res.writeHead(405, { allow: 'GET, POST' }).end()
        return
      }

      if (route === '/dsh-go/phone/manage/apps' && req.method === 'GET') {
        void (async () => {
          try {
            const data = await ensureAppList()
            jsonResponse(res, 200, data)
          } catch (error) {
            jsonResponse(res, 502, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/apps/icon' && req.method === 'GET') {
        void (async () => {
          try {
            const pkg = queryParam(req, 'pkg')
            if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(pkg || '')) {
              jsonResponse(res, 400, { ok: false, error: 'invalid-package' })
              return
            }
            const cached = appIconCache.get(pkg)
            if (cached !== undefined && Date.now() - cached.at < 24 * 3600 * 1000) {
              sendPng(res, cached.png)
              return
            }
            const png = await runAppListIcon(pkg)
            appIconCache.set(pkg, { at: Date.now(), png })
            sendPng(res, png)
          } catch (error) {
            jsonResponse(res, 502, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/token' && req.method === 'POST') {
        void readJsonBody(req).then((body) => {
          const next = typeof body?.token === 'string' ? body.token.trim() : ''
          if (next.length < 8 || next.length > 256) {
            jsonResponse(res, 400, { ok: false, error: 'token-length' })
            return
          }
          token = next
          try {
            persistToken(next)
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: 'persist-failed', detail: String(error?.message ?? error) })
            return
          }
          jsonResponse(res, 200, { ok: true, token: next })
          console.log('[dsh-go-phone] 配对码已更新；手机端需要填同一个新配对码')
        }).catch(() => jsonResponse(res, 400, { ok: false, error: 'bad-body' }))
        return
      }
      if (route === '/dsh-go/phone/manage/endpoint' && req.method === 'POST') {
        void readJsonBody(req).then((body) => {
          const normalized = normalizeEndpoint(body?.url)
          if (normalized === null) {
            jsonResponse(res, 400, { ok: false, error: 'endpoint-invalid' })
            return
          }
          publicEndpoint = normalized
          try {
            persistConfig({ publicEndpoint: normalized })
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: 'persist-failed', detail: String(error?.message ?? error) })
            return
          }
          jsonResponse(res, 200, { ok: true, publicEndpoint: normalized })
          console.log('[dsh-go-phone] 对外 WS 地址已更新：' + (normalized || '(空)'))
        }).catch(() => jsonResponse(res, 400, { ok: false, error: 'bad-body' }))
        return
      }
      if (route === '/dsh-go/phone/manage/disconnect' && req.method === 'POST') {
        for (const key of ['app', 'ksu']) {
          const client = channels[key]
          if (client !== null && client.readyState === 1) {
            try { client.close(4001, 'disconnected by user') } catch {}
          }
        }
        jsonResponse(res, 200, { ok: true })
        return
      }
      if (route === '/dsh-go/phone/manage/screen/status' && req.method === 'GET') {
        jsonResponse(res, 200, { ok: true, link, screen: screenStatus() })
        return
      }
      if (route === '/dsh-go/phone/manage/screen/start' && req.method === 'POST') {
        void (async () => {
          try {
            const body = await readJsonBody(req)
            const result = await startVirtualScreen(body)
            jsonResponse(res, result.ok === true ? 200 : 502, { ok: result.ok === true, error: result.error ?? '', channel: screen.channel, screen: screenStatus() })
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/screen/stop' && req.method === 'POST') {
        void (async () => {
          try {
            const result = await stopVirtualScreen()
            jsonResponse(res, 200, { ok: result.ok === true, error: result.error ?? '', screen: screenStatus() })
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/screen/frame' && req.method === 'GET') {
        void (async () => {
          try {
            let after = -1
            try { after = Number(new URL(req.url ?? '/', 'http://phone.invalid').searchParams.get('after') ?? -1) } catch {}
            const result = await frameVirtualScreen(Number.isFinite(after) ? after : -1)
            jsonResponse(res, 200, {
              ok: result.ok === true,
              error: result.error ?? '',
              busy: result.busy === true,
              state: typeof result.state === 'string' ? result.state : '',
              hasFrame: typeof result.image === 'string' && result.image.length > 0,
              image: typeof result.image === 'string' ? result.image : null,
              width: screen.width,
              height: screen.height,
              sequence: screen.sequence,
            })
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      if (route === '/dsh-go/phone/manage/screen/input' && req.method === 'POST') {
        void (async () => {
          try {
            if (!screen.active) {
              jsonResponse(res, 409, { ok: false, error: 'screen-not-started' })
              return
            }
            const body = await readJsonBody(req)
            const gesture = typeof body?.action === 'string' ? body.action : ''
            if (!['tap', 'long', 'swipe', 'key', 'text', 'back', 'home', 'recents'].includes(gesture)) {
              jsonResponse(res, 400, { ok: false, error: 'invalid-action' })
              return
            }
            const result = await inputVirtualScreen({
              gesture,
              x: body?.x, y: body?.y, x2: body?.x2, y2: body?.y2,
              durationMs: body?.durationMs, key: body?.key, text: body?.text,
            })
            jsonResponse(res, result.ok === true ? 200 : 502, { ok: result.ok === true, error: result.error ?? '', screen: screenStatus() })
          } catch (error) {
            jsonResponse(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        })()
        return
      }
      jsonResponse(res, 404, { ok: false, error: 'not-found' })
    },
  }))

  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/dsh-go/phone/screen-stream',
    handler: (req, socket) => {
      // Same DSH login Cookie as the management API; this is a browser stream, not the phone link.
      const rejection = ctx.connection.requestRejection(req)
      if (rejection !== undefined) { reject(socket, rejection, 'Unauthorized'); return }
      if (screenViewers.size >= 8) { reject(socket, 503, 'Too Many Viewers'); return }
      void loaded.then(() => {
        if (typeof WebSocketServer !== 'function') { reject(socket, 503, 'Stream Unavailable'); return }
        const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 * 1024 })
        wss.handleUpgrade(req, socket, Buffer.alloc(0), (viewer) => {
          const entry = { socket: viewer, viewport: null, connectedAt: Date.now(), needsKey: true }
          screenViewers.add(entry)
          sendViewer(entry, screenStreamStatus())
          if (screen.active) {
            // A still snapshot paints the frame while the decoder waits for the IDR.
            if (screen.frame !== null) {
              sendViewer(entry, {
                type: 'frame', sequence: screen.sequence, width: screen.width,
                height: screen.height, image: screen.frame.toString('base64'), at: screen.frameAt,
              })
            }
            syncScreenWatch()
            // Even if another viewer already enabled watch, ask for a fresh IDR.
            void screenRequest({ action: 'sync' }, 2000, screen.channel)
          } else {
            syncScreenWatch()
          }
          viewer.on('message', (data) => {
            let message
            try { message = JSON.parse(String(data)) } catch { return }
            if (message === null || typeof message !== 'object') return
            if (message.type === 'viewport') {
              const width = Number(message.width)
              const height = Number(message.height)
              if (Number.isFinite(width) && Number.isFinite(height)) {
                entry.viewport = { width, height, dpr: Number(message.dpr) || 1 }
              }
              return
            }
            if (message.type === 'ping') {
              sendViewer(entry, { type: 'pong', at: Date.now() })
              return
            }
            if (message.type === 'resync') {
              if (screen.active) void screenRequest({ action: 'sync' }, 2000, screen.channel)
              return
            }
            if (message.type === 'touch') {
              if (!screen.active) return
              const input = message.input
              if (input !== 'down' && input !== 'move' && input !== 'up' && input !== 'cancel') return
              const client = linkFor(screen.channel)
              if (client === null || !hasCap(client, 'screen')) return
              const tx = Math.max(0, Math.min(1, Number(message.x) || 0))
              const ty = Math.max(0, Math.min(1, Number(message.y) || 0))
              // Fire-and-forget over the same ordered socket as control messages,
              // so down/move/up stay in order and never wait for an HTTP round trip.
              sendRaw(client, { type: 'touch', input, x: tx, y: ty })
            }
          })
          viewer.on('close', () => {
            screenViewers.delete(entry)
            syncScreenPump()
            syncScreenWatch()
          })
          viewer.on('error', () => {})
          console.log('[dsh-go-phone] 虚拟屏页面已连接', screenViewers.size)
        })
      })
    },
  }))

  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/dsh-go/phone',
    handler: (req, socket) => {
      // 配对码即认证；不要求浏览器登录 Cookie，手机只带 ?token=。
      if (!tokenMatches(token, queryParam(req, 'token'))) { reject(socket, 401, 'Unauthorized'); return }
      void loaded.then(() => {
        const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 * 1024 })
        wss.handleUpgrade(req, socket, Buffer.alloc(0), (client) => {
          sockets.add(client)
          lastSeen = Date.now()
          console.log('[dsh-go-phone] 手机已连接', req.socket?.remoteAddress ?? '')
          sendRaw(client, { type: 'welcome', server: 'dsh-go-phone', version: 1, now: new Date().toISOString() })

          // Liveness. A half-open socket through the relay (phone lost the network while
          // dozing) never fires 'close', so every request written into it just sat in
          // pending until the caller gave up minutes later. Silence for 45 s is treated as
          // a dead link: in-flight requests fail at once and the socket is torn down.
          const heartbeat = setInterval(() => {
            const idle = Date.now() - lastSeen
            if (idle > 45000) {
              record({ event: 'link-timeout', channel: channelName(client), idleMs: idle })
              failPendingFor(client, 'phone-offline')
              try { client.terminate() } catch {}
              return
            }
            sendRaw(client, { type: 'ping', at: Date.now() })
          }, 15000)
          heartbeat.unref?.()

          client.on('message', (data, isBinary) => {
            lastSeen = Date.now()
            // ws ≥8 hands TEXT frames over as a Buffer with isBinary=false, so branching on
            // `typeof data !== 'string'` swallowed every JSON control frame (hello included)
            // and the phone stayed connected-but-invisible. A tunnel frame always starts with
            // a 1..64 byte id length, so a leading '{' or '[' can only be JSON.
            const buf = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data : '')
            const textFrame = typeof data === 'string' || isBinary === false || buf[0] === 0x7b || buf[0] === 0x5b
            if (!textFrame) {
              const n = buf[0] ?? 0
              if (n === 0) {
                // H.264 video packet from the module: 0x00 | flags | w | h | ptsUs | seq | len | payload.
                if (buf.length >= 30) {
                  const flags = buf[1]
                  const width = buf.readUInt32BE(2)
                  const height = buf.readUInt32BE(6)
                  const ptsUs = Number(buf.readBigUInt64BE(10))
                  const sequence = Number(buf.readBigUInt64BE(18))
                  const len = buf.readUInt32BE(26)
                  if (len > 0 && buf.length >= 30 + len) {
                    if (screen.channel !== null && channelName(client) !== screen.channel) return
                    if (client !== current && screen.channel === null) return
                    acceptVideoFrame(buf.subarray(0, 30 + len), {
                      key: (flags & 1) === 1, width, height, ptsUs, sequence,
                    })
                  }
                }
                return
              }
              if (n > 0 && buf.length >= 1 + n) {
                const sock = tunnelSockets.get(buf.subarray(1, 1 + n).toString())
                if (sock) sock.write(buf.subarray(1 + n))
              }
              return
            }
            let message
            try { message = JSON.parse(buf.toString('utf8')) } catch { return }
            if (message === null || typeof message !== 'object') return
            if (message.type === 'hello') {
              const clientDevice = {
                id: typeof message.device?.id === 'string' ? message.device.id : null,
                name: typeof message.device?.name === 'string' ? message.device.name : null,
                model: typeof message.device?.model === 'string' ? message.device.model : null,
                android: typeof message.device?.android === 'string' ? message.device.android : null,
                appVersion: typeof message.device?.appVersion === 'string' ? message.device.appVersion : null,
                suInstalled: typeof message.device?.suInstalled === 'boolean' ? message.device.suInstalled : null,
              }
              const reported = message.link !== null && typeof message.link === 'object' ? message.link : {}
              const tier = ['root', 'privileged', 'user'].includes(reported.tier) ? reported.tier : null
              const clientLink = {
                tier,
                preference: typeof reported.preference === 'string' ? reported.preference : null,
                suInstalled: typeof reported.suInstalled === 'boolean' ? reported.suInstalled : null,
                privilegedReady: typeof reported.privilegedReady === 'boolean' ? reported.privilegedReady : null,
                backend: typeof reported.backend === 'string' ? reported.backend : null,
                endpoint: typeof reported.endpoint === 'string' ? reported.endpoint : null,
                channel: reported.channel === 'ksu' ? 'ksu' : 'app',
                virtualScreen:
                  typeof reported.virtualScreen === 'boolean'
                    ? reported.virtualScreen
                    : tier === 'root' || tier === 'privileged',
              }
              client._role = clientLink.channel
              client._device = clientDevice
              client._link = clientLink

              // Independent channels: a reconnecting sibling never evicts the other slot.
              const role = clientLink.channel
              const previous = channels[role]
              channels[role] = client
              if (previous !== null && previous !== client && previous.readyState === 1) {
                try { previous.close(4000, 'replaced') } catch {}
              }
              // The replaced connection's tunnels are dead the moment it closes.
              if (previous !== null && previous !== client) void closeTunnelsFor(role)
              current = pickPrimary()
              if (current === null) return
              device = current._device ?? null
              link = current._link ?? null
              record({ event: 'connected', channel: role, primary: channelName(current), device: clientDevice, link: clientLink })
              sendRaw(client, {
                type: 'hello-ack', device: clientDevice, link: clientLink,
                server: 'dsh-go-phone', version: 1, primary: current === client,
              })
              console.log('[dsh-go-phone] ' + role + ' 通道上线' + (current === client ? '（默认路由）' : '（备用）'))
              return
            }
            if (message.type === 'tunnel') {
              const tunnelId = typeof message.id === 'string' ? message.id : ''
              if (tunnelId.length > 0 && ((message.op === 'closed') || (message.op === 'open' && message.ok === false))) {
                // TCP/UDP peer went away or failed to open: tear down the local side.
                closeTunnelSocket(tunnelId, false)
              }
              return
            }
            if (message.type === 'pong' || message.type === 'ping') {
              if (message.type === 'ping') sendRaw(client, { type: 'pong', at: Date.now() })
              return
            }
            if ((message.type === 'applist' || message.type === 'appicon') && typeof message.id === 'string') {
              const entry = pending.get(message.id)
              if (entry === undefined) return
              pending.delete(message.id)
              clearTimeout(entry.timer)
              entry.resolve({ ok: true, id: message.id, ...message })
              return
            }
            if (message.type === 'result' && typeof message.id === 'string') {
              const entry = pending.get(message.id)
              if (entry === undefined) return
              pending.delete(message.id)
              clearTimeout(entry.timer)
              lastMode = ['root', 'privileged', 'user'].includes(message.mode) ? message.mode : null
              entry.resolve({ ok: true, id: message.id, ...message })
              return
            }
            if (message.type === 'adb' && typeof message.id === 'string') {
              const entry = pending.get(message.id)
              if (entry === undefined) return
              pending.delete(message.id)
              clearTimeout(entry.timer)
              entry.resolve({ ...message, ok: message.ok === true })
              return
            }
            if (message.type === 'adbmode' && typeof message.id === 'string') {
              // 模块的 adbmode 回包是独立 type；之前没有分支接它，POST 会一直等到 35s 超时，
              // 面板开关看起来就是变灰锁死，刷新页面才恢复。
              const entry = pending.get(message.id)
              if (entry === undefined) return
              pending.delete(message.id)
              clearTimeout(entry.timer)
              entry.resolve({ ...message, ok: message.ok === true })
              return
            }
            if (message.type === 'adb-file-start' && typeof message.id === 'string') {
              const entry = pending.get(message.id)
              if (entry === undefined) return
              adbFiles.set(message.id, { entry, chunks: [], bytes: 0, path: typeof message.path === 'string' ? message.path : '' })
              return
            }
            if (message.type === 'adb-file-chunk' && typeof message.id === 'string') {
              const transfer = adbFiles.get(message.id)
              if (transfer === undefined) return
              if (typeof message.data !== 'string') return
              const buf = Buffer.from(message.data, 'base64')
              transfer.chunks.push(buf)
              transfer.bytes += buf.length
              return
            }
            if (message.type === 'adb-file-end' && typeof message.id === 'string') {
              const transfer = adbFiles.get(message.id)
              if (transfer === undefined) return
              adbFiles.delete(message.id)
              pending.delete(message.id)
              clearTimeout(transfer.entry.timer)
              transfer.entry.resolve({
                ok: message.ok === true,
                id: message.id,
                path: transfer.path,
                bytes: transfer.bytes,
                error: typeof message.error === 'string' ? message.error : null,
                data: Buffer.concat(transfer.chunks),
              })
              return
            }
            if (message.type === 'screen-frame') {
              if (screen.channel !== null && channelName(client) !== screen.channel) return
              if (client !== current && screen.channel === null) return
              acceptPushedFrame(message)
              return
            }
            if (message.type === 'screen-result' && typeof message.id === 'string') {
              // Match by request id only. The id is a fresh UUID per request, so a
              // reply cannot belong to another request; gating on "this is still the
              // primary link" dropped perfectly good replies when the module channel
              // answered while the App channel was primary, and the caller then
              // reported screen-timeout after 12 s with nothing wrong on the phone.
              const entry = screenPending.get(message.id)
              if (entry === undefined) return
              screenPending.delete(message.id)
              clearTimeout(entry.timer)
              applyScreenStatus(message)
              const bytes = typeof message.bytes === 'string' && message.bytes.length > 0
                ? Buffer.from(message.bytes, 'base64') : null
              if (bytes !== null) { screen.frame = bytes; screen.frameAt = Date.now() }
              entry.resolve({ ok: message.ok === true, id: message.id, ...message })
              return
            }
            if (message.type === 'audit') {
              record({ event: 'phone-audit', entry: message.entry ?? null })
            }
            if (message.type === 'file-progress' && typeof message.id === 'string') {
              const waiter = fileWaiters.get(message.id)
              if (waiter !== undefined && typeof waiter.onProgress === 'function') {
                const received = Number(message.received)
                const total = Number(message.total)
                waiter.onProgress(
                  Number.isFinite(received) ? received : 0,
                  Number.isFinite(total) ? total : 0,
                )
              }
              return
            }
            if (message.type === 'file-result' && typeof message.id === 'string') {
              record({
                event: message.ok === true ? 'file-done' : 'file-failed',
                id: message.id,
                path: typeof message.path === 'string' ? message.path : null,
                bytes: typeof message.bytes === 'number' ? message.bytes : null,
                error: typeof message.error === 'string' ? message.error : null,
              })
              const waiter = fileWaiters.get(message.id)
              if (waiter !== undefined) {
                fileWaiters.delete(message.id)
                clearTimeout(waiter.timer)
                waiter.resolve({
                  ok: message.ok === true,
                  path: typeof message.path === 'string' ? message.path : null,
                  bytes: typeof message.bytes === 'number' ? message.bytes : null,
                  error: typeof message.error === 'string' ? message.error : null,
                })
              }
            }
          })

          client.on('close', () => {
            clearInterval(heartbeat)
            sockets.delete(client)
            const role = channelName(client)
            if (role !== null && channels[role] === client) channels[role] = null
            // Requests in flight on this link only; the sibling channel keeps its own.
            failPendingFor(client, 'channel-closed')
            for (const [id, waiter] of fileWaiters) {
              if (waiter.client !== client) continue
              clearTimeout(waiter.timer)
              fileWaiters.delete(id)
              waiter.resolve({ ok: false, error: 'channel-closed' })
            }
            for (const [id, sock] of tunnelSockets) {
              if (sock._channel === role) { try { sock.destroy() } catch {}; tunnelSockets.delete(id) }
            }
            // Listeners must go too, or the port stays bound with no owner.
            void closeTunnelsFor(role)
            if (client !== current) {
              record({ event: 'channel-closed', channel: role })
              current = pickPrimary()
              return
            }
            const previous = channelName(current)
            current = pickPrimary()
            device = current?._device ?? null
            link = current?._link ?? null
            const screenWasActive = screen.active === true
            if (current === null) {
              screen.active = false
              screen.displayId = 0
              screen.width = 0
              screen.height = 0
              screen.packageName = ''
              screen.sequence = 0
              screen.frame = null
              screen.frameAt = 0
              if (screenWasActive) record({ event: 'screen-stop', reason: 'phone-disconnected' })
              record({ event: 'disconnected' })
              console.log('[dsh-go-phone] 手机全部断开')
              return
            }
            record({ event: 'channel-switched', from: previous, channel: channelName(current), device, link })
            console.log('[dsh-go-phone] 默认路由切到', channelName(current))
            if (screenWasActive && !hasCap(current, 'screen')) {
              screen.active = false
              record({ event: 'screen-stop', reason: 'channel-switched' })
            }
          })
          client.on('error', (error) => { console.warn('[dsh-go-phone] ws error', error?.message ?? error) })
        })
      })
    },
  }))

  /**
   * Send one message to a channel and await its reply.
   * options.target: 'app' | 'ksu' | 'auto' (default) — 'ksu' is the only route that guarantees
   * root, 'app' the only route that is guaranteed to work without a module.
   * options.capability: required capability; an explicit target that lacks it is rejected.
   */
  async function requestPhone(type, payload = {}, timeoutMs = 20000, options = {}) {
    const wanted = options.target === 'app' || options.target === 'ksu' ? options.target : 'auto'
    const target = linkFor(wanted)
    if (target === null) {
      throw new Error(wanted === 'ksu' ? 'KSU 通道未连接' : wanted === 'app' ? 'App 通道未连接' : '手机未连接')
    }
    if (typeof options.capability === 'string' && !hasCap(target, options.capability)) {
      throw new Error(channelName(target) + ' 通道不支持 ' + options.capability)
    }
    // A silent link would otherwise swallow this request for the whole timeout budget;
    // better to say the phone is offline now than to look hung.
    const idle = Date.now() - lastSeen
    if (lastSeen > 0 && idle > 45000) {
      throw new Error('手机已离线 ' + Math.round(idle / 1000) + ' 秒（通道 ' + channelName(target) + '）')
    }
    const id = randomUUID()
    const started = Date.now()
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ ok: false, error: 'phone-timeout', id })
      }, timeoutMs + 5000)
      pending.set(id, { resolve, timer, started, command: type, client: target })
    })
    const sent = sendRaw(target, { type, id, ...payload })
    if (!sent) throw new Error('手机连接已断开')
    return promise
  }

  async function runOnPhone(args, options = {}) {
    const audit = options.audit !== false
    const command = typeof args?.command === 'string' ? args.command : ''
    if (command.trim().length === 0) throw new Error('command 不能为空')
    // root=true forces the KSU channel: only it can promise uid 0 on every device.
    const wantRoot = args?.root === true || options.target === 'ksu'
    const client = linkFor(options.target === 'app' ? 'app' : wantRoot ? 'ksu' : 'auto')
    if (client === null) {
      throw new Error(wantRoot
        ? 'KSU 通道未连接：root 级命令需要模块通道'
        : '手机未连接：请先在 DSH Go 里启用手机桥并连上本机')
    }
    const requested = Number(args?.timeoutMs)
    const timeoutMs = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 120000) : 30000
    const id = randomUUID()
    const started = Date.now()
    // The audit ring keeps 200 rows in memory and on disk: a multi-MB script
    // would bloat both, so only a head excerpt plus its length is recorded.
    if (audit) record({ event: 'exec', id, command: auditExcerpt(command), commandChars: command.length, timeoutMs, device })
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ ok: false, error: 'phone-timeout', id })
      }, timeoutMs + 10000)
      pending.set(id, { resolve, timer, started, command, client })
    })
    const sent = sendRaw(client, { type: 'exec', id, command, timeoutMs, cwd: typeof args?.cwd === 'string' ? args.cwd : null })
    if (!sent) throw new Error('手机连接已断开')
    const result = await promise
    const durationMs = Date.now() - started
    if (result.ok !== true) {
      if (audit) record({ event: 'exec-failed', id, error: result.error, durationMs })
      throw new Error(result.error === 'phone-timeout' ? '手机执行超时' : '手机在执行中断开了连接')
    }
    if (audit) record({
      event: 'exec-result', id, exitCode: result.exitCode ?? null,
      stdoutChars: typeof result.stdout === 'string' ? result.stdout.length : 0,
      stderrChars: typeof result.stderr === 'string' ? result.stderr.length : 0,
      mode: ['root', 'privileged', 'user'].includes(result.mode)
        ? result.mode
        : (link?.tier ?? 'user'),
      durationMs,
    })
    return {
      phone: device?.name ?? device?.model ?? 'android',
      command,
      mode: ['root', 'privileged', 'user'].includes(result.mode)
        ? result.mode
        : (link?.tier ?? 'user'),
      exitCode: Number.isFinite(result.exitCode) ? result.exitCode : -1,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      truncated: result.truncated === true,
      timedOut: result.timedOut === true,
      durationMs,
    }
  }






  ctx.effect(() => ctx.tools.register({
    name: 'phone_exec',
    description: '在手机上执行 shell 命令并返回出口码与输出。通道：app=App 桥（按 App 当前权限档位执行）；ksu=KSU 模块桥（直接以 root uid 0 执行）；auto=默认自动选择。需要 root 时用 target=ksu 或 root:true。返回 exitCode/stdout/stderr 与 mode（root / privileged / user）。每条命令是独立 shell，cd 不保留；默认超时 30s，最大 120s。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string', description: '要在手机上执行的完整 shell 命令；每条命令独立执行，cd 不保留。' },
        timeoutMs: { type: 'number', description: '手机侧执行超时，默认 30000，最大 120000。' },
        cwd: { type: 'string', description: '可选工作目录。' },
        target: { type: 'string', enum: ['app', 'ksu', 'auto'], description: '通道：app（App 桥，按 App 权限档位执行）、ksu（KSU 模块，直接 root）、auto（默认自动选择）' },
        root: { type: 'boolean', description: '强制 root 执行：优先走 KSU；否则要求 App 权限档位为 root。Shizuku/ADB 档位不等于 root。' },
      },
      required: ['command'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          phone: { type: 'string' },
          command: { type: 'string' },
          mode: { type: 'string', enum: ['root', 'privileged', 'user'] },
          exitCode: { type: 'integer' },
          stdout: { type: 'string' },
          stderr: { type: 'string' },
          truncated: { type: 'boolean' },
          timedOut: { type: 'boolean' },
          durationMs: { type: 'number' },
        },
        required: ['phone', 'command', 'mode', 'exitCode', 'stdout', 'stderr', 'truncated', 'timedOut', 'durationMs'],
      },
      render: (_args, value) => {
        const v = value
        const label = v.mode === 'root' ? 'root' : v.mode === 'privileged' ? 'ADB/Shizuku' : 'user'
        const parts = ['phone: ' + v.phone + '  mode=' + label + '  exit=' + v.exitCode + '  ' + v.durationMs + 'ms']
        if (v.stdout.length > 0) parts.push(v.stdout)
        if (v.stderr.length > 0) parts.push('[stderr]\n' + v.stderr)
        if (v.truncated) parts.push('[输出已截断]')
        if (v.timedOut) parts.push('[执行超时]')
        return textResult(parts.join('\n'))
      },
    },
    timeoutMs: 180000,
    execute: async (args) => runOnPhone(args, { target: args?.target }),
  }))



  /** Set once the client key has been pushed to the module. */
  let adbKeySynced = false

  /** Push ~/.android/adbkey to the module so its ADB client can authenticate. */
  async function ensureAdbKey(force = false) {
    if (adbKeySynced && !force) return true
    const candidates = [join(homedir(), '.android', 'adbkey')]
    let pem = null
    for (const file of candidates) {
      if (existsSync(file)) { pem = readFileSync(file, 'utf8'); break }
    }
    if (pem === null) throw new Error('找不到 ' + candidates[0] + '：先在有 adb 的机器上连接过这台手机')
    // adbd authorises a key from its <key>.pub text, so send that along: the
    // module passes it straight through in an AUTH RSAPUBLICKEY packet.
    let pub = ''
    for (const file of [candidates[0] + '.pub', join(homedir(), '.android', 'adbkey.pub')]) {
      if (!existsSync(file)) continue
      const first = readFileSync(file, 'utf8').trim().split(/\s+/)[0]
      if (first && first.startsWith('QAA') && first.length > 300) { pub = first; break }
    }
    const result = await requestPhone('adb', { op: 'key', pem, pub }, 20000, { target: 'ksu' })
    if (result.ok !== true) throw new Error('adb 密钥同步失败：' + (result.error ?? 'unknown'))
    adbKeySynced = true
    return true
  }

  // phone_adb 的可见性跟着「无弹窗 ADB」走：只有 adbd 在 5555 上监听、
  // 且 secure=0（不校验 key）时这个工具才存在，模型看不到也调不到。
  const adbToolDefinition = {
  name: 'phone_adb',
  description: '用 KSU 模块内置的 ADB 客户端直连手机 adbd（端口 5555），只走 KSU 通道。op=shell：执行 adb shell 命令并返回 exitCode/stdout/stderr；op=pull：把手机文件拉到电脑；op=push：把电脑文件推到手机；op=info：查询连接与机型；op=key：重新同步 adb 公钥；op=enable：拉起 adbd。仅当模块 adbd 监听且「无弹窗 ADB」可用时才有意义；真机不会出现在电脑端 adb devices 列表里。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      op: { type: 'string', enum: ['shell', 'pull', 'push', 'info', 'key', 'enable'], description: '操作类型：shell 命令、pull 拉取、push 推送、info 状态、key 同步密钥、enable 拉起 adbd。' },
      command: { type: 'string', description: 'op=shell 时的命令（原样交给 adb shell）。' },
      path: { type: 'string', description: 'op=pull 或 op=push 时的手机端文件路径。' },
      dest: { type: 'string', description: 'op=pull 时保存到电脑的路径；默认保存到当前目录并使用手机端文件名。' },
      source: { type: 'string', description: 'op=push 时电脑上的源文件路径。' },
      mode: { type: 'number', description: 'op=push 时的手机端文件权限（十进制），默认 420（即 0644）。' },
      timeoutMs: { type: 'number', description: 'op=shell 的超时时间（毫秒），默认 30000。' },
      direct: { type: 'boolean', description: 'op=push 时强制单帧直传（不分块），用于测速。' },
      port: { type: 'number', description: 'op=enable 时 adbd 监听的 TCP 端口，默认 5555。' },
    },
    required: ['op'],
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        phone: { type: 'string' },
        op: { type: 'string' },
        ok: { type: 'boolean' },
        mode: { type: 'string' },
        exitCode: { type: 'number' },
        stdout: { type: 'string' },
        stderr: { type: 'string' },
        timedOut: { type: 'boolean' },
        durationMs: { type: 'number' },
        bytes: { type: 'number' },
        ms: { type: 'number' },
        mbps: { type: 'number' },
        chunked: { type: 'boolean' },
        savedTo: { type: 'string' },
        error: { type: 'string' },
      },
      required: ['phone', 'op', 'ok', 'mode'],
    },
    render: (_args, value) => {
      const v = value
      const parts = ['phone: ' + v.phone + '  adb=' + v.op + (v.mode ? '  mode=' + v.mode : '') + (v.ok ? '  ok' : '  failed')]
      if (typeof v.exitCode === 'number') parts.push('exit=' + v.exitCode + (typeof v.durationMs === 'number' ? '  ' + v.durationMs + 'ms' : ''))
      if (v.stdout) parts.push(v.stdout)
      if (v.stderr) parts.push('[stderr]\n' + v.stderr)
      if (v.savedTo) parts.push('saved: ' + v.savedTo + '  (' + (v.bytes ?? 0) + ' bytes)')
      if (typeof v.bytes === 'number' && !v.savedTo) {
        const mb = (v.bytes / 1048576).toFixed(2)
        const speed = typeof v.mbps === 'number' ? '  ' + v.mbps + ' MB/s' : ''
        parts.push('bytes: ' + mb + ' MB' + (typeof v.ms === 'number' ? '  ' + v.ms + 'ms' : '') + speed + (v.chunked ? '  (分块)' : '  (单帧)'))
      }
      if (v.error) parts.push('[error] ' + v.error)
      if (v.timedOut) parts.push('[执行超时]')
      return textResult(parts.join('\n'))
    },
  },
  timeoutMs: 300000,
  execute: async (args) => {
    const op = typeof args?.op === 'string' ? args.op : 'info'
    const phoneLabel = device?.model ?? device?.name ?? 'phone'
    const wrap = (extra) => ({ phone: phoneLabel, op, ok: false, mode: 'adb', ...extra })
    if (op === 'enable') {
      const port = Number(args?.port) > 0 ? Number(args.port) : 5555
      const r = await requestPhone('adb', { op: 'enable', port }, 40000, { target: 'ksu' })
      return wrap({ ok: r.ok === true, error: r.ok === true ? undefined : (r.error ?? null), mode: r.listening ? 'adb:listening' : 'adb:down' })
    }
    await ensureAdbKey()
    if (op === 'key') {
      await ensureAdbKey(true)
      return wrap({ ok: true, mode: 'adb:key' })
    }
    if (op === 'shell') {
      const command = typeof args?.command === 'string' ? args.command : ''
      if (command.trim().length === 0) throw new Error('op=shell 需要 command')
      const timeoutMs = Number(args?.timeoutMs) > 0 ? Math.min(Number(args.timeoutMs), 300000) : 30000
      // adbd 把整条命令行塞进 4096 字节的服务属性 buf，超长会直接断连接（实测 ~4326 字节处）。
      // 长脚本改走 root 桥：同一个 ws 通道、同样是 root 执行，只是不经过 adbd 那层长度限制。
      const longCommand = Buffer.byteLength(command, 'utf8') > 3500
      const r = longCommand
        ? await requestPhone('exec', { command, timeoutMs }, timeoutMs, { target: 'ksu' })
        : await requestPhone('adb', { op: 'shell', command, timeoutMs }, timeoutMs, { target: 'ksu' })
      if (r.ok !== true) {
        return wrap({ ok: false, error: r.error ?? 'adb shell 失败', stderr: r.hint ?? '' })
      }
      return wrap({
        ok: true, mode: r.mode ?? 'adb:shell', exitCode: r.exitCode ?? 0,
        stdout: r.stdout ?? '', stderr: r.stderr ?? '',
        timedOut: r.timedOut === true, durationMs: r.durationMs ?? 0,
      })
    }
    if (op === 'pull') {
      const remote = typeof args?.path === 'string' ? args.path : ''
      if (remote.trim().length === 0) throw new Error('op=pull 需要 path')
      const dest = typeof args?.dest === 'string' && args.dest.length > 0
        ? resolve(args.dest)
        : resolve(process.cwd(), remote.split('/').pop() || 'pulled.bin')
      const r = await requestPhone('adb', { op: 'pull', path: remote }, 240000, { target: 'ksu' })
      if (r.ok !== true) return wrap({ ok: false, error: r.error ?? 'adb pull 失败' })
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, r.data)
      return wrap({ ok: true, mode: 'adb:pull', bytes: r.data.length, savedTo: dest })
    }
    if (op === 'push') {
      const remote = typeof args?.path === 'string' ? args.path : ''
      const source = typeof args?.source === 'string' ? args.source : ''
      if (remote.trim().length === 0) throw new Error('op=push 需要 path')
      if (source.trim().length === 0) throw new Error('op=push 需要 source')
      const local = resolve(source)
      if (!existsSync(local)) throw new Error('本地文件不存在：' + local)
      const fileMode = Number(args?.mode) > 0 ? Number(args.mode) : 0o644
      const size = statSync(local).size
      const started = Date.now()
      if (size <= 6 * 1024 * 1024 || args?.direct === true) {
        const data = readFileSync(local)
        const r = await requestPhone('adb', { op: 'push', path: remote, data: data.toString('base64'), mode: fileMode }, 120000, { target: 'ksu' })
        if (r.ok !== true) return wrap({ ok: false, error: r.error ?? 'adb push 失败' })
        const ms = Date.now() - started
        return wrap({ ok: true, mode: 'adb:push', bytes: r.bytes ?? data.length, ms, chunked: false, mbps: Number(((data.length / 1048576) / (ms / 1000)).toFixed(2)) })
      }
      // Big file: stream it in chunks so no single websocket message carries
      // the whole package; the module appends to a temp file and then hands
      // it to adbd with a streaming sync SEND.
      const begin = await requestPhone('adb', { op: 'push-begin', path: remote, mode: fileMode }, 30000, { target: 'ksu' })
      if (begin.ok !== true) return wrap({ ok: false, error: begin.error ?? 'push-begin 失败' })
      const CHUNK = 1024 * 1024
      const buf = Buffer.alloc(CHUNK)
      const fd = openSync(local, 'r')
      const client = linkFor('ksu')
      if (client === null) { closeSync(fd); return wrap({ ok: false, error: 'KSU 通道未连接' }) }
      try {
        let off = 0
        let seq = 0
        while (off < size) {
          const n = readSync(fd, buf, 0, Math.min(CHUNK, size - off), off)
          if (n <= 0) break
          // Backpressure: Node buffers the whole file in memory otherwise.
          while (client.bufferedAmount > 32 * 1024 * 1024) {
            await new Promise((r) => setTimeout(r, 4))
          }
          if (!sendBinary(client, seq++, buf.subarray(0, n))) {
            return wrap({ ok: false, error: '二进制帧发送失败（连接已断）', bytes: off })
          }
          off += n
        }
      } finally {
        closeSync(fd)
      }
      const end = await requestPhone('adb', { op: 'push-end' }, 900000, { target: 'ksu' })
      if (end.ok !== true) return wrap({ ok: false, error: end.error ?? 'push-end 失败', bytes: 0 })
      const ms = Date.now() - started
      return wrap({ ok: true, mode: 'adb:push', bytes: end.bytes ?? size, ms, chunked: true, mbps: Number(((size / 1048576) / (ms / 1000)).toFixed(2)) })
    }
    // op=info
    const r = await requestPhone('adb', { op: 'info' }, 30000, { target: 'ksu' })
    if (r.ok !== true) return wrap({ ok: false, error: r.error ?? 'adb 连接失败' })
    return wrap({ ok: true, mode: r.mode ?? 'adb', stdout: r.model ?? '' })
  },
  }

  function syncAdbTool() {
    const want = adbNoPromptOn === true && adbListening === true && linkReady(channels.ksu)
    if (want && adbToolDispose === null) {
      adbToolDispose = ctx.tools.register(adbToolDefinition)
      traceTools('phone_adb 已挂载')
    } else if (!want && adbToolDispose !== null) {
      try { adbToolDispose() } catch {}
      adbToolDispose = null
      traceTools('phone_adb 已隐藏')
    }
  }
  ctx.effect(() => () => {
    if (adbToolDispose !== null) { try { adbToolDispose() } catch {}; adbToolDispose = null }
  })

  ctx.effect(() => ctx.tools.register({
    name: 'phone_screen',
    description: '手机虚拟屏：start 启动虚拟屏并打开指定 App，frame 抓取当前画面（JPEG 快照，可用 read_image 查看），action 直接传 tap/long/swipe/key/text/back/home/recents 或传 input 加 gesture 执行触控/按键，stop 释放。需要可用的 root 或 Shizuku/ADB 权限；text 仅支持 ASCII；用完记得 stop。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'start', 'stop', 'frame', 'input', 'tap', 'long', 'swipe', 'key', 'text', 'back', 'home', 'recents'],
          description: '操作：status 查询、start 启动、stop 关闭、frame 抓快照、input 配合 gesture 执行手势；也可直接把 action 设为 tap/long/swipe/key/text/back/home/recents。',
        },
        packageName: { type: 'string', description: 'start 时要打开的 Android 应用包名，默认 com.android.settings。' },
        shortSide: { type: 'number', description: 'start 时虚拟屏短边像素，360–1080，默认 720。' },
        fps: { type: 'number', description: 'start 时目标采集帧率，5–60，默认 30。' },
        quality: { type: 'number', description: 'start 时 JPEG 质量，40–90，默认 65。' },
        after: { type: 'number', description: 'frame 时只取 sequence 大于该值的帧，默认 -1（最新帧）。' },
        gesture: { type: 'string', enum: ['tap', 'long', 'swipe', 'key', 'text', 'back', 'home', 'recents'], description: 'action=input 时的手势；也可直接把 action 设为手势名。' },
        x: { type: 'number', description: 'tap/long/swipe 起点或点击点的归一化 X（0–1）。' },
        y: { type: 'number', description: 'tap/long/swipe 起点或点击点的归一化 Y（0–1）。' },
        x2: { type: 'number', description: 'swipe 终点归一化 X（0–1）。' },
        y2: { type: 'number', description: 'swipe 终点归一化 Y（0–1）。' },
        durationMs: { type: 'number', description: 'long/swipe 持续时间，毫秒。' },
        key: { type: 'string', description: 'key 手势的 Android key name，如 ENTER、DEL、HOME。' },
        text: { type: 'string', description: 'text 手势要输入的文字，最多 512 字符。' },
        savePath: { type: 'string', description: 'frame 保存到本机的路径，默认 /tmp/dsh-go-phone-screen.jpg。' },
        target: { type: 'string', enum: ['app', 'ksu', 'auto'], description: '虚拟屏通道：app（App 桥，依赖 App 权限档位）、ksu（KSU 模块，root）、auto（默认自动选择）' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          ok: { type: 'boolean' },
          error: { type: 'string' },
          screen: { type: 'object', additionalProperties: true },
          path: { type: 'string' },
          width: { type: 'integer' },
          height: { type: 'integer' },
          sequence: { type: 'integer' },
          hasFrame: { type: 'boolean' },
          bytes: { type: 'integer' },
          // start polls until the launched app has drawn something; this reports the
          // geometry of that first real frame instead of letting it be dropped.
          firstFrame: {
            type: 'object',
            additionalProperties: false,
            properties: {
              width: { type: 'integer' },
              height: { type: 'integer' },
              sequence: { type: 'integer' },
            },
          },
        },
        required: ['action', 'ok', 'screen'],
      },
      render: (_args, value) => {
        const v = value
        const s = v.screen ?? {}
        const lines = ['phone_screen ' + v.action + ': ' + (v.ok ? 'ok' : 'failed')]
        if (v.error) lines.push('error: ' + v.error)
        if (s.active) {
          lines.push('display=' + s.displayId + '  ' + s.width + 'x' + s.height + '  ' + s.packageName + '  seq=' + s.sequence)
        } else {
          lines.push('screen: not active')
        }
        if (v.path) lines.push('frame: ' + v.path + (Number.isFinite(v.bytes) ? '  ' + v.bytes + ' bytes' : '') + '  (use read_image)')
        return textResult(lines.join('\n'))
      },
    },
    timeoutMs: 60000,
    execute: async (args) => {
      const action = typeof args?.action === 'string' ? args.action : 'status'
      if (action === 'status') {
        return { action, ok: true, screen: screenStatus() }
      }
      if (action === 'start') {
        const result = await startVirtualScreen(args)
        if (result?.ok !== true) return { action, ...result }
        // The virtual display needs a few seconds before the launched app has
        // drawn anything; poll for the first real frame instead of handing the
        // caller an empty screen.
        const deadline = Date.now() + 15000
        while (Date.now() < deadline) {
          const f = await frameVirtualScreen(-1)
          if (f?.ok === true && typeof f.image === 'string' && f.image.length > 0) {
            return {
              action, ...result, hasFrame: true,
              firstFrame: { width: f.screen?.width, height: f.screen?.height, sequence: f.screen?.sequence },
            }
          }
          await new Promise((r) => setTimeout(r, 400))
        }
        return { action, ...result, hasFrame: false }
      }
      if (action === 'stop') {
        const result = await stopVirtualScreen()
        return { action, ...result }
      }
      if (action === 'frame') {
        const after = Number(args?.after)
        const result = await frameVirtualScreen(Number.isFinite(after) ? after : -1)
        const s = result.screen ?? screenStatus()
        if (!result.ok || typeof result.image !== 'string' || result.image.length === 0) {
          return {
            action, ok: result.ok === true, error: result.error ?? (result.busy ? 'frame-busy' : ''),
            screen: s, width: s.width, height: s.height, sequence: s.sequence, hasFrame: false,
          }
        }
        const target = typeof args?.savePath === 'string' && args.savePath.trim().length > 0
          ? resolve(args.savePath.trim())
          : '/tmp/dsh-go-phone-screen.jpg'
        const bytes = Buffer.from(result.image, 'base64')
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, bytes)
        return {
          action, ok: true, screen: s, path: target,
          width: s.width, height: s.height, sequence: s.sequence,
          hasFrame: true, bytes: bytes.length,
        }
      }
      const gestures = ['tap', 'long', 'swipe', 'key', 'text', 'back', 'home', 'recents']
      const gesture = gestures.includes(action) ? action : (typeof args?.gesture === 'string' ? args.gesture : '')
      const result = await inputVirtualScreen({ ...args, gesture })
      return { action: gesture || action, ...result }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'phone_tunnel',
    description: '把手机上的 TCP 或 UDP 端口通过手机桥转发到本机 127.0.0.1（桥内 socket 转发，不是 adb forward）。action=start 在本机 127.0.0.1:localPort 监听并连到手机 host:remotePort（默认 127.0.0.1:5555）；proto=tcp 默认、proto=udp 按数据报转发。action=list 查看隧道；action=stop 关闭指定 localPort 的隧道（同时有 tcp/udp 时传 proto 精确关闭）。隧道绑定所选通道，通道断开即失效。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', enum: ['start', 'stop', 'list'], description: 'start 创建隧道；stop 关闭指定 localPort 的隧道；list 查看现有隧道。' },
      proto: { type: 'string', enum: ['tcp', 'udp'], description: '传输协议：start 时默认 tcp；stop 时用于精确指定要关闭的 tcp/udp 隧道（省略则关闭该 localPort 的全部隧道）。' },
      localPort: { type: 'number', description: '本机监听端口：start 默认 5555；stop 时指定要关闭的端口。' },
      remotePort: { type: 'number', description: '手机侧目标端口：start 时默认等于 localPort。' },
      host: { type: 'string', description: '手机侧目标地址：start 时默认 127.0.0.1。' },
      target: { type: 'string', enum: ['app', 'ksu', 'auto'], description: '走哪条通道转发：app（App 桥）、ksu（模块桥）、auto（默认）；隧道绑定所选通道，通道断开即失效' },
    }, required: ['action'] },
    execute: async (params) => {
      const action = String(params?.action || 'list')
      if (action === 'list') {
        const items = []
        for (const entry of tunnelServers.values()) items.push({ proto: entry.proto, localPort: entry.localPort, remotePort: entry.remotePort, host: entry.host, channel: entry.channel, connections: entry.sockets.size })
        return { ok: true, tunnels: items }
      }
      const localPort = Number(params?.localPort ?? 5555)
      const remotePort = Number(params?.remotePort ?? localPort)
      const host = String(params?.host ?? '127.0.0.1')
      if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) return { ok: false, error: 'localPort 必须在 1-65535' }
      if (action === 'stop') {
        const protoParam = params?.proto === 'udp' ? 'udp' : params?.proto === 'tcp' ? 'tcp' : null
        const targets = protoParam !== null
          ? [[protoParam + ':' + localPort, tunnelServers.get(protoParam + ':' + localPort)]].filter(([, entry]) => entry !== undefined)
          : [...tunnelServers.entries()].filter(([, entry]) => entry.localPort === localPort)
        if (targets.length === 0) return { ok: false, error: '没有该端口的隧道' }
        let count = 0
        for (const [key, entry] of targets) {
          for (const sock of [...entry.sockets.values()]) { try { sock.destroy() } catch {} }
          await new Promise((resolve) => { try { entry.server.close(() => resolve()) } catch { resolve() } })
          tunnelServers.delete(key)
          count += 1
        }
        return { ok: true, stopped: localPort, count, ...(protoParam !== null ? { proto: protoParam } : {}) }
      }
      if (action !== 'start') return { ok: false, error: '未知操作' }
      if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) return { ok: false, error: 'remotePort 必须在 1-65535' }
      const proto = params?.proto === 'udp' ? 'udp' : 'tcp'
      const key = proto + ':' + localPort
      if (tunnelServers.has(key)) return { ok: false, error: '该端口已在转发（' + proto + '）' }
      const wanted = params?.target === 'app' || params?.target === 'ksu' ? params.target : 'auto'
      const client = linkFor(wanted)
      if (!client) return { ok: false, error: wanted === 'ksu' ? 'KSU 通道未连接' : wanted === 'app' ? 'App 通道未连接' : '手机未连接' }
      if (!hasCap(client, 'tunnel')) return { ok: false, error: channelName(client) + ' 通道不支持 tunnel' }
      const channel = channelName(client)
      const sockets = new Map()
      let server
      if (proto === 'udp') {
        const peers = new Map()
        server = createUdpSocket('udp4')
        server.on('message', (msg, rinfo) => {
          const peerKey = rinfo.address + ':' + rinfo.port
          let peer = peers.get(peerKey)
          if (peer === undefined) {
            const id = 'tun' + (++tunnelSeq)
            let timer = null
            const drop = (notify) => {
              if (!peers.has(peerKey)) return
              peers.delete(peerKey)
              sockets.delete(id)
              tunnelSockets.delete(id)
              if (timer !== null) { clearTimeout(timer); timer = null }
              if (notify) sendRaw(client, { type: 'tunnel', id, op: 'close' })
            }
            peer = {
              id,
              _channel: channel,
              touch() {
                if (timer !== null) clearTimeout(timer)
                timer = setTimeout(() => drop(true), 120000)
                timer.unref?.()
              },
              write(payload) {
                if (!peers.has(peerKey)) return
                try { server.send(Buffer.isBuffer(payload) ? payload : Buffer.from(payload), rinfo.port, rinfo.address) } catch {}
                peer.touch()
              },
              destroy() { drop(true) },
            }
            peer.touch()
            peers.set(peerKey, peer)
            sockets.set(id, peer)
            tunnelSockets.set(id, peer)
            sendRaw(client, { type: 'tunnel', id, op: 'open', host, port: remotePort, proto: 'udp' })
            globalThis.__dshGoPhoneTunnelSeq = tunnelSeq
          }
          peer.touch()
          sendTunnelFrame(client, peer.id, msg)
        })
        server.on('error', () => {})
        try {
          await new Promise((resolve, reject) => {
            server.once('error', reject)
            server.once('listening', () => { server.off('error', reject); resolve() })
            server.bind(localPort, '127.0.0.1')
          })
        } catch (error) {
          const busy = error?.code === 'EADDRINUSE'
          return {
            ok: false,
            error: '监听失败: ' + (error?.message ?? error) +
              (busy ? '（该端口被别的进程或一次旧的热重载占用；换一个 localPort，或重启 DSH 释放）' : ''),
          }
        }
      } else {
        server = createNetServer((sock) => {
          const id = 'tun' + (++tunnelSeq)
          sock._channel = channel
          sockets.set(id, sock)
          tunnelSockets.set(id, sock)
          sendRaw(client, { type: 'tunnel', id, op: 'open', host, port: remotePort, proto: 'tcp' })
          sock.on('data', (chunk) => sendTunnelFrame(client, id, chunk))
          sock.on('close', () => { sockets.delete(id); tunnelSockets.delete(id); sendRaw(client, { type: 'tunnel', id, op: 'close' }) })
          sock.on('error', () => {})
        })
        try {
          await new Promise((resolve, reject) => { server.once('error', reject); server.listen(localPort, '127.0.0.1', resolve) })
        } catch (error) {
          const busy = error?.code === 'EADDRINUSE'
          return {
            ok: false,
            error: '监听失败: ' + (error?.message ?? error) +
              (busy ? '（该端口被别的进程或一次旧的热重载占用；换一个 localPort，或重启 DSH 释放）' : ''),
          }
        }
      }
      tunnelServers.set(key, { proto, localPort, server, sockets, remotePort, host, channel })
      globalThis.__dshGoPhoneTunnelSeq = tunnelSeq
      return { ok: true, listening: '127.0.0.1:' + localPort, proto, to: host + ':' + remotePort, channel }
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => {
        const v = value || {}
        // render 必须回 content 部件数组（textResult），裸字符串会让上层
        // 对 message.content 调 .some() 时崩掉。
        if (v.tunnels) return textResult('tunnels: ' + (v.tunnels.length ? v.tunnels.map((t) => (t.proto ?? 'tcp') + ':' + t.localPort + '->' + t.remotePort + ' [' + (t.channel ?? '?') + '] (' + t.connections + ')').join(', ') : '无'))
        if (v.ok === false) return textResult('phone_tunnel: ' + (v.error || '失败'))
        if (v.listening) return textResult('phone_tunnel: ' + (v.proto ?? 'tcp') + ' ' + v.listening + ' -> ' + (v.to ?? '') + ' [' + (v.channel ?? '?') + ']')
        return textResult('phone_tunnel: stopped ' + v.stopped + (v.proto ? ' (' + v.proto + ')' : ''))
      },
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'phone_status',
    description: '查看手机桥整体状态：两条独立通道 app/ksu 是否在线、tier 与 capabilities、默认主通道 primary、设备信息、当前 link、虚拟屏 screen 状态及最近 audit 记录。用于确认连接、通道和最近操作是否正常。',
    parameters: { type: 'object', additionalProperties: true, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          connected: { type: 'boolean' },
          channels: {
            type: 'object', additionalProperties: true,
            description: '两条独立通道：app（App 桥，全功能）、ksu（模块桥，root 专用）；primary 为默认路由',
          },
          device: { type: 'object', additionalProperties: true },
          link: { type: 'object', additionalProperties: true },
          screen: { type: 'object', additionalProperties: true },
          lastSeen: { type: 'number' },
          lastMode: { type: 'string' },
          pending: { type: 'integer' },
          audit: { type: 'array' },
        },
        required: ['connected', 'pending', 'audit'],
      },
      render: (_args, value) => textResult(
        JSON.stringify(value, null, 2)
        + '\n提示：phone_exec 执行命令；phone_screen 控制虚拟屏；phone_tunnel 转发端口；phone_send_file 发送文件。'
        + '\n执行面：phone_exec 走手机桥下发；phone_adb 走 KSU 模块内的 adb 客户端；虚拟屏由系统虚拟显示采集，不经过 adb。'
        + '\n通道：channels.app 为 App 桥（全功能，按 App 权限档位执行）；channels.ksu 为 KSU 模块（root）；phone_exec/screen/tunnel/send_file 均可传 target 指定通道。'
      ),
    },
    execute: async () => {
      const snapshot = statusSnapshot()
      const { ok, ...rest } = snapshot
      return {
        ...rest,
        device: rest.device ?? {},
        link: rest.link ?? {},
        screen: rest.screen ?? screenStatus(),
        lastSeen: rest.lastSeen ?? 0,
        lastMode: rest.lastMode ?? 'unknown',
        audit: snapshot.audit,
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'phone_send_file',
    description: '把电脑文件或整个文件夹发送到手机，由手机通过 HTTP 下载后保存。单文件默认保存到 Download/DSH-Go/<文件名>；文件夹会逐个发送其中的文件并保留目录结构到 Download/DSH-Go/<文件夹名>/...；可用 dest 自定义保存路径（绝对路径或相对存储路径，结尾 / 视为目录）。target 可选 auto/app/ksu：auto 对非共享目录优先 KSU，对共享目录优先当前主通道；适合 APK、图片、文档、文件夹等。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', description: '电脑上的文件或文件夹绝对路径（支持 ~ 展开）' },
        name: { type: 'string', description: '可选：手机端保存文件名；dest 为目录或未指定 dest 时生效。' },
        dest: { type: 'string', description: '可选：手机保存路径。绝对路径如 /sdcard/Documents/a.pdf，或相对存储路径如 Download/a.apk；以 / 结尾视为目录并自动拼上文件名；留空用 Download/DSH-Go/<name>。' },
        target: { type: 'string', enum: ['auto', 'app', 'ksu'], description: '接收通道：auto（默认，按目录自动选择）、app（App 桥下载并保存）、ksu（KSU 模块下载并保存，可写非共享目录）。' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => {
        const v = value || {}
        if (v.ok === false) return textResult('phone_send_file: ' + (v.error || '失败') + (v.failedCount ? ' · 已发送 ' + (v.sent ?? 0) + ' 个文件' : ''))
        if (v.folder === true) return textResult('phone_send_file: 已发送文件夹 ' + v.name + '（' + (v.sent ?? v.files) + '/' + v.files + ' 个文件，' + v.size + ' bytes' + (v.failedCount ? '，失败 ' + v.failedCount + ' 个' : '') + '）· 通道 ' + (v.channel ?? '?') + ' · 保存至 ' + (v.dest ?? ''))
        return textResult('phone_send_file: 已发送 ' + v.name + ' (' + v.size + ' bytes) · id ' + v.id + ' · 通道 ' + (v.channel ?? '?') + (v.dest ? ' · 保存至 ' + v.dest : ''))
      },
    },
    execute: async (args) => sendPathToPhone(args ?? {}),
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'phone_adb_mode',
    description: 'KSU 模块的「无弹窗 ADB」开关（仅 KSU 通道）。on：关闭 adbd 密钥校验（ro.adb.secure=0）并立即重启 adbd，此后任何能连到 5555 的客户端都被接受，不再弹出「允许 USB 调试吗」；off：恢复原生校验；不传 value：只查询当前状态。设置会写入模块 adb-mode 文件，开机自动回放，重启后保持。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        value: {
          type: 'string',
          enum: ['on', 'off'],
          description: 'on=关闭 adbd 密钥校验并重启 adbd（不弹窗）；off=恢复原生校验；不传=只查询当前状态。',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => {
        const v = value || {}
        if (v.ok === false) return textResult('phone_adb_mode: ' + (v.error || '失败'))
        const mode = v.value === 'on' ? 'on（无弹窗）' : 'off（原生校验）'
        return textResult('phone_adb_mode: ' + mode + ' · ro.adb.secure=' + (v.secure ?? '?') + ' · adb 端口 ' + (v.adbPort ?? '?'))
      },
    },
    execute: async (args) => {
      const value = args?.value === 'on' || args?.value === 'off' ? args.value : ''
      const reply = await requestPhone('adbmode', value ? { value } : {}, 30000, { target: 'ksu' })
      return { ...reply }
    },
  }))

  // 局域网开关：插件装载时若上次是开启的，自动恢复监听；卸载/重载时停掉。
  ctx.effect(() => {
    if (lanBridge.enabled && lanBridge.targetHint !== null) {
      lanAutoInFlight = true
      lanBridge.lastAutoAttempt = Date.now()
      void autoStartLan(lanBridge.targetHint).finally(() => { lanAutoInFlight = false })
    }
    return () => {
      void lanSerial(() => stopLanProxyServer())
    }
  })

  // 插件卸载/重载时收拾连接。
  ctx.effect(() => () => {
    failPending('phone-plugin-disposed')
    for (const socket of sockets) { try { socket.close(1001, 'server shutdown') } catch {} }
    sockets.clear()
    current = null
  })

  // 装载后探测一次：桥在线且「无弹窗 ADB」已开着，就把 phone_adb 挂上，
  // 否则模型第一步就该看不到这个工具。
  setTimeout(() => {
    if (linkReady(channels.ksu)) readSwitchSnapshot().catch(() => {})
  }, 6000).unref?.()

  console.log('[dsh-go-phone] 已装载：ws /dsh-go/phone，状态 /dsh-go/phone/status')
}

export function apply(ctx, config = {}) {
  try {
    return applyInner(ctx, config)
  } catch (error) {
    try { writeFileSync('/tmp/dsh-go-phone-load-error.txt', String(error?.stack ?? error)) } catch {}
    throw error
  }
}
