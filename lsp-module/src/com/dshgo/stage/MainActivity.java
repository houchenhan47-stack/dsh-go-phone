package com.dshgo.stage;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * Module UI: shows whether the virtual-display keep-alive is taking effect overall, and the
 * live status of every individual hook (mounted / triggered / effective).
 *
 * Data comes from system_server (StageStatus): live when the broadcast channel answers,
 * otherwise from the hooks.json file (direct read, then su cat as fallback).
 */
public class MainActivity extends Activity {

    private static final String ACTION_REQUEST = "com.dshgo.stage.REQUEST_STATUS";
    private static final String ACTION_STATUS = "com.dshgo.stage.STATUS";
    private static final String EXTRA_JSON = "json";
    private static final String[] CANDIDATES = {
            "/data/system/dsh-stage/hooks.json",
            "/sdcard/Android/data/com.dshgo.stage/files/hooks.json",
    };
    private static final long POLL_MS = 2000L;

    // ---- palette (deep teal + mint, matching the new icon) ----
    private static final int BG_TOP = 0xFF0B1514;
    private static final int BG_BOTTOM = 0xFF0E1B18;
    private static final int CARD = 0xFF13211E;
    private static final int CARD_HI = 0xFF172926;
    private static final int EDGE = 0xFF223632;
    private static final int TRACK = 0xFF1B2E2A;
    private static final int MINT = 0xFF46D69B;
    private static final int GOLD = 0xFFF0C25A;
    private static final int BLUE = 0xFF6FB6F2;
    private static final int RED = 0xFFF06A6A;
    private static final int TEXT = 0xFFEAF4EF;
    private static final int DIM = 0xFF93A8A1;
    private static final int MUTE = 0xFF5E716C;

    private static final class HookData {
        String name = "";
        boolean installed;
        boolean error;
        String message = "";
        long invoked;
        long effect;
        long lastInvokedAt;
        long lastEffectAt;
    }

    private static final class StageData {
        String key = "";
        String label = "";
        String desc = "";
        String message = "";
        boolean skipped;
        boolean error;
        int hooked = -1;
        long invoked;
        long effect;
        long lastInvokedAt;
        long lastEffectAt;
        final List<HookData> hooks = new ArrayList<>();
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private LinearLayout root;
    private LinearLayout content;
    private ScrollView scroll;
    private TextView headerSub;
    private TextView refreshLabel;
    private ImageView iconView;

    private String lastJson;
    private boolean hasData;
    private boolean rendered;
    private long lastAppliedAt;
    private volatile long lastBroadcastAt;
    private volatile String lastSource = "";
    private long lastSuAt;
    private volatile boolean suDenied;
    private boolean resumed;
    private boolean fetching;
    private String versionName = "";
    private String variant = "";

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (!resumed) return;
            fetch();
            handler.postDelayed(this, POLL_MS);
        }
    };

    private final BroadcastReceiver statusReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String json = intent.getStringExtra(EXTRA_JSON);
            if (json == null || json.isEmpty()) return;
            long now = System.currentTimeMillis();
            lastBroadcastAt = now;
            lastSource = "system_server 广播";
            apply(json);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarContrastEnforced(false);
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionName = pi.versionName == null ? "" : pi.versionName;
        } catch (Throwable ignored) {
        }
        buildFrame();
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                getWindow().getInsetsController().setSystemBarsAppearance(0,
                        android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } catch (Throwable ignored) {
        }
        updateSubtitle();
        render(null, "");
    }

    private void buildFrame() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{BG_TOP, BG_BOTTOM});
        root.setBackground(bg);
        root.setClipToPadding(false);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(0, bars.top, 0, bars.bottom);
            return insets;
        });

        // header
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(18), dp(14), dp(18), dp(10));

        iconView = new ImageView(this);
        try {
            iconView.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));
        } catch (Throwable ignored) {
        }
        LinearLayout.LayoutParams iconLp = new LinearLayout.LayoutParams(dp(40), dp(40));
        iconLp.rightMargin = dp(12);
        header.addView(iconView, iconLp);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        TextView title = text("虚拟屏保活", 20, TEXT, true);
        titles.addView(title);
        headerSub = text("DSH Stage", 12, DIM, false);
        titles.addView(headerSub, marginTop(2));
        header.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        refreshLabel = pill("刷新", MINT);
        refreshLabel.setOnClickListener(v -> {
            refreshLabel.setText("刷新中…");
            fetch();
            handler.postDelayed(() -> {
                if (refreshLabel != null) refreshLabel.setText("刷新");
            }, 900L);
        });
        header.addView(refreshLabel);
        root.addView(header);

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        scroll.setVerticalScrollBarEnabled(false);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(16), dp(6), dp(16), dp(28));
        scroll.addView(content, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
    }

    // ------------------------------------------------------------------ lifecycle / data

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        try {
            IntentFilter filter = new IntentFilter(ACTION_STATUS);
            registerReceiver(statusReceiver, filter, Context.RECEIVER_EXPORTED);
        } catch (Throwable ignored) {
        }
        handler.removeCallbacks(poll);
        fetch();
        handler.postDelayed(poll, POLL_MS);
    }

    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
        handler.removeCallbacks(poll);
        fetching = false;
        try {
            unregisterReceiver(statusReceiver);
        } catch (Throwable ignored) {
        }
    }

    private void fetch() {
        if (fetching) return;
        fetching = true;
        final long reqAt = System.currentTimeMillis();
        try {
            Intent req = new Intent(ACTION_REQUEST);
            req.addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
            sendBroadcast(req);
        } catch (Throwable ignored) {
        }
        Thread t = new Thread(() -> {
            try {
                Thread.sleep(420L);
            } catch (InterruptedException ignored) {
            }
            if (lastBroadcastAt >= reqAt) {
                runOnUiThread(() -> {
                    fetching = false;
                    if (refreshLabel != null) refreshLabel.setText("刷新");
                });
                return;
            }
            String json = null;
            String src = null;
            for (String path : CANDIDATES) {
                String s = readFile(path);
                if (s != null && !s.isEmpty()) {
                    json = s;
                    src = path;
                    break;
                }
            }
            if (json == null && !suDenied && System.currentTimeMillis() - lastSuAt > 15000L) {
                lastSuAt = System.currentTimeMillis();
                for (String path : CANDIDATES) {
                    String s = readViaSu(path);
                    if (s != null && !s.isEmpty()) {
                        json = s;
                        src = path + "（su）";
                        break;
                    }
                }
            }
            final String fj = json;
            final String fs = src;
            runOnUiThread(() -> {
                fetching = false;
                if (refreshLabel != null) refreshLabel.setText("刷新");
                if (fj != null) {
                    lastSource = fs;
                    apply(fj);
                } else {
                    apply(null);
                    updateStamp();
                }
            });
        }, "dsh-status-fetch");
        t.setDaemon(true);
        t.start();
    }

    private void apply(String json) {
        if (json == null) {
            if (!hasData) {
                if (!rendered) render(null, "");
                return;
            }
            hasData = false;
            lastJson = null;
            lastAppliedAt = 0L;
            render(null, "");
            return;
        }
        if (json.equals(lastJson)) {
            updateStamp();
            return;
        }
        lastJson = json;
        hasData = true;
        rendered = true;
        lastAppliedAt = System.currentTimeMillis();
        render(json, lastSource);
    }

    private void render(String json, String source) {
        if (content == null) return;
        int y = scroll != null ? scroll.getScrollY() : 0;
        content.removeAllViews();
        JSONObject rootObj = null;
        if (json != null) {
            try {
                rootObj = new JSONObject(json);
            } catch (Throwable ignored) {
            }
        }
        if (rootObj == null) {
            buildEmpty("未读取到状态", MUTE,
                    "还没有收到 system_server 上报的钩子状态。\n请确认模块已在 LSPosed 中启用并重启过手机；"
                            + "如果刚装好，等 system_server 启动完成后这里会自动出现数据。", source);
        } else if (!rootObj.has("stages")) {
            buildEmpty("状态文件是旧格式", GOLD,
                    "当前 hooks.json 是旧版本模块写的。装好新模块后重启一次手机，就会变成逐钩子的实时状态。",
                    source);
        } else {
            build(rootObj, source);
        }
        rendered = true;
        updateSubtitle();
        updateStamp();
        if (scroll != null) scroll.post(() -> scroll.scrollTo(0, Math.max(0, y)));
    }

    private void updateSubtitle() {
        if (headerSub == null) return;
        StringBuilder sb = new StringBuilder("DSH Stage");
        if (!versionName.isEmpty()) sb.append(" · v").append(versionName);
        if (!variant.isEmpty()) sb.append(" · ").append(variant);
        headerSub.setText(sb.toString());
    }

    private void updateStamp() {
        if (refreshLabel != null && !fetching) refreshLabel.setText("刷新");
    }

    // ------------------------------------------------------------------ builders

    private void buildEmpty(String title, int color, String desc, String source) {
        LinearLayout card = card(CARD_HI, withAlpha(color, 0.35f), 1, 18);
        card.setPadding(dp(18), dp(18), dp(18), dp(18));
        card.addView(statusHead(title, color, "等待中"));
        TextView d = text(desc, 13, DIM, false);
        d.setLineSpacing(dp(3), 1f);
        card.addView(d, marginTop(10));
        content.addView(card);

        LinearLayout rt = card(CARD, EDGE, 1, 16);
        rt.setPadding(dp(16), dp(14), dp(16), dp(14));
        rt.addView(text("读取来源", 12, DIM, false));
        String s = hasData && source != null && !source.isEmpty() ? source : "暂无数据";
        TextView sv = text(s, 12, TEXT, false);
        sv.setTypeface(Typeface.MONOSPACE);
        rt.addView(sv, marginTop(4));
        content.addView(rt, marginTop(12));
    }

    private void build(JSONObject rootObj, String source) {
        List<StageData> stages = new ArrayList<>();
        JSONArray arr = rootObj.optJSONArray("stages");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject so = arr.optJSONObject(i);
                if (so == null) continue;
                StageData st = new StageData();
                st.key = so.optString("key", "");
                st.label = so.optString("label", st.key);
                st.desc = so.optString("desc", "");
                st.message = so.optString("message", "");
                st.skipped = so.optBoolean("skipped", false);
                st.error = so.optBoolean("error", false);
                st.hooked = so.optInt("hooked", -1);
                st.invoked = so.optLong("invoked", 0L);
                st.effect = so.optLong("effect", 0L);
                st.lastInvokedAt = so.optLong("lastInvokedAt", 0L);
                st.lastEffectAt = so.optLong("lastEffectAt", 0L);
                JSONArray hs = so.optJSONArray("hooks");
                if (hs != null) {
                    for (int j = 0; j < hs.length(); j++) {
                        JSONObject ho = hs.optJSONObject(j);
                        if (ho == null) continue;
                        HookData h = new HookData();
                        h.name = ho.optString("name", "");
                        h.installed = ho.optBoolean("installed", false);
                        h.error = ho.optBoolean("error", false);
                        h.message = ho.optString("message", "");
                        h.invoked = ho.optLong("invoked", 0L);
                        h.effect = ho.optLong("effect", 0L);
                        h.lastInvokedAt = ho.optLong("lastInvokedAt", 0L);
                        h.lastEffectAt = ho.optLong("lastEffectAt", 0L);
                        st.hooks.add(h);
                    }
                }
                stages.add(st);
            }
        }

        variant = rootObj.optString("variant", "");
        int sdk = rootObj.optInt("sdk", 0);
        boolean lite = rootObj.optBoolean("lite", false);
        int functional = rootObj.optInt("functional", 0);
        int context = rootObj.optInt("context", 0);
        int pid = rootObj.optInt("pid", 0);
        long uptimeMs = rootObj.optLong("uptimeMs", 0L);
        long time = rootObj.optLong("time", 0L);
        long lastOwnDisplay = rootObj.optLong("lastOwnDisplay", -1L);
        long lastOwnDisplayAt = rootObj.optLong("lastOwnDisplayAt", 0L);
        int[] ownDisplays = intArray(rootObj.optJSONArray("ownDisplays"));
        int[] ownGroups = intArray(rootObj.optJSONArray("ownGroups"));

        // ---- aggregate ----
        int totalMounted = 0;
        long totalInvoked = 0L;
        long totalEffect = 0L;
        long lastEffectAt = 0L;
        int badCount = 0;
        String firstBad = null;
        int skippedCount = 0;
        int effectiveCount = 0;
        for (StageData s : stages) {
            if (s.hooked > 0) totalMounted += s.hooked;
            totalInvoked += s.invoked;
            totalEffect += s.effect;
            if (s.lastEffectAt > lastEffectAt) lastEffectAt = s.lastEffectAt;
            if (s.skipped) {
                skippedCount++;
            } else if (s.error || s.hooked <= 0) {
                badCount++;
                if (firstBad == null) firstBad = s.label;
            } else if (s.effect > 0) {
                effectiveCount++;
            }
        }
        int realStages = Math.max(0, stages.size() - skippedCount);

        // ---- hero ----
        int heroColor;
        String heroTitle;
        String heroDesc;
        if (badCount > 0) {
            heroColor = RED;
            heroTitle = "未完全生效";
            heroDesc = (badCount == 1 ? "阶段「" + firstBad + "」" : firstBad + " 等 " + badCount + " 个阶段")
                    + "没有正常挂载或未命中方法，展开下方卡片查看原因。";
        } else if (totalEffect > 0L) {
            heroColor = MINT;
            heroTitle = "生效中";
            heroDesc = "虚拟屏保活正在实时拦截系统休眠与显示状态，已累计生效 " + totalEffect + " 次。";
        } else if (totalInvoked > 0L) {
            heroColor = GOLD;
            heroTitle = "已挂载 · 等待生效";
            heroDesc = "钩子已经被系统调用，但生效条件尚未命中。打开 DSH 虚拟屏并息屏后这里会开始计数。";
        } else {
            heroColor = BLUE;
            heroTitle = "已就绪 · 待触发";
            heroDesc = "钩子已全部挂载；启用 DSH 虚拟屏后，这里会开始累计触发与生效次数。";
        }

        LinearLayout hero = card(CARD_HI, withAlpha(heroColor, 0.40f), 1, 20);
        hero.setPadding(dp(18), dp(16), dp(18), dp(18));
        hero.addView(statusHead(heroTitle, heroColor, "生效 " + effectiveCount + "/" + realStages));

        TextView hd = text(heroDesc, 13, DIM, false);
        hd.setLineSpacing(dp(3), 1f);
        hero.addView(hd, marginTop(8));

        // metrics row
        LinearLayout metrics = new LinearLayout(this);
        metrics.setOrientation(LinearLayout.HORIZONTAL);
        TextView m1 = metricTile("挂载方法", String.valueOf(totalMounted), BLUE);
        TextView m2 = metricTile("触发次数", String.valueOf(totalInvoked), GOLD);
        TextView m3 = metricTile("生效次数", String.valueOf(totalEffect), MINT);
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp1.rightMargin = dp(8);
        LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp2.rightMargin = dp(8);
        LinearLayout.LayoutParams lp3 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        metrics.addView(m1, lp1);
        metrics.addView(m2, lp2);
        metrics.addView(m3, lp3);
        hero.addView(metrics, marginTop(14));

        StringBuilder meta = new StringBuilder();
        meta.append("system_server");
        if (pid > 0) meta.append(" · PID ").append(pid);
        if (sdk > 0) meta.append(" · SDK ").append(sdk);
        meta.append(" · ").append(lite ? "lite 变体" : "release 变体");
        if (functional > 0 || context > 0) {
            meta.append(" · 钩子 ").append(functional + context).append(" 个");
        }
        if (uptimeMs > 0) meta.append(" · 已运行 ").append(fmtDuration(uptimeMs));
        TextView mv = text(meta.toString(), 11, MUTE, false);
        hero.addView(mv, marginTop(12));
        content.addView(hero, marginBottom(14));

        // ---- live snapshot card ----
        LinearLayout live = card(CARD, EDGE, 1, 16);
        live.setPadding(dp(16), dp(14), dp(16), dp(14));
        live.addView(sectionRow("实时快照", "更新于 " + fmtTime(time) + (time > 0 ? " · " + fmtAgo(time) : "")));

        live.addView(kv("虚拟屏", ownDisplays.length == 0 ? "尚未登记" : idsText(ownDisplays, "#")));
        live.addView(kv("独立显示组", ownGroups.length == 0 ? "尚未分配" : idsText(ownGroups, "组 ")));
        String lastDisp = lastOwnDisplay > 0
                ? "#" + lastOwnDisplay + (lastOwnDisplayAt > 0 ? "（" + fmtTime(lastOwnDisplayAt) + "）" : "")
                : "—";
        live.addView(kv("最近处理虚拟屏", lastDisp));
        live.addView(kv("最近生效时刻", lastEffectAt > 0 ? fmtTime(lastEffectAt) + "（" + fmtAgo(lastEffectAt) + "）" : "尚无"));
        String srcText = (source == null || source.isEmpty())
                ? (hasData ? "—" : "暂无数据")
                : source;
        live.addView(kv("数据来源", srcText));
        content.addView(live, marginBottom(16));

        // ---- stages ----
        LinearLayout stageHead = new LinearLayout(this);
        stageHead.setOrientation(LinearLayout.HORIZONTAL);
        stageHead.setGravity(Gravity.CENTER_VERTICAL);
        TextView sh = text("细分钩子实时状态", 14, TEXT, true);
        stageHead.addView(sh, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        stageHead.addView(text(skippedCount > 0 ? realStages + " 项 · 跳过 " + skippedCount + " 项" : realStages + " 项", 11, MUTE, false));
        content.addView(stageHead, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        setBottomMargin(stageHead, 8);

        for (StageData st : stages) {
            content.addView(buildStageCard(st), marginBottom(12));
        }

        TextView footer = text("触发 = 系统调用到了这个钩子；生效 = 这次调用里钩子真正改写了结果或判定。"
                + "数据由 system_server 实时上报，每 2 秒自动刷新。", 11, MUTE, false);
        footer.setLineSpacing(dp(3), 1f);
        content.addView(footer, marginTop(4));
    }

    private View buildStageCard(StageData st) {
        int color = stageColor(st);
        LinearLayout card = card(CARD, withAlpha(color, 0.35f), 1, 16);
        card.setPadding(dp(15), dp(14), dp(15), dp(14));

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(text(st.label.isEmpty() ? st.key : st.label, 16, TEXT, true),
                new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        head.addView(pill(stageLabel(st), color));
        card.addView(head);

        if (!TextUtils.isEmpty(st.desc)) {
            TextView d = text(st.desc, 12, DIM, false);
            d.setLineSpacing(dp(2), 1f);
            card.addView(d, marginTop(6));
        }

        // chips: mounted / invoked / effect
        LinearLayout chips = new LinearLayout(this);
        chips.setOrientation(LinearLayout.HORIZONTAL);
        if (st.skipped) {
            chips.addView(chip("本变体跳过", MUTE));
        } else {
            chips.addView(chip("方法 " + Math.max(0, st.hooked), BLUE));
            chips.addView(chip("触发 " + st.invoked, GOLD));
            chips.addView(chip("生效 " + st.effect, st.effect > 0 ? MINT : MUTE));
            if (st.lastEffectAt > 0) {
                chips.addView(chip("最近 " + fmtTime(st.lastEffectAt), DIM));
            }
        }
        card.addView(chips, marginTop(10));

        if (!TextUtils.isEmpty(st.message)) {
            int mc = st.error ? RED : (st.skipped ? MUTE : GOLD);
            TextView msg = text(st.message, 12, mc, false);
            msg.setLineSpacing(dp(2), 1f);
            card.addView(msg, marginTop(8));
        }

        if (!st.hooks.isEmpty()) {
            View divider = new View(this);
            divider.setBackgroundColor(TRACK);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
            dlp.topMargin = dp(12);
            dlp.bottomMargin = dp(4);
            card.addView(divider, dlp);

            for (int i = 0; i < st.hooks.size(); i++) {
                HookData h = st.hooks.get(i);
                card.addView(buildHookRow(h), marginTop(i == 0 ? 8 : 10));
                if (i < st.hooks.size() - 1) {
                    View line = new View(this);
                    line.setBackgroundColor(0x14FFFFFF);
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
                    lp.topMargin = dp(10);
                    card.addView(line, lp);
                }
            }
        } else if (!st.skipped) {
            TextView none = text("这个阶段没有登记到任何钩子。", 12, MUTE, false);
            card.addView(none, marginTop(8));
        }
        return card;
    }

    private View buildHookRow(HookData h) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);

        TextView name = text(shortSig(h.name), 12, TEXT, false);
        name.setTypeface(Typeface.MONOSPACE);
        name.setSingleLine(true);
        name.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(name);

        int color;
        String state;
        if (h.error || !h.installed) {
            color = RED;
            state = "挂载失败" + (TextUtils.isEmpty(h.message) ? "" : " · " + h.message);
        } else if (h.effect > 0) {
            color = MINT;
            state = "触发 " + h.invoked + " 次 · 生效 " + h.effect + " 次 · 最近 " + fmtTime(h.lastEffectAt);
        } else if (h.invoked > 0) {
            color = GOLD;
            state = "触发 " + h.invoked + " 次 · 尚未生效";
        } else {
            color = MUTE;
            state = "已挂载 · 尚未触发";
        }
        TextView st = text(state, 11, color, false);
        st.setLineSpacing(dp(2), 1f);
        row.addView(st, marginTop(3));
        return row;
    }

    // ------------------------------------------------------------------ small view helpers

    private View statusHead(String title, int color, String rightText) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);

        View dot = new View(this);
        dot.setBackground(rounded(color, 0, 0, 20));
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dp(10), dp(10));
        dlp.rightMargin = dp(8);
        top.addView(dot, dlp);
        top.addView(text("虚拟屏保活状态", 12, DIM, false),
                new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (!TextUtils.isEmpty(rightText)) top.addView(pill(rightText, color));
        col.addView(top);
        col.addView(text(title, 24, color, true), marginTop(8));
        return col;
    }

    private LinearLayout card(int fill, int stroke, int strokeWidthDp, float radiusDp) {
        LinearLayout v = new LinearLayout(this);
        v.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable g = new GradientDrawable();
        g.setColors(new int[]{lighten(fill, 0.045f), fill});
        g.setOrientation(GradientDrawable.Orientation.TOP_BOTTOM);
        g.setCornerRadius(dp(radiusDp));
        g.setStroke(dp(strokeWidthDp), stroke);
        v.setBackground(g);
        return v;
    }

    private View sectionRow(String title, String right) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(text(title, 14, TEXT, true),
                new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (!TextUtils.isEmpty(right)) row.addView(text(right, 11, MUTE, false));
        return row;
    }

    private TextView metricTile(String label, String value, int color) {
        TextView t = new TextView(this);
        t.setText(value + "\n" + label);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        t.setTextColor(DIM);
        t.setLineSpacing(dp(2), 1f);
        // first line: big bold number in accent color; structure text via SpannableString
        android.text.SpannableString ss = new android.text.SpannableString(value + "\n" + label);
        ss.setSpan(new android.text.style.AbsoluteSizeSpan(22, true), 0, value.length(),
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        ss.setSpan(new android.text.style.StyleSpan(Typeface.BOLD), 0, value.length(),
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        ss.setSpan(new android.text.style.ForegroundColorSpan(TEXT), 0, value.length(),
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        t.setText(ss);
        t.setGravity(Gravity.CENTER_VERTICAL);
        t.setPadding(dp(12), dp(10), dp(10), dp(10));
        t.setBackground(rounded(TRACK, 0, 0, 12));
        return t;
    }

    private View kv(String key, String value) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, dp(7), 0, dp(7));
        TextView k = text(key, 12, DIM, false);
        row.addView(k, new LinearLayout.LayoutParams(dp(92), ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView v = text(value, 12, TEXT, true);
        v.setSingleLine(false);
        row.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return row;
    }

    private TextView chip(String label, int color) {
        TextView c = text(label, 11, color, false);
        c.setPadding(dp(8), dp(3), dp(8), dp(3));
        c.setBackground(rounded(withAlpha(color, 0.10f), 0, 0, 8));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = dp(6);
        c.setLayoutParams(lp);
        return c;
    }

    private TextView pill(String label, int color) {
        TextView p = text(label, 11, color, true);
        p.setPadding(dp(10), dp(4), dp(10), dp(4));
        p.setBackground(rounded(withAlpha(color, 0.16f), withAlpha(color, 0.38f), 1, 20));
        return p;
    }

    private TextView text(CharSequence s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return t;
    }

    private GradientDrawable rounded(int fill, int strokeColor, int strokeWidthDp, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radiusDp));
        if (strokeWidthDp > 0) g.setStroke(dp(strokeWidthDp), strokeColor);
        return g;
    }

    private LinearLayout.LayoutParams marginTop(int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(topDp);
        return lp;
    }

    private LinearLayout.LayoutParams marginBottom(int bottomDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(bottomDp);
        return lp;
    }

    private static void setBottomMargin(View v, int bottomDp) {
        ViewGroup.LayoutParams lp = v.getLayoutParams();
        if (lp instanceof ViewGroup.MarginLayoutParams) {
            ((ViewGroup.MarginLayoutParams) lp).bottomMargin = bottomDp;
            v.setLayoutParams(lp);
        }
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    // ------------------------------------------------------------------ status classification

    private static int stageColor(StageData s) {
        if (s.skipped) return MUTE;
        if (s.error) return RED;
        if (s.hooked <= 0) return GOLD;
        if (s.effect > 0) return MINT;
        if (s.invoked > 0) return GOLD;
        return BLUE;
    }

    private static String stageLabel(StageData s) {
        if (s.skipped) return "跳过";
        if (s.error) return "失败";
        if (s.hooked <= 0) return "未命中";
        if (s.effect > 0) return "生效";
        if (s.invoked > 0) return "已触发";
        return "已挂载";
    }

    // ------------------------------------------------------------------ formatting / IO utils

    private static int withAlpha(int color, float alpha) {
        int a = Math.max(0, Math.min(255, Math.round(255 * alpha)));
        return (color & 0x00FFFFFF) | (a << 24);
    }

    private static int lighten(int color, float amount) {
        int r = (color >> 16) & 0xFF, g = (color >> 8) & 0xFF, b = color & 0xFF;
        r = Math.min(255, Math.round(r + (255 - r) * amount));
        g = Math.min(255, Math.round(g + (255 - g) * amount));
        b = Math.min(255, Math.round(b + (255 - b) * amount));
        return 0xFF000000 | (r << 16) | (g << 8) | b;
    }

    private static int[] intArray(JSONArray arr) {
        if (arr == null) return new int[0];
        int[] out = new int[arr.length()];
        for (int i = 0; i < out.length; i++) out[i] = arr.optInt(i, 0);
        return out;
    }

    private static String idsText(int[] ids, String prefix) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < ids.length; i++) {
            if (i > 0) sb.append(" · ");
            sb.append(prefix).append(ids[i]);
        }
        return sb.toString();
    }

    private static String shortSig(String sig) {
        if (sig == null || sig.isEmpty()) return "?";
        int p = sig.indexOf('(');
        int close = p >= 0 ? sig.indexOf(')', p) : -1;
        String head = p >= 0 ? sig.substring(0, p) : sig;
        int n = 0;
        if (close > p + 1) {
            String params = sig.substring(p + 1, close).trim();
            if (!params.isEmpty()) n = params.split(",").length;
        }
        return head + "(" + n + ")";
    }

    private static String fmtTime(long ms) {
        if (ms <= 0) return "—";
        return new SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(new Date(ms));
    }

    private static String fmtAgo(long ms) {
        if (ms <= 0) return "";
        long d = Math.max(0L, System.currentTimeMillis() - ms) / 1000L;
        if (d < 60) return d + " 秒前";
        if (d < 3600) return (d / 60) + " 分钟前";
        return (d / 3600) + " 小时前";
    }

    private static String fmtDuration(long ms) {
        long s = Math.max(0L, ms) / 1000L;
        long h = s / 3600L;
        long m = (s % 3600L) / 60L;
        if (h > 0) return h + " 小时 " + m + " 分";
        if (m > 0) return m + " 分 " + (s % 60L) + " 秒";
        return s + " 秒";
    }

    private static String readFile(String path) {
        try (FileInputStream in = new FileInputStream(path)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Throwable t) {
            return null;
        }
    }

    private String readViaSu(String path) {
        Process p = null;
        try {
            p = Runtime.getRuntime().exec(new String[]{"su", "-c", "cat " + path});
            if (!p.waitFor(1800L, TimeUnit.MILLISECONDS)) {
                p.destroy();
                return null;
            }
            if (p.exitValue() != 0) return null;
            InputStream in = p.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Throwable t) {
            suDenied = true;
            return null;
        } finally {
            if (p != null) p.destroy();
        }
    }

}
