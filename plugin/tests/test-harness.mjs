// End-to-end protocol harness for dsh-go-phone screen streaming/touch.
// Run with: DSH_WS_MODULE=/opt/DeepSeek Harness/resources/app/dsh/node_modules/ws/index.js node test-harness.mjs
import http from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const wsPath = process.env.DSH_WS_MODULE || '/opt/DeepSeek Harness/resources/app/dsh/node_modules/ws/index.js'
const { WebSocket, WebSocketServer } = require(wsPath)

const plugin = await import('../lib/index.js')
const tmp = mkdtempSync(join(tmpdir(), 'dsh-go-test-'))
const configFile = join(tmp, 'config.json')
writeFileSync(configFile, JSON.stringify({ token: 'testtoken', publicEndpoint: 'ws://127.0.0.1:1/x' }))

const routes = []
const upgrades = []
const disposers = []
const ctx = {
  effect(cb) { const d = cb(); if (typeof d === 'function') disposers.push(d); return d },
  webServer: {
    register(route) { routes.push(route); return () => {} },
    registerUpgrade(route) { upgrades.push(route); return () => {} },
  },
  tools: { register() { return () => {} } },
  connection: { requestRejection() { return undefined } },
}
plugin.apply(ctx, { configFile, auditFile: join(tmp, 'audit.jsonl'), token: 'testtoken' })

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname
  for (const r of routes) {
    if (r.kind === 'exact' ? pathname === r.path : (r.kind === 'prefix' && pathname.startsWith(r.path))) {
      return r.handler(req, res)
    }
  }
  res.writeHead(404).end('not found')
})
const sockets = new Set()
server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url, 'http://x').pathname
  const route = upgrades.find((u) => u.path === pathname)
  if (!route) { socket.destroy(); return }
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  route.handler(req, socket, head)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

// Load real frames from helper capture.
const raw = readFileSync(new URL('./fixtures/vdtest.out', import.meta.url))
let i = 0, frames = []
while (i < raw.length) {
  const nl = raw.indexOf(10, i)
  if (nl < 0) break
  let o
  try { o = JSON.parse(raw.toString('utf8', i, nl)) } catch { break }
  i = nl + 1
  if (o.op === 'video') { frames.push({ ...o, data: raw.subarray(i, i + o.len) }); i += o.len }
}
const keyFrames = frames.filter((f) => f.key)
const pFrames = frames.filter((f) => !f.key)
console.log('[test] parsed frames', frames.length, 'key', keyFrames.length, 'P', pFrames.length)
const packetOf = (f, seqOverride) => {
  const h = Buffer.alloc(30)
  h[0] = 0
  h[1] = f.key ? 1 : 0
  h.writeUInt32BE(f.w, 2); h.writeUInt32BE(f.h, 6)
  h.writeBigUInt64BE(BigInt(f.ptsUs), 10)
  h.writeBigUInt64BE(BigInt(seqOverride ?? f.seq), 18)
  h.writeUInt32BE(f.data.length, 26)
  return Buffer.concat([h, f.data])
}

const phone = new WebSocket(`ws://127.0.0.1:${port}/dsh-go/phone?token=testtoken`)
const phoneInbox = []
let phoneReady
const readyP = new Promise((r) => { phoneReady = r })
phone.on('open', () => {
  phone.send(JSON.stringify({
    type: 'hello',
    device: { id: 'd1', name: 'PLZ110', model: 'PLZ110', android: '16', appVersion: 'ksu-1.2.0', suInstalled: true },
    link: { tier: 'root', preference: 'ksu', channel: 'ksu', virtualScreen: true, capabilities: ['exec', 'screen', 'applist', 'adb'], backend: 'ksu', endpoint: 'ws://test' },
  }))
})
phone.on('message', (data, isBinary) => {
  const text = data.toString()
  let m
  try { m = JSON.parse(text) } catch { return }
  phoneInbox.push(m)
  if (m.type === 'hello-ack' || m.type === 'welcome') { phoneReady() }
  if (m.type === 'screen') {
    const reply = { type: 'screen-result', id: m.id, ok: true }
    if (m.action === 'start') {
      Object.assign(reply, { active: true, displayId: 12, width: 720, height: 1564, packageName: m.packageName, sequence: 0, media: 'h264', fps: 60 })
    } else if (m.action === 'stop') {
      Object.assign(reply, { active: false, displayId: 0, width: 0, height: 0, sequence: 0, packageName: '' })
    } else if (m.action === 'frame') {
      Object.assign(reply, { active: true, displayId: 12, width: 720, height: 1564, sequence: 0, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') })
    } else if (m.action === 'watch') {
      Object.assign(reply, { watch: m.enabled === true })
    }
    phone.send(JSON.stringify(reply))
  } else if (m.type === 'exec') {
    const stdout = /resolve-activity/.test(m.command) ? 'com.android.settings/.Settings\n' : 'Status: ok\n'
    phone.send(JSON.stringify({ type: 'result', id: m.id, ok: true, exitCode: 0, stdout, stderr: '', mode: 'root', durationMs: 1 }))
  }
})
await readyP
console.log('[test] phone hello-ack ok')

const viewer = new WebSocket(`ws://127.0.0.1:${port}/dsh-go/phone/screen-stream`)
const viewerJson = []
const viewerBinary = []
let viewerReady
const viewerReadyP = new Promise((r) => { viewerReady = r })
viewer.on('open', () => { viewerReady() })
viewer.on('message', (data, isBinary) => {
  if (isBinary) viewerBinary.push(Buffer.from(data))
  else { try { viewerJson.push(JSON.parse(data.toString())) } catch {} }
})
await viewerReadyP
viewer.send(JSON.stringify({ type: 'viewport', width: 600, height: 1300, dpr: 1 }))
viewer.send(JSON.stringify({ type: 'ping' }))

// Start screen via the management HTTP API.
const started = await fetch(`http://127.0.0.1:${port}/dsh-go/phone/manage/screen/start`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ packageName: 'com.android.settings', shortSide: 720, fps: 60, quality: 65 }),
})
const startedBody = await started.json()
console.log('[test] start status', started.status, JSON.stringify(startedBody).slice(0, 400))
await new Promise((r) => setTimeout(r, 300))
console.log('[test] phone got watch/sync:', phoneInbox.filter((m) => m.type === 'screen').map((m) => m.action + ':' + (m.enabled ?? '')).join(','))

// Helper-like push: P before key must be dropped, then key + P must arrive.
viewer.send(JSON.stringify({ type: 'viewport', width: 600, height: 1300, dpr: 1 }))
phone.send(packetOf(pFrames[0]))
await new Promise((r) => setTimeout(r, 100))
const afterP = viewerBinary.length
phone.send(packetOf(keyFrames[0]))
phone.send(packetOf(pFrames[1]))
await new Promise((r) => setTimeout(r, 150))
console.log('[test] binary before key (expect 0):', afterP, 'after key+P (expect +2):', viewerBinary.length - afterP,
  'keyBytes', keyFrames[0].data.length, 'recvLens', viewerBinary.map((b) => b.length))
if (afterP !== 0 || viewerBinary.length !== 2) { console.error('FAIL binary gating'); process.exitCode = 1 }
if (!viewerBinary[0] || !viewerBinary[0].equals(packetOf(keyFrames[0]))) { console.error('FAIL key packet mismatch'); process.exitCode = 1 }

// Touch via viewer WS -> phone receives type touch.
viewer.send(JSON.stringify({ type: 'touch', input: 'down', x: 0.25, y: 0.5 }))
viewer.send(JSON.stringify({ type: 'touch', input: 'move', x: 0.26, y: 0.4 }))
viewer.send(JSON.stringify({ type: 'touch', input: 'up', x: 0.27, y: 0.3 }))
await new Promise((r) => setTimeout(r, 200))
const touches = phoneInbox.filter((m) => m.type === 'touch')
console.log('[test] phone touches:', JSON.stringify(touches))
if (touches.length !== 3 || touches[0].input !== 'down' || touches[2].input !== 'up') { console.error('FAIL touch routing'); process.exitCode = 1 }

// HTTP input tap → phone receives screen action input.
const tapResp = await fetch(`http://127.0.0.1:${port}/dsh-go/phone/manage/screen/input`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'tap', x: 0.5, y: 0.5 }),
})
const tapBody = await tapResp.json()
console.log('[test] http tap:', tapResp.status, JSON.stringify(tapBody).slice(0, 200),
  'phone actions:', phoneInbox.filter((m) => m.type === 'screen').map((m) => m.action).join(','))

// Viewer resync should trigger a sync request to the phone.
const syncBefore = phoneInbox.filter((m) => m.type === 'screen' && m.action === 'sync').length
viewer.send(JSON.stringify({ type: 'resync' }))
await new Promise((r) => setTimeout(r, 100))
const syncAfter = phoneInbox.filter((m) => m.type === 'screen' && m.action === 'sync').length
console.log('[test] resync forward:', syncBefore, '->', syncAfter)
if (syncAfter !== syncBefore + 1) { console.error('FAIL resync'); process.exitCode = 1 }

// Pong from viewer ping.
console.log('[test] viewer pong:', viewerJson.some((m) => m.type === 'pong'))
const stopResp = await fetch(`http://127.0.0.1:${port}/dsh-go/phone/manage/screen/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
console.log('[test] stop:', stopResp.status, JSON.stringify(await stopResp.json()).slice(0, 200))

viewer.close(); phone.close()
for (const s of sockets) try { s.destroy() } catch {}
for (const d of disposers) try { d() } catch {}
server.close(() => process.exit(process.exitCode ?? 0))
setTimeout(() => process.exit(process.exitCode ?? 0), 1500)
