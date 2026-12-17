// Mock test: phone_tunnel tool over the phone bridge (TCP + UDP loopback via a mock phone).
// Run with: DSH_WS_MODULE=/path/to/ws/index.js node test-tunnel.mjs
import http from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import net from 'node:net'
import dgram from 'node:dgram'

const require = createRequire(import.meta.url)
const wsPath = process.env.DSH_WS_MODULE || '/opt/DeepSeek Harness/resources/app/dsh/node_modules/ws/index.js'
const { WebSocket } = require(wsPath)

const plugin = await import('../lib/index.js')
const tmp = mkdtempSync(join(tmpdir(), 'dsh-go-tun-'))
const configFile = join(tmp, 'config.json')
writeFileSync(configFile, JSON.stringify({ token: 'testtoken', publicEndpoint: 'ws://127.0.0.1:1/x' }))
const routes = [], upgrades = [], disposers = [], tools = new Map()
const ctx = {
  effect(cb) { const d = cb(); if (typeof d === 'function') disposers.push(d); return d },
  webServer: {
    register(route) { routes.push(route); return () => {} },
    registerUpgrade(route) { upgrades.push(route); return () => {} },
  },
  tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
  connection: { requestRejection() { return undefined } },
}
plugin.apply(ctx, { configFile, auditFile: join(tmp, 'audit.jsonl'), token: 'testtoken' })

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname
  for (const r of routes) {
    if (r.kind === 'exact' ? pathname === r.path : (r.kind === 'prefix' && pathname.startsWith(r.path))) return r.handler(req, res)
  }
  res.writeHead(404).end('not found')
})
server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url, 'http://x').pathname
  const route = upgrades.find((u) => u.path === pathname)
  if (!route) { socket.destroy(); return }
  route.handler(req, socket, head)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const phone = new WebSocket(`ws://127.0.0.1:${port}/dsh-go/phone?token=testtoken`)
let ready; const readyP = new Promise((r) => { ready = r })
const opens = []
phone.on('open', () => phone.send(JSON.stringify({ type: 'hello', device: { id: 'd1', name: 'MOCK', model: 'MOCK', android: '16', appVersion: 'app-2.0.0' }, link: { tier: 'root', preference: 'privileged', channel: 'app', virtualScreen: true, capabilities: ['exec','applist','appicon','tunnel','screen','root'], backend: 'shizuku', endpoint: 'ws://test' } })))
phone.on('message', (data, isBinary) => {
  if (!isBinary) {
    let m; try { m = JSON.parse(data.toString()) } catch { return }
    if (m.type === 'hello-ack' || m.type === 'welcome') ready()
    if (m.type === 'ping') phone.send(JSON.stringify({ type: 'pong' }))
    if (m.type === 'tunnel') opens.push(m)
    return
  }
  const b = Buffer.from(data); const n = b[0]; const id = b.subarray(1, 1 + n).toString(); const payload = b.subarray(1 + n)
  // echo payload back on same tunnel id, mimicking remote echo service.
  const h = Buffer.from([n]); const frame = Buffer.concat([h, Buffer.from(id), payload])
  phone.send(frame)
})
await readyP
await new Promise((r) => setTimeout(r, 300))

const tun = tools.get('phone_tunnel'); if (!tun) throw new Error('phone_tunnel tool missing')
const portUdp = 39191
const startedU = await tun.execute({ action: 'start', proto: 'udp', localPort: portUdp, remotePort: 9999, target: 'app' })
console.log('UDP start', JSON.stringify(startedU))
const udp = dgram.createSocket('udp4')
const replyP = new Promise((resolve, reject) => { udp.once('message', (m) => resolve(m.toString())); setTimeout(() => reject(new Error('udp timeout')), 3000) })
udp.send(Buffer.from('hello-udp'), portUdp, '127.0.0.1')
console.log('UDP reply', await replyP)
udp.close()

const portTcp = 39192
const startedT = await tun.execute({ action: 'start', proto: 'tcp', localPort: portTcp, remotePort: 9999, target: 'app' })
console.log('TCP start', JSON.stringify(startedT))
const tcpReply = await new Promise((resolve, reject) => {
  const s = net.connect(portTcp, '127.0.0.1', () => s.write('hello-tcp'))
  s.once('data', (d) => { s.destroy(); resolve(d.toString()) })
  s.on('error', reject); setTimeout(() => reject(new Error('tcp timeout')), 3000)
})
console.log('TCP reply', tcpReply)
const list = await tun.execute({ action: 'list' })
console.log('LIST', JSON.stringify(list))
console.log('OPEN frames', JSON.stringify(opens))
console.log('STOP UDP', JSON.stringify(await tun.execute({ action: 'stop', proto: 'udp', localPort: portUdp })))
console.log('STOP TCP', JSON.stringify(await tun.execute({ action: 'stop', localPort: portTcp })))
if ((await tun.execute({ action: 'list' })).tunnels.length !== 0) throw new Error('tunnels left')
phone.close()
for (const d of disposers) try { d() } catch {}
server.close()
setTimeout(() => process.exit(0), 300)
