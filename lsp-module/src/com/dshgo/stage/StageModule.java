package com.dshgo.stage;

import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.os.Binder;
import android.os.IBinder;
import android.util.Log;

import io.github.libxposed.api.XposedInterface;
import io.github.libxposed.api.XposedModule;
import io.github.libxposed.api.XposedModuleInterface;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * DSH Stage — keeps dsh-go virtual displays (FLAG_OWN_DISPLAY_GROUP) usable while the
 * main screen is off, on Android 16 QPR2+ / Android 17.
 *
 * Two variants, selected at build time (BuildConfig.LITE):
 *
 *  - lite    : hooks #1 assignDisplayGroupIdLocked (unconditional) + #5 DisplayContent.shouldSleep.
 *              Personal build, assumes the ROM only sleeps the default-or-adjacent groups.
 *  - release : hook #1 narrowed to displays whose name starts with "dsh", #5 narrowed to our
 *              display ids, hook #2 PMS sleep/doze guards narrowed to the PowerGroup that
 *              actually contains our display, version adaptation (no PowerGroup class on
 *              Android < 16 => PMS stage skipped), rate-limited logging.
 */
public class StageModule extends XposedModule {

    private static final String TAG = "DSHStage";
    private static final boolean LITE = BuildConfig.LITE;

    /** dsh-go virtual displays are created with this name prefix. */
    private static final String DISPLAY_PREFIX = "dsh";

    private static final Set<Integer> OWN_DISPLAYS = ConcurrentHashMap.newKeySet();
    private static final Set<Integer> OWN_GROUPS = ConcurrentHashMap.newKeySet();
    private static final Map<String, long[]> RATE = new ConcurrentHashMap<>();

    /** LogicalDisplay currently being processed by LogicalDisplayMapper.updateDisplayGroupLocked(). */
    private static volatile Object currentDisplay;
    private static volatile boolean verbose;

    @Override
    public void onModuleLoaded(XposedModuleInterface.ModuleLoadedParam param) {
        log(Log.INFO, TAG, "module loaded: process=" + param.getProcessName()
                + " systemServer=" + param.isSystemServer()
                + " variant=" + BuildConfig.VARIANT);
    }

    @Override
    public void onSystemServerStarting(XposedModuleInterface.SystemServerStartingParam param) {
        ClassLoader cl = param.getClassLoader();
        verbose = sysPropBool("persist.sys.dshstage.verbose");

        StageStatus.begin(BuildConfig.VARIANT, LITE, android.os.Build.VERSION.SDK_INT);
        StageStatus.setRuntimeSupplier(() -> {
            StageStatus.Snapshot snap = new StageStatus.Snapshot();
            snap.displays = StageStatus.toInts(OWN_DISPLAYS);
            snap.groups = StageStatus.toInts(OWN_GROUPS);
            snap.lastDisplay = lastOwnDisplayId;
            snap.lastDisplayAt = lastOwnDisplayAt;
            return snap;
        });

        int functional = 0;
        int context = 0;

        if (!LITE) {
            StageStatus.enter("displayContext");
            try {
                context += hookDisplayContext(cl);
                StageStatus.stageDone("displayContext", context, null);
            } catch (Throwable t) {
                log(Log.ERROR, TAG, "display context stage failed: " + t);
                StageStatus.stageDone("displayContext", context, t);
            }
        } else {
            StageStatus.stageSkipped("displayContext", "lite 变体不做这一步：虚拟屏按 id 判断，不需要记录当前屏");
        }
        StageStatus.enter("displayGroupAllocator");
        try {
            int n = hookDisplayGroupAllocator(cl);
            functional += n;
            StageStatus.stageDone("displayGroupAllocator", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "allocator stage failed: " + t);
            StageStatus.stageDone("displayGroupAllocator", 0, t);
        }
        StageStatus.enter("displayContentSleep");
        try {
            int n = hookDisplayContentSleep(cl);
            functional += n;
            StageStatus.stageDone("displayContentSleep", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "wm stage failed: " + t);
            StageStatus.stageDone("displayContentSleep", 0, t);
        }
        StageStatus.enter("displayManagerInfo");
        try {
            int n = hookDisplayManagerInfo(cl);
            functional += n;
            StageStatus.stageDone("displayManagerInfo", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "dms stage failed: " + t);
            StageStatus.stageDone("displayManagerInfo", 0, t);
        }
        StageStatus.enter("displayAwake");
        try {
            int n = hookDisplayAwake(cl);
            functional += n;
            StageStatus.stageDone("displayAwake", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "awake stage failed: " + t);
            StageStatus.stageDone("displayAwake", 0, t);
        }
        StageStatus.enter("powerGroupGuards");
        try {
            int n = hookPowerGroupGuards(cl);
            functional += n;
            StageStatus.stageDone("powerGroupGuards", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "power stage failed: " + t);
            StageStatus.stageDone("powerGroupGuards", 0, t);
        }
        StageStatus.enter("groupAddedWake");
        try {
            int n = hookGroupAddedWakeUp(cl);
            functional += n;
            StageStatus.stageDone("groupAddedWake", n, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "group wake stage failed: " + t);
            StageStatus.stageDone("groupAddedWake", 0, t);
        }
        StageStatus.enter("activityLaunchPin");
        try {
            int pinned = hookActivityLaunchPin(cl);
            functional += pinned;
            log(Log.INFO, TAG, "launch pin candidates: " + pinned);
            StageStatus.stageDone("activityLaunchPin", pinned, null);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "launch pin stage failed: " + t);
            StageStatus.stageDone("activityLaunchPin", 0, t);
        }
        StageStatus.stageFinish(functional, context);
        StageStatus.start();
        log(Log.INFO, TAG, "system_server hooks: functional=" + functional
                + " context=" + context + " sdk=" + android.os.Build.VERSION.SDK_INT
                + " verbose=" + verbose);
        try {
            AppListWriter.start();
        } catch (Throwable t) {
            log(Log.WARN, TAG, "applist start failed: " + t);
        }
    }

    // ---------------------------------------------------------------- reflection utils

    private static Class<?> findClass(ClassLoader cl, String name) {
        try {
            return Class.forName(name, false, cl);
        } catch (Throwable t) {
            return null;
        }
    }

    private static Method findMethod(Class<?> c, String name, Class<?>... params) {
        for (Class<?> k = c; k != null && k != Object.class; k = k.getSuperclass()) {
            try {
                Method m = k.getDeclaredMethod(name, params);
                m.setAccessible(true);
                return m;
            } catch (NoSuchMethodException ignored) {
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    private static Object call(Object target, String name, Object... params) {
        if (target == null) return null;
        Class<?> c = target.getClass();
        for (Method m : c.getMethods()) {
            if (!m.getName().equals(name) || m.getParameterCount() != params.length) continue;
            try {
                m.setAccessible(true);
                return m.invoke(target, params);
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    private static int displayIdOf(Object logicalDisplay) {
        Object v = call(logicalDisplay, "getDisplayIdLocked");
        if (v instanceof Number) return ((Number) v).intValue();
        try {
            Field f = logicalDisplay.getClass().getDeclaredField("mDisplayId");
            f.setAccessible(true);
            return f.getInt(logicalDisplay);
        } catch (Throwable ignored) {
        }
        return -1;
    }

    private static String displayNameOf(Object logicalDisplay) {
        Object device = call(logicalDisplay, "getPrimaryDisplayDeviceLocked");
        if (device == null) return null;
        Object info = call(device, "getDisplayDeviceInfoLocked");
        if (info == null) return null;
        try {
            Field f = info.getClass().getField("name");
            Object v = f.get(info);
            return v instanceof String ? (String) v : null;
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static Object displayInfoOf(int displayId) {
        try {
            Class<?> g = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Object instance = g.getMethod("getInstance").invoke(null);
            return g.getMethod("getDisplayInfo", int.class).invoke(instance, displayId);
        } catch (Throwable t) {
            return null;
        }
    }

    private static String infoString(Object info, String fieldName) {
        if (info == null) return null;
        for (Field f : info.getClass().getFields()) {
            if (!f.getName().equals(fieldName)) continue;
            try {
                Object v = f.get(info);
                return v instanceof String ? (String) v : null;
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    private static int infoGroupId(Object info) {
        if (info == null) return -1;
        for (Field f : info.getClass().getFields()) {
            if (!f.getName().toLowerCase().contains("groupid")) continue;
            try {
                Object v = f.get(info);
                if (v instanceof Number) return ((Number) v).intValue();
            } catch (Throwable ignored) {
            }
        }
        return -1;
    }

    private static boolean looksLikeOurs(String name) {
        return name != null && name.startsWith(DISPLAY_PREFIX);
    }

    private static boolean isOwnDisplay(int displayId) {
        if (displayId <= 0) return false;
        if (OWN_DISPLAYS.contains(displayId)) return true;
        Object info = displayInfoOf(displayId);
        return looksLikeOurs(infoString(info, "name"));
    }

    /** Remember display id / power group once a dsh-* display shows up anywhere. */
    private void remember(Object logicalDisplay) {
        int id = displayIdOf(logicalDisplay);
        String name = displayNameOf(logicalDisplay);
        if (!looksLikeOurs(name) || id <= 0) return;
        if (!OWN_DISPLAYS.add(id)) return;
        int gid = infoGroupId(displayInfoOf(id));
        if (gid >= 0) OWN_GROUPS.add(gid);
        logRate("own", Log.INFO, "own display registered: id=" + id
                + " name=" + name + " group=" + gid, 0);
    }

    // ---------------------------------------------------------------- logging

    private static boolean sysPropBool(String key) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Object v = sp.getMethod("getBoolean", String.class, boolean.class).invoke(null, key, false);
            return v instanceof Boolean && (Boolean) v;
        } catch (Throwable t) {
            return false;
        }
    }

    private void logRate(String key, int level, String msg, long minIntervalMs) {
        long now = System.currentTimeMillis();
        long[] slot = RATE.computeIfAbsent(key, k -> new long[]{0L, 0L});
        synchronized (slot) {
            if (!verbose && minIntervalMs > 0 && now - slot[0] < minIntervalMs) {
                slot[1]++;
                return;
            }
            slot[0] = now;
            String suffix = slot[1] > 0 ? " (+" + slot[1] + " suppressed)" : "";
            slot[1] = 0;
            log(level, TAG, msg + suffix);
        }
    }

    private boolean hookMethod(Method m, XposedInterface.Hooker body) {
        StageStatus.Hook entry = StageStatus.beforeHook(signature(m));
        try {
            m.setAccessible(true);
            deoptimize(m);
            hook(m).setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE).intercept(chain -> {
                StageStatus.Hook prev = StageStatus.onInvoke(entry);
                try {
                    return body.intercept(chain);
                } finally {
                    StageStatus.afterInvoke(prev);
                }
            });
            StageStatus.hookResult(entry, true, null);
            return true;
        } catch (Throwable t) {
            StageStatus.hookResult(entry, false, t);
            log(Log.WARN, TAG, "hook failed " + signature(m) + ": " + t);
            return false;
        }
    }

    private static String signature(Method m) {
        StringBuilder sb = new StringBuilder(m.getDeclaringClass().getSimpleName());
        sb.append('.').append(m.getName()).append('(');
        Class<?>[] ps = m.getParameterTypes();
        for (int i = 0; i < ps.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(ps[i].getName());
        }
        sb.append(")->").append(m.getReturnType().getName());
        return sb.toString();
    }

    // ---------------------------------------------------------------- hook #1 context

    /** Capture which LogicalDisplay updateDisplayGroupLocked() is currently handling. */
    private int hookDisplayContext(ClassLoader cl) {
        Class<?> mapper = findClass(cl, "com.android.server.display.LogicalDisplayMapper");
        if (mapper == null) {
            log(Log.WARN, TAG, "LogicalDisplayMapper unavailable, name scoping disabled");
            return 0;
        }
        // Android 17: assignDisplayGroupLocked(LogicalDisplay); older trees: updateDisplayGroupLocked.
        String[] names = {"assignDisplayGroupLocked", "updateDisplayGroupLocked"};
        for (String name : names) {
            for (Method m : mapper.getDeclaredMethods()) {
                if (!m.getName().equals(name) || m.getParameterCount() != 1) continue;
                if (m.getParameterTypes()[0].getName().indexOf("LogicalDisplay") < 0) continue;
                boolean ok = hookMethod(m, chain -> {
                    List<Object> args = chain.getArgs();
                    Object d = args.isEmpty() ? null : args.get(0);
                    if (d != null) {
                        currentDisplay = d;
                        remember(d);
                        StageStatus.effect("displayContext");
                    }
                    return chain.proceed();
                });
                if (ok) {
                    log(Log.INFO, TAG, "context candidate: " + signature(m));
                    return 1;
                }
            }
        }
        log(Log.WARN, TAG, "no mapper context method found; name scoping unavailable");
        return 0;
    }

    // ---------------------------------------------------------------- hook #1 allocator

    private int hookDisplayGroupAllocator(ClassLoader cl) {
        Class<?> mapper = findClass(cl, "com.android.server.display.LogicalDisplayMapper");
        if (mapper == null) {
            log(Log.ERROR, TAG, "LogicalDisplayMapper not found");
            return 0;
        }

        Method six = null;
        Method four = null;
        for (Method m : mapper.getDeclaredMethods()) {
            if (!m.getName().equals("assignDisplayGroupIdLocked")) continue;
            if (m.getReturnType() != int.class) continue;
            Class<?>[] p = m.getParameterTypes();
            if (p.length == 6 && p[0] == boolean.class && p[1] == boolean.class
                    && p[2] == String.class && p[5] == int.class) {
                six = m;
            } else if (p.length == 4 && p[0] == boolean.class && p[1] == String.class
                    && p[2] == boolean.class && p[3] == Integer.class) {
                four = m;
            }
        }

        int hooked = 0;
        if (six != null) {
            final Method target = six;
            boolean ok = hookMethod(target, chain -> {
                if (!eligibleForFix()) {
                    return chain.proceed();
                }
                List<Object> args = chain.getArgs();
                Boolean own = args.size() > 1 && args.get(1) instanceof Boolean ? (Boolean) args.get(1) : null;
                Object nameObj = args.size() > 2 ? args.get(2) : null;
                String groupName = nameObj instanceof String ? (String) nameObj : null;
                int currentGroupId = args.size() > 5 && args.get(5) instanceof Number
                        ? ((Number) args.get(5)).intValue() : -1;
                boolean ownish = own != null && own && (groupName == null || groupName.isEmpty())
                        && currentGroupId == 0;
                if (!ownish && currentGroupId == 0 && eligibleForFix()) {
                    // OEM 版本不一定把 OWN_DISPLAY_GROUP 传到 deviceInfo.flags（本机实测
                    // 2048 建出来的 display 仍是 displayGroupId=0），于是 own 参数为 false。
                    // 名字以 dsh 开头的 display 一律当自己的抢一个新 group。
                    for (Object arg : args) {
                        if (arg == null) continue;
                        if (!arg.getClass().getName().endsWith("LogicalDisplay")) continue;
                        String nm = displayNameOf(arg);
                        if (looksLikeOurs(nm)) {
                            ownish = true;
                            logRate("fixname", Log.INFO, "allocator: own-by-name " + nm
                                    + " stuck in group 0, forcing new group", 0);
                            break;
                        }
                    }
                }
                if (ownish) {
                    Object[] fixed = new Object[args.size()];
                    for (int i = 0; i < fixed.length; i++) fixed[i] = args.get(i);
                    fixed[5] = Integer.valueOf(-1);
                    Object result = chain.proceed(fixed);
                    if (result instanceof Number) {
                        int gid = ((Number) result).intValue();
                        if (gid >= 0) OWN_GROUPS.add(gid);
                    }
                    logRate("fix", Log.INFO, "QPR allocator fix: forced decidedGroupId -1", 0);
                    StageStatus.effect("displayGroupAllocator");
                    return result;
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "mapper candidate: " + signature(target));
        }
        if (four != null) {
            boolean ok = hookMethod(four, chain -> {
                if (!eligibleForFix()) {
                    return chain.proceed();
                }
                List<Object> args = chain.getArgs();
                Boolean own = args.size() > 0 && args.get(0) instanceof Boolean ? (Boolean) args.get(0) : null;
                Object nameObj = args.size() > 1 ? args.get(1) : null;
                String groupName = nameObj instanceof String ? (String) nameObj : null;
                if (own != null && own && (groupName == null || groupName.isEmpty())) {
                    Object[] fixed = new Object[args.size()];
                    for (int i = 0; i < fixed.length; i++) fixed[i] = args.get(i);
                    fixed[1] = "dsh-virtual-group";
                    int result = ((Number) chain.proceed(fixed)).intValue();
                    if (result >= 0) OWN_GROUPS.add(result);
                    logRate("fix4", Log.INFO, "allocator fix: empty own display name -> group " + result, 0);
                    StageStatus.effect("displayGroupAllocator");
                    return Integer.valueOf(result);
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "mapper candidate (legacy): " + signature(four));
        }
        if (hooked == 0) {
            log(Log.WARN, TAG, "no assignDisplayGroupIdLocked signature matched (sdk="
                    + android.os.Build.VERSION.SDK_INT + ")");
        }
        return hooked;
    }

    /** Re-read the power group of every known own display (DisplayInfo can be stale early at boot). */
    private static void refreshOwnGroups() {
        for (Integer id : OWN_DISPLAYS) {
            int gid = infoGroupId(displayInfoOf(id));
            if (gid >= 0) OWN_GROUPS.add(gid);
        }
    }

    /** lite: always; release: only while the mapper is processing one of our displays. */
    private boolean eligibleForFix() {
        if (LITE) return true;
        Object d = currentDisplay;
        if (d == null) return false;
        String name = displayNameOf(d);
        if (looksLikeOurs(name)) {
            if (verbose) logRate("eligible", Log.INFO, "eligible display: " + name, 0);
            return true;
        }
        return false;
    }

    // ---------------------------------------------------------------- hook #5 shouldSleep

    private int hookDisplayContentSleep(ClassLoader cl) {
        Class<?> dc = findClass(cl, "com.android.server.wm.DisplayContent");
        if (dc == null) {
            log(Log.WARN, TAG, "DisplayContent unavailable");
            return 0;
        }
        Method getId = findMethod(dc, "getDisplayId");
        Field tmp = null;
        try {
            Field f = dc.getDeclaredField("mDisplayId");
            f.setAccessible(true);
            tmp = f;
        } catch (Throwable ignored) {
        }
        final Field idField = tmp;
        if (getId == null && idField == null) {
            log(Log.WARN, TAG, "DisplayContent display id not reachable");
            return 0;
        }

        int hooked = 0;
        for (Method m : dc.getDeclaredMethods()) {
            if (!m.getName().equals("shouldSleep") || m.getParameterCount() != 0) continue;
            if (m.getReturnType() != boolean.class) continue;
            boolean ok = hookMethod(m, chain -> {
                int did = -1;
                Object self = chain.getThisObject();
                if (getId != null) {
                    try {
                        Object v = getId.invoke(self);
                        if (v instanceof Number) did = ((Number) v).intValue();
                    } catch (Throwable ignored) {
                    }
                }
                if (did < 0 && idField != null) {
                    try {
                        did = idField.getInt(self);
                    } catch (Throwable ignored) {
                    }
                }
                boolean keepAwake = LITE ? did >= 1 : isOwnDisplay(did);
                if (keepAwake) {
                    if (isOwnDisplay(did) && !OWN_DISPLAYS.contains(did)) {
                        int gid = infoGroupId(displayInfoOf(did));
                        OWN_DISPLAYS.add(did);
                        if (gid >= 0) OWN_GROUPS.add(gid);
                        logRate("own2", Log.INFO, "own display registered by shouldSleep: id=" + did
                                + " group=" + gid, 0);
                    }
                    logRate("sleep" + did, Log.INFO, "shouldSleep -> false for display " + did, 0);
                    StageStatus.effect("displayContentSleep");
                    return Boolean.FALSE;
                }
                return chain.proceed();
            });
            if (ok) hooked++;
        }
        return hooked;
    }

    // ---------------------------------------------------------------- hook #6 display awake

    /**
     * 把虚拟屏在 WindowManager 里按「醒着」处理。
     *
     * 物理屏灭掉时，DisplayManagerService 会把默认 power group（groupId 0）里所有 display 的
     * DisplayInfo.state 置成 STATE_OFF；我们的虚拟屏因为拿不到独立 group 就落在 group 0 里，
     * 于是 DisplayContent 认为它不可见，ActivityRecord.visibleRequested 一直是 false，
     * 应用不绘制 → 桥拿不到首帧。这里在 DisplayContent.updateDisplayInfoLocked() 之后把
     * 我们自己那些 display 的 state 强行写回 STATE_ON（并把 mAwake 置 true），只影响 WM 的
     * 内存副本，不碰物理屏亮度，也不改 DMS 的电源状态。
     */
    private int hookDisplayAwake(ClassLoader cl) {
        Class<?> dc = findClass(cl, "com.android.server.wm.DisplayContent");
        Class<?> infoCls = findClass(cl, "android.view.DisplayInfo");
        if (dc == null || infoCls == null) {
            log(Log.WARN, TAG, "DisplayContent/DisplayInfo unavailable for awake hook");
            return 0;
        }
        Field infoField = null;
        for (Field f : dc.getDeclaredFields()) {
            if (f.getType() == infoCls) {
                f.setAccessible(true);
                infoField = f;
                break;
            }
        }
        if (infoField == null) {
            log(Log.WARN, TAG, "DisplayContent.mDisplayInfo field not found");
            return 0;
        }
        Field awakeField = null;
        for (Field f : dc.getDeclaredFields()) {
            if (f.getName().equals("mAwake") && f.getType() == boolean.class) {
                f.setAccessible(true);
                awakeField = f;
                break;
            }
        }
        Field stateField = null;
        for (Field f : infoCls.getFields()) {
            if (f.getName().equals("state") && f.getType() == int.class) {
                stateField = f;
                break;
            }
        }
        if (stateField == null) {
            log(Log.WARN, TAG, "DisplayInfo.state field not found");
            return 0;
        }
        final Field fi = infoField;
        final Field fa = awakeField;
        final Field fs = stateField;

        // 诊断：OEM 版本常把 updateDisplayInfoLocked 改名/换签名，先把带 DisplayInfo 的方法名打出来。
        StringBuilder names = new StringBuilder();
        for (Method m : dc.getDeclaredMethods()) {
            if (!m.getName().contains("DisplayInfo")) continue;
            names.append(m.getName()).append('/').append(m.getParameterCount()).append(' ');
        }
        log(Log.INFO, TAG, "DisplayContent DisplayInfo methods: " + names);

        int hooked = 0;
        for (Method m : dc.getDeclaredMethods()) {
            final String n = m.getName();
            final boolean isGetter = n.equals("getDisplayInfo") && m.getParameterCount() == 0
                    && infoCls.isAssignableFrom(m.getReturnType());
            final boolean isUpdate = n.contains("updateDisplayInfo");
            if (!isGetter && !isUpdate) continue;
            boolean ok = hookMethod(m, chain -> {
                Object result = chain.proceed();
                Object self = chain.getThisObject();
                int did = displayIdOfDisplayContent(self);
                boolean keep = LITE ? did >= 1 : isOwnDisplay(did);
                if (!keep) return result;
                try {
                    Object info = isGetter ? result : fi.get(self);
                    if (info != null && infoCls.isInstance(info)) {
                        fs.setInt(info, android.view.Display.STATE_ON);
                        if (fa != null) fa.setBoolean(self, true);
                        StageStatus.effect("displayAwake");
                    }
                } catch (Throwable ignored) {
                }
                if (!OWN_DISPLAYS.contains(did) && isOwnDisplay(did)) {
                    OWN_DISPLAYS.add(did);
                }
                logRate("awake" + did, Log.INFO, "forced display " + did + " awake in WM (" + n + ")", 30000L);
                return result;
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "awake candidate: " + signature(m));
        }
        return hooked;
    }

    /**
     * DisplayManagerService 这一层：应用进程（Settings 之类）读到的 DisplayInfo 来自这里，
     * 只有这里返回 STATE_ON，R 侧才会真的绘制到虚拟屏上。同时让 DisplayContent 忽略
     * 「Display-off」这类 sleep token，否则 task 还是会被标成不可见。
     */
    private int hookDisplayManagerInfo(ClassLoader cl) {
        Class<?> infoCls = findClass(cl, "android.view.DisplayInfo");
        if (infoCls == null) {
            log(Log.WARN, TAG, "DisplayInfo unavailable for DMS stage");
            return 0;
        }
        Field stateField = null;
        Field idField = null;
        for (Field f : infoCls.getFields()) {
            if (f.getName().equals("state") && f.getType() == int.class) stateField = f;
            if (f.getName().equals("displayId") && f.getType() == int.class) idField = f;
        }
        if (stateField == null || idField == null) {
            log(Log.WARN, TAG, "DisplayInfo.state/displayId not found");
            return 0;
        }
        final Field fs = stateField;
        final Field fi = idField;

        int hooked = 0;
        String[] classes = {
                "com.android.server.display.DisplayManagerService",
                "com.android.server.display.LogicalDisplayMapper",
        };
        for (String cn : classes) {
            Class<?> c = findClass(cl, cn);
            if (c == null) {
                log(Log.WARN, TAG, cn + " not found");
                continue;
            }
            StringBuilder names = new StringBuilder();
            for (Method m : c.getDeclaredMethods()) {
                if (!m.getName().toLowerCase().contains("displayinfo")) continue;
                names.append(m.getName()).append('/').append(m.getParameterCount()).append(' ');
            }
            log(Log.INFO, TAG, cn + " info methods: " + names);
            for (Method m : c.getDeclaredMethods()) {
                // Android 17 把入口改成了 getDisplayInfoInternal(int,…)，这里按前缀匹配。
                if (!m.getName().startsWith("getDisplayInfo")) continue;
                if (!infoCls.isAssignableFrom(m.getReturnType())) continue;
                boolean hasIntArg = false;
                for (Class<?> pt : m.getParameterTypes()) if (pt == int.class) hasIntArg = true;
                if (!hasIntArg) continue;
                boolean ok = hookMethod(m, chain -> {
                    Object r = chain.proceed();
                    if (r == null || !infoCls.isInstance(r)) return r;
                    try {
                        int did = fi.getInt(r);
                        if (did >= 1 && (LITE || isOwnDisplay(did))) {
                            fs.setInt(r, android.view.Display.STATE_ON);
                            logRate("dms" + did, Log.INFO, "DMS getDisplayInfo -> STATE_ON for display " + did, 30000L);
                            StageStatus.effect("displayManagerInfo");
                        }
                    } catch (Throwable ignored) {
                    }
                    return r;
                });
                if (ok) hooked++;
                log(Log.INFO, TAG, "dms candidate: " + signature(m));
            }
        }

        // DisplayContent.applySleepTokens(boolean)：系统灭屏时会给所有 display 挂 Display-off
        // token 并把对应 task 标成不可见；自己的 display 直接跳过这一步。
        Class<?> dc = findClass(cl, "com.android.server.wm.DisplayContent");
        if (dc != null) {
            for (Method m : dc.getDeclaredMethods()) {
                if (!m.getName().equals("applySleepTokens") || m.getParameterCount() != 1) continue;
                if (m.getParameterTypes()[0] != boolean.class) continue;
                if (m.getReturnType() != void.class) continue;
                boolean ok = hookMethod(m, chain -> {
                    Object self = chain.getThisObject();
                    int did = displayIdOfDisplayContent(self);
                    if (LITE ? did >= 1 : isOwnDisplay(did)) {
                        logRate("sleeptok" + did, Log.INFO, "applySleepTokens skipped for display " + did, 30000L);
                        StageStatus.effect("displayManagerInfo");
                        return null;
                    }
                    return chain.proceed();
                });
                if (ok) hooked++;
                log(Log.INFO, TAG, "sleeptoken candidate: " + signature(m));
            }
        }
        return hooked;
    }

    private static int displayIdOfDisplayContent(Object displayContent) {
        Object v = call(displayContent, "getDisplayId");
        if (v instanceof Number) return ((Number) v).intValue();
        try {
            Field f = displayContent.getClass().getDeclaredField("mDisplayId");
            f.setAccessible(true);
            return f.getInt(displayContent);
        } catch (Throwable ignored) {
        }
        return -1;
    }

    // ---------------------------------------------------------------- hook #2 PMS guards (release)

    private int hookPowerGroupGuards(ClassLoader cl) {
        Class<?> pms = findClass(cl, "com.android.server.power.PowerManagerService");
        Class<?> pg = findClass(cl, "com.android.server.power.PowerGroup");
        if (pms == null) {
            log(Log.WARN, TAG, "PowerManagerService unavailable");
            return 0;
        }
        if (pg == null) {
            log(Log.INFO, TAG, "PowerGroup absent (sdk=" + android.os.Build.VERSION.SDK_INT
                    + "), PMS guards skipped");
            return 0;
        }

        Field groupIdField = null;
        for (Field cand : pg.getDeclaredFields()) {
            String n = cand.getName().toLowerCase();
            if (cand.getType() == int.class && n.contains("groupid")) {
                cand.setAccessible(true);
                groupIdField = cand;
            }
        }
        final Field gidField = groupIdField;

        int hooked = 0;
        for (Method m : pms.getDeclaredMethods()) {
            final String name = m.getName();
            if (!name.equals("sleepPowerGroupLocked") && !name.equals("dozePowerGroupLocked")) continue;
            final Class<?> returnType = m.getReturnType();
            boolean ok = hookMethod(m, chain -> {
                List<Object> args = chain.getArgs();
                Object first = args.isEmpty() ? null : args.get(0);
                int groupId = -1;
                if (first instanceof Number) {
                    groupId = ((Number) first).intValue();
                } else if (first != null && gidField != null) {
                    try {
                        groupId = gidField.getInt(first);
                    } catch (Throwable ignored) {
                    }
                }
                if (OWN_GROUPS.isEmpty()) {
                    refreshOwnGroups();
                }
                // lite: keep every non-default group awake (personal build, minimal policy).
                // release: only the group that actually contains one of our displays.
                boolean keep = LITE ? groupId >= 1 : (!OWN_GROUPS.isEmpty() && OWN_GROUPS.contains(groupId));
                if (keep) {
                    logRate(name, Log.INFO, name + " skipped for group " + groupId, 30000L);
                    StageStatus.effect("powerGroupGuards");
                    return returnType == boolean.class ? Boolean.FALSE : null;
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "power candidate: " + signature(m));
        }
        return hooked;
    }

    // ------------------------------------------------- hook #2b group-added wake-up

    /**
     * Adding a display group wakes the whole device:
     *   "Waking up from Dozing (uid=1000, reason=WAKE_REASON_DISPLAY_GROUP_ADDED, details=groupId: 1)".
     * A virtual display with OWN_DISPLAY_GROUP always lands in a fresh group, so starting the
     * screen on a locked phone turned the panel back on - the display stayed black *and* the
     * phone lit up. Swallow exactly that wake-up reason and leave every other wake alone.
     */
    private int hookGroupAddedWakeUp(ClassLoader cl) {
        Class<?> pms = findClass(cl, "com.android.server.power.PowerManagerService");
        if (pms == null) {
            log(Log.WARN, TAG, "PowerManagerService unavailable for group-wake");
            return 0;
        }
        StringBuilder inventory = new StringBuilder();
        int hooked = 0;
        for (Method m : pms.getDeclaredMethods()) {
            final String name = m.getName();
            // Log every wake-related entry point once, so the real A17 names are in the trace
            // instead of being guessed at.
            if (name.toLowerCase().contains("wakeup") || name.contains("WakeUp")) {
                inventory.append(name).append('/').append(m.getParameterCount()).append(' ');
            }
            final boolean groupWake = name.toLowerCase().contains("wakeupdisplaygroups")
                    || name.toLowerCase().contains("wakeupfromforcedisplaysleep");
            if (!groupWake && !name.contains("wakeUp") && !name.contains("WakeUp")) continue;
            final Class<?> rt = m.getReturnType();
            boolean ok = hookMethod(m, chain -> {
                if (!sysPropBoolDefault("persist.sys.dshstage.groupwake", false)) return chain.proceed();
                if (groupWake) {
                    // A17 hands us the virtual display's fresh power group here right after the
                    // display is created; letting it through wakes the whole device.
                    StringBuilder dump = new StringBuilder();
                    boolean ours = false;
                    if (OWN_GROUPS.isEmpty()) {
                        try {
                            refreshOwnGroups();
                        } catch (Throwable ignored) {
                        }
                    }
                    for (Object a : chain.getArgs()) {
                        dump.append(a).append('|');
                        if (a instanceof Number && isOurGroup(((Number) a).intValue())) ours = true;
                        if (a instanceof int[]) {
                            for (int v : (int[]) a) {
                                dump.append(v).append(',');
                                if (isOurGroup(v)) ours = true;
                            }
                        }
                    }
                    if (ours) {
                        logRate("groupwake", Log.INFO, name + " suppressed: " + dump, 5000L);
                        StageStatus.effect("groupAddedWake");
                        return rt == boolean.class ? Boolean.FALSE
                                : (rt == int.class ? Integer.valueOf(0) : null);
                    }
                }
                for (Object a : chain.getArgs()) {
                    if (a instanceof String && ((String) a).contains("DISPLAY_GROUP_ADDED")) {
                        logRate("groupwake", Log.INFO, name + " suppressed: " + a, 5000L);
                        StageStatus.effect("groupAddedWake");
                        return rt == boolean.class ? Boolean.FALSE : null;
                    }
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "group-wake candidate: " + signature(m));
        }
        log(Log.INFO, TAG, "PMS wake inventory: " + inventory);

        // The wake-up actually comes from here (trace 2026-12-14 01:53:40):
        //   onPowerGroupEventLocked: userActivityNoUpdateLocked.  groupId = 1
        //   Waking up from Dozing (reason=WAKE_REASON_DISPLAY_GROUP_ADDED, details=groupId: 1)
        // Swallowing the group event for our own group keeps the panel dark.
        for (Method m : pms.getDeclaredMethods()) {
            if (!m.getName().equals("onPowerGroupEventLocked")) continue;
            boolean ok = hookMethod(m, chain -> {
                if (!sysPropBoolDefault("persist.sys.dshstage.groupwake", false)) return chain.proceed();
                StringBuilder dump = new StringBuilder();
                boolean ours = false;
                for (Object a : chain.getArgs()) {
                    dump.append(a).append('|');
                    if (a instanceof Number && isOurGroup(((Number) a).intValue())) ours = true;
                    if (a instanceof int[]) {
                        for (int v : (int[]) a) {
                            dump.append(v).append(',');
                            if (isOurGroup(v)) ours = true;
                        }
                    }
                }
                if (!ours) return chain.proceed();
                logRate("groupwake", Log.INFO, "onPowerGroupEventLocked swallowed: " + dump, 5000L);
                StageStatus.effect("groupAddedWake");
                return null;
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "group-event candidate: " + signature(m));
        }
        return hooked;
    }

    /** True when a power-group id belongs to one of our virtual displays. */
    /**
     * Power group ids are small (0 = physical panel, a handful above it). Anything bigger is
     * an event time, a uid or a duration that happens to sit in the same argument list, and
     * treating those as group ids once made the panel's own wake-up get swallowed - the power
     * key looked dead. Only a real id from the group table counts.
     */
    private static boolean isOurGroup(int candidate) {
        if (candidate <= 0 || candidate > 32) return false;
        return OWN_GROUPS.contains(candidate);
    }

    // ---------------------------------------------------------------- launch pin

    /** ActivityOptions bundle key understood by ActivityOptions.fromBundle(). */
    private static final String KEY_LAUNCH_DISPLAY_ID = "android.activity.launchDisplayId";

    private static volatile Method activityRecordForToken;
    private static volatile Method activityRecordGetDisplayId;

    /**
     * Cross-app launches started from a dsh-go virtual display (for example a payment page
     * opened by a shopping app) end up on the default display, because ActivityStarter falls
     * back to the default TaskDisplayArea unless the caller supplied a launch display.
     *
     * Pin them: whenever startActivityAsUser() is called with a caller token that lives on one
     * of our virtual displays, inject ActivityOptions launchDisplayId so the target task is
     * started (or moved) on that same display.
     */
    private int hookActivityLaunchPin(ClassLoader cl) {
        Class<?> atms = findClass(cl, "com.android.server.wm.ActivityTaskManagerService");
        Class<?> record = findClass(cl, "com.android.server.wm.ActivityRecord");
        if (atms == null || record == null) {
            log(Log.WARN, TAG, "launch pin: ActivityTaskManagerService unavailable");
            return 0;
        }
        try {
            Method forToken = record.getDeclaredMethod("forToken", IBinder.class);
            forToken.setAccessible(true);
            activityRecordForToken = forToken;
            Method getDisplayId = record.getDeclaredMethod("getDisplayId");
            getDisplayId.setAccessible(true);
            activityRecordGetDisplayId = getDisplayId;
        } catch (Throwable t) {
            log(Log.WARN, TAG, "launch pin: ActivityRecord access failed: " + t);
            return 0;
        }

        int hooked = 0;
        for (Method m : atms.getDeclaredMethods()) {
            if (!m.getName().startsWith("startActivity")) continue;
            Class<?>[] ps = m.getParameterTypes();
            int tokenIdx = -1;
            int bundleIdx = -1;
            int intentIdx = -1;
            for (int i = 0; i < ps.length; i++) {
                if (ps[i] == IBinder.class && tokenIdx < 0) tokenIdx = i;
                else if (ps[i] == Bundle.class && bundleIdx < 0) bundleIdx = i;
                else if (ps[i] == Intent.class && intentIdx < 0) intentIdx = i;
            }
            if (tokenIdx < 0 || bundleIdx < 0 || intentIdx < 0) continue;
            final int ti = tokenIdx;
            final int bi = bundleIdx;
            final int ii = intentIdx;
            boolean ok = hookMethod(m, chain -> {
                try {
                    if (sysPropBoolDefault("persist.sys.dshstage.pinlaunch", true)) {
                        List<Object> args = chain.getArgs();
                        int displayId = sourceDisplayId(args.get(ti));
                        if (displayId <= 0) {
                            Object intent = args.get(ii);
                            if (intent instanceof Intent) {
                                ComponentName cn = ((Intent) intent).getComponent();
                                if (cn != null && cn.getPackageName() != null
                                        && (cn.getPackageName().contains("multiapp")
                                            || cn.getPackageName().contains("resolver")
                                            || cn.getPackageName().contains("intentresolver"))) {
                                    logRate("chooser", Log.INFO,
                                            "chooser start tokenless -> recent=" + recentOwnDisplay()
                                                    + " cmp=" + cn.flattenToShortString(), 3000L);
                                }
                            }
                        }
                        if (displayId > 0 && isOwnDisplay(displayId)) {
                            rememberOwnDisplay(displayId);
                        } else if (displayId <= 0) {
                            // Only token-less *chooser* launches are re-pinned; a normal launch
                            // from the main screen (launcher icon, share sheet from user apps)
                            // must stay where the user tapped it.
                            if (chooserIntent(args.get(ii)) && recentlyUsedOwnDisplay()) {
                                displayId = recentOwnDisplay();
                            }
                        }
                        if (displayId > 0 && isOwnDisplay(displayId)) {
                            Object[] copy = args.toArray(new Object[0]);
                            Bundle bundle = args.get(bi) instanceof Bundle
                                    ? (Bundle) args.get(bi) : new Bundle();
                            bundle.putInt(KEY_LAUNCH_DISPLAY_ID, displayId);
                            copy[bi] = bundle;
                            logRate("pin", Log.INFO, "pin launch -> display " + displayId, 5000L);
                            StageStatus.effect("activityLaunchPin");
                            return chain.proceed(copy);
                        }
                    }
                } catch (Throwable ignored) {
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "launch pin candidate: " + signature(m));
        }
        try {
            hooked += hookActivityStarter(cl);
        } catch (Throwable t) {
            log(Log.WARN, TAG, "starter pin failed: " + t);
        }
        return hooked;
    }

    private static java.lang.reflect.Field asThisAtms;
    private static java.lang.reflect.Field asPreferredTda;
    private static java.lang.reflect.Field asLaunchParams;
    private static java.lang.reflect.Field lpPreferredTda;
    private static java.lang.reflect.Field asRootWindowContainer;
    private static java.lang.reflect.Method rwcGetDisplayContent2;
    private static java.lang.reflect.Method dcGetDefaultTda;
    private static java.lang.reflect.Field asStartActivity;
    private static java.lang.reflect.Field asIntent;
    private static java.lang.reflect.Field recordInfo;

    private static boolean starterRefs;

    private void resolveStarterRefs(ClassLoader cl) {
        if (starterRefs) return;
        starterRefs = true;
        try {
            Class<?> starter = Class.forName("com.android.server.wm.ActivityStarter", false, cl);
            for (String n : new String[]{"mPreferredTaskDisplayArea"}) {
                asPreferredTda = starter.getDeclaredField(n);
                asPreferredTda.setAccessible(true);
            }
            asLaunchParams = starter.getDeclaredField("mLaunchParams");
            asLaunchParams.setAccessible(true);
            asRootWindowContainer = starter.getDeclaredField("mRootWindowContainer");
            asRootWindowContainer.setAccessible(true);
            asStartActivity = starter.getDeclaredField("mStartActivity");
            asStartActivity.setAccessible(true);
            asIntent = starter.getDeclaredField("mIntent");
            asIntent.setAccessible(true);

            Class<?> lp = asLaunchParams.getType();
            lpPreferredTda = lp.getDeclaredField("mPreferredTaskDisplayArea");
            lpPreferredTda.setAccessible(true);

            Class<?> rwc = asRootWindowContainer.getType();
            rwcGetDisplayContent2 = rwc.getDeclaredMethod("getDisplayContent", int.class);
            rwcGetDisplayContent2.setAccessible(true);

            Class<?> dc = Class.forName("com.android.server.wm.DisplayContent", false, cl);
            dcGetDefaultTda = dc.getDeclaredMethod("getDefaultTaskDisplayArea");
            dcGetDefaultTda.setAccessible(true);

            Class<?> record = Class.forName("com.android.server.wm.ActivityRecord", false, cl);
            recordInfo = record.getDeclaredField("info");
            recordInfo.setAccessible(true);
        } catch (Throwable t) {
            log(Log.WARN, TAG, "starter refs: " + t);
        }
    }

    /**
     * Token-less internal launches (OPPO's multi-app chooser is started by system_server on behalf
     * of an app that lives on our display) never reach ActivityTaskManagerService.startActivity*,
     * so pin them one level down, in ActivityStarter.startActivityInner().
     */
    private int hookActivityStarter(ClassLoader cl) {
        Class<?> starter = findClass(cl, "com.android.server.wm.ActivityStarter");
        if (starter == null) return 0;
        resolveStarterRefs(cl);

        int hooked = 0;
        for (Method m : starter.getDeclaredMethods()) {
            if (!m.getName().equals("startActivityInner")) continue;
            boolean ok = hookMethod(m, chain -> {
                try {
                    if (sysPropBoolDefault("persist.sys.dshstage.pinlaunch", true)) {
                        int displayId = recentOwnDisplay();
                        String pkg = starterPackage(chain.getThisObject());
                        if (displayId > 0 && pkg != null && PIN_PACKAGES.contains(pkg)) {
                            Object rwc = asRootWindowContainer.get(chain.getThisObject());
                            if (rwc != null) {
                                Object dc = rwcGetDisplayContent2.invoke(rwc, displayId);
                                if (dc != null) {
                                    Object tda = dcGetDefaultTda.invoke(dc);
                                    if (tda != null) {
                                        asPreferredTda.set(chain.getThisObject(), tda);
                                        Object lp = asLaunchParams.get(chain.getThisObject());
                                        if (lp != null) lpPreferredTda.set(lp, tda);
                                        logRate("starterpin", Log.INFO,
                                                "starter pin " + pkg + " -> display " + displayId,
                                                3000L);
                                        StageStatus.effect("activityLaunchPin");
                                    }
                                }
                            }
                        }
                    }
                } catch (Throwable ignored) {
                }
                return chain.proceed();
            });
            if (ok) hooked++;
            log(Log.INFO, TAG, "starter pin candidate: " + signature(m));
        }
        return hooked;
    }

    private static final java.util.Set<String> PIN_PACKAGES = new java.util.HashSet<>(
            java.util.Arrays.asList("com.oplus.multiapp", "com.android.intentresolver",
                    "com.android.internal.app", "com.coloros.multiapp"));

    private static String starterPackage(Object starter) {
        try {
            Object rec = asStartActivity.get(starter);
            if (rec == null) return null;
            Object info = recordInfo.get(rec);
            if (info == null) return null;
            java.lang.reflect.Field f = info.getClass().getField("packageName");
            Object pkg = f.get(info);
            return pkg instanceof String ? (String) pkg : null;
        } catch (Throwable t) {
            return null;
        }
    }

    private static int sourceDisplayId(Object token) {
        if (!(token instanceof IBinder) || activityRecordForToken == null
                || activityRecordGetDisplayId == null) {
            return -1;
        }
        try {
            Object rec = activityRecordForToken.invoke(null, token);
            if (rec == null) return -1;
            Object id = activityRecordGetDisplayId.invoke(rec);
            return id instanceof Integer ? (Integer) id : -1;
        } catch (Throwable t) {
            return -1;
        }
    }

    /** True when the launch is the multi-app / resolver chooser (OPPO 应用分身). */
    private static boolean chooserIntent(Object intent) {
        if (!(intent instanceof Intent)) return false;
        Intent i = (Intent) intent;
        ComponentName cn = i.getComponent();
        String pkg = cn != null ? cn.getPackageName() : i.getPackage();
        if (pkg == null) return false;
        if (pkg.contains("multiapp") || pkg.contains("intentresolver")) return true;
        return "com.android.internal.app".equals(pkg);
    }

    /** The last dsh display was used within the last three minutes. */
    private static boolean recentlyUsedOwnDisplay() {
        return System.currentTimeMillis() - lastOwnDisplayAt < 3 * 60 * 1000L
                && lastOwnDisplayId > 0 && isOwnDisplay(lastOwnDisplayId);
    }

    // ---------------------------------------------------------------- last display in use

    private static volatile int lastOwnDisplayId;
    private static volatile long lastOwnDisplayAt;

    /** Remembers the dsh display that launched something, used for token-less launches. */
    private static void rememberOwnDisplay(int displayId) {
        lastOwnDisplayId = displayId;
        lastOwnDisplayAt = System.currentTimeMillis();
    }

    private static int recentOwnDisplay() {
        if (System.currentTimeMillis() - lastOwnDisplayAt > 30 * 60 * 1000L) return -1;
        int id = lastOwnDisplayId;
        return id > 0 && isOwnDisplay(id) ? id : -1;
    }

    private static boolean sysPropBoolDefault(String key, boolean def) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Object v = sp.getMethod("getBoolean", String.class, boolean.class)
                    .invoke(null, key, def);
            return v instanceof Boolean ? (Boolean) v : def;
        } catch (Throwable t) {
            return def;
        }
    }
}
