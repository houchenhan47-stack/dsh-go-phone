package io.github.ccch1mneyyy.dsh_app.phone.bridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import io.github.ccch1mneyyy.dsh_app.MainActivity
import io.github.ccch1mneyyy.dsh_app.R
import io.github.ccch1mneyyy.dsh_app.phone.Decision
import io.github.ccch1mneyyy.dsh_app.phone.PhoneControl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Headless phone bridge: the same WebSocket protocol as the Flutter phone-bridge page, but owned
 * by a foreground service instead of the engine. Nothing here touches Flutter or an Activity.
 *
 * The service is deliberately not exported. It is started by the app (or, during bring-up, by a
 * root shell with an explicit intent) and keeps the computer link, phone_exec and the virtual
 * screen running after the UI is gone.
 */
class PhoneBridgeHeadlessService : Service() {
    private data class Config(
        val endpoint: String,
        val token: String,
        val preference: String,
        val backend: String,
        val tier: String,
        val suInstalled: Boolean,
        val privilegedReady: Boolean,
    )

    private data class TouchEvent(val input: String, val x: Double, val y: Double)

    private lateinit var control: PhoneControl
    private lateinit var screen: PhoneBridgeScreen
    private val io = Executors.newCachedThreadPool { r -> Thread(r, "dsh-bridge-io").apply { isDaemon = true } }
    private val commands = Executors.newFixedThreadPool(4) { r -> Thread(r, "dsh-bridge-exec").apply { isDaemon = true } }
    // One worker keeps down/move/up in order; queued moves coalesce to the latest point.
    private val touches = Executors.newSingleThreadExecutor { r -> Thread(r, "dsh-bridge-touch").apply { isDaemon = true } }
    private val touchLock = Any()
    private val touchQueue = java.util.ArrayDeque<TouchEvent>()
    private var touchRunning = false
    private val timers: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "dsh-bridge-timer").apply { isDaemon = true } }

    private val http: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    @Volatile private var desired = true
    @Volatile private var socket: WebSocket? = null
    @Volatile private var config: Config? = null
    @Volatile private var generation = 0
    @Volatile private var screenActive = false
    @Volatile private var pushWanted = false
    @Volatile private var pushFps = 30
    @Volatile private var lastSequence = -1L
    @Volatile private var execCount = 0L
    @Volatile private var reconnectAttempt = 0
    @Volatile private var reconnectScheduled = false
    private val bridgeOwner = AtomicLong(9_500_000L)
    /** Raw TCP forwarders: the computer opens `id`, we dial and bridge bytes both ways. */
    private val tunnels = ConcurrentHashMap<String, TunnelEntry>()
    private val tunnelSeq = AtomicInteger()
    @Volatile private var pushGeneration = 0

    override fun onCreate() {
        super.onCreate()
        control = PhoneControl.get(applicationContext)
        screen = PhoneBridgeScreen(
            context = applicationContext,
            background = control.background,
            shellExec = { command ->
                val result = control.shell.execute(
                    bridgeOwner.incrementAndGet(), command, 8_000, { true },
                ) { _, _ -> Decision.ALLOW_ONCE }
                if (result["ok"] == true) mapOf("ok" to true, "output" to (result["stdout"] ?: ""))
                else mapOf("ok" to false, "error" to (result["errorCode"] ?: "shellUnavailable"))
            },
            ensureMode = { mode -> control.background.setBackgroundMode(mode) },
        )
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            desired = false
            shutdown("已停止")
            stopSelf()
            return START_NOT_STICKY
        }
        desired = true
        startInForeground()
        val next = readConfig(intent)
        if (next == null) {
            Log.w(TAG, "missing endpoint or pairing code; stopping")
            shutdown("缺少连接地址或配对码")
            stopSelf()
            return START_NOT_STICKY
        }
        if (next != config || socket == null) {
            config = next
            reconnectAttempt = 0
            stopLink(clearScreen = true, schedule = true)
            connect(next)
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        desired = false
        stopLink(clearScreen = true, schedule = false)
        timers.shutdownNow()
        io.shutdownNow()
        commands.shutdownNow()
        super.onDestroy()
    }

    private fun startInForeground() {
        val notification = buildNotification("正在连接电脑…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFY_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFY_ID, notification)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "手机桥常驻连接", NotificationManager.IMPORTANCE_LOW).apply {
                description = "保持电脑与手机的 WebSocket 连接、命令执行和虚拟屏"
                setShowBadge(false)
            },
        )
    }

    private fun buildNotification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, PhoneBridgeHeadlessService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(R.drawable.ic_stat_dsh)
            .setContentTitle("DSH 手机桥")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(
                Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this, R.drawable.ic_stat_dsh),
                    "断开",
                    stop,
                ).build(),
            )
            .build()
    }

    private fun updateNotification(text: String) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        runCatching { manager.notify(NOTIFY_ID, buildNotification(text)) }
    }

    /** Explicit intent values win; otherwise the same preferences the Flutter settings page writes. */
    private fun readConfig(intent: Intent?): Config? {
        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        fun pref(key: String): String = prefs.getString("flutter.$key", "") ?: ""
        val rawEndpoint = intent?.getStringExtra(EXTRA_ENDPOINT)?.trim().orEmpty()
            .ifEmpty { pref("phone_bridge_ws_url") }
            .ifEmpty { pref("custom_web_url") }
        val token = intent?.getStringExtra(EXTRA_TOKEN)?.trim().orEmpty()
            .ifEmpty { pref("phone_bridge_token") }
        val endpoint = normalizeEndpoint(rawEndpoint) ?: return null
        if (token.isEmpty()) return null
        val preference = intent?.getStringExtra(EXTRA_TIER)?.trim().orEmpty()
            .ifEmpty { pref("phone_bridge_tier") }
            .ifEmpty { "auto" }
            .takeIf { it == "auto" || it == "root" || it == "privileged" || it == "user" } ?: "auto"
        val shellStatus = runCatching { control.shell.status() }.getOrDefault(emptyMap())
        val backend = intent?.getStringExtra(EXTRA_BACKEND)?.trim().orEmpty()
            .ifEmpty { shellStatus["backend"] as? String ?: "shizuku" }
            .takeIf { it == "adb" || it == "shizuku" } ?: "shizuku"
        val su = suPath() != null
        var ready = shellStatus["ready"] == true && (shellStatus["backend"] as? String) == backend
        if (preference == "privileged" && !ready) ready = preparePrivileged(backend)
        val tier = when {
            preference == "root" -> if (su) "root" else if (ready) "privileged" else "user"
            preference == "privileged" -> if (ready) "privileged" else "user"
            preference == "user" -> "user"
            su -> "root"
            ready -> "privileged"
            else -> "user"
        }
        return Config(endpoint, token, preference, backend, tier, su, ready)
    }

    /** Bring up the shell channel the user already chose. Never grants an OS permission by itself. */
    private fun preparePrivileged(backend: String): Boolean {
        val current = runCatching { control.shell.status() }.getOrDefault(emptyMap())
        if (current["ready"] == true && current["backend"] == backend) return true
        val configured = runCatching { control.shell.configure(true, backend) }.getOrDefault(emptyMap())
        if (configured["ready"] == true) return true
        val connected = runCatching { control.shell.connect() }.getOrDefault(emptyMap())
        return connected["ready"] == true || connected["ok"] == true && connected["errorCode"] == null
    }

    private fun normalizeEndpoint(value: String): String? {
        var text = value.trim()
        if (text.isEmpty()) return null
        if (!text.contains("://")) text = "ws://$text"
        val parsed = text.toHttpUrlOrNull() ?: return null
        val scheme = when (parsed.scheme) {
            "https", "wss" -> "wss"
            "http", "ws" -> "ws"
            else -> return null
        }
        var path = parsed.encodedPath
        if (path.isEmpty() || path == "/") path = "/dsh-go/phone"
        if (path.endsWith("/")) path = path.dropLast(1)
        val port = if (parsed.port != okhttp3.HttpUrl.defaultPort(parsed.scheme)) ":${parsed.port}" else ""
        return "$scheme://${parsed.host}$port$path"
    }

    private fun connect(cfg: Config) {
        if (!desired) return
        val currentGeneration = ++generation
        val httpUrl = runCatching {
            cfg.endpoint.toHttpUrlOrNull()!!.newBuilder().addQueryParameter("token", cfg.token).build()
        }.getOrNull() ?: run {
            shutdown("连接地址无效")
            return
        }
        val request = Request.Builder().url(httpUrl).build()
        Log.i(TAG, "connecting ${cfg.endpoint} tier=${cfg.tier}")
        updateNotification("正在连接 ${httpUrl.host}…")
        val ws = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!desired || currentGeneration != generation) {
                    webSocket.close(1000, "stale")
                    return
                }
                socket = webSocket
                // The plugin sends welcome immediately; if an older server does not, hello is harmless.
                timer("hello-timeout", 10_000) {
                    if (socket === webSocket && currentGeneration == generation && reconnectAttempt == 0) {
                        webSocket.close(4002, "hello timeout")
                        onLinkLost(webSocket, "握手超时")
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (currentGeneration != generation) return
                handleMessage(webSocket, text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (currentGeneration != generation) return
                handleBinary(webSocket, bytes.toByteArray())
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onLinkLost(webSocket, reason.ifBlank { "连接关闭" }, code)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "ws failure: ${t.message}")
                onLinkLost(webSocket, t.message ?: "连接失败")
            }
        })
        socket = ws
    }

    private fun handleMessage(ws: WebSocket, text: String) {
        val frame = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (frame.optString("type")) {
            "welcome" -> sendHello(ws)
            "hello-ack" -> {
                reconnectAttempt = 0
                val name = frame.optJSONObject("device")?.optString("name").orEmpty()
                updateNotification(if (name.isEmpty()) "已连接电脑" else "已连接 $name")
                Log.i(TAG, "connected")
            }
            "ping" -> send(ws, JSONObject().put("type", "pong").put("now", isoNow()))
            "exec" -> {
                val id = frame.optString("id")
                if (id.isEmpty()) return
                val copy = frame
                commands.execute { runExec(ws, id, copy) }
            }
            "screen" -> {
                val id = frame.optString("id")
                if (id.isEmpty()) return
                io.execute { runScreen(ws, id, frame) }
            }
            "touch" -> {
                val input = frame.optString("input")
                if (input == "down" || input == "move" || input == "up" || input == "cancel") {
                    enqueueTouch(input, frame.optDouble("x", 0.0), frame.optDouble("y", 0.0))
                }
            }
            "applist" -> {
                val id = frame.optString("id")
                if (id.isEmpty()) return
                io.execute { runAppList(ws, id) }
            }
            "appicon" -> {
                val id = frame.optString("id")
                val pkg = frame.optString("pkg")
                if (id.isEmpty() || pkg.isEmpty()) return
                io.execute { runAppIcon(ws, id, pkg) }
            }
            "tunnel" -> handleTunnel(ws, frame)
        }
    }

    /** Binary frames are tunnel payloads only: [1 byte idLen][id][bytes]. */
    private fun handleBinary(webSocket: WebSocket, raw: ByteArray) {
        if (socket !== webSocket) return
        if (raw.isEmpty()) return
        val idLen = raw[0].toInt() and 0xff
        if (idLen == 0 || raw.size < 1 + idLen) return
        val id = String(raw, 1, idLen, Charsets.UTF_8)
        val entry = tunnels[id] ?: return
        val payload = raw.copyOfRange(1 + idLen, raw.size)
        if (payload.isEmpty()) return
        // Bounded queue: a stalled local socket must not grow the heap or block the ws reader.
        if (!entry.queue.offer(payload)) {
            entry.queue.poll()
            entry.queue.offer(payload)
        }
    }

    private class TunnelEntry(val id: String) {
        val queue = LinkedBlockingQueue<ByteArray>(512)
        @Volatile var socket: Socket? = null
        @Volatile var datagram: DatagramSocket? = null
        @Volatile var closed = false
    }

    private fun handleTunnel(ws: WebSocket, frame: JSONObject) {
        val id = frame.optString("id")
        if (id.isEmpty()) return
        when (frame.optString("op")) {
            "open" -> {
                val host = frame.optString("host").ifBlank { "127.0.0.1" }
                val port = frame.optInt("port", 0)
                val proto = frame.optString("proto").lowercase().let { if (it == "udp") "udp" else "tcp" }
                openTunnel(ws, id, host, port, proto)
            }
            "close" -> closeTunnel(id)
        }
    }

    private fun openTunnel(ws: WebSocket, id: String, host: String, port: Int, proto: String) {
        if (port !in 1..65535) { closeTunnel(id); return }
        // Register before dialing: the computer sends the first payload right after `open`,
        // exactly like adb's 310-byte CNXN, and those bytes must land in the queue.
        val entry = TunnelEntry(id)
        if (tunnels.putIfAbsent(id, entry) != null) return
        io.execute {
            if (proto == "udp") {
                val sock = runCatching {
                    DatagramSocket().apply {
                        connect(InetAddress.getByName(host), port)
                    }
                }.getOrNull()
                if (sock == null) { closeTunnel(id); return@execute }
                if (entry.closed) { runCatching { sock.close() }; return@execute }
                entry.datagram = sock
                io.execute { drainUdpTunnel(entry, sock) }
                io.execute { pumpUdpTunnel(ws, entry, sock) }
                return@execute
            }
            val sock = runCatching {
                Socket().apply {
                    connect(InetSocketAddress(host, port), 5_000)
                    tcpNoDelay = true
                }
            }.getOrNull()
            if (sock == null) { closeTunnel(id); return@execute }
            if (entry.closed) { runCatching { sock.close() }; return@execute }
            entry.socket = sock
            io.execute { drainTunnel(entry, sock) }
            io.execute { pumpTunnel(ws, entry, sock) }
        }
    }

    private fun drainUdpTunnel(entry: TunnelEntry, sock: DatagramSocket) {
        try {
            while (!entry.closed) {
                val chunk = entry.queue.poll(200, TimeUnit.MILLISECONDS) ?: continue
                sock.send(DatagramPacket(chunk, chunk.size))
            }
        } catch (_: Throwable) {
        } finally {
            closeTunnel(entry.id)
        }
    }

    private fun pumpUdpTunnel(ws: WebSocket, entry: TunnelEntry, sock: DatagramSocket) {
        try {
            while (!entry.closed) {
                val buffer = ByteArray(65535)
                val packet = DatagramPacket(buffer, buffer.size)
                sock.receive(packet)
                if (packet.length <= 0) continue
                val payload = buffer.copyOf(packet.length)
                if (!sendBinary(ws, encodeTunnelFrame(entry.id, payload))) break
            }
        } catch (_: Throwable) {
        } finally {
            closeTunnel(entry.id)
        }
    }

    private fun drainTunnel(entry: TunnelEntry, sock: Socket) {
        val out = runCatching { sock.getOutputStream() }.getOrNull() ?: run { closeTunnel(entry.id); return }
        try {
            while (!entry.closed) {
                val chunk = entry.queue.poll(200, TimeUnit.MILLISECONDS) ?: continue
                out.write(chunk)
                out.flush()
            }
        } catch (_: Throwable) {
        } finally {
            closeTunnel(entry.id)
        }
    }

    private fun pumpTunnel(ws: WebSocket, entry: TunnelEntry, sock: Socket) {
        val input = runCatching { sock.getInputStream() }.getOrNull() ?: run { closeTunnel(entry.id); return }
        val buffer = ByteArray(16 * 1024)
        try {
            while (!entry.closed) {
                val n = input.read(buffer)
                if (n <= 0) break
                val payload = if (n == buffer.size) buffer.copyOf() else buffer.copyOf(n)
                if (!sendBinary(ws, encodeTunnelFrame(entry.id, payload))) break
            }
        } catch (_: Throwable) {
        } finally {
            closeTunnel(entry.id)
        }
    }

    private fun closeTunnel(id: String) {
        val entry = tunnels.remove(id) ?: return
        entry.closed = true
        entry.queue.clear()
        runCatching { entry.socket?.close() }
        runCatching { entry.datagram?.close() }
    }

    private fun closeTunnels() {
        for (id in tunnels.keys.toList()) closeTunnel(id)
    }

    private fun encodeTunnelFrame(id: String, payload: ByteArray): ByteString {
        val idBytes = id.toByteArray(Charsets.UTF_8)
        val frame = ByteArray(1 + idBytes.size + payload.size)
        frame[0] = idBytes.size.toByte()
        System.arraycopy(idBytes, 0, frame, 1, idBytes.size)
        System.arraycopy(payload, 0, frame, 1 + idBytes.size, payload.size)
        return frame.toByteString()
    }

    private fun sendBinary(ws: WebSocket, frame: ByteString): Boolean =
        runCatching { ws.send(frame) }.getOrDefault(false)

    private fun sendHello(ws: WebSocket) {
        val cfg = config ?: return
        val device = deviceFacts(cfg)
        val link = JSONObject()
            .put("tier", cfg.tier)
            .put("preference", cfg.preference)
            .put("suInstalled", cfg.suInstalled)
            .put("privilegedReady", cfg.privilegedReady)
            .put("backend", cfg.backend)
            .put("endpoint", cfg.endpoint)
            .put("channel", "app")
            .put("virtualScreen", canScreen(cfg))
            .put("capabilities", capabilities(cfg))
        send(ws, JSONObject().put("type", "hello").put("device", device).put("link", link))
    }

    /**
     * The App channel is the full-feature link: it must offer everything the KSU bridge offers,
     * so the computer can use it with no module installed. `root` is only advertised when /su
     * actually answers; the KSU channel exists for exactly that.
     */
    private fun capabilities(cfg: Config): JSONArray {
        val caps = JSONArray()
        caps.put("exec")
        caps.put("applist")
        caps.put("appicon")
        caps.put("tunnel")
        if (canScreen(cfg)) caps.put("screen")
        if (cfg.tier == "root") caps.put("root")
        return caps
    }

    private fun deviceFacts(cfg: Config): JSONObject {
        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        var id = prefs.getString("flutter.phone_bridge_device_id", "").orEmpty()
        if (id.isEmpty()) {
            id = UUID.randomUUID().toString().replace("-", "").take(16)
            prefs.edit().putString("flutter.phone_bridge_device_id", id).apply()
        }
        val pkg = packageManager.getPackageInfo(packageName, 0)
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode else pkg.versionCode.toLong()
        val model = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        return JSONObject()
            .put("id", id)
            .put("name", Build.MODEL ?: "Android")
            .put("model", model)
            .put("android", "Android ${Build.VERSION.RELEASE} (${Build.VERSION.SDK_INT})")
            .put("appVersion", "${pkg.versionName}+$code")
            .put("suInstalled", cfg.suInstalled)
    }

    private fun canScreen(cfg: Config): Boolean =
        (cfg.tier == "root" && cfg.suInstalled) || (cfg.tier == "privileged" && cfg.privilegedReady)

    private fun send(ws: WebSocket, value: JSONObject) {
        if (socket !== ws) return
        runCatching { ws.send(value.toString()) }
    }

    private fun isoNow(): String {
        val format = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
        format.timeZone = java.util.TimeZone.getTimeZone("UTC")
        return format.format(java.util.Date())
    }

    /** Launcher-visible apps as (package, real label). Runs in the app process: no root needed. */
    private fun launchableApps(): List<Pair<String, String>> {
        val pm = packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        @Suppress("DEPRECATION")
        val resolved = pm.queryIntentActivities(intent, 0)
        val seen = HashSet<String>()
        val rows = ArrayList<Pair<String, String>>()
        for (info in resolved) {
            val pkg = info.activityInfo?.packageName ?: continue
            if (!seen.add(pkg)) continue
            val label = info.loadLabel(pm)?.toString()?.trim().takeUnless { it.isNullOrEmpty() } ?: pkg
            rows.add(pkg to label)
        }
        rows.sortWith(compareBy({ it.second }, { it.first }))
        return rows
    }

    private fun runAppList(ws: WebSocket, id: String) {
        val started = SystemClock.elapsedRealtime()
        val response = JSONObject().put("type", "applist").put("id", id)
        try {
            val apps = JSONArray()
            for ((pkg, label) in launchableApps()) {
                apps.put(JSONObject().put("pkg", pkg).put("label", label))
            }
            response.put("ok", true).put("count", apps.length()).put("apps", apps)
        } catch (error: Throwable) {
            response.put("ok", false).put("error", error.message ?: "applist-failed")
        }
        response.put("durationMs", SystemClock.elapsedRealtime() - started)
        send(ws, response)
    }

    private fun runAppIcon(ws: WebSocket, id: String, pkg: String) {
        val response = JSONObject().put("type", "appicon").put("id", id).put("pkg", pkg)
        try {
            val drawable = runCatching { packageManager.getApplicationIcon(pkg) }.getOrNull()
            if (drawable == null) {
                response.put("ok", false).put("error", "icon-missing")
            } else {
                val out = java.io.ByteArrayOutputStream()
                drawableToIconBitmap(drawable, 96).compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
                response.put("ok", true).put("png", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
            }
        } catch (error: Throwable) {
            response.put("ok", false).put("error", error.message ?: "icon-failed")
        }
        send(ws, response)
    }

    private fun drawableToIconBitmap(drawable: android.graphics.drawable.Drawable, size: Int): android.graphics.Bitmap {
        (drawable as? android.graphics.drawable.BitmapDrawable)?.bitmap?.let { src ->
            if (src.width > 0 && src.height > 0) {
                return android.graphics.Bitmap.createScaledBitmap(src, size, size, true)
            }
        }
        val bitmap = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888)
        val canvas = android.graphics.Canvas(bitmap)
        drawable.setBounds(0, 0, size, size)
        drawable.draw(canvas)
        return bitmap
    }

    private fun runExec(ws: WebSocket, id: String, frame: JSONObject) {
        val started = SystemClock.elapsedRealtime()
        val cfg = config ?: return
        val command = frame.optString("command")
        val requested = frame.optLong("timeoutMs", 30_000L)
        val timeout = requested.coerceIn(1_000L, 120_000L)
        val cwd = frame.optString("cwd").trim().takeIf { it.isNotEmpty() }
        val mode = when (cfg.tier) {
            "root" -> "root"
            "privileged" -> "privileged"
            else -> "user"
        }
        val result = try {
            when (mode) {
                "root" -> runLocal(command, cwd, timeout, root = true)
                "privileged" -> runPrivileged(command, timeout)
                else -> runLocal(command, cwd, timeout, root = false)
            }
        } catch (error: Throwable) {
            ExecResult(-1, "", "bridge error: ${error.message}", false, false)
        }
        execCount += 1
        val response = JSONObject()
            .put("type", "result")
            .put("id", id)
            .put("exitCode", result.exitCode)
            .put("stdout", result.stdout)
            .put("stderr", result.stderr)
            .put("truncated", result.truncated)
            .put("timedOut", result.timedOut)
            .put("durationMs", SystemClock.elapsedRealtime() - started)
            .put("mode", mode)
        send(ws, response)
    }

    private data class ExecResult(
        val exitCode: Int,
        val stdout: String,
        val stderr: String,
        val truncated: Boolean,
        val timedOut: Boolean,
    )

    private fun runPrivileged(command: String, timeout: Long): ExecResult {
        val result = control.shell.execute(
            bridgeOwner.incrementAndGet(), command, timeout.coerceAtMost(60_000L), { true },
        ) { _, _ -> Decision.ALLOW_ONCE }
        if (result["ok"] != true) {
            return ExecResult(
                exitCode = (result["exitCode"] as? Number)?.toInt() ?: 125,
                stdout = result["stdout"] as? String ?: "",
                stderr = result["stderr"] as? String ?: (result["errorCode"] as? String ?: "shellUnavailable"),
                truncated = result["truncated"] == true,
                timedOut = result["timedOut"] == true,
            )
        }
        return ExecResult(
            exitCode = (result["exitCode"] as? Number)?.toInt() ?: -1,
            stdout = result["stdout"] as? String ?: "",
            stderr = result["stderr"] as? String ?: "",
            truncated = result["truncated"] == true,
            timedOut = result["timedOut"] == true,
        )
    }

    private fun runLocal(command: String, cwd: String?, timeout: Long, root: Boolean): ExecResult {
        if (command.isBlank()) return ExecResult(125, "", "empty command", false, false)
        var actual = command
        if (!cwd.isNullOrEmpty()) actual = "cd ${quote(cwd)} && $actual"
        val su = if (root) suPath() ?: return ExecResult(125, "", "rootUnavailable", false, false) else null
        val args = if (su == null) listOf("/system/bin/sh", "-c", actual) else listOf(su, "-c", actual)
        var process = ProcessBuilder(args).start()
        val out = StringBuilder()
        val err = StringBuilder()
        val outTask = io.submit { process.inputStream.bufferedReader().use { copyCapped(it, out) } }
        val errTask = io.submit { process.errorStream.bufferedReader().use { copyCapped(it, err) } }
        val finished = process.waitFor(timeout, TimeUnit.MILLISECONDS)
        if (!finished) {
            process.destroyForcibly()
            runCatching { process.waitFor(1, TimeUnit.SECONDS) }
        }
        runCatching { outTask.get(1, TimeUnit.SECONDS) }
        runCatching { errTask.get(1, TimeUnit.SECONDS) }
        var stdout = out.toString()
        var stderr = err.toString()
        if (su != null && !finished && stdout.contains("invalid uid/gid")) {
            // AOSP userdebug su: su 0 sh -c command, retry once.
            process = ProcessBuilder(listOf(su, "0", "sh", "-c", actual)).start()
            out.setLength(0); err.setLength(0)
            val o = io.submit { process.inputStream.bufferedReader().use { copyCapped(it, out) } }
            val e = io.submit { process.errorStream.bufferedReader().use { copyCapped(it, err) } }
            val ok = process.waitFor(timeout, TimeUnit.MILLISECONDS)
            if (!ok) process.destroyForcibly()
            runCatching { o.get(1, TimeUnit.SECONDS) }
            runCatching { e.get(1, TimeUnit.SECONDS) }
            return ExecResult(
                if (ok) process.exitValue() else 124, out.toString(), err.toString(),
                out.length >= LIMIT || err.length >= LIMIT, !ok,
            )
        }
        return ExecResult(
            if (finished) process.exitValue() else 124,
            stdout,
            stderr,
            out.length >= LIMIT || err.length >= LIMIT,
            !finished,
        )
    }

    private fun copyCapped(reader: java.io.Reader, target: StringBuilder) {
        val buffer = CharArray(8192)
        var total = 0
        while (total < LIMIT) {
            val count = reader.read(buffer)
            if (count <= 0) break
            val take = minOf(count, LIMIT - total)
            target.append(buffer, 0, take)
            total += take
            if (take < count) break
        }
    }

    private fun runScreen(ws: WebSocket, id: String, frame: JSONObject) {
        val cfg = config ?: return
        val action = frame.optString("action")
        val result = JSONObject()
        try {
            if (!canScreen(cfg)) {
                result.put("ok", false).put("error", "tierUnsupported")
            } else when (action) {
                "start" -> {
                    val pkg = frame.optString("packageName", "com.android.settings")
                    val side = frame.optInt("shortSide", 720)
                    val fps = frame.optInt("fps", 30)
                    val previewSide = frame.optInt("previewShortSide", side)
                    val quality = frame.optInt("quality", 65)
                    val started = screen.start(pkg, side, cfg.tier, cfg.backend, fps, previewSide, quality)
                    screenActive = started["active"] == true
                    lastSequence = (started["sequence"] as? Number)?.toLong() ?: 0L
                    clearTouches()
                    stopPush()
                    fillScreen(result, started)
                }
                "stop" -> {
                    clearTouches()
                    stopPush()
                    screenActive = false
                    fillScreen(result, screen.stop())
                }
                "watch" -> {
                    val enabled = frame.optBoolean("enabled", false)
                    if (enabled) startPush(frame.optInt("fps", 30)) else stopPush()
                    result.put("ok", true).put("watch", pushWanted)
                }
                // The H.264 console asks for a fresh IDR; the app preview stream is JPEG, so
                // acknowledge it without turning it into an unknownAction screen error.
                "sync" -> result.put("ok", true)
                "frame" -> {
                    val value = screen.frame(frame.optLong("after", -1L))
                    val bytes = value["bytes"] as? ByteArray
                    result.put("ok", value["ok"] == true)
                        .put("error", value["error"] as? String ?: "")
                        .put("busy", value["busy"] == true)
                        .put("state", value["state"] as? String ?: "")
                        .put("hasFrame", bytes != null)
                    if (bytes != null) result.put("bytes", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    result.put("width", (value["width"] as? Number)?.toInt() ?: 0)
                        .put("height", (value["height"] as? Number)?.toInt() ?: 0)
                        .put("sequence", (value["sequence"] as? Number)?.toLong() ?: 0L)
                }
                "input" -> {
                    val value = screen.input(
                        action = frame.optString("input").ifEmpty { frame.optString("gesture") },
                        x = if (frame.has("x")) frame.optDouble("x") else null,
                        y = if (frame.has("y")) frame.optDouble("y") else null,
                        x2 = if (frame.has("x2")) frame.optDouble("x2") else null,
                        y2 = if (frame.has("y2")) frame.optDouble("y2") else null,
                        durationMs = if (frame.has("durationMs")) frame.optInt("durationMs") else null,
                        key = frame.optString("key").ifEmpty { null },
                        text = frame.optString("text").ifEmpty { null },
                    )
                    result.put("ok", value["ok"] == true)
                        .put("error", value["error"] as? String ?: "")
                }
                else -> result.put("ok", false).put("error", "unknownAction")
            }
        } catch (error: Throwable) {
            result.put("ok", false).put("error", error.message ?: "screenFailed")
        }
        result.put("type", "screen-result").put("id", id)
        send(ws, result)
    }

    private fun enqueueTouch(input: String, x: Double, y: Double) {
        val event = TouchEvent(input, x, y)
        synchronized(touchLock) {
            if (input == "move") {
                val last = touchQueue.peekLast()
                if (last != null && last.input == "move") {
                    touchQueue.removeLast()
                } else if (touchQueue.size >= 32) {
                    // Keep latency bounded: drop the earliest queued move, never down/up/cancel.
                    val iterator = touchQueue.iterator()
                    while (iterator.hasNext()) {
                        if (iterator.next().input == "move") {
                            iterator.remove()
                            break
                        }
                    }
                }
            }
            touchQueue.addLast(event)
            if (touchRunning) return
            touchRunning = true
        }
        touches.execute { drainTouches() }
    }

    private fun drainTouches() {
        while (true) {
            val event = synchronized(touchLock) {
                if (touchQueue.isEmpty()) {
                    touchRunning = false
                    return
                }
                touchQueue.removeFirst()
            }
            val result = runCatching { screen.touch(event.input, event.x, event.y) }.getOrNull()
            if (result == null || result["ok"] != true) {
                val error = result?.get("error") as? String ?: "inputFailed"
                if (error == "screenNotStarted") clearTouches()
                if (event.input != "move") Log.w(TAG, "touch ${event.input} failed: $error")
            }
        }
    }

    private fun clearTouches() {
        synchronized(touchLock) { touchQueue.clear() }
    }

    private fun fillScreen(result: JSONObject, value: Map<String, Any?>) {
        result.put("ok", value["ok"] == true)
            .put("error", value["error"] as? String ?: "")
            .put("active", value["active"] == true)
            .put("displayId", (value["displayId"] as? Number)?.toInt() ?: 0)
            .put("width", (value["width"] as? Number)?.toInt() ?: 0)
            .put("height", (value["height"] as? Number)?.toInt() ?: 0)
            .put("packageName", value["packageName"] as? String ?: "")
            .put("sequence", (value["sequence"] as? Number)?.toLong() ?: 0L)
    }

    private fun startPush(fps: Int) {
        pushFps = fps.coerceIn(5, 60)
        if (pushWanted) return
        pushWanted = true
        val mine = synchronized(this) { ++pushGeneration }
        io.execute {
            val interval = 1_000L / pushFps
            while (pushWanted && mine == pushGeneration && desired) {
                val ws = socket ?: run {
                    sleep(50)
                    continue
                }
                val begin = SystemClock.elapsedRealtime()
                val value = runCatching { screen.frame(lastSequence) }.getOrNull()
                if (value != null && pushWanted && mine == pushGeneration) {
                    val bytes = value["bytes"] as? ByteArray
                    val seq = (value["sequence"] as? Number)?.toLong() ?: lastSequence
                    if (seq > lastSequence) lastSequence = seq
                    if (bytes != null && seq > -1) {
                        // Drop rather than build latency if the tunnel is slower than capture.
                        if (ws.queueSize() <= 1) {
                            val frame = JSONObject()
                                .put("type", "screen-frame")
                                .put("width", (value["width"] as? Number)?.toInt() ?: 0)
                                .put("height", (value["height"] as? Number)?.toInt() ?: 0)
                                .put("sequence", seq)
                                .put("bytes", Base64.encodeToString(bytes, Base64.NO_WRAP))
                            send(ws, frame)
                        }
                    }
                }
                val spent = SystemClock.elapsedRealtime() - begin
                val wait = interval - spent
                if (wait > 0) sleep(wait)
            }
        }
    }

    private fun stopPush() {
        pushWanted = false
        synchronized(this) { pushGeneration++ }
    }

    private fun sleep(ms: Long) {
        try { Thread.sleep(ms) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
    }

    private fun onLinkLost(ws: WebSocket, detail: String, code: Int = 0) {
        synchronized(this) {
            if (socket !== ws) return
            socket = null
        }
        stopPush()
        closeTunnels()
        screenActive = false
        runCatching { screen.closeQuietly() }
        if (!desired || code == 4000) {
            updateNotification(if (code == 4000) "另一处已接管连接" else "已断开")
            if (code == 4000) { desired = false; stopSelf() }
            return
        }
        val attempt = ++reconnectAttempt
        val delay = if (attempt >= 5) 30_000L else (1L shl attempt).coerceIn(2L, 30L) * 1_000L
        updateNotification("连接断开，${delay / 1000} 秒后重试")
        Log.w(TAG, "link lost: $detail; retry in ${delay} ms")
        if (reconnectScheduled) return
        reconnectScheduled = true
        timers.schedule({
            reconnectScheduled = false
            val cfg = config
            if (desired && cfg != null) connect(cfg)
        }, delay, TimeUnit.MILLISECONDS)
    }

    private fun stopLink(clearScreen: Boolean, schedule: Boolean) {
        desired = schedule
        generation++
        stopPush()
        closeTunnels()
        val current = socket
        socket = null
        runCatching { current?.close(1000, "bridge off") }
        if (clearScreen) runCatching { screen.closeQuietly() }
        screenActive = false
    }

    private fun shutdown(text: String) {
        desired = false
        stopLink(clearScreen = true, schedule = false)
        updateNotification(text)
        stopForeground(true)
    }

    private fun timer(name: String, delay: Long, block: () -> Unit) {
        timers.schedule(block, delay, TimeUnit.MILLISECONDS)
    }

    private fun quote(value: String): String = "'" + value.replace("'", "'\\''") + "'"

    private fun suPath(): String? {
        for (path in SU_PATHS) if (runCatching { File(path).exists() }.getOrDefault(false)) return path
        val which = runCatching {
            val p = ProcessBuilder("/system/bin/sh", "-c", "command -v su").redirectErrorStream(true).start()
            p.waitFor(800, TimeUnit.MILLISECONDS)
            p.inputStream.bufferedReader().readText().trim().takeIf { it.startsWith("/") }
        }.getOrNull()
        return which
    }

    companion object {
        const val ACTION_START = "io.github.ccch1mneyyy.dsh_app.phone.bridge.START"
        const val ACTION_STOP = "io.github.ccch1mneyyy.dsh_app.phone.bridge.STOP"
        const val EXTRA_ENDPOINT = "endpoint"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_TIER = "tier"
        const val EXTRA_BACKEND = "backend"
        private const val TAG = "DshBridgeService"
        private const val CHANNEL = "dsh-phone-bridge"
        private const val NOTIFY_ID = 4101
        private const val LIMIT = 200_000
        private val SU_PATHS = listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su")
    }
}
