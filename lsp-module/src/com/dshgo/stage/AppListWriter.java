package com.dshgo.stage;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Writes the launcher-visible app list (package name + real label + icon PNG) from inside
 * system_server, so both phone bridges (DSH Go app channel and the KernelSU helper) can read
 * it with plain root file access. No extra helper binary, no extra APK.
 *
 * Output:
 *   /data/system/dsh-stage/applist.json       {"ok":true,"count":N,"generated":ms,"apps":[{"pkg","label"}]}
 *   /data/system/dsh-stage/icons/&lt;pkg&gt;.png   96x96 ARGB PNG
 *
 * Refresh triggers: first boot, ACTION_PACKAGE_ADDED/REMOVED/CHANGED, and the explicit
 * broadcast com.dshgo.stage.REFRESH_APPLIST.
 */
final class AppListWriter {

    private static final String TAG = "DSHStage";
    static final String DIR = "/data/system/dsh-stage";
    static final String JSON_FILE = DIR + "/applist.json";
    static final String ICON_DIR = DIR + "/icons";
    static final String REFRESH_ACTION = "com.dshgo.stage.REFRESH_APPLIST";

    private static volatile boolean started = false;
    /** True while the boot pass runs: a too-small snapshot then means "PMS not ready yet". */
    private static volatile boolean bootPass = false;
    private static volatile boolean generating = false;

    private AppListWriter() {
    }

    static void start() {
        if (started) {
            return;
        }
        started = true;
        Thread boot = new Thread(AppListWriter::boot, "dsh-applist-boot");
        boot.setDaemon(true);
        boot.start();
    }

    private static void boot() {
        Context context = waitForContext();
        if (context == null) {
            Log.w(TAG, "applist: system context unavailable, giving up");
            return;
        }
        // At boot the package manager is not finished scanning yet: a first pass here sees
        // only a handful of apps. Regenerate until the list looks complete (or give up after
        // a minute) instead of freezing that early snapshot.
        bootPass = true;
        try {
            int best = 0;
            long deadline = System.currentTimeMillis() + 60_000L;
            while (System.currentTimeMillis() < deadline) {
                int count = generate(context);
                best = Math.max(best, count);
                if (count >= 30) break;
                try {
                    Thread.sleep(3_000L);
                } catch (InterruptedException ignored) {
                    break;
                }
            }
            Log.i(TAG, "applist: boot pass done, best=" + best);
        } catch (Throwable t) {
            Log.w(TAG, "applist: first generate failed: " + t);
        } finally {
            bootPass = false;
        }
        BroadcastReceiver trigger = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                Thread worker = new Thread(() -> {
                    try {
                        generate(ctx);
                    } catch (Throwable t) {
                        Log.w(TAG, "applist: refresh failed: " + t);
                    }
                }, "dsh-applist-refresh");
                worker.setDaemon(true);
                worker.start();
            }
        };
        try {
            // Explicit refresh: no data scheme, otherwise the filter only matches data URIs.
            context.registerReceiver(trigger, new IntentFilter(REFRESH_ACTION), 2 /* RECEIVER_EXPORTED */);
            Log.i(TAG, "applist: explicit refresh receiver installed");
        } catch (Throwable t) {
            Log.w(TAG, "applist: explicit receiver failed: " + t);
        }
        try {
            IntentFilter bootFilter = new IntentFilter(Intent.ACTION_BOOT_COMPLETED);
            bootFilter.addAction(Intent.ACTION_USER_UNLOCKED);
            context.registerReceiver(trigger, bootFilter, 2 /* RECEIVER_EXPORTED */);
            Log.i(TAG, "applist: boot/unlock receiver installed");
        } catch (Throwable t) {
            Log.w(TAG, "applist: boot receiver failed: " + t);
        }
        try {
            // Package changes carry a package: data URI.
            IntentFilter pkgFilter = new IntentFilter(Intent.ACTION_PACKAGE_ADDED);
            pkgFilter.addAction(Intent.ACTION_PACKAGE_REMOVED);
            pkgFilter.addAction(Intent.ACTION_PACKAGE_CHANGED);
            pkgFilter.addDataScheme("package");
            context.registerReceiver(trigger, pkgFilter, 2 /* RECEIVER_EXPORTED */);
            Log.i(TAG, "applist: package receiver installed");
        } catch (Throwable t) {
            Log.w(TAG, "applist: package receiver failed: " + t);
        }
    }

    /** ActivityThread.systemMain() publishes mSystemContext a little after the module loads. */
    static Context waitForContext() {
        for (int i = 0; i < 180; i++) {
            try {
                Class<?> atClass = Class.forName("android.app.ActivityThread");
                Method current = atClass.getDeclaredMethod("currentActivityThread");
                current.setAccessible(true);
                Object thread = current.invoke(null);
                if (thread != null) {
                    Method getSystemContext = atClass.getDeclaredMethod("getSystemContext");
                    getSystemContext.setAccessible(true);
                    Context context = (Context) getSystemContext.invoke(thread);
                    if (context != null && context.getPackageManager() != null) {
                        return context;
                    }
                }
            } catch (Throwable ignored) {
                // not ready yet
            }
            try {
                Thread.sleep(1000L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return null;
            }
        }
        return null;
    }

    static int generate(Context context) {
        if (generating) {
            return 0;
        }
        generating = true;
        try {
            long startedAt = System.currentTimeMillis();
            File dir = new File(DIR);
            if (!dir.exists() && !dir.mkdirs()) {
                Log.w(TAG, "applist: cannot create " + DIR);
                return 0;
            }
            File iconDir = new File(ICON_DIR);
            if (!iconDir.exists() && !iconDir.mkdirs()) {
                Log.w(TAG, "applist: cannot create " + ICON_DIR);
                return 0;
            }

            PackageManager pm = context.getPackageManager();
            Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> resolved = pm.queryIntentActivities(launcher, 0);
            List<Entry> entries = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (ResolveInfo info : resolved) {
                if (info == null || info.activityInfo == null || info.activityInfo.packageName == null) {
                    continue;
                }
                String pkg = info.activityInfo.packageName;
                if (!seen.add(pkg)) {
                    continue;
                }
                CharSequence label = info.loadLabel(pm);
                String text = label == null ? pkg : label.toString().trim();
                if (text.isEmpty()) {
                    text = pkg;
                }
                entries.add(new Entry(pkg, text));
                if (iconsEnabled()) {
                    writeIcon(pm, info, new File(iconDir, pkg + ".png"));
                }
            }
            Collections.sort(entries, Comparator
                    .comparing((Entry entry) -> entry.label)
                    .thenComparing(entry -> entry.pkg));

            StringBuilder json = new StringBuilder(16384);
            json.append("{\"ok\":true,\"count\":").append(entries.size())
                    .append(",\"generated\":").append(System.currentTimeMillis())
                    .append(",\"apps\":[");
            for (int i = 0; i < entries.size(); i++) {
                Entry entry = entries.get(i);
                if (i > 0) {
                    json.append(',');
                }
                json.append("{\"pkg\":\"").append(escape(entry.pkg))
                        .append("\",\"label\":\"").append(escape(entry.label)).append("\"}");
            }
            json.append("]}");

            if (bootPass && entries.size() < 30) {
                Log.i(TAG, "applist: boot pass saw only " + entries.size() + " apps, keeping previous file");
                return entries.size();
            }
            write(new File(JSON_FILE), json.toString().getBytes("UTF-8"));
            Log.i(TAG, "applist: wrote " + entries.size() + " apps in " + (System.currentTimeMillis() - startedAt) + "ms");
            return entries.size();
        } catch (Throwable t) {
            Log.w(TAG, "applist: generate failed: " + t);
            return 0;
        } finally {
            generating = false;
        }
    }

    /**
     * Icon generation is OFF by default and must stay that way inside system_server.
     *
     * On ColorOS (PLZ110, Android 17) `info.loadIcon(pm)` goes through
     * `android.app.UxIconLoadHelper.getDrawable` -> `OplusUXIconLoaderImpl.buildAdaptiveIconDrawable`
     * -> `android.graphics.Path.<init>` -> `SkPathGlue::init_Path`, which SEGVs:
     *   signal 11 (SIGSEGV), fault addr 0x90, thread "dsh-applist-boo" >>> system_server <<<
     * (tombstone_16, 2026-12-14 01:43). A native crash kills the whole system_server, so
     * LSPosed counted the repeated crash as unstable and entered safe mode, after which no
     * module loads at all. `persist.sys.dshstage.icons=1` re-enables it at your own risk.
     */
    private static boolean iconsEnabled() {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Object value = sp.getMethod("get", String.class, String.class)
                    .invoke(null, "persist.sys.dshstage.icons", "0");
            return "1".equals(value);
        } catch (Throwable t) {
            return false;
        }
    }

    private static void writeIcon(PackageManager pm, ResolveInfo info, File target) {
        try {
            Drawable drawable = info.loadIcon(pm);
            Bitmap bitmap = null;
            if (drawable instanceof BitmapDrawable) {
                bitmap = ((BitmapDrawable) drawable).getBitmap();
            }
            if (bitmap == null || bitmap.getWidth() <= 0 || bitmap.getHeight() <= 0) {
                bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                canvas.drawColor(0x00000000);
                if (drawable != null) {
                    drawable.setBounds(0, 0, 96, 96);
                    drawable.draw(canvas);
                }
            } else if (bitmap.getWidth() != 96 || bitmap.getHeight() != 96) {
                bitmap = Bitmap.createScaledBitmap(bitmap, 96, 96, true);
            }
            byte[] png = toPng(bitmap);
            if (png == null) {
                return;
            }
            write(target, png);
        } catch (Throwable t) {
            Log.w(TAG, "applist: icon failed for " + info.activityInfo.packageName + ": " + t);
        }
    }

    private static byte[] toPng(Bitmap bitmap) {
        try {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream(4096);
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                return null;
            }
            return out.toByteArray();
        } catch (Throwable t) {
            return null;
        }
    }

    private static void write(File target, byte[] bytes) {
        File dir = target.getParentFile();
        if (dir != null && !dir.exists()) {
            dir.mkdirs();
        }
        // Temp file + rename: truncate-then-write let readers see a half-written JSON and
        // report a truncated app list (a few entries) while the module was refreshing.
        File tmp = new File(dir, target.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
            out.getFD().sync();
        } catch (Throwable t) {
            Log.w(TAG, "applist: write failed " + tmp + ": " + t);
            return;
        }
        if (!tmp.renameTo(target)) {
            target.delete();
            if (!tmp.renameTo(target)) {
                Log.w(TAG, "applist: rename failed " + tmp + " -> " + target);
                return;
            }
        }
        // Root shells (both bridges) read these; system_server owns them.
        target.setReadable(true, false);
    }

    private static String escape(String value) {
        StringBuilder out = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
            }
        }
        return out.toString();
    }

    private static final class Entry {
        final String pkg;
        final String label;

        Entry(String pkg, String label) {
            this.pkg = pkg;
            this.label = label;
        }
    }
}
