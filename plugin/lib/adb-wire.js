/**
 * adb-wire — the real ADB protocol, spoken from the desktop side.
 *
 * Why this exists: the JSON-sized detour (`adb push` request → base64 → ws → Go
 * module → sync frame) costs two extra codec passes per byte. This module makes
 * the desktop a genuine ADB host: it speaks CNXN/AUTH/OPEN/WRTE over whatever
 * byte transport it is given (here: the ws tunnel that already forwards to the
 * phone's adbd on 127.0.0.1:5555). The Go module stays out of the data path.
 *
 * Only the pieces we actually use are implemented: authentication, `shell`,
 * `sync:` push/pull, and channel teardown. Everything is little-endian, per
 * AOSP `adb/protocol.h`.
 */

import { createSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'

const HEADER = 24
const MAXDATA = 1024 * 1024
const ADB_VERSION = 0x01000001

const A_CNXN = 'CNXN'
const A_AUTH = 'AUTH'
const A_OPEN = 'OPEN'
const A_OKAY = 'OKAY'
const A_CLSE = 'CLSE'
const A_WRTE = 'WRTE'

const AUTH_TOKEN = 1
const AUTH_SIGNATURE = 2
const AUTH_RSAPUBLICKEY = 3

/** A four-character command as the little-endian uint32 the wire carries. */
function cmdValue(cmd) {
  return (cmd.charCodeAt(0) | (cmd.charCodeAt(1) << 8) | (cmd.charCodeAt(2) << 16) | (cmd.charCodeAt(3) << 24)) >>> 0
}

function readCmd(value) {
  return String.fromCharCode(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff)
}

/** One ADB message: 24-byte header (with magic) followed by its payload. */
function encode(cmd, arg0, arg1, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(HEADER)
  header.write(cmd, 0, 'ascii')
  header.writeUInt32LE(arg0 >>> 0, 4)
  header.writeUInt32LE(arg1 >>> 0, 8)
  header.writeUInt32LE(data.length >>> 0, 12)
  header.writeUInt32LE(crc32(data) >>> 0, 16)
  header.writeUInt32LE((cmdValue(cmd) ^ 0xffffffff) >>> 0, 20)
  return Buffer.concat([header, data])
}

/** `path,mode\0` — the form `sync:` expects before the first DATA chunk. */
function syncSpec(path, mode) {
  const spec = Buffer.from(`${path},${mode.toString(8)}\0`, 'utf8')
  const head = Buffer.alloc(8)
  head.write('SEND', 0, 'ascii')
  head.writeUInt32LE(spec.length, 4)
  return Buffer.concat([head, spec])
}

/**
 * An ADB connection over a caller-supplied byte pipe.
 *
 * `transport.write(buffer)` sends bytes to adbd; `transport.onData(fn)` calls
 * `fn(buffer)` for bytes coming back; `transport.close()` tears the pipe down.
 */
export class AdbWire {
  constructor(transport, options = {}) {
    this.transport = transport
    this.keyPath = options.keyPath ?? join(homedir(), '.android', 'adbkey')
    this.pubPath = options.pubPath ?? `${this.keyPath}.pub`
    this.buffer = Buffer.alloc(0)
    this.nextLocalId = 1
    this.streams = new Map()
    this.pendingEncode = []
    this.closed = false
    this.banner = null
    this.onClose = null
    this.transport.onData((chunk) => this.#feed(chunk))
  }

  #feed(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= HEADER) {
      const cmd = this.buffer.toString('ascii', 0, 4)
      const arg0 = this.buffer.readUInt32LE(4)
      const arg1 = this.buffer.readUInt32LE(8)
      const length = this.buffer.readUInt32LE(12)
      const magic = this.buffer.readUInt32LE(20)
      if ((cmdValue(cmd) ^ 0xffffffff) >>> 0 !== magic) {
        this.#fail(new Error(`adb: bad magic for ${cmd}`))
        return
      }
      if (this.buffer.length < HEADER + length) return
      const data = this.buffer.subarray(HEADER, HEADER + length)
      this.buffer = this.buffer.subarray(HEADER + length)
      this.#handle(cmd, arg0, arg1, Buffer.from(data))
    }
  }

  #handle(cmd, arg0, arg1, data) {
    switch (cmd) {
      case A_AUTH:
        this.#handleAuth(arg0, data)
        return
      case A_CNXN:
        this.banner = data.toString('utf8').replace(/\0+$/, '')
        this.#settle('cnxn', null, this.banner)
        return
      case A_OKAY: {
        const stream = this.streams.get(arg1)
        if (stream) {
          stream.remoteId = arg0
          stream.remoteReady = true
          stream.pump()
        }
        return
      }
      case A_WRTE: {
        const stream = this.streams.get(arg1)
        if (!stream) return
        // Every WRTE must be acknowledged, even on a stream we are closing.
        // arg0 must be OUR local id: adbd matches the ack against the stream it
        // opened, and an ack with local id 0 is dropped, which stalls the flow
        // after the first 4 KB packet (small files fit in one packet, large
        // ones hang forever).
        this.#send(A_OKAY, stream.localId, arg0)
        stream.onData?.(data)
        stream.onWritten?.(data.length)
        return
      }
      case A_CLSE: {
        const stream = this.streams.get(arg1)
        if (!stream) return
        this.streams.delete(arg1)
        this.#send(A_CLSE, 0, arg1)
        stream.finish(null)
        return
      }
      default:
        return
    }
  }

  #handleAuth(kind, token) {
    if (process.env.ADB_DEBUG) console.error(`[dbg] AUTH kind=${kind} tokenLen=${token?.length} hex=${token?.toString('hex').slice(0,16)}`)
    if (kind !== AUTH_TOKEN) return
    const signature = this.#sign(token)
    if (signature === null) {
      this.#fail(new Error(`adb: cannot read private key ${this.keyPath}`))
      return
    }
    if (signature !== false) {
      if (process.env.ADB_DEBUG) console.error(`[dbg] sending SIGNATURE len=${signature.length}`)
      this.#send(A_AUTH, AUTH_SIGNATURE, 0, signature)
      return
    }
    // A second TOKEN after our signature means adbd does not know this key yet,
    // so hand it the public key and let it decide (it may show its own prompt).
    this.#send(A_AUTH, AUTH_RSAPUBLICKEY, 0, Buffer.from(`${this.#publicKey()}\0`, 'utf8'))
  }

  /** RSA-SHA1 over the token, as adbd's `adb_auth_verify` expects. */
  #sign(token) {
    if (this._privateKey === undefined) {
      try {
        this._privateKey = readFileSync(this.keyPath)
      } catch {
        this._privateKey = null
      }
    }
    if (this._privateKey === null) return null
    // The first TOKEN gets a signature; a repeat means it was rejected.
    if (this._signedOnce) return false
    this._signedOnce = true
    const signer = createSign('RSA-SHA1')
    signer.update(token)
    return signer.sign(this._privateKey)
  }

  #publicKey() {
    if (this._publicKey === undefined) {
      try {
        this._publicKey = readFileSync(this.pubPath, 'utf8').trim().split(/\s+/)[0]
      } catch {
        this._publicKey = ''
      }
    }
    return this._publicKey
  }

  #send(cmd, arg0, arg1, data) {
    if (this.closed) return
    try {
      this.transport.write(encode(cmd, arg0, arg1, data))
    } catch (error) {
      this.#fail(error)
    }
  }

  #settle(kind, error, value) {
    const waiter = this.pendingEncode.find((w) => w.kind === kind)
    if (!waiter) return
    this.pendingEncode = this.pendingEncode.filter((w) => w !== waiter)
    error ? waiter.reject(error) : waiter.resolve(value)
  }

  #fail(error) {
    this.closed = true
    for (const waiter of this.pendingEncode) waiter.reject(error)
    this.pendingEncode = []
    for (const stream of this.streams.values()) stream.finish(error)
    this.streams.clear()
    this.onClose?.(error)
  }

  /** CNXN → AUTH → CNXN; resolves with adbd's banner string. */
  connect(timeoutMs = 10000) {
    const done = new Promise((resolve, reject) => {
      this.pendingEncode.push({ kind: 'cnxn', resolve, reject })
      const timer = setTimeout(() => reject(new Error('adb: handshake timeout')), timeoutMs)
      timer.unref?.()
      const settle = () => clearTimeout(timer)
      this.pendingEncode.at(-1).resolve = (v) => { settle(); resolve(v) }
      this.pendingEncode.at(-1).reject = (e) => { settle(); reject(e) }
    })
    this.#send(A_CNXN, ADB_VERSION, MAXDATA, Buffer.from('host::dsh-go-phone\0', 'utf8'))
    return done
  }

  /** Opens a service ("shell:cmd\0", "sync:\0", …) and streams its payloads. */
  open(service, handlers = {}) {
    const localId = this.nextLocalId++
    const stream = {
      localId,
      remoteId: 0,
      remoteReady: false,
      queue: [],
      onData: handlers.onData ?? null,
      onWritten: handlers.onWritten ?? null,
      resolve: handlers.resolve ?? null,
      reject: handlers.reject ?? null,
      settle: false,
      finish: null,
    }
    stream.finish = (error) => {
      if (stream.settle) return
      stream.settle = true
      this.streams.delete(localId)
      error ? stream.reject?.(error) : stream.resolve?.()
    }
    stream.pump = () => {
      if (!stream.remoteReady) return
      while (stream.queue.length > 0) {
        const chunk = stream.queue.shift()
        this.#send(A_WRTE, localId, stream.remoteId, chunk)
      }
      if (stream.closeRequested && stream.queue.length === 0) {
        this.#send(A_CLSE, localId, stream.remoteId)
      }
    }
    stream.write = (chunk) => {
      if (chunk.length > MAXDATA) {
        for (let offset = 0; offset < chunk.length; offset += MAXDATA) {
          stream.queue.push(chunk.subarray(offset, Math.min(offset + MAXDATA, chunk.length)))
        }
      } else {
        stream.queue.push(chunk)
      }
      stream.pump()
    }
    stream.close = () => {
      stream.closeRequested = true
      stream.pump()
    }
    this.streams.set(localId, stream)
    this.#send(A_OPEN, localId, 0, Buffer.from(service, 'utf8'))
    return stream
  }

  /** Runs a shell command; resolves with { stdout, stderr, code }. */
  shell(command, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const out = []
      const err = []
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`adb: shell timeout after ${timeoutMs} ms`))
      }, timeoutMs)
      timer.unref?.()
      const done = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        error ? reject(error) : resolve(value)
      }
      const stream = this.open(`shell:${command}\0`, {
        onData: (chunk) => out.push(chunk),
        resolve: () => done(null, {
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
          code: 0,
        }),
        reject: (error) => done(error),
      })
      stream.onData = (chunk) => out.push(chunk)
      stream.resolve = () => done(null, {
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        code: 0,
      })
      stream.reject = (error) => done(error)
    })
  }

  /** Pushes a buffer to `remotePath`; resolves with the number of bytes written. */
  push(content, remotePath, mode = 0o644, timeoutMs = 300000) {
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content)
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        error ? reject(error) : resolve(value)
      }
      const timer = setTimeout(() => finish(new Error(`adb push timeout after ${timeoutMs} ms`)), timeoutMs)
      timer.unref?.()
      // sync v1: the daemon acknowledges *only* the final DONE. Sending DATA and
      // waiting for an OKAY per chunk (as one might assume) deadlocks instead.
      const stream = this.open('sync:\0', { resolve: () => {}, reject: () => {} })
      stream.onSyncData = (frame) => {
        const kind = frame.toString('ascii', 0, 4)
        if (kind === 'OKAY') return finish(null, body.length)
        if (kind === 'FAIL') return finish(new Error(`adb push failed: ${frame.toString('utf8', 8)}`))
      }
      stream.onData = (chunk) => this.#syncFeed(stream, chunk)
      stream.resolve = () => finish(null, body.length)
      stream.reject = (error) => finish(error)
      stream.write(syncSpec(remotePath, mode))
      let offset = 0
      const chunkSize = 64 * 1024
      const step = () => {
        if (settled) return
        if (offset >= body.length) {
          const tail = Buffer.alloc(8)
          tail.write('DONE', 0, 'ascii')
          tail.writeUInt32LE(Math.floor(Date.now() / 1000) >>> 0, 4)
          stream.write(tail)
          return
        }
        const slice = body.subarray(offset, Math.min(offset + chunkSize, body.length))
        offset += slice.length
        const head = Buffer.alloc(8)
        head.write('DATA', 0, 'ascii')
        head.writeUInt32LE(slice.length, 4)
        stream.write(Buffer.concat([head, slice]))
        setImmediate(step)
      }
      step()
    })
  }

  /** Reads `remotePath` through the sync service; resolves with a Buffer. */
  pull(remotePath, timeoutMs = 300000) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        error ? reject(error) : resolve(value)
      }
      const timer = setTimeout(() => finish(new Error(`adb pull timeout after ${timeoutMs} ms`)), timeoutMs)
      timer.unref?.()
      const chunks = []
      const stream = this.open('sync:\0', { resolve: () => {}, reject: () => {} })
      stream.onSyncData = (frame) => {
        const kind = frame.toString('ascii', 0, 4)
        if (kind === 'DATA') {
          const length = frame.readUInt32LE(4)
          // Copy the payload out: `frame` is a view into the feed's scratch
          // buffer, so keeping a subarray pins that whole chunk alive and a
          // 32 MB pull ends up holding gigabytes until the GC gives up.
          chunks.push(Buffer.from(frame.subarray(8, 8 + length)))
          return
        }
        if (kind === 'DONE') return finish(null, Buffer.concat(chunks))
        if (kind === 'FAIL') return finish(new Error(`adb pull failed: ${frame.toString('utf8', 8)}`))
      }
      stream.onData = (chunk) => this.#syncFeed(stream, chunk)
      stream.resolve = () => finish(null, Buffer.concat(chunks))
      stream.reject = (error) => finish(error)
      const spec = Buffer.from(`${remotePath}\0`, 'utf8')
      const head = Buffer.alloc(8)
      head.write('RECV', 0, 'ascii')
      head.writeUInt32LE(spec.length, 4)
      stream.write(Buffer.concat([head, spec]))
    })
  }

  /** Reassembles one sync response frame (8-byte header + optional body). */
  #syncFeed(stream, chunk) {
    stream._pending = stream._pending?.length ? Buffer.concat([stream._pending, chunk]) : chunk
    for (;;) {
      const pending = stream._pending
      if (pending.length < 8) return
      const kind = pending.toString('ascii', 0, 4)
      if (kind === 'OKAY' || kind === 'FAIL') {
        stream._pending = pending.subarray(8)
        stream.onSyncData?.(Buffer.concat([Buffer.from(kind, 'ascii'), Buffer.alloc(4)]))
        continue
      }
      const length = pending.readUInt32LE(4)
      if (pending.length < 8 + length) return
      stream._pending = pending.subarray(8 + length)
      stream.onSyncData?.(pending.subarray(0, 8 + length))
    }
  }

  /** Shared plumbing: open "sync:", demultiplex its frames, then run `body`. */
  #sync(remotePath, body) {
    void remotePath
    return new Promise((resolve, reject) => {
      let settled = false
      const stream = this.open('sync:\0', {
        resolve: () => {},
        reject: () => {},
      })
      const done = (error, value) => {
        if (settled) return
        settled = true
        stream.close()
        error ? reject(error) : resolve(value)
      }
      let pending = Buffer.alloc(0)
      stream.onData = (chunk) => {
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
        while (pending.length >= 8) {
          const kind = pending.toString('ascii', 0, 4)
          if (kind === 'OKAY') {
            pending = pending.subarray(8)
            stream.onSyncData?.(Buffer.from('OKAY\0\0\0\0', 'binary'))
            continue
          }
          if (kind === 'FAIL') {
            pending = pending.subarray(8)
            stream.onSyncData?.(Buffer.concat([Buffer.from('FAIL', 'ascii'), Buffer.alloc(4)]))
            continue
          }
          if (kind === 'DATA' || kind === 'DONE') {
            if (pending.length < 8) return
            const length = pending.readUInt32LE(4)
            if (pending.length < 8 + length) return
            const frame = pending.subarray(0, 8 + length)
            pending = pending.subarray(8 + length)
            stream.onSyncData?.(frame)
            continue
          }
          // Unknown tag: drop a byte so we cannot spin forever on bad data.
          pending = pending.subarray(1)
        }
      }
      stream.resolve = () => done(null, undefined)
      stream.reject = (error) => done(error)
      body(stream, done)
    })
  }

  close() {
    for (const stream of this.streams.values()) stream.close()
    this.closed = true
    this.transport.close?.()
  }
}
