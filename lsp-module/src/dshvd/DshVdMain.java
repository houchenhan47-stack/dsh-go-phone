package dshvd;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.ImageReader;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.Surface;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Self-contained virtual display bridge: JSON lines over stdin/stdout, with
 * H.264 video frames written to stdout as raw binary packets.
 *
 * stdout multiplexes two kinds of records:
 *   - JSON lines terminated by '\n' (handshake, control replies, errors)
 *   - video packets: one JSON header line {"op":"video",...,"len":N} immediately
 *     followed by N raw Annex-B H.264 bytes (no newline)
 *
 * Input is fire-and-forget: {"op":"input","input":"down|move|up|cancel","x":..,"y":..}
 * never gets a reply; touch events are injected directly through the hidden
 * InputManagerGlobal.injectInputEvent in ASYNC mode (no `input` shell spawn).
 */
public final class DshVdMain {
    private static VirtualDisplay vd = null;
    private static int displayId = 0;
    private static int width = 0;
    private static int height = 0;
    /** Density chosen for the virtual display so its dp size matches the real screen. */
    private static int density = 160;
    private static String pkg = "";
    private static final Object lock = new Object();
    /** Kept for PackageManager lookups and display manager access. */
    private static android.content.Context appCtx = null;
    private static DisplayManager displayManager = null;
    private static volatile long lastWakeAt = 0;
    private static volatile String lastWake = "";
    private static volatile String displayToken = "";

    // ---- stdout writer -------------------------------------------------
    private static OutputStream rawOut = null;
    private static final Object outLock = new Object();

    private static void writeLine(String line) {
        byte[] b = (line + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (outLock) {
            try {
                rawOut.write(b);
                rawOut.flush();
            } catch (Throwable ignored) {
            }
        }
    }

    private static void writeFrame(byte[] head, byte[] data) {
        synchronized (outLock) {
            try {
                rawOut.write(head);
                rawOut.write(data);
                rawOut.flush();
            } catch (Throwable ignored) {
            }
        }
    }

    private static volatile long lastErrAt = 0;
    private static volatile String lastErrMsg = "";

    private static void logErr(String msg) {
        long now = System.currentTimeMillis();
        if (msg.equals(lastErrMsg) && now - lastErrAt < 1000) return;
        lastErrAt = now;
        lastErrMsg = msg;
        try {
            System.err.println("[dshvd] " + msg);
        } catch (Throwable ignored) {
        }
    }

    // ---- encoder -------------------------------------------------------
    private static MediaCodec codec = null;
    private static Surface inputSurface = null;
    private static volatile boolean encoderRunning = false;
    private static Thread drainThread = null;
    private static volatile byte[] csd = null;
    private static volatile long videoSeq = 0;

    /**
     * VirtualDisplay flags, copied from scrcpy's NewDisplayCapture.
     */
    private static final int VD_FLAGS = 1 | 1024 | 2048 | 4096 | 8192;
    private static final int VD_FLAGS_A14 = 1 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768;
    /**
     * VirtualStage's combination (Linoleic/VirtualStage, VirtualDisplayPool.buildVirtualDisplayFlags).
     */
    private static final int VD_FLAGS_VS = 1 | 8 | 64 | 128 | 1024 | 2048 | 4096 | 16384 | (1 << 15);
    /** Power group the live virtual display ended up in; 0 means it shares the panel's. */
    private static int displayGroup = 0;

    private static final int[] VD_CANDIDATES = {VD_FLAGS_VS, VD_FLAGS_A14, 1 | 2048 | 4096, 1};

    private static VirtualDisplay createViaConfig(DisplayManager dm, int w, int h, int dpi, Surface surface, int flags)
            throws Exception {
        Class<?> builderCls = Class.forName("android.hardware.display.VirtualDisplayConfig$Builder");
        Object builder = builderCls.getConstructor(String.class, int.class, int.class, int.class)
                .newInstance("dshvd", w, h, dpi);
        builderCls.getMethod("setFlags", int.class).invoke(builder, flags);
        builderCls.getMethod("setSurface", Surface.class).invoke(builder, surface);
        try {
            builderCls.getMethod("setIgnoreActivitySizeRestrictions", boolean.class).invoke(builder, true);
        } catch (Throwable ignored) {
        }
        Object config = builderCls.getMethod("build").invoke(builder);
        Class<?> cfgCls = Class.forName("android.hardware.display.VirtualDisplayConfig");
        Handler handler = new Handler(Looper.getMainLooper());
        for (Method m : dm.getClass().getMethods()) {
            if (!"createVirtualDisplay".equals(m.getName())) continue;
            Class<?>[] ps = m.getParameterTypes();
            if (ps.length == 3 && ps[0] == cfgCls && Handler.class.isAssignableFrom(ps[1])) {
                return (VirtualDisplay) m.invoke(dm, config, handler, null);
            }
        }
        throw new IllegalStateException("createVirtualDisplay(VirtualDisplayConfig) missing");
    }

    /**
     * Geometry for a virtual display whose short side is {@code shortSide} pixels:
     * long side and density both scale with the real screen.
     */
    private static int[] screenGeometry(int shortSide) {
        int w = shortSide;
        int h = shortSide * 2;
        int dpi = 160;
        try {
            DisplayManager dm = (DisplayManager) appCtx.getSystemService(Context.DISPLAY_SERVICE);
            Display d = dm.getDisplay(Display.DEFAULT_DISPLAY);
            DisplayMetrics m = new DisplayMetrics();
            d.getRealMetrics(m);
            int realShort = Math.min(m.widthPixels, m.heightPixels);
            int realLong = Math.max(m.widthPixels, m.heightPixels);
            if (realShort > 0 && realLong > 0 && m.densityDpi > 0) {
                int dd = Math.round(m.densityDpi * (float) shortSide / (float) realShort);
                if (dd < 120) dd = 120;
                if (dd > 640) dd = 640;
                dpi = dd;
                int hh = Math.round(shortSide * (float) realLong / (float) realShort);
                if ((hh & 1) == 1) hh++;
                h = hh;
            }
        } catch (Throwable ignored) {
        }
        return new int[] { w, h, dpi };
    }

    /** displayGroupId of a display, read back from DisplayManagerGlobal. 0 on failure. */
    private static int groupOf(int id) {
        try {
            Class<?> g = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Object dmg = g.getMethod("getInstance").invoke(null);
            Object info = g.getMethod("getDisplayInfo", int.class).invoke(dmg, id);
            if (info == null) return 0;
            java.lang.reflect.Field f = info.getClass().getField("displayGroupId");
            return f.getInt(info);
        } catch (Throwable t) {
            return 0;
        }
    }

    // ---- touch injection ----------------------------------------------
    private static Object inputGlobal = null;
    private static Method inputInject = null;
    private static boolean inputInitDone = false;
    private static boolean inputAvailable = false;
    private static final Object inputLock = new Object();
    private static long touchDownAt = 0;
    private static boolean touchDown = false;

    private static final MotionEvent.PointerProperties[] PTR_PROPS = new MotionEvent.PointerProperties[1];
    private static final MotionEvent.PointerCoords[] PTR_COORDS = new MotionEvent.PointerCoords[1];

    static {
        MotionEvent.PointerProperties p = new MotionEvent.PointerProperties();
        p.id = 0;
        p.toolType = MotionEvent.TOOL_TYPE_FINGER;
        PTR_PROPS[0] = p;
        PTR_COORDS[0] = new MotionEvent.PointerCoords();
    }

    private static void initInput() {
        if (inputInitDone) return;
        inputInitDone = true;
        try {
            Class<?> cls = Class.forName("android.hardware.input.InputManagerGlobal");
            Object global = cls.getMethod("getInstance").invoke(null);
            for (Method m : cls.getMethods()) {
                if (!"injectInputEvent".equals(m.getName())) continue;
                Class<?>[] ps = m.getParameterTypes();
                if (ps.length == 2 && ps[0].isAssignableFrom(MotionEvent.class) && ps[1] == int.class) {
                    inputGlobal = global;
                    inputInject = m;
                    inputAvailable = true;
                    break;
                }
            }
        } catch (Throwable t) {
            logErr("input init InputManagerGlobal: " + t);
        }
        if (!inputAvailable) {
            try {
                Class<?> cls = Class.forName("android.hardware.input.InputManager");
                Object global = cls.getMethod("getInstance").invoke(null);
                for (Method m : cls.getMethods()) {
                    if (!"injectInputEvent".equals(m.getName())) continue;
                    Class<?>[] ps = m.getParameterTypes();
                    if (ps.length == 2 && ps[0].isAssignableFrom(MotionEvent.class) && ps[1] == int.class) {
                        inputGlobal = global;
                        inputInject = m;
                        inputAvailable = true;
                        break;
                    }
                }
            } catch (Throwable t) {
                logErr("input init InputManager: " + t);
            }
        }
    }

    private static Method obtain15 = null;
    private static boolean obtainInitDone = false;

    private static Method findObtain15() {
        if (obtainInitDone) return obtain15;
        obtainInitDone = true;
        try {
            for (Method m : MotionEvent.class.getDeclaredMethods()) {
                if ("obtain".equals(m.getName()) && m.getParameterCount() == 15) {
                    try {
                        m.setAccessible(true);
                    } catch (Throwable ignored) {
                    }
                    obtain15 = m;
                    break;
                }
            }
        } catch (Throwable t) {
            logErr("obtain init: " + t);
        }
        if (obtain15 == null) logErr("MotionEvent.obtain(15) not found");
        return obtain15;
    }

    private static void injectOne(int dispId, int action, float px, float py, long downTime, long eventTime) {
        try {
            Method obtain = findObtain15();
            if (obtain == null) return;
            MotionEvent.PointerCoords c = PTR_COORDS[0];
            c.x = px;
            c.y = py;
            c.pressure = 1f;
            c.size = 1f;
            c.toolMajor = 0f;
            c.toolMinor = 0f;
            MotionEvent ev = (MotionEvent) obtain.invoke(null, downTime, eventTime, action, 1,
                    PTR_PROPS, PTR_COORDS, 0, 0, 1f, 1f, -1, 0,
                    InputDevice.SOURCE_TOUCHSCREEN, dispId, 0);
            if (ev == null) return;
            Boolean ok = (Boolean) inputInject.invoke(inputGlobal, ev, 0 /* INJECT_INPUT_EVENT_MODE_ASYNC */);
            ev.recycle();
            if (ok == null || !ok) {
                logErr("inject returned false action=" + action + " display=" + dispId);
            }
        } catch (Throwable t) {
            logErr("inject: " + t);
        }
    }

    private static void handleTouch(String gesture, double nx, double ny) {
        if (gesture == null) return;
        int id;
        int w;
        int h;
        synchronized (lock) {
            id = displayId;
            w = width;
            h = height;
        }
        if (id == 0 || w <= 0 || h <= 0) return;
        if (!inputAvailable) initInput();
        if (!inputAvailable) return;
        float x = (float) (Math.max(0d, Math.min(1d, nx)) * (w - 1));
        float y = (float) (Math.max(0d, Math.min(1d, ny)) * (h - 1));
        synchronized (inputLock) {
            long now = SystemClock.uptimeMillis();
            int action;
            if ("down".equals(gesture)) {
                action = MotionEvent.ACTION_DOWN;
                touchDownAt = now;
                touchDown = true;
                injectOne(id, action, x, y, touchDownAt, now);
            } else if ("move".equals(gesture)) {
                if (!touchDown) return;
                injectOne(id, MotionEvent.ACTION_MOVE, x, y, touchDownAt, now);
            } else if ("up".equals(gesture)) {
                if (!touchDown) {
                    // Orphan up (e.g. previous down was stuck/lost): synthesize a proper tap.
                    long dn = now;
                    injectOne(id, MotionEvent.ACTION_DOWN, x, y, dn, dn);
                    touchDownAt = dn;
                }
                // A very short tap (sub-frame mouse click) can be dropped by some apps;
                // keep the press at least 25ms. This only delays the UP of that one tap.
                long elapsed = now - touchDownAt;
                if (elapsed >= 0 && elapsed < 25) {
                    try {
                        Thread.sleep(25 - elapsed);
                    } catch (InterruptedException ignored) {
                    }
                    now = SystemClock.uptimeMillis();
                }
                touchDown = false;
                injectOne(id, MotionEvent.ACTION_UP, x, y, touchDownAt, now);
            } else if ("cancel".equals(gesture)) {
                if (!touchDown) return;
                touchDown = false;
                injectOne(id, MotionEvent.ACTION_CANCEL, x, y, touchDownAt, now);
            }
        }
    }

    // ---- main ----------------------------------------------------------
    public static void main(String[] args) {
        try {
            rawOut = new FileOutputStream(FileDescriptor.out);
            Looper.prepareMainLooper();
            Context ctx = systemContext();
            appCtx = ctx;
            displayManager = (DisplayManager) ctx.getSystemService(Context.DISPLAY_SERVICE);
            BufferedReader in = new BufferedReader(
                    new InputStreamReader(new FileInputStream(FileDescriptor.in), StandardCharsets.UTF_8));
            writeLine("{\"ready\":true,\"rev\":\"dshvd-2\",\"media\":\"h264\",\"uid\":"
                    + Process.myUid() + "}");
            String line;
            while ((line = in.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                JSONObject req;
                try {
                    req = new JSONObject(line);
                } catch (Throwable t) {
                    writeLine("{\"ok\":false,\"error\":\"badJson\"}");
                    continue;
                }
                int rid = req.optInt("req", 0);
                try {
                    String op = req.optString("op");
                    if ("start".equals(op)) {
                        JSONObject res = new JSONObject();
                        if (rid != 0) res.put("req", rid);
                        start(displayManager, req, res);
                        writeLine(res.toString());
                    } else if ("frame".equals(op)) {
                        final int srid = rid;
                        Thread t = new Thread(new Runnable() {
                            public void run() {
                                JSONObject r = snapshot();
                                try {
                                    if (srid != 0) r.put("req", srid);
                                } catch (Throwable ignored) {
                                }
                                writeLine(r.toString());
                            }
                        }, "vd-snapshot");
                        t.setDaemon(true);
                        t.start();
                    } else if ("stop".equals(op)) {
                        stop();
                        JSONObject res = new JSONObject();
                        res.put("ok", true);
                        if (rid != 0) res.put("req", rid);
                        writeLine(res.toString());
                    } else if ("sync".equals(op)) {
                        requestSyncFrame();
                        JSONObject res = new JSONObject();
                        res.put("ok", true);
                        if (rid != 0) res.put("req", rid);
                        writeLine(res.toString());
                    } else if ("input".equals(op)) {
                        // Fire-and-forget: never write a reply for input ops.
                        handleTouch(req.optString("input"), req.optDouble("x", 0d), req.optDouble("y", 0d));
                    } else if ("debug".equals(op)) {
                        JSONObject res = new JSONObject();
                        if (rid != 0) res.put("req", rid);
                        StringBuilder sb = new StringBuilder();
                        try {
                            Class<?> g = Class.forName("android.hardware.display.DisplayManagerGlobal");
                            Object dmg = g.getMethod("getInstance").invoke(null);
                            Object info = g.getMethod("getDisplayInfo", int.class).invoke(dmg, displayId);
                            if (info != null) {
                                for (java.lang.reflect.Field fd : info.getClass().getFields()) {
                                    String n = fd.getName();
                                    if (!n.equals("name") && !n.equals("flags") && !n.equals("state")
                                            && !n.equals("displayGroupId") && !n.equals("type")) continue;
                                    sb.append(n).append("=").append(fd.get(info)).append(" ");
                                }
                            } else {
                                sb.append("no-info");
                            }
                        } catch (Throwable t) {
                            sb.append("err:").append(t);
                        }
                        res.put("ok", true).put("displayId", displayId).put("info", sb.toString());
                        writeLine(res.toString());
                    } else if ("probe".equals(op)) {
                        JSONObject res = new JSONObject();
                        if (rid != 0) res.put("req", rid);
                        res.put("ok", true).put("uid", Process.myUid()).put("rev", "dshvd-2")
                                .put("media", "h264").put("input", inputAvailable);
                        writeLine(res.toString());
                    } else {
                        JSONObject res = new JSONObject();
                        if (rid != 0) res.put("req", rid);
                        res.put("ok", false).put("error", "unknownOp");
                        writeLine(res.toString());
                    }
                } catch (Throwable t) {
                    Throwable c = t.getCause() != null ? t.getCause() : t;
                    try {
                        JSONObject res = new JSONObject();
                        if (rid != 0) res.put("req", rid);
                        res.put("ok", false).put("error", c.getClass().getSimpleName() + ": " + c.getMessage());
                        writeLine(res.toString());
                    } catch (Throwable ignored) {
                    }
                }
            }
        } catch (Throwable t) {
            try {
                writeLine("{\"ok\":false,\"fatal\":\"" + t.getClass().getSimpleName() + "\"}");
            } catch (Throwable ignored) {
            }
        }
        try {
            stop();
        } catch (Throwable ignored) {
        }
        System.exit(0);
    }

    private static Context systemContext() throws Exception {
        Class<?> at = Class.forName("android.app.ActivityThread");
        Object thread = at.getMethod("systemMain").invoke(null);
        Method getCtx = null;
        for (Method m : at.getMethods()) {
            if ("getSystemContext".equals(m.getName()) && m.getParameterCount() == 0) {
                getCtx = m;
                break;
            }
        }
        if (getCtx == null) throw new IllegalStateException("no getSystemContext");
        Context ctx = (Context) getCtx.invoke(thread);
        if (ctx == null) throw new IllegalStateException("systemContext null");
        return ctx;
    }

    private static void start(DisplayManager dm, JSONObject req, JSONObject res) throws Exception {
        synchronized (lock) {
            if (vd != null) {
                res.put("ok", true).put("alreadyStarted", true).put("displayId", displayId)
                        .put("width", width).put("height", height).put("density", density)
                        .put("media", "h264").put("fps", 60);
                return;
            }
            pkg = req.optString("pkg", "").trim();
            int shortSide = req.optInt("shortSide", 720);
            if (shortSide < 360) shortSide = 360;
            if (shortSide > 1080) shortSide = 1080;
            int fps = req.optInt("fps", 60);
            if (fps < 15) fps = 15;
            if (fps > 60) fps = 60;
            int bitrate = req.optInt("bitrate", 8_000_000);
            if (bitrate < 1_000_000) bitrate = 1_000_000;
            if (bitrate > 20_000_000) bitrate = 20_000_000;
            int[] geom = screenGeometry(shortSide);
            int w = geom[0];
            int h = geom[1];
            int dpi = geom[2];

            // Pick the richest flag combination that actually lands in its own power group.
            // probe displays are released immediately; the final display gets the encoder surface.
            int appliedFlags = 0;
            int firstCreated = 0;
            String flagError = null;
            Method createSix = null;
            for (Method m : dm.getClass().getMethods()) {
                if (!"createVirtualDisplay".equals(m.getName())) continue;
                Class<?>[] ps = m.getParameterTypes();
                if (ps.length == 6 && ps[1] == int.class && ps[2] == int.class
                        && ps[3] == int.class && ps[4] == Surface.class && ps[5] == int.class) {
                    createSix = m;
                    break;
                }
            }
            if (createSix == null) throw new IllegalStateException("createVirtualDisplay(6) missing");
            for (int fl : VD_CANDIDATES) {
                ImageReader probeReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 1);
                VirtualDisplay probe = null;
                try {
                    try {
                        probe = createViaConfig(dm, w, h, dpi, probeReader.getSurface(), fl);
                    } catch (Throwable t1) {
                        probe = (VirtualDisplay) createSix.invoke(dm, "dshvd", w, h, dpi, probeReader.getSurface(), fl);
                    }
                    if (firstCreated == 0) firstCreated = fl;
                    int cid = probe.getDisplay().getDisplayId();
                    int gid = groupOf(cid);
                    if (gid > 0) {
                        appliedFlags = fl;
                        displayGroup = gid;
                    }
                } catch (Throwable t) {
                    Throwable c = t.getCause() != null ? t.getCause() : t;
                    String msg = fl + ":" + c.getClass().getSimpleName() + ":" + c.getMessage();
                    flagError = flagError == null ? msg : flagError + " | " + msg;
                } finally {
                    if (probe != null) {
                        try {
                            probe.release();
                        } catch (Throwable ignored) {
                        }
                    }
                    try {
                        probeReader.close();
                    } catch (Throwable ignored) {
                    }
                }
                if (appliedFlags != 0) break;
            }
            if (appliedFlags == 0) appliedFlags = firstCreated;
            if (appliedFlags == 0) {
                throw new IllegalStateException("createVirtualDisplay failed " + (flagError == null ? "" : flagError));
            }
            if (appliedFlags != 0 && displayGroup == 0) {
                // group will be read back from the final display below
            }

            width = w;
            height = h;
            density = dpi;
            videoSeq = 0;
            csd = null;
            displayToken = "";
            displayGroup = 0;

            MediaCodec c = null;
            Surface surface = null;
            VirtualDisplay finalVd = null;
            try {
                c = createSurfaceEncoder(w, h, fps, bitrate);
                surface = inputSurface;
                try {
                    finalVd = createViaConfig(dm, w, h, dpi, surface, appliedFlags);
                } catch (Throwable t1) {
                    finalVd = (VirtualDisplay) createSix.invoke(dm, "dshvd", w, h, dpi, surface, appliedFlags);
                }
            } catch (Throwable t) {
                if (finalVd != null) {
                    try {
                        finalVd.release();
                    } catch (Throwable ignored) {
                    }
                }
                if (c != null) {
                    try {
                        c.release();
                    } catch (Throwable ignored) {
                    }
                }
                if (surface != null) {
                    try {
                        surface.release();
                    } catch (Throwable ignored) {
                    }
                }
                codec = null;
                inputSurface = null;
                width = 0;
                height = 0;
                throw t;
            }
            codec = c;
            inputSurface = surface;
            vd = finalVd;
            displayId = vd.getDisplay().getDisplayId();
            displayGroup = groupOf(displayId);
            startDrain(c);
            setVirtualDisplayPower(displayId, true);
            final int launchDisplay = displayId;
            final String launchPkg = pkg;
            Thread lt = new Thread(new Runnable() {
                public void run() {
                    launch(launchPkg, launchDisplay);
                }
            }, "vd-launch");
            lt.setDaemon(true);
            lt.start();
            res.put("ok", true)
                    .put("displayId", displayId)
                    .put("flags", appliedFlags)
                    .put("displayGroupId", displayGroup)
                    .put("flagError", flagError == null ? "" : flagError)
                    .put("wake", lastWake)
                    .put("packageName", pkg)
                    .put("width", w)
                    .put("height", h)
                    .put("density", dpi)
                    .put("fps", fps)
                    .put("bitrate", bitrate)
                    .put("media", "h264")
                    .put("sequence", 0)
                    .put("state", "live")
                    .put("hasFrame", false);
        }
    }

    private static MediaCodec createSurfaceEncoder(int w, int h, int fps, int bitrate) throws Exception {
        Throwable last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            MediaFormat fmt = MediaFormat.createVideoFormat("video/avc", w, h);
            fmt.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            fmt.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
            fmt.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
            fmt.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
            if (attempt == 0) {
                try {
                    fmt.setInteger("low-latency", 1);
                } catch (Throwable ignored) {
                }
                try {
                    fmt.setInteger("max-b-frames", 0);
                } catch (Throwable ignored) {
                }
                try {
                    fmt.setInteger("bitrate-mode", 2);
                } catch (Throwable ignored) {
                }
                // Some encoders produce no buffers while the virtual display is static
                // (no surface damage). Repeating the last frame periodically guarantees a
                // steady stream and lets a sync request surface an IDR promptly.
                try {
                    fmt.setInteger(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 500000);
                } catch (Throwable ignored) {
                }
            }
            MediaCodec c = null;
            Surface s = null;
            try {
                c = MediaCodec.createEncoderByType("video/avc");
                c.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                s = c.createInputSurface();
                c.start();
                inputSurface = s;
                return c;
            } catch (Throwable t) {
                last = t;
                if (s != null) {
                    try {
                        s.release();
                    } catch (Throwable ignored) {
                    }
                }
                if (c != null) {
                    try {
                        c.release();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
        throw new IllegalStateException("encoder configure failed: " + last);
    }

    private static void startDrain(final MediaCodec c) {
        encoderRunning = true;
        drainThread = new Thread(new Runnable() {
            public void run() {
                try {
                    Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
                } catch (Throwable ignored) {
                }
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                while (encoderRunning) {
                    try {
                        int idx = c.dequeueOutputBuffer(info, 10000);
                        if (idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                            collectCsd(c.getOutputFormat());
                        } else if (idx >= 0) {
                            ByteBuffer buf = c.getOutputBuffer(idx);
                            if (buf != null && info.size > 0) {
                                byte[] data = new byte[info.size];
                                buf.position(info.offset);
                                buf.get(data, 0, info.size);
                                boolean config = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                                boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                                c.releaseOutputBuffer(idx, false);
                                if (config) {
                                    storeCsd(data);
                                } else {
                                    emitFrame(data, info.presentationTimeUs, key);
                                }
                            } else {
                                c.releaseOutputBuffer(idx, false);
                            }
                        }
                    } catch (Throwable t) {
                        if (encoderRunning) {
                            logErr("drain: " + t);
                            try {
                                Thread.sleep(5);
                            } catch (InterruptedException ignored) {
                                break;
                            }
                        }
                    }
                }
            }
        }, "vd-encoder");
        drainThread.setDaemon(true);
        drainThread.start();
    }

    private static void collectCsd(MediaFormat fmt) {
        if (fmt == null) return;
        for (String key : new String[] { "csd-0", "csd-1" }) {
            try {
                ByteBuffer b = fmt.getByteBuffer(key);
                if (b == null) continue;
                byte[] a = new byte[b.remaining()];
                b.get(a);
                storeCsd(a);
            } catch (Throwable ignored) {
            }
        }
    }

    private static void storeCsd(byte[] raw) {
        if (raw == null || raw.length == 0) return;
        byte[] a = toAnnexB(raw);
        if (a == null || a.length == 0) return;
        if (containsNalType(a, 7)) {
            csd = a;
        } else if (csd == null || !containsNalType(csd, 8)) {
            csd = (csd == null) ? a : concat(csd, a);
        }
    }

    private static void emitFrame(byte[] raw, long ptsUs, boolean key) {
        byte[] data = toAnnexB(raw);
        if (data == null || data.length == 0) return;
        if (key) {
            byte[] c = csd;
            if (c != null && (!containsNalType(data, 7) || !containsNalType(data, 8))) {
                data = concat(c, data);
            }
            // A keyframe without parameter sets cannot be decoded by the browser;
            // drop it rather than wedging the decoder, wait for the next IDR.
            if (c == null && (!containsNalType(data, 7) || !containsNalType(data, 8))) {
                return;
            }
        }
        int w;
        int h;
        synchronized (lock) {
            w = width;
            h = height;
        }
        long seq = ++videoSeq;
        String head = "{\"op\":\"video\",\"seq\":" + seq
                + ",\"ptsUs\":" + ptsUs
                + ",\"key\":" + (key ? "true" : "false")
                + ",\"len\":" + data.length
                + ",\"w\":" + w
                + ",\"h\":" + h + "}\n";
        writeFrame(head.getBytes(StandardCharsets.UTF_8), data);
    }

    private static int findStartCode(byte[] d, int from) {
        for (int i = from; i + 3 <= d.length; i++) {
            if (d[i] == 0 && d[i + 1] == 0) {
                if (d[i + 2] == 1) return i;
                if (d[i + 2] == 0 && i + 3 < d.length && d[i + 3] == 1) return i;
            }
        }
        return -1;
    }

    private static boolean containsNalType(byte[] d, int want) {
        if (d == null) return false;
        int i = 0;
        while (i < d.length) {
            int sc = findStartCode(d, i);
            if (sc < 0) break;
            int hdr = sc + (d[sc + 2] == 1 ? 3 : 4);
            if (hdr < d.length && (d[hdr] & 0x1F) == want) return true;
            i = hdr + 1;
        }
        return false;
    }

    /** Convert length-prefixed AVCC access units to Annex B; pass through already-Annex-B data. */
    private static byte[] toAnnexB(byte[] d) {
        if (d == null || d.length == 0) return d;
        if (findStartCode(d, 0) == 0) return d;
        ByteArrayOutputStream out = new ByteArrayOutputStream(d.length + 16);
        int i = 0;
        while (i + 4 <= d.length) {
            int len = ((d[i] & 0xFF) << 24) | ((d[i + 1] & 0xFF) << 16)
                    | ((d[i + 2] & 0xFF) << 8) | (d[i + 3] & 0xFF);
            if (len <= 0 || i + 4 + len > d.length) return d;
            out.write(0);
            out.write(0);
            out.write(0);
            out.write(1);
            out.write(d, i + 4, len);
            i += 4 + len;
        }
        if (i != d.length) return d;
        return out.toByteArray();
    }

    private static byte[] concat(byte[] a, byte[] b) {
        byte[] r = new byte[a.length + b.length];
        System.arraycopy(a, 0, r, 0, a.length);
        System.arraycopy(b, 0, r, a.length, b.length);
        return r;
    }

    private static void requestSyncFrame() {
        MediaCodec c = codec;
        if (c == null) return;
        try {
            Bundle b = new Bundle();
            b.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
            c.setParameters(b);
        } catch (Throwable t) {
            logErr("sync: " + t);
        }
    }

    // ---- snapshot (screencap) ------------------------------------------
    private static JSONObject snapshot() {
        JSONObject res = new JSONObject();
        int id;
        int w;
        int h;
        synchronized (lock) {
            id = displayId;
            w = width;
            h = height;
        }
        if (id == 0) {
            try {
                res.put("ok", false).put("error", "screenNotStarted");
            } catch (Throwable ignored) {
            }
            return res;
        }
        File tmp = new File("/data/local/tmp/dshvd-snap-" + Process.myPid() + ".png");
        try {
            long now = System.currentTimeMillis();
            if (now - lastWakeAt > 500) {
                lastWakeAt = now;
                setVirtualDisplayPower(id, true);
            }
            String token = displayToken;
            if (token == null || token.isEmpty()) {
                token = findDisplayToken();
                if (token != null && !token.isEmpty()) displayToken = token;
            }
            if (token == null || token.isEmpty()) {
                res.put("ok", false).put("error", "noDisplayToken");
                return res;
            }
            if (tmp.exists()) tmp.delete();
            ProcessBuilder pb = new ProcessBuilder("/system/bin/screencap", "-d", token, "-p", tmp.getAbsolutePath());
            pb.redirectErrorStream(true);
            java.lang.Process p = pb.start();
            InputStream is = p.getInputStream();
            byte[] buf = new byte[256];
            StringBuilder log = new StringBuilder();
            int n;
            while ((n = is.read(buf)) > 0) {
                if (log.length() < 400) log.append(new String(buf, 0, n, StandardCharsets.UTF_8));
            }
            boolean done = p.waitFor(5, java.util.concurrent.TimeUnit.SECONDS);
            int exit = done ? p.exitValue() : -1;
            if (!done) p.destroy();
            if (exit != 0 || !tmp.exists() || tmp.length() == 0) {
                res.put("ok", false).put("error", "screencap exit=" + exit + " " + log.toString().trim());
                return res;
            }
            byte[] png = readFile(tmp);
            tmp.delete();
            Bitmap bmp = BitmapFactory.decodeByteArray(png, 0, png.length);
            if (bmp == null) {
                res.put("ok", false).put("error", "decodePng");
                return res;
            }
            ByteArrayOutputStream jpg = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 72, jpg);
            bmp.recycle();
            byte[] jpeg = jpg.toByteArray();
            res.put("ok", true)
                    .put("displayId", id)
                    .put("width", w)
                    .put("height", h)
                    .put("sequence", videoSeq)
                    .put("hasFrame", true)
                    .put("state", "live")
                    .put("bytes", Base64.encodeToString(jpeg, Base64.NO_WRAP));
        } catch (Throwable t) {
            try {
                res.put("ok", false).put("error", "snapshot:" + t.getClass().getSimpleName());
            } catch (Throwable ignored) {
            }
        } finally {
            if (tmp.exists()) tmp.delete();
        }
        return res;
    }

    private static byte[] readFile(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    private static String findDisplayToken() {
        for (int attempt = 0; attempt < 10; attempt++) {
            try {
                java.lang.Process p = new ProcessBuilder("/system/bin/sh", "-c",
                        "dumpsys SurfaceFlinger --display-id").redirectErrorStream(true).start();
                BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));
                String line;
                String fallback = null;
                String preferred = null;
                Pattern pat = Pattern.compile("Display\\s+(\\d+)");
                while ((line = r.readLine()) != null) {
                    if (!line.contains("Virtual display")) continue;
                    Matcher m = pat.matcher(line);
                    if (!m.find()) continue;
                    fallback = m.group(1);
                    if (line.contains("dshvd")) preferred = m.group(1);
                }
                p.waitFor();
                if (preferred != null) return preferred;
                if (fallback != null) return fallback;
            } catch (Throwable ignored) {
            }
            try {
                Thread.sleep(100);
            } catch (InterruptedException ignored) {
            }
        }
        return null;
    }

    /**
     * Bring the target up on the virtual display.
     */
    private static String resolveComponent(String pkg) {
        if (appCtx == null) return null;
        try {
            android.content.pm.PackageManager pm = appCtx.getPackageManager();
            int flags = 0;
            String[][] filters = {
                    { android.content.Intent.ACTION_MAIN, android.content.Intent.CATEGORY_LAUNCHER },
                    { android.content.Intent.ACTION_MAIN, null },
                    { android.content.Intent.ACTION_MAIN, android.content.Intent.CATEGORY_LEANBACK_LAUNCHER },
            };
            for (String[] f : filters) {
                android.content.Intent intent = new android.content.Intent(f[0]).setPackage(pkg);
                if (f[1] != null) intent.addCategory(f[1]);
                java.util.List<android.content.pm.ResolveInfo> list = pm.queryIntentActivities(intent, flags);
                if (list == null) continue;
                for (android.content.pm.ResolveInfo ri : list) {
                    if (ri != null && ri.activityInfo != null && ri.activityInfo.name != null) {
                        return ri.activityInfo.packageName + "/" + ri.activityInfo.name;
                    }
                }
            }
            android.content.Intent launcher = pm.getLaunchIntentForPackage(pkg);
            if (launcher != null && launcher.getComponent() != null) {
                return launcher.getComponent().flattenToShortString();
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static void launch(String pkg, int displayId) {
        if (pkg == null || pkg.isEmpty()) return;
        try {
            String component = resolveComponent(pkg);
            String[] cmd = component != null
                    ? new String[] { "/system/bin/am", "start", "-W", "--user", "0",
                            "--display", String.valueOf(displayId), "-n", component }
                    : new String[] { "/system/bin/am", "start", "-W", "--user", "0",
                            "--display", String.valueOf(displayId),
                            "-a", "android.intent.action.MAIN",
                            "-c", "android.intent.category.LAUNCHER", "-p", pkg };
            java.lang.Process proc = Runtime.getRuntime().exec(cmd);
            if (!proc.waitFor(6, java.util.concurrent.TimeUnit.SECONDS)) {
                proc.destroy();
            }
        } catch (Throwable ignored) {
        }
    }

    private static void setVirtualDisplayPower(int id, boolean on) {
        try {
            Class<?> g = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Object dmg = g.getMethod("getInstance").invoke(null);
            java.lang.reflect.Method m = null;
            for (java.lang.reflect.Method cand : g.getMethods()) {
                if (cand.getName().equals("setVirtualDisplayState") && cand.getParameterCount() == 2) {
                    m = cand;
                    break;
                }
            }
            if (m == null) {
                lastWake = "no-method";
                return;
            }
            m.invoke(dmg, id, on);
            lastWake = "ok";
        } catch (Throwable t) {
            Throwable c = t.getCause() != null ? t.getCause() : t;
            lastWake = c.getClass().getSimpleName() + ":" + c.getMessage();
        }
    }

    private static void stop() {
        encoderRunning = false;
        synchronized (lock) {
            if (vd != null) {
                try {
                    setVirtualDisplayPower(displayId, false);
                } catch (Throwable ignored) {
                }
                try {
                    vd.release();
                } catch (Throwable ignored) {
                }
                vd = null;
            }
            displayId = 0;
            if (inputSurface != null) {
                try {
                    inputSurface.release();
                } catch (Throwable ignored) {
                }
                inputSurface = null;
            }
            Thread dt = drainThread;
            drainThread = null;
            if (dt != null) {
                try {
                    dt.join(400);
                } catch (InterruptedException ignored) {
                }
            }
            if (codec != null) {
                try {
                    codec.stop();
                } catch (Throwable ignored) {
                }
                try {
                    codec.release();
                } catch (Throwable ignored) {
                }
                codec = null;
            }
            width = 0;
            height = 0;
            videoSeq = 0;
            csd = null;
            displayToken = "";
            touchDown = false;
        }
    }
}
