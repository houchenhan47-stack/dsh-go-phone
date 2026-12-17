package io.github.ccch1mneyyy.dsh_app.phone.bridge

import android.content.Context
import android.os.Bundle
import io.github.ccch1mneyyy.dsh_app.phone.background.BackgroundControl
import io.github.ccch1mneyyy.dsh_app.phone.background.PrivilegedChannel
import io.github.ccch1mneyyy.dsh_app.phone.background.Proto
import java.io.BufferedWriter
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One virtual display owned by the phone-bridge console, never by an agent task.
 *
 * The engine (PrivilegedDisplayCore) gets a fresh owner scope per screen, so this can coexist
 * with a task's own scope. The App only starts it on the root or privileged tier; input is a
 * plain `input -d <displayId>` through su or the Android-shell channel.
 */
class PhoneBridgeScreen(
    private val context: Context,
    private val background: BackgroundControl,
    private val shellExec: (String) -> Map<String, Any?>,
    private val ensureMode: (String) -> Map<String, Any?>,
) {
    private val lock = Any()
    private var channel: PrivilegedChannel? = null
    private var owner: String? = null
    private var displayId = 0
    private var width = 0
    private var height = 0
    private var packageName = ""
    private var sequence = 0L
    private var lastError = ""
    private var inputRoot = false
    private var previousMode = ""
    private var appliedMode = ""
    private var frameFps = 15
    private var previewSide = 360
    private var frameQuality = 65
    private var injectorProcess: Process? = null
    private var injectorWriter: BufferedWriter? = null
    private var injectorDisplay = 0

    fun status(): Map<String, Any?> = synchronized(lock) {
        mapOf(
            "v" to 1,
            "active" to (owner != null),
            "displayId" to displayId,
            "width" to width,
            "height" to height,
            "packageName" to packageName,
            "sequence" to sequence,
            "error" to lastError,
        )
    }

    fun start(pkg: String, shortSide: Int, tier: String, backend: String,
              fps: Int = 30, previewShortSide: Int = 720, quality: Int = 65): Map<String, Any?> = synchronized(lock) {
        if (owner != null) return status() + mapOf("ok" to true, "alreadyStarted" to true)
        val name = pkg.trim()
        if (!PACKAGE.matches(name)) return failure("invalidArguments")
        // Switching 不打扰模式 would end an active background task. Refuse before touching it.
        if (background.hasTask()) return failure("taskActive")
        val side = shortSide.coerceIn(360, 1080)
        val desiredMode = when (tier) {
            "root" -> "root"
            "privileged" -> if (backend == "adb") "adb" else "shizuku"
            else -> return failure("tierUnsupported")
        }
        // The virtual display engine is driven by 不打扰模式's channel. Align it with the
        // permission tier the user picked instead of silently borrowing whatever was selected.
        // Remember the previous mode so closing the screen does not silently rewrite the user's
        // 不打扰模式 setting.
        val before = currentMode()
        previousMode = if (before.isNotEmpty() && before != desiredMode) before else ""
        // Claim the switch before it is attempted: a failed connect can still leave the mode
        // selected, and stop() must put the user's previous mode back.
        appliedMode = desiredMode
        val switched = try {
            ensureMode(desiredMode)
        } catch (error: Throwable) {
            restorePreviousMode()
            return failure(errorCode(error))
        }
        if (switched["ok"] != true) {
            restorePreviousMode()
            return failure((switched["reason"] as? String) ?: "channelUnavailable")
        }
        val ch = background.virtualScreenChannel { true } ?: run {
            restorePreviousMode()
            return failure("channelUnavailable")
        }
        val id = UUID.randomUUID().toString()
        val request = Bundle().apply {
            putString(Proto.OP, Proto.OP_CREATE)
            putString(Proto.OWNER, id)
            putInt(Proto.OWNER_SCOPE_VERSION, 1)
            putInt(Proto.RELEASE_RECEIPT, 1)
            putString(Proto.PKG, name)
            putInt(Proto.SHORT_SIDE, side)
            putBoolean(Proto.WANT_IMAGE, false)
            putBoolean(Proto.ALLOW_LOCKED, true)
        }
        val response = try {
            ch.execute(request)
        } catch (error: Throwable) {
            runCatching { release(ch, id) }
            restorePreviousMode()
            return failure(errorCode(error))
        }
        if (response.get(Proto.OK) != true) {
            val code = response.getString(Proto.ERROR) ?: "createFailed"
            runCatching { release(ch, id) }
            restorePreviousMode()
            return failure(code)
        }
        channel = ch
        owner = id
        displayId = response.getInt(Proto.DISPLAY_ID, 0)
        packageName = name
        width = 0
        height = 0
        sequence = 0
        lastError = ""
        inputRoot = tier == "root"
        frameFps = fps.coerceIn(5, 60)
        previewSide = previewShortSide.coerceIn(360, 1080)
        frameQuality = quality.coerceIn(40, 90)
        background.markVirtualScreenActive(true)
        // Begin the engine's preview worker; the first frames arrive asynchronously.
        val preview = try {
            ch.execute(previewRequest(id, enabled = true, after = -1))
        } catch (error: Throwable) {
            lastError = errorCode(error)
            runCatching { release(ch, id) }
            // Restore the mode while the screen still reserves the channel, so a task cannot
            // start in the gap and then be ended by the mode switch.
            restorePreviousMode()
            clearScreenState()
            return failure(lastError)
        }
        if (preview.get(Proto.OK) != true) {
            lastError = preview.getString(Proto.ERROR) ?: "previewFailed"
            runCatching { release(ch, id) }
            restorePreviousMode()
            clearScreenState()
            return failure(lastError)
        }
        // Warm the persistent root injector so the first finger-down is not delayed by su.
        if (inputRoot) runCatching { ensureInjectorLocked(displayId) }
        status() + mapOf("ok" to true)
    }

    fun stop(): Map<String, Any?> = synchronized(lock) {
        val ch = channel
        val id = owner
        if (ch != null && id != null) {
            runCatching { ch.execute(previewRequest(id, enabled = false, after = -1)) }
            runCatching { release(ch, id) }
        }
        restorePreviousMode()
        clearScreenState()
        lastError = ""
        status() + mapOf("ok" to true)
    }

    /** Drop the local screen without a channel round-trip (the caller releases first). */
    private fun clearScreenState() {
        stopInjectorLocked()
        channel = null
        owner = null
        displayId = 0
        width = 0
        height = 0
        packageName = ""
        sequence = 0
        inputRoot = false
        background.markVirtualScreenActive(false)
    }

    /** Latest JPEG preview; [after] avoids resending a frame the console already has. */
    fun frame(after: Long): Map<String, Any?> = synchronized(lock) {
        val ch = channel ?: return status() + mapOf("ok" to false, "error" to "screenNotStarted")
        val id = owner ?: return status() + mapOf("ok" to false, "error" to "screenNotStarted")
        val response = try {
            ch.execute(previewRequest(id, enabled = true, after = after))
        } catch (error: Throwable) {
            lastError = errorCode(error)
            return status() + mapOf("ok" to false, "error" to lastError)
        }
        if (response.get(Proto.OK) != true) {
            lastError = response.getString(Proto.ERROR) ?: "frameFailed"
            return status() + mapOf("ok" to false, "error" to lastError)
        }
        val state = response.getString(Proto.PREVIEW_STATE) ?: ""
        sequence = response.getLong(Proto.PREVIEW_SEQUENCE, sequence)
        if (state == "busy") return status() + mapOf("ok" to true, "busy" to true)
        val bytes = response.getByteArray(Proto.PREVIEW_BYTES)
        if (bytes != null) {
            width = response.getInt(Proto.PREVIEW_WIDTH, width)
            height = response.getInt(Proto.PREVIEW_HEIGHT, height)
        }
        lastError = ""
        status() + mapOf(
            "ok" to true,
            "busy" to false,
            "state" to state,
            "hasFrame" to (bytes != null),
            "bytes" to bytes,
        )
    }

    /**
     * [x]/[y] are 0..1 fractions of the captured frame, so the console never needs the
     * device pixel geometry. [action] is tap, long, swipe, key, text, back, home or recents.
     */
    fun input(action: String, x: Double?, y: Double?, x2: Double?, y2: Double?,
              durationMs: Int?, key: String?, text: String?): Map<String, Any?> = synchronized(lock) {
        if (owner == null || displayId <= 0) return failure("screenNotStarted")
        val w = if (width > 0) width else 720
        val h = if (height > 0) height else 1600
        val needsPoint = action == "tap" || action == "long" || action == "swipe"
        if (needsPoint && (x == null || y == null)) return failure("invalidArguments")
        if (action == "swipe" && (x2 == null || y2 == null)) return failure("invalidArguments")
        fun px(value: Double?) = ((value ?: 0.0).coerceIn(0.0, 1.0) * (w - 1)).toInt()
        fun py(value: Double?) = ((value ?: 0.0).coerceIn(0.0, 1.0) * (h - 1)).toInt()
        val command = when (action) {
            "tap" -> "input -d $displayId tap ${px(x)} ${py(y)}"
            "long" -> {
                val cx = px(x); val cy = py(y)
                "input -d $displayId swipe $cx $cy $cx $cy ${(durationMs ?: 650).coerceIn(300, 3000)}"
            }
            "swipe" -> {
                val sx = px(x); val sy = py(y); val ex = px(x2); val ey = py(y2)
                "input -d $displayId swipe $sx $sy $ex $ey ${(durationMs ?: 260).coerceIn(60, 3000)}"
            }
            "key" -> {
                val code = key?.trim()?.uppercase()?.takeIf { KEY.matches(it) } ?: return failure("invalidArguments")
                "input -d $displayId keyevent $code"
            }
            "back" -> "input -d $displayId keyevent KEYCODE_BACK"
            "home" -> "input -d $displayId keyevent KEYCODE_HOME"
            "recents" -> "input -d $displayId keyevent KEYCODE_APP_SWITCH"
            "text" -> {
                val value = text.orEmpty().take(512)
                if (value.isEmpty()) return failure("invalidArguments")
                "input -d $displayId text ${quote(value)}"
            }
            else -> return failure("invalidArguments")
        }
        val result = try {
            runInput(command)
        } catch (error: Throwable) {
            return failure(errorCode(error))
        }
        if (result["ok"] == true) mapOf("ok" to true, "output" to (result["output"] ?: ""))
        else failure(result["error"] as? String ?: "inputFailed")
    }

    /**
     * Continuous touch injection from the web console. [input] is down, move, up or cancel;
     * [x]/[y] are 0..1 fractions of the captured frame, like [input].
     */
    fun touch(input: String, x: Double, y: Double): Map<String, Any?> = synchronized(lock) {
        if (owner == null || displayId <= 0) return failure("screenNotStarted")
        val action = when (input) {
            "down" -> "DOWN"
            "move" -> "MOVE"
            "up" -> "UP"
            "cancel" -> "CANCEL"
            else -> return failure("invalidArguments")
        }
        if (!x.isFinite() || !y.isFinite()) return failure("invalidArguments")
        val w = if (width > 0) width else 720
        val h = if (height > 0) height else 1600
        val fx = (x.coerceIn(0.0, 1.0) * (w - 1)).toFloat()
        val fy = (y.coerceIn(0.0, 1.0) * (h - 1)).toFloat()
        // Root tier: keep one app_process alive and feed it down/move/up directly, so every
        // MotionEvent reaches the system with a live timestamp and fling velocity survives.
        if (inputRoot && writeInjectorLocked(input, fx, fy)) {
            return mapOf("ok" to true, "output" to "")
        }
        val result = try {
            runInput("input -d $displayId motionevent $action ${fx.toInt()} ${fy.toInt()}")
        } catch (error: Throwable) {
            return failure(errorCode(error))
        }
        if (result["ok"] == true) mapOf("ok" to true, "output" to (result["output"] ?: ""))
        else failure(result["error"] as? String ?: "inputFailed")
    }

    private fun writeInjectorLocked(input: String, x: Float, y: Float): Boolean {
        if (!ensureInjectorLocked(displayId)) return false
        val writer = injectorWriter ?: return false
        return try {
            writer.write(String.format(Locale.US, "%s %.2f %.2f\n", input, x, y))
            writer.flush()
            true
        } catch (_: Throwable) {
            stopInjectorLocked()
            false
        }
    }

    /** Start (or reuse) the long-lived root app_process that injects touch events. */
    private fun ensureInjectorLocked(id: Int): Boolean {
        if (id <= 0) return false
        val current = injectorProcess
        if (current != null && injectorDisplay == id && current.isAlive && injectorWriter != null) return true
        stopInjectorLocked()
        val su = suPath() ?: return false
        val info = context.applicationInfo
        val paths = listOf(info.sourceDir) + (info.splitSourceDirs?.toList() ?: emptyList())
        val classpath = paths.joinToString(":")
        val command = "CLASSPATH=${quote(classpath)} exec /system/bin/app_process /system/bin " +
            "io.github.ccch1mneyyy.dsh_app.phone.bridge.TouchInjectorMain $id"
        val process = try {
            ProcessBuilder(listOf(su, "-c", command)).redirectErrorStream(true).start()
        } catch (_: Throwable) {
            return false
        }
        val reader = process.inputStream.bufferedReader()
        val ready = CountDownLatch(1)
        val ok = AtomicBoolean(false)
        Thread {
            try {
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.trim() == "ready") {
                        ok.set(true)
                        ready.countDown()
                        break
                    }
                }
                // Keep draining stdout so a chatty child can never block on a full pipe.
                while (reader.readLine() != null) { }
            } catch (_: Throwable) {
            } finally {
                ready.countDown()
            }
        }.apply {
            isDaemon = true
            name = "dsh-touch-ready"
            start()
        }
        val started = try {
            ready.await(3000, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
        if (!started || !ok.get() || !process.isAlive) {
            runCatching { process.destroyForcibly() }
            return false
        }
        val writer = try {
            process.outputStream.bufferedWriter()
        } catch (_: Throwable) {
            runCatching { process.destroyForcibly() }
            return false
        }
        injectorProcess = process
        injectorWriter = writer
        injectorDisplay = id
        return true
    }

    private fun stopInjectorLocked() {
        val process = injectorProcess
        val writer = injectorWriter
        injectorProcess = null
        injectorWriter = null
        injectorDisplay = 0
        runCatching {
            writer?.write("quit\n")
            writer?.flush()
            writer?.close()
        }
        if (process != null) {
            try {
                if (!process.waitFor(120, TimeUnit.MILLISECONDS)) process.destroyForcibly()
            } catch (_: Throwable) {
                runCatching { process.destroyForcibly() }
            }
        }
    }

    /** Reset without a channel round-trip, used when the plugin detaches or the mode changes. */
    fun closeQuietly() {
        runCatching { stop() }
    }

    @Suppress("UNCHECKED_CAST")
    private fun currentMode(): String {
        val backgroundStatus = background.status()["privileged"] as? Map<String, Any?> ?: return ""
        return backgroundStatus["mode"] as? String ?: ""
    }

    /** Put the background channel back only when the screen's own switch is still in effect. */
    private fun restorePreviousMode() {
        val previous = previousMode
        val applied = appliedMode
        previousMode = ""
        appliedMode = ""
        if (previous.isEmpty() || applied.isEmpty() || currentMode() != applied) return
        runCatching { ensureMode(previous) }
    }

    private fun release(ch: PrivilegedChannel, id: String) {
        val request = Bundle().apply {
            putString(Proto.OP, Proto.OP_RELEASE)
            putString(Proto.OWNER, id)
            putInt(Proto.OWNER_SCOPE_VERSION, 1)
            putInt(Proto.RELEASE_RECEIPT, 1)
        }
        runCatching { ch.execute(request) }
    }

    private fun previewRequest(id: String, enabled: Boolean, after: Long) = Bundle().apply {
        putString(Proto.OP, Proto.OP_PREVIEW)
        putString(Proto.OWNER, id)
        putInt(Proto.OWNER_SCOPE_VERSION, 1)
        putBoolean(Proto.PREVIEW_ENABLED, enabled)
        putLong(Proto.PREVIEW_AFTER_SEQUENCE, after)
        putInt(Proto.PREVIEW_FPS, frameFps)
        putInt(Proto.PREVIEW_SHORT_SIDE, previewSide)
        putInt(Proto.PREVIEW_QUALITY, frameQuality)
        putBoolean(Proto.ALLOW_LOCKED, true)
    }

    private fun runInput(command: String): Map<String, Any?> {
        if (inputRoot) {
            val su = suPath() ?: return mapOf("ok" to false, "error" to "rootUnavailable")
            val direct = exec(listOf(su, "-c", command))
            // AOSP userdebug and older su builds take a uid/gid, not "-c".
            val output = direct["output"] as? String ?: ""
            if (direct["ok"] != true && output.contains("invalid uid/gid")) {
                return exec(listOf(su, "0", "sh", "-c", command))
            }
            return direct
        }
        // Privileged tier: never borrow a su binary that happens to be installed.
        return shellExec(command)
    }

    private fun exec(args: List<String>): Map<String, Any?> {
        val process = try {
            ProcessBuilder(args).redirectErrorStream(true).start()
        } catch (error: Throwable) {
            return mapOf("ok" to false, "error" to errorCode(error))
        }
        return try {
            if (!process.waitFor(8, TimeUnit.SECONDS)) {
                process.destroyForcibly()
                return mapOf("ok" to false, "error" to "timeout")
            }
            val output = process.inputStream.bufferedReader().use { it.readText().take(4096) }
            mapOf("ok" to (process.exitValue() == 0), "output" to output)
        } catch (error: Throwable) {
            process.destroyForcibly()
            mapOf("ok" to false, "error" to errorCode(error))
        }
    }

    private fun suPath(): String? {
        for (path in SU_PATHS) if (runCatching { File(path).exists() }.getOrDefault(false)) return path
        val env = System.getenv("PATH").orEmpty()
        for (dir in env.split(':')) {
            if (dir.isNotEmpty() && runCatching { File("$dir/su").exists() }.getOrDefault(false)) return "$dir/su"
        }
        return null
    }

    private fun failure(code: String) = status() + mapOf("ok" to false, "error" to code)

    private fun errorCode(error: Throwable): String {
        val text = error.message.orEmpty()
        return when {
            text.contains("identityChanged") -> "identityChanged"
            text.contains("locked") -> "locked"
            text.contains("releasePending") -> "releasePending"
            text.contains("displayMissing") -> "displayMissing"
            else -> "unavailable"
        }
    }

    private fun quote(value: String) = "'" + value.replace("'", "'\\''") + "'"

    companion object {
        private val PACKAGE = Regex("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+")
        private val KEY = Regex("[A-Z0-9_]{2,48}")
        private val SU_PATHS = listOf(
            "/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su", "/debug_ramdisk/su",
        )
    }
}
