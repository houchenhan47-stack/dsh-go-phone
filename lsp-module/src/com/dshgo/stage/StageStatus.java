package com.dshgo.stage;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Live status registry for the system_server hooks.
 *
 * Every hook wrapper reports "invoked" (the intercepted method actually ran) and can report
 * "effect" (the hook really changed / decided the system behaviour at its effect point).
 * The registry is serialised to /data/system/dsh-stage/hooks.json once a second whenever it
 * changed, and answers com.dshgo.stage.REQUEST_STATUS broadcasts so the module UI updates in
 * real time instead of only after a reboot.
 *
 * This class only observes; it never changes any hook condition.
 */
final class StageStatus {

    private static final String TAG = "DSHStage";
    static final String ACTION_REQUEST = "com.dshgo.stage.REQUEST_STATUS";
    static final String ACTION_STATUS = "com.dshgo.stage.STATUS";
    static final String EXTRA_JSON = "json";
    static final String DIR = "/data/system/dsh-stage";
    static final String FILE = DIR + "/hooks.json";
    static final String EXT_DIR = "/sdcard/Android/data/com.dshgo.stage/files";
    private static final String APP_PKG = "com.dshgo.stage";

    static final class Hook {
        final String name;
        volatile boolean installed;
        volatile boolean error;
        volatile String message = "";
        final AtomicLong invoked = new AtomicLong();
        final AtomicLong effect = new AtomicLong();
        volatile long firstInvokedAt;
        volatile long lastInvokedAt;
        volatile long lastEffectAt;

        Hook(String name) {
            this.name = name;
        }
    }

    static final class Stage {
        final String key;
        final String label;
        final String desc;
        volatile boolean skipped;
        volatile boolean error;
        volatile String message = "";
        volatile int hooked = -1;
        final AtomicLong effect = new AtomicLong();
        volatile long lastEffectAt;
        final List<Hook> hooks = new ArrayList<>();

        Stage(String key, String label, String desc) {
            this.key = key;
            this.label = label;
            this.desc = desc;
        }
    }

    static final class Snapshot {
        public int[] displays = new int[0];
        public int[] groups = new int[0];
        public int lastDisplay = -1;
        public long lastDisplayAt;
    }

    interface RuntimeSupplier {
        Snapshot snapshot();
    }

    private static final Object LOCK = new Object();
    private static final LinkedHashMap<String, Stage> STAGES = new LinkedHashMap<>();
    private static final ThreadLocal<Hook> CURRENT_HOOK = new ThreadLocal<>();
    private static volatile String currentStageKey;

    private static volatile String variant = "";
    private static volatile boolean lite;
    private static volatile int sdk;
    private static volatile int functional;
    private static volatile int contextCount;
    private static volatile long startedAt;
    private static volatile long bootTime;
    private static volatile int pid;
    private static volatile RuntimeSupplier supplier;
    private static volatile boolean dirty;
    private static volatile boolean labelsFixed;
    private static volatile boolean writerStarted;
    private static volatile boolean receiverStarted;
    private static final Object WRITE_LOCK = new Object();

    private StageStatus() {
    }

    // ------------------------------------------------------------------ registration (hook side)

    static void begin(String variantName, boolean isLite, int sdkVersion) {
        synchronized (LOCK) {
            STAGES.clear();
            add("displayContext", "显示上下文", "记录当前正在处理的虚拟屏，是其它钩子判断作用范围的依据");
            add("displayGroupAllocator", "显示组分配", "给虚拟屏分配独立显示组，不再跟主屏共用一个电源组");
            add("displayContentSleep", "内容休眠拦截", "虚拟屏的 shouldSleep 直接返回 false，主屏息屏时它不跟着休眠");
            add("displayManagerInfo", "显示状态上报", "系统读到的虚拟屏 DisplayInfo 保持 STATE_ON，并跳过灭屏 sleep token");
            add("displayAwake", "窗口管理器唤醒", "WindowManager 侧 DisplayInfo.state 与 mAwake 持续写回醒着");
            add("powerGroupGuards", "电源组守卫", "虚拟屏电源组不参与 sleep / doze，也不计入全局唤醒统计");
            add("groupAddedWake", "新增组唤醒抑制", "亮屏时新增显示组不再把整机一起点亮");
            add("activityLaunchPin", "启动固定到虚拟屏", "从虚拟屏发起的跨应用启动与选择器留在虚拟屏内");
            variant = variantName;
            lite = isLite;
            sdk = sdkVersion;
            startedAt = System.currentTimeMillis();
            bootTime = startedAt - SystemClock.elapsedRealtime();
            pid = android.os.Process.myPid();
            functional = 0;
            contextCount = 0;
            dirty = true;
        }
    }

    private static void add(String key, String label, String desc) {
        STAGES.put(key, new Stage(key, label, desc));
    }

    static void setRuntimeSupplier(RuntimeSupplier s) {
        supplier = s;
    }

    /** Mark that the present thread is now installing hooks of the given stage. */
    static void enter(String stageKey) {
        currentStageKey = stageKey;
    }

    static Hook beforeHook(String signature) {
        Hook hook = new Hook(signature);
        String key = currentStageKey;
        Stage stage = key == null ? null : STAGES.get(key);
        if (stage != null) {
            synchronized (stage) {
                stage.hooks.add(hook);
            }
        }
        return hook;
    }

    static void hookResult(Hook hook, boolean ok, Throwable error) {
        hook.installed = ok;
        hook.error = !ok;
        if (!ok) {
            hook.message = error == null ? "hook 失败" : String.valueOf(error);
        }
        dirty = true;
    }

    static void stageDone(String stageKey, int hooked, Throwable error) {
        Stage stage = STAGES.get(stageKey);
        if (stage == null) return;
        stage.hooked = hooked;
        if (error != null) {
            stage.error = true;
            stage.message = String.valueOf(error);
        } else if (!stage.skipped && hooked <= 0 && stage.message.isEmpty()) {
            stage.message = "未匹配到可挂载的方法（系统版本或签名可能变了）";
        }
        dirty = true;
    }

    static void stageSkipped(String stageKey, String message) {
        Stage stage = STAGES.get(stageKey);
        if (stage == null) return;
        stage.skipped = true;
        stage.hooked = 0;
        stage.message = message;
        dirty = true;
    }

    static void stageFinish(int functionalHooks, int contextHooks) {
        functional = functionalHooks;
        contextCount = contextHooks;
        dirty = true;
    }

    // ------------------------------------------------------------------ runtime counters (hook body)

    /** Count one invocation of a hooked method; returns the previously active hook for nesting. */
    static Hook onInvoke(Hook hook) {
        long now = System.currentTimeMillis();
        if (hook.firstInvokedAt == 0) hook.firstInvokedAt = now;
        hook.lastInvokedAt = now;
        hook.invoked.incrementAndGet();
        Hook prev = CURRENT_HOOK.get();
        CURRENT_HOOK.set(hook);
        dirty = true;
        return prev;
    }

    static void afterInvoke(Hook prev) {
        if (prev == null) {
            CURRENT_HOOK.remove();
        } else {
            CURRENT_HOOK.set(prev);
        }
    }

    /** The hook really took effect at its effect point (condition true / return value altered). */
    static void effect(String stageKey) {
        Stage stage = STAGES.get(stageKey);
        if (stage == null) return;
        long now = System.currentTimeMillis();
        stage.effect.incrementAndGet();
        stage.lastEffectAt = now;
        Hook hook = CURRENT_HOOK.get();
        if (hook != null) {
            hook.effect.incrementAndGet();
            hook.lastEffectAt = now;
        }
        dirty = true;
    }

    static int[] toInts(Collection<Integer> values) {
        if (values == null || values.isEmpty()) return new int[0];
        TreeSet<Integer> sorted;
        synchronized (values) {
            sorted = new TreeSet<>(values);
        }
        int[] out = new int[sorted.size()];
        int i = 0;
        for (Integer v : sorted) {
            out[i++] = v;
        }
        return out;
    }

    // ------------------------------------------------------------------ serialisation / IO

    static void start() {
        synchronized (LOCK) {
            if (!writerStarted) {
                writerStarted = true;
                Thread t = new Thread(StageStatus::writerLoop, "dsh-stage-status");
                t.setDaemon(true);
                t.start();
            }
            if (!receiverStarted) {
                receiverStarted = true;
                Thread t = new Thread(StageStatus::receiverLoop, "dsh-stage-status-rx");
                t.setDaemon(true);
                t.start();
            }
        }
    }

    private static void writerLoop() {
        while (true) {
            try {
                Thread.sleep(1000L);
            } catch (InterruptedException e) {
                return;
            }
            if (!dirty) continue;
            dirty = false;
            try {
                writeFile(buildJson());
            } catch (Throwable t) {
                Log.w(TAG, "status: write loop failed: " + t);
            }
        }
    }

    private static void receiverLoop() {
        Context context = AppListWriter.waitForContext();
        if (context == null) {
            Log.w(TAG, "status: system context unavailable, broadcast channel disabled");
            return;
        }
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                if (intent == null || !ACTION_REQUEST.equals(intent.getAction())) return;
                Thread t = new Thread(() -> {
                    try {
                        String json = buildJson();
                        writeFile(json);
                        Intent out = new Intent(ACTION_STATUS);
                        out.setPackage(APP_PKG);
                        out.putExtra(EXTRA_JSON, json);
                        c.sendBroadcast(out);
                    } catch (Throwable t2) {
                        Log.w(TAG, "status: reply failed: " + t2);
                    }
                }, "dsh-stage-status-reply");
                t.setDaemon(true);
                t.start();
            }
        };
        try {
            context.registerReceiver(receiver, new IntentFilter(ACTION_REQUEST),
                    Context.RECEIVER_EXPORTED);
            Log.i(TAG, "status: broadcast receiver ready");
        } catch (Throwable t) {
            Log.w(TAG, "status: receiver register failed: " + t);
        }
    }

    private static void writeFile(String json) {
        synchronized (WRITE_LOCK) {
            try {
                File dir = new File(DIR);
                if (!dir.exists()) dir.mkdirs();
                File file = new File(FILE);
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                FileOutputStream out = new FileOutputStream(file);
                try {
                    out.write(bytes);
                } finally {
                    out.close();
                }
                if (!labelsFixed) {
                    // Keep the system_data_file label the directory already carries; system_server
                    // can write there but not to shell_data_file, so never chcon it to shell_data_file.
                    try {
                        android.system.Os.chmod(dir.getAbsolutePath(), 0755);
                        android.system.Os.chmod(file.getAbsolutePath(), 0644);
                    } catch (Throwable ignored) {
                    }
                    labelsFixed = true;
                }
            } catch (Throwable t) {
                Log.w(TAG, "status: write " + FILE + " failed: " + t);
            }
            try {
                File ext = new File(EXT_DIR);
                if (ext.isDirectory()) {
                    File f = new File(ext, "hooks.json");
                    FileOutputStream out = new FileOutputStream(f);
                    try {
                        out.write(json.getBytes(StandardCharsets.UTF_8));
                    } finally {
                        out.close();
                    }
                }
            } catch (Throwable ignored) {
                // the sdcard copy is best effort; the /data/system one is authoritative
            }
        }
    }

    private static String buildJson() {
        synchronized (LOCK) {
            try {
                JSONObject root = new JSONObject();
                root.put("schema", 2);
                root.put("sdk", sdk);
                root.put("variant", variant);
                root.put("lite", lite);
                root.put("functional", functional);
                root.put("context", contextCount);
                long now = System.currentTimeMillis();
                root.put("time", now);
                root.put("startedAt", startedAt);
                root.put("bootTime", bootTime);
                root.put("pid", pid);
                root.put("uptimeMs", Math.max(0L, now - startedAt));

                Snapshot snap = null;
                RuntimeSupplier sup = supplier;
                if (sup != null) {
                    try {
                        snap = sup.snapshot();
                    } catch (Throwable ignored) {
                    }
                }
                if (snap == null) snap = new Snapshot();
                JSONArray ownDisplays = new JSONArray();
                for (int v : snap.displays) ownDisplays.put(v);
                JSONArray ownGroups = new JSONArray();
                for (int v : snap.groups) ownGroups.put(v);
                root.put("ownDisplays", ownDisplays);
                root.put("ownGroups", ownGroups);
                root.put("lastOwnDisplay", snap.lastDisplay);
                root.put("lastOwnDisplayAt", snap.lastDisplayAt);

                JSONArray stagesJson = new JSONArray();
                for (Stage stage : STAGES.values()) {
                    JSONObject so = new JSONObject();
                    so.put("key", stage.key);
                    so.put("label", stage.label);
                    so.put("desc", stage.desc);
                    so.put("skipped", stage.skipped);
                    so.put("error", stage.error);
                    so.put("message", stage.message);
                    so.put("hooked", stage.hooked);
                    long totalInvoked = 0L;
                    long totalEffect = stage.effect.get();
                    long lastInvoked = 0L;
                    long lastEffect = stage.lastEffectAt;
                    JSONArray hooksJson = new JSONArray();
                    List<Hook> hooks;
                    synchronized (stage) {
                        hooks = new ArrayList<>(stage.hooks);
                    }
                    for (Hook hook : hooks) {
                        JSONObject ho = new JSONObject();
                        ho.put("name", hook.name);
                        ho.put("installed", hook.installed);
                        ho.put("error", hook.error);
                        ho.put("message", hook.message);
                        long inv = hook.invoked.get();
                        long eff = hook.effect.get();
                        totalInvoked += inv;
                        ho.put("invoked", inv);
                        ho.put("effect", eff);
                        ho.put("firstInvokedAt", hook.firstInvokedAt);
                        ho.put("lastInvokedAt", hook.lastInvokedAt);
                        ho.put("lastEffectAt", hook.lastEffectAt);
                        hooksJson.put(ho);
                        if (hook.lastInvokedAt > lastInvoked) lastInvoked = hook.lastInvokedAt;
                        if (hook.lastEffectAt > lastEffect) lastEffect = hook.lastEffectAt;
                    }
                    so.put("invoked", totalInvoked);
                    so.put("effect", totalEffect);
                    so.put("lastInvokedAt", lastInvoked);
                    so.put("lastEffectAt", lastEffect);
                    so.put("hooks", hooksJson);
                    stagesJson.put(so);
                }
                root.put("stages", stagesJson);
                return root.toString();
            } catch (Throwable t) {
                return "{\"schema\":2,\"time\":" + System.currentTimeMillis()
                        + ",\"error\":\"" + String.valueOf(t).replace("\"", "'").replace("\n", " ") + "\"}";
            }
        }
    }
}
