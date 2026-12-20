// LAN WS switch: starts a 0.0.0.0 proxy that only exposes the phone-bridge
// paths, rewrites Host/Origin so DSH's host check passes, persists the toggle,
// and restores the listener after a plugin reload.
// Run: DSH_WS_MODULE=<.../node_modules/ws/index.js> node tests/test-lan.mjs
import http from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const wsPath = process.env.DSH_WS_MODULE || '/opt/DeepSeek Harness/resources/app/dsh/node_modules/ws/index.js'
const { WebSocket } = require(wsPath)

const plugin = await import('../lib/index.js')
const tmp = mkdtempSync(join(tmpdir(), 'dsh-go-lan-test-'))
const configFile = join(tmp, 'config.json')
const auditFile = join(tmp, 'audit.jsonl')
writeFileSync(configFile, JSON.stringify({ token: 'testtoken' }))

let failed = false
function check(cond, label, detail) {
  console.log((cond ? '[ok] ' : '[FAIL] ') + label + (detail !== undefined ? ' -> ' + detail : ''))
  if (!cond) failed = true
}

async function startInstance(label) {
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
  plugin.apply(ctx, { configFile, auditFile, token: 'testtoken' })
  let port = 0
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '')
    const origin = req.headers.origin
    if (host !== '127.0.0.1:' + port || (origin && origin !== 'http://127.0.0.1:' + port)) {
      res.writeHead(403, { 'content-type': 'text/plain' })
      res.end('bad host/origin: ' + host + ' / ' + origin)
      return
    }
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
    const host = String(req.headers.host || '')
    const origin = req.headers.origin
    if (host !== '127.0.0.1:' + port || (origin && origin !== 'http://127.0.0.1:' + port)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    const pathname = new URL(req.url, 'http://x').pathname
    const route = upgrades.find((u) => u.path === pathname)
    if (!route) { socket.destroy(); return }
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    route.handler(req, socket, head)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  console.log('[test] ' + label + ' mock DSH listening 127.0.0.1:' + port)
  return {
    ctx, routes, upgrades, disposers, server, sockets, port,
    close() {
      for (const d of disposers) { try { d() } catch {} }
      for (const s of sockets) { try { s.destroy() } catch {} }
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

const base = (port) => 'http://127.0.0.1:' + port
const readJson = async (res) => ({ status: res.status, body: await res.json().catch(() => null) })

// 1) Initial state: off.
let inst = await startInstance('A')
let r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/status'))
check(r.status === 200 && r.body?.lan?.enabled === false && r.body?.lan?.running === false, 'initial lan state is off', JSON.stringify(r.body?.lan))

// 2) Enable through the management API.
r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/lan', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }),
}))
check(r.status === 200 && r.body?.ok === true && r.body?.lan?.enabled === true && r.body?.lan?.running === true, 'POST lan enable starts proxy', JSON.stringify(r.body?.lan))
const lanPort = r.body?.lan?.port
check(Number.isInteger(lanPort) && lanPort > 0, 'proxy port assigned', String(lanPort))
for (const item of r.body?.lan?.addresses ?? []) {
  check(/^ws:\/\/\d+\.\d+\.\d+\.\d+:(\d+)\/dsh-go\/phone$/.test(item.url) && item.url.includes(':' + lanPort + '/'), 'generated LAN URL ' + item.url, item.interface)
}

// 3) Status via LAN proxy passes DSH Host/Origin checks and is rewritten upstream.
{
  const resp = await fetch('http://127.0.0.1:' + lanPort + '/dsh-go/phone/status?token=testtoken', {
    headers: { origin: 'http://10.255.255.1:' + lanPort },
  })
  const body = await resp.json().catch(() => null)
  check(resp.status === 200 && body?.ok === true, 'LAN proxy: /dsh-go/phone/status proxied (Host/Origin rewritten)', resp.status)
  check(typeof body?.localWs === 'string' && body.localWs.includes('127.0.0.1:' + inst.port), 'localWs reflects real upstream port', body?.localWs)
  const denied = await fetch('http://127.0.0.1:' + lanPort + '/dsh-go/phone/status')
  check(denied.status === 401, 'LAN proxy: status without token still rejected upstream', denied.status)
  const blocked = await fetch('http://127.0.0.1:' + lanPort + '/dsh-go/phone/manage/status')
  check(blocked.status === 404, 'LAN proxy: non-whitelisted path blocked', blocked.status)
  const dl = await fetch('http://127.0.0.1:' + lanPort + '/dsh-go/phone/download?id=nope')
  check(dl.status === 401, 'LAN proxy: download path is proxied (token check applies)', dl.status)
}

// 4) WebSocket through the LAN proxy, with a foreign Origin header.
{
  const ws = new WebSocket('ws://127.0.0.1:' + lanPort + '/dsh-go/phone?token=testtoken', {
    origin: 'http://10.255.255.1:' + lanPort,
  })
  const inbox = []
  let readyResolve
  const ready = new Promise((r) => { readyResolve = r })
  ws.on('open', () => {
    ws.send(JSON.stringify({
      type: 'hello',
      device: { id: 'lan-d1', name: 'LAN-PHONE', model: 'LAN-PHONE', android: '16', appVersion: 'ksu-1.4.11', suInstalled: true },
      link: { tier: 'root', preference: 'ksu', channel: 'ksu', virtualScreen: true, capabilities: ['exec', 'screen'], backend: 'ksu', endpoint: 'ws://10.255.255.1:' + lanPort + '/dsh-go/phone' },
    }))
  })
  ws.on('message', (data) => {
    try {
      const m = JSON.parse(data.toString())
      inbox.push(m)
      if (m.type === 'hello-ack') readyResolve(m)
    } catch {}
  })
  const ack = await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout waiting hello-ack')), 4000))]).catch((e) => ({ error: e.message }))
  check(ack?.type === 'hello-ack', 'LAN proxy: phone WebSocket connects and gets hello-ack', ack?.type || ack?.error)
  r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/status'))
  check(r.body?.connected === true && r.body?.channels?.primary === 'ksu', 'phone connected through LAN proxy', JSON.stringify(r.body?.channels))
  check(r.body?.link?.endpoint === 'ws://10.255.255.1:' + lanPort + '/dsh-go/phone', 'status shows LAN endpoint reported by phone', r.body?.link?.endpoint)
  const closeP = new Promise((resolve) => ws.once('close', resolve))
  await fetch(base(inst.port) + '/dsh-go/phone/manage/lan', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }),
  }).then((res) => res.json())
  const closed = await Promise.race([closeP.then(() => true), new Promise((r2) => setTimeout(() => r2(false), 2000))])
  check(closed, 'disabling LAN switch closes active proxied WebSocket')
  ws.terminate?.()
}

// 5) Disabled state: listener closed + persisted.
r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/lan'))
check(r.body?.lan?.enabled === false && r.body?.lan?.running === false, 'lan switch is off after disable', JSON.stringify(r.body?.lan))
let refused = false
try { await fetch('http://127.0.0.1:' + lanPort + '/dsh-go/phone/status?token=testtoken') } catch { refused = true }
check(refused, 'LAN proxy no longer accepts connections after disable')
check(JSON.parse(readFileSync(configFile, 'utf8')).lanEnabled === false, 'disabled state persisted to config')

// 6) Reload: persisted enabled=true restores listener on its saved port.
r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/lan', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }),
}))
const savedPort = r.body?.lan?.port
check(r.body?.lan?.enabled === true && Number.isInteger(savedPort), 're-enabled before reload', JSON.stringify(r.body?.lan))
check(JSON.parse(readFileSync(configFile, 'utf8')).lanEnabled === true, 'enabled state persisted to config')
await inst.close()
await new Promise((r2) => setTimeout(r2, 150))
inst = await startInstance('B')
await new Promise((r2) => setTimeout(r2, 400))
r = await readJson(await fetch(base(inst.port) + '/dsh-go/phone/manage/status'))
check(r.body?.lan?.enabled === true && r.body?.lan?.running === true && r.body?.lan?.port === savedPort, 'reload restores LAN listener on saved port', JSON.stringify(r.body?.lan))
{
  const okResp = await fetch('http://127.0.0.1:' + savedPort + '/dsh-go/phone/status?token=testtoken')
  check(okResp.status === 200, 'restored listener proxies status', okResp.status)
}

// 7) Enable without a port (simulated by calling API twice is fine) and cleanup.
await fetch(base(inst.port) + '/dsh-go/phone/manage/lan', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }),
})
await inst.close()
console.log(failed ? '[test] LAN FAILED' : '[test] LAN OK')
process.exit(failed ? 1 : 0)
