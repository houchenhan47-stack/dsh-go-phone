// Mock test: send a local folder to the phone over the phone bridge.
// Run with: DSH_WS_MODULE=/path/to/ws/index.js node test-send-file.mjs
import http from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const wsPath = process.env.DSH_WS_MODULE || '/opt/DeepSeek Harness/resources/app/dsh/node_modules/ws/index.js'
const { WebSocket } = require(wsPath)

const plugin = await import('../lib/index.js')
const tmp = mkdtempSync(join(tmpdir(), 'dsh-folder-test-'))
const configFile = join(tmp, 'config.json')
writeFileSync(configFile, JSON.stringify({ token: 't', publicEndpoint: 'ws://127.0.0.1:1/x' }))
const routes = []
const upgrades = []
const ctx = {
  effect(cb) { cb() },
  webServer: { register(r) { routes.push(r); return () => {} }, registerUpgrade(r) { upgrades.push(r); return () => {} } },
  tools: { register() { return () => {} } },
  connection: { requestRejection() { return undefined } },
}
plugin.apply(ctx, { configFile, auditFile: join(tmp, 'audit.jsonl'), token: 't' })
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname
  for (const r of routes) {
    if (r.kind === 'exact' ? p === r.path : p.startsWith(r.path)) return r.handler(req, res)
  }
  res.writeHead(404).end()
})
server.on('upgrade', (req, sock, head) => {
  const p = new URL(req.url, 'http://x').pathname
  const r = upgrades.find((u) => u.path === p)
  if (!r) { sock.destroy(); return }
  r.handler(req, sock, head)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const root = join(tmp, '我的 文件夹')
mkdirSync(join(root, 'sub', 'deep'), { recursive: true })
writeFileSync(join(root, 'a.txt'), 'hello')
writeFileSync(join(root, 'sub', 'b.bin'), 'world!!')
writeFileSync(join(root, 'sub', 'deep', 'c.md'), '# test')
const phone = new WebSocket(`ws://127.0.0.1:${port}/dsh-go/phone?token=t`)
const offers = []
phone.on('open', () => phone.send(JSON.stringify({ type: 'hello', device: { id: 'd', name: 'p', model: 'p', android: '16', appVersion: 'x', suInstalled: true }, link: { tier: 'root', preference: 'app', channel: 'app', virtualScreen: false, capabilities: ['exec'], backend: 'app', endpoint: 'ws://t' } })))
phone.on('message', async (data) => {
  let m
  try { m = JSON.parse(data.toString()) } catch { return }
  if (m.type === 'file-offer') {
    offers.push(m)
    const u = `http://127.0.0.1:${port}${m.url}&token=t`
    const res = await fetch(u)
    const bytes = Buffer.from(await res.arrayBuffer())
    phone.send(JSON.stringify({ type: 'file-result', id: m.id, ok: true, path: m.dest, bytes: bytes.length }))
  }
})
await new Promise((r) => setTimeout(r, 300))
const res = await fetch(`http://127.0.0.1:${port}/dsh-go/phone/manage/send-file`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: root, target: 'app' }),
})
const body = await res.json()
console.log('status', res.status, body?.ok, body?.jobId)
if (!body?.jobId) process.exit(1)
let job = body.job
const deadline = Date.now() + 5000
while (!job?.done && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 100))
  const st = await fetch(`http://127.0.0.1:${port}/dsh-go/phone/manage/send-file/status?id=${body.jobId}`)
  job = (await st.json()).job
}
console.log('job', JSON.stringify({ done: job?.done, ok: job?.ok, sent: job?.sent, files: job?.files, failedCount: job?.failedCount, dest: job?.dest }))
console.log('offers', offers.map((o) => ({ name: o.name, dest: o.dest, size: o.size })))
if (!job?.done || job.sent !== 3 || job.files !== 3 || job.failedCount !== 0 || offers.length !== 3) process.exit(1)
phone.close()
server.close()
