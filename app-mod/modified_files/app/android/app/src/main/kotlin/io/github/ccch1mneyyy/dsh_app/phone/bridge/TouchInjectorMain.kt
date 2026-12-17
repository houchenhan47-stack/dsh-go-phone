package io.github.ccch1mneyyy.dsh_app.phone.bridge

import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import java.io.BufferedReader
import java.io.FileDescriptor
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.lang.reflect.Method
import java.nio.charset.StandardCharsets

/**
 * Long-lived root injector started by [PhoneBridgeScreen] through `app_process`.
 *
 * The web console streams down/move/up points at display rate. Injecting each point through a
 * separate `input` process takes 100-200 ms and distorts the event timeline, so Android's
 * VelocityTracker cannot compute a fling velocity and the list stops as soon as the finger
 * lifts. This process keeps the stdin open and injects real MotionEvents directly through
 * InputManagerGlobal with live uptimeMillis timestamps, giving the system a continuous gesture
 * just like the native touchscreen (and the old KSU helper).
 */
object TouchInjectorMain {
    private const val TAG = "DshTouchInjector"

    @JvmStatic
    fun main(args: Array<String>) {
        val displayId = args.firstOrNull()?.toIntOrNull() ?: run {
            Log.e(TAG, "missing display id")
            return
        }
        try {
            Looper.prepareMainLooper()
            // Same bootstrap as the KSU screen helper: gives framework globals the system
            // context that InputManagerGlobal and its hidden methods expect in app_process.
            runCatching {
                val activityThread = Class.forName("android.app.ActivityThread")
                activityThread.getMethod("systemMain").invoke(null)
            }
            val obtain15 = findObtain15() ?: throw IllegalStateException("MotionEvent.obtain(15) missing")
            val globalClass = Class.forName("android.hardware.input.InputManagerGlobal")
            val global = globalClass.getMethod("getInstance").invoke(null)
            val inject = globalClass.methods.firstOrNull {
                it.name == "injectInputEvent" &&
                    it.parameterCount == 2 &&
                    it.parameterTypes[0].isAssignableFrom(MotionEvent::class.java) &&
                    it.parameterTypes[1] == Int::class.javaPrimitiveType
            } ?: throw IllegalStateException("injectInputEvent(InputEvent,int) missing")
            inject.isAccessible = true

            val props = arrayOf(MotionEvent.PointerProperties().apply {
                id = 0
                toolType = MotionEvent.TOOL_TYPE_FINGER
            })
            val coords = arrayOf(MotionEvent.PointerCoords())
            var downTime = 0L
            var touching = false
            var injectedCount = 0

            fun injectAt(action: Int, x: Float, y: Float, at: Long, down: Long) {
                val c = coords[0]
                c.x = x
                c.y = y
                c.pressure = 1f
                c.size = 1f
                c.toolMajor = 0f
                c.toolMinor = 0f
                val event = obtain15.invoke(
                    null, down, at, action, 1, props, coords, 0, 0, 1f, 1f, -1, 0,
                    InputDevice.SOURCE_TOUCHSCREEN, displayId, 0,
                ) as? MotionEvent ?: return
                try {
                    val ok = inject.invoke(global, event, 0 /* INJECT_INPUT_EVENT_MODE_ASYNC */) as? Boolean
                    if (ok != true) {
                        if (injectedCount == 0) Log.e(TAG, "inject returned false action=$action display=$displayId")
                    } else {
                        injectedCount++
                    }
                } finally {
                    event.recycle()
                }
            }

            val out = FileOutputStream(FileDescriptor.out)
            out.write("ready\n".toByteArray(StandardCharsets.UTF_8))
            out.flush()

            val input = BufferedReader(
                InputStreamReader(FileInputStream(FileDescriptor.`in`), StandardCharsets.UTF_8)
            )
            while (true) {
                val line = input.readLine()?.trim() ?: break
                if (line.isEmpty()) continue
                if (line == "quit") break
                val parts = line.split(Regex("\\s+"))
                if (parts.size < 3) continue
                val name = parts[0]
                val x = parts[1].toFloatOrNull() ?: continue
                val y = parts[2].toFloatOrNull() ?: continue
                val action = when (name) {
                    "down" -> MotionEvent.ACTION_DOWN
                    "move" -> MotionEvent.ACTION_MOVE
                    "up" -> MotionEvent.ACTION_UP
                    "cancel" -> MotionEvent.ACTION_CANCEL
                    else -> continue
                }
                var now = SystemClock.uptimeMillis()
                when (action) {
                    MotionEvent.ACTION_DOWN -> {
                        downTime = now
                        touching = true
                        injectAt(action, x, y, now, downTime)
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (!touching) continue
                        injectAt(action, x, y, now, downTime)
                    }
                    MotionEvent.ACTION_UP -> {
                        if (!touching) {
                            // Orphan up (e.g. the down was lost): synthesize a proper tap.
                            downTime = now
                            touching = true
                            injectAt(MotionEvent.ACTION_DOWN, x, y, now, downTime)
                        }
                        val elapsed = now - downTime
                        if (elapsed in 0 until 25) {
                            try {
                                Thread.sleep(25 - elapsed)
                            } catch (_: InterruptedException) {
                            }
                            now = SystemClock.uptimeMillis()
                        }
                        touching = false
                        injectAt(action, x, y, now, downTime)
                    }
                    MotionEvent.ACTION_CANCEL -> {
                        if (!touching) continue
                        touching = false
                        injectAt(action, x, y, now, downTime)
                    }
                }
            }
        } catch (t: Throwable) {
            Log.e(TAG, "injector failed: ${t.javaClass.simpleName}: ${t.message}")
        }
    }

    private fun findObtain15(): Method? {
        for (m in MotionEvent::class.java.declaredMethods) {
            if (m.name == "obtain" && m.parameterCount == 15) {
                runCatching { m.isAccessible = true }
                return m
            }
        }
        return null
    }
}
