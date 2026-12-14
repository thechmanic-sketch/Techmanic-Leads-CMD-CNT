package za.co.techmanic.dialer;

import android.Manifest;
import android.app.Activity;
import android.content.ContentUris;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.CallLog;
import android.provider.MediaStore;
import android.provider.Settings;
import android.telephony.TelephonyManager;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * A thin native shell. The screens live in HTML/JS and talk to Supabase directly
 * (the same database as the CRM website). This class does what a web page can't:
 * place calls, tell when a call ended, read the call's real duration, and keep
 * the app up to date.
 *
 * Updates, two kinds:
 *  - Screens (HTML/JS/CSS): downloaded in the background from the website into
 *    the app's own storage and used from the next screen change. No reinstall.
 *    Served from the same origin as the built-in copy, so login and the
 *    offline outbox are shared, and they work without signal.
 *  - The app itself (APK): checked against the latest GitHub build; the page
 *    offers an Update button, which downloads it and opens Android's installer.
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String BUILT_IN = ORIGIN + "/assets/www/index.html";
    private static final String LIVE = ORIGIN + "/live/index.html";

    /** Where newer screens are published. The highest version wins. */
    private static final String[] WEB_SOURCES = {
            "https://techmanic.talenttrade.co.za/dialer/",
            "https://thechmanic-sketch.github.io/Techmanic-Leads-CMD-CNT/dialer-app/app/src/main/assets/www/"
    };
    /** Written by the GitHub build next to the APK. */
    private static final String APK_INFO =
            "https://github.com/thechmanic-sketch/Techmanic-Leads-CMD-CNT/releases/download/dialer-latest/apk.json";

    private static final int REQ_PERMS = 7;
    private static final String[] PERMS = {
            Manifest.permission.CALL_PHONE,
            Manifest.permission.READ_CALL_LOG,
            Manifest.permission.READ_PHONE_STATE
    };

    private WebView web;
    private boolean callInProgress = false;
    private final Handler main = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;

    /** Set once the page says it started fine; a broken downloaded copy is dropped. */
    private volatile boolean pageBooted = false;
    private volatile boolean usingLive = false;
    private volatile boolean webUpdateReady = false;
    private volatile String apkInfo = "{}";
    private volatile boolean checking = false;
    private volatile boolean downloadingApk = false;

    private File liveDir() { return new File(getFilesDir(), "www_live"); }
    private File tmpDir() { return new File(getFilesDir(), "www_tmp"); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("dialer", MODE_PRIVATE);
        getWindow().setStatusBarColor(Color.parseColor("#0d1117"));
        getWindow().setNavigationBarColor(Color.parseColor("#0d1117"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0d1117"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        liveDir().mkdirs();
        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .addPathHandler("/live/", new WebViewAssetLoader.InternalStoragePathHandler(this, liveDir()))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("appassets.androidplatform.net".equals(u.getHost())) return false;
                // WhatsApp, tel:, websites -> open in the right app
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && usingLive) dropLiveAndReload();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && usingLive) dropLiveAndReload();
            }
        });

        // Lets confirm()/alert()/prompt() show as normal Android pop-ups.
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Bridge(), "Android");
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else loadHome();

        if (!hasAllPermissions()) requestPermissions(PERMS, REQ_PERMS);
        checkForUpdates();
    }

    /* ---------------- which copy of the screens to show ---------------- */

    private int nativeVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; }
        catch (Exception e) { return 0; }
    }

    private static JSONObject readJson(InputStream in) {
        try (InputStream is = in) { return new JSONObject(new String(readAll(is), "UTF-8")); }
        catch (Exception e) { return null; }
    }

    private int builtInWebVersion() {
        try { JSONObject o = readJson(getAssets().open("www/version.json")); return o == null ? 0 : o.optInt("web", 0); }
        catch (Exception e) { return 0; }
    }

    private int liveWebVersion() {
        File f = new File(liveDir(), "version.json");
        if (!f.exists() || !new File(liveDir(), "index.html").exists()) return 0;
        try {
            JSONObject o = readJson(new java.io.FileInputStream(f));
            if (o == null || o.optInt("minNative", 0) > nativeVersion()) return 0;
            return o.optInt("web", 0);
        } catch (Exception e) { return 0; }
    }

    private int currentWebVersion() { return Math.max(builtInWebVersion(), liveWebVersion()); }

    private void loadHome() {
        usingLive = liveWebVersion() > builtInWebVersion();
        pageBooted = false;
        webUpdateReady = false;
        web.loadUrl(usingLive ? LIVE : BUILT_IN);
        if (usingLive) {
            // If the downloaded screens don't start within 20 s, go back to the built-in ones.
            main.postDelayed(() -> { if (usingLive && !pageBooted) dropLiveAndReload(); }, 20000);
        }
    }

    private void dropLiveAndReload() {
        main.post(() -> {
            prefs.edit().putInt("badWeb", liveWebVersion()).apply();
            deleteTree(liveDir());
            liveDir().mkdirs();
            usingLive = false;
            pageBooted = false;
            web.loadUrl(BUILT_IN);
        });
    }

    /* ---------------- update checks (background thread) ---------------- */

    private void checkForUpdates() {
        if (checking) return;
        checking = true;
        new Thread(() -> {
            try { checkApk(); } catch (Exception ignored) { }
            try { checkWeb(); } catch (Exception ignored) { }
            checking = false;
        }).start();
    }

    private void checkApk() throws Exception {
        JSONObject o = new JSONObject(new String(get(APK_INFO + "?t=" + System.currentTimeMillis()), "UTF-8"));
        o.put("current", nativeVersion());
        o.put("available", o.optInt("versionCode", 0) > nativeVersion());
        apkInfo = o.toString();
        if (o.optBoolean("available")) js("window.onApkUpdate && window.onApkUpdate(" + apkInfo + ")");
    }

    private void checkWeb() throws Exception {
        int have = currentWebVersion();
        int bad = prefs.getInt("badWeb", -1);
        String bestBase = null;
        JSONObject best = null;
        for (String base : WEB_SOURCES) {
            try {
                JSONObject v = new JSONObject(new String(get(base + "version.json?t=" + System.currentTimeMillis()), "UTF-8"));
                int w = v.optInt("web", 0);
                if (w <= have || w == bad || v.optInt("minNative", 0) > nativeVersion()) continue;
                if (best == null || w > best.optInt("web", 0)) { best = v; bestBase = base; }
            } catch (Exception ignored) { }
        }
        if (best == null) return;

        // Download every file into a temporary folder, then swap it in whole.
        File tmp = tmpDir();
        deleteTree(tmp);
        tmp.mkdirs();
        JSONArray files = best.optJSONArray("files");
        if (files == null || files.length() == 0) return;
        for (int i = 0; i < files.length(); i++) {
            String name = files.getString(i);
            if (name.contains("..") || name.startsWith("/")) return;
            byte[] body = get(bestBase + name + "?v=" + best.optInt("web"));
            if (body.length == 0) return;
            File out = new File(tmp, name);
            out.getParentFile().mkdirs();
            try (OutputStream os = new FileOutputStream(out)) { os.write(body); }
        }
        try (OutputStream os = new FileOutputStream(new File(tmp, "version.json"))) {
            os.write(best.toString().getBytes("UTF-8"));
        }
        final int newVersion = best.optInt("web");
        main.post(() -> {
            deleteTree(liveDir());
            if (!tmpDir().renameTo(liveDir())) { liveDir().mkdirs(); return; }
            webUpdateReady = true;
            js("window.onWebUpdateReady && window.onWebUpdateReady(" + newVersion + ")");
        });
    }

    private static byte[] get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Cache-Control", "no-cache");
        try {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream()) { return readAll(in); }
        } finally { c.disconnect(); }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private void js(String code) {
        main.post(() -> web.evaluateJavascript(code, null));
    }

    /* ---------------- installing a new APK ---------------- */

    private void downloadAndInstallApk(String url) {
        if (downloadingApk) return;
        downloadingApk = true;
        new Thread(() -> {
            try {
                File dir = new File(getCacheDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "techmanic-dialer.apk");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(60000);
                c.setInstanceFollowRedirects(true);
                if (c.getResponseCode() != 200) throw new Exception("Download failed (HTTP " + c.getResponseCode() + ")");
                long total = c.getContentLengthLong(), done = 0;
                int lastPct = -1;
                try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(apk)) {
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n);
                        done += n;
                        int pct = total > 0 ? (int) (done * 100 / total) : -1;
                        if (pct != lastPct && pct % 5 == 0) { lastPct = pct; js("window.onApkProgress && window.onApkProgress(" + pct + ")"); }
                    }
                } finally { c.disconnect(); }
                main.post(() -> openInstaller(apk));
            } catch (Exception e) {
                js("window.onApkProgress && window.onApkProgress(-1, " + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
            } finally {
                downloadingApk = false;
            }
        }).start();
    }

    private void openInstaller(File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            js("window.onApkProgress && window.onApkProgress(-2)");
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())));
            return;
        }
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(i);
        js("window.onApkProgress && window.onApkProgress(100)");
    }

    /* ---------------- activity plumbing ---------------- */

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Coming back from the in-call screen: let the page check the call log.
        web.evaluateJavascript("window.onAppResumed && window.onAppResumed()", null);
        // Opened again later in the day: look for updates (at most every 30 minutes).
        long now = System.currentTimeMillis();
        if (now - prefs.getLong("lastCheck", 0) > 30 * 60 * 1000) {
            prefs.edit().putLong("lastCheck", now).apply();
            checkForUpdates();
        }
    }

    @Override
    protected void onDestroy() {
        stopPlayer();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        web.evaluateJavascript("window.onPermissionsChanged && window.onPermissionsChanged()", null);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.onBackButton && window.onBackButton()) ? 'handled' : 'no'", value -> {
            if (!"\"handled\"".equals(value)) moveTaskToBack(true);
        });
    }

    private boolean has(String p) {
        return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasAllPermissions() {
        for (String p : PERMS) if (!has(p)) return false;
        return true;
    }

    /** Last 9 digits, so 0821234567 and +27821234567 match. */
    private static String tail(String n) {
        String d = n == null ? "" : n.replaceAll("\\D", "");
        return d.length() > 9 ? d.substring(d.length() - 9) : d;
    }

    /* ---------------- call recordings (made by the phone's own Phone app) ---------------- */

    private static final int REQ_REC = 8;
    private MediaPlayer player;
    private String playing = null;

    private String recPerm() {
        return Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
    }

    private static boolean looksLikeCallRecording(String path, String name) {
        String p = (path == null ? "" : path).toLowerCase(), n = (name == null ? "" : name).toLowerCase();
        return p.contains("call") || n.startsWith("call") || n.contains("call recording") || n.contains("callrecord");
    }

    private static String ext(String name) {
        int i = name == null ? -1 : name.lastIndexOf('.');
        return i < 0 ? "" : name.substring(i + 1).toLowerCase();
    }

    /**
     * The phone's recording of a call: made between the call's start and a few minutes after it ended.
     * A file whose name holds the number wins; otherwise the call recording closest to the call's end.
     */
    private JSONObject findRecording(String number, long startMs, long durationSec) throws Exception {
        String want = tail(number);
        long from = startMs - 60_000, to = startMs + durationSec * 1000 + 15 * 60_000, end = startMs + durationSec * 1000;
        JSONObject best = null;
        long bestScore = Long.MAX_VALUE;

        // 1. the media index (where Samsung's recorder registers its files)
        Uri base = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        String[] cols = Build.VERSION.SDK_INT >= 29
                ? new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.SIZE, MediaStore.Audio.Media.DURATION, MediaStore.MediaColumns.RELATIVE_PATH}
                : new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.SIZE, MediaStore.Audio.Media.DURATION, MediaStore.MediaColumns.DATA};
        try (Cursor c = getContentResolver().query(base, cols,
                MediaStore.MediaColumns.DATE_MODIFIED + " >= ? AND " + MediaStore.MediaColumns.DATE_MODIFIED + " <= ?",
                new String[]{String.valueOf(from / 1000), String.valueOf(to / 1000)}, null)) {
            while (c != null && c.moveToNext()) {
                String name = c.getString(1), path = c.getString(6);
                if (!looksLikeCallRecording(path, name)) continue;
                long when = c.getLong(3) * 1000;
                boolean nameMatch = !want.isEmpty() && name != null && name.replaceAll("\\D", "").contains(want);
                long score = (nameMatch ? 0 : 1_000_000_000L) + Math.abs(when - end);
                if (score < bestScore) {
                    bestScore = score;
                    best = new JSONObject();
                    best.put("uri", ContentUris.withAppendedId(base, c.getLong(0)).toString());
                    best.put("name", name);
                    best.put("date", when);
                    best.put("size", c.getLong(4));
                    best.put("duration", c.getLong(5) / 1000);
                    best.put("matchedNumber", nameMatch);
                }
            }
        }
        if (best != null) return best;

        // 2. not indexed yet: look in Samsung's folders directly
        File root = android.os.Environment.getExternalStorageDirectory();
        for (String dir : new String[]{"Recordings/Call", "Call", "Recordings/Call recordings", "Music/Call Recordings"}) {
            File[] files = new File(root, dir).listFiles();
            if (files == null) continue;
            for (File f : files) {
                long when = f.lastModified();
                if (!f.isFile() || when < from || when > to) continue;
                boolean nameMatch = !want.isEmpty() && f.getName().replaceAll("\\D", "").contains(want);
                long score = (nameMatch ? 0 : 1_000_000_000L) + Math.abs(when - end);
                if (score < bestScore) {
                    bestScore = score;
                    best = new JSONObject();
                    best.put("uri", Uri.fromFile(f).toString());
                    best.put("name", f.getName());
                    best.put("date", when);
                    best.put("size", f.length());
                    best.put("duration", 0);
                    best.put("matchedNumber", nameMatch);
                }
            }
        }
        return best;
    }

    private InputStream openRecording(String uri) throws Exception {
        Uri u = Uri.parse(uri);
        if ("file".equals(u.getScheme())) return new java.io.FileInputStream(new File(u.getPath()));
        return getContentResolver().openInputStream(u);
    }

    private void stopPlayer() {
        if (player != null) { try { player.stop(); } catch (Exception ignored) { } player.release(); player = null; }
        String was = playing;
        playing = null;
        if (was != null) js("window.onRecPlay && window.onRecPlay(" + JSONObject.quote(was) + ", false)");
    }

    /** Send a recording to the website's upload script. Result: window.onRecUpload(key, ok, json). */
    private void uploadRecording(String key, String uri, String url, String token, String fieldsJson) {
        new Thread(() -> {
            String result;
            boolean ok = false;
            String boundary = "----tm" + System.currentTimeMillis();
            try {
                JSONObject fields = new JSONObject(fieldsJson == null || fieldsJson.isEmpty() ? "{}" : fieldsJson);
                String name = fields.optString("filename", "recording.m4a");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(120000);
                c.setDoOutput(true);
                c.setChunkedStreamingMode(64 * 1024);
                c.setRequestMethod("POST");
                c.setRequestProperty("Authorization", "Bearer " + token);
                c.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
                try (OutputStream os = c.getOutputStream(); InputStream in = openRecording(uri)) {
                    java.util.Iterator<String> it = fields.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        os.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + k + "\"\r\n\r\n" + fields.optString(k) + "\r\n").getBytes("UTF-8"));
                    }
                    os.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + name.replace("\"", "") + "\"\r\nContent-Type: application/octet-stream\r\n\r\n").getBytes("UTF-8"));
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                    os.write(("\r\n--" + boundary + "--\r\n").getBytes("UTF-8"));
                }
                int code = c.getResponseCode();
                InputStream body = code < 400 ? c.getInputStream() : c.getErrorStream();
                result = body == null ? "{}" : new String(readAll(body), "UTF-8");
                ok = code == 200;
                c.disconnect();
            } catch (Exception e) {
                result = "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
            }
            String json = result.trim().startsWith("{") ? result : "{\"error\":" + JSONObject.quote(result) + "}";
            js("window.onRecUpload && window.onRecUpload(" + JSONObject.quote(key) + ", " + ok + ", " + json + ")");
        }).start();
    }

    /** Methods the page can call as window.Android.xxx() */
    private static final int REQ_NOTIF = 9;

    private class Bridge {

        /* ----- reminders (ReminderReceiver) ----- */

        @JavascriptInterface
        public boolean notifPermission() {
            return Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS);
        }

        @JavascriptInterface
        public void requestNotifPermission() {
            if (Build.VERSION.SDK_INT >= 33)
                runOnUiThread(() -> MainActivity.this.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF));
        }

        /** [{id, at (ms), title, text}] replaces every reminder set before. Returns how many were set. */
        @JavascriptInterface
        public int setReminders(String json) {
            return ReminderReceiver.schedule(MainActivity.this, json);
        }

        @JavascriptInterface
        public boolean exactAlarms() {
            if (Build.VERSION.SDK_INT < 31) return true;
            return ((android.app.AlarmManager) getSystemService(ALARM_SERVICE)).canScheduleExactAlarms();
        }

        /** Android 12+: the "Alarms & reminders" switch, so reminders ring on the minute. */
        @JavascriptInterface
        public void openAlarmSettings() {
            if (Build.VERSION.SDK_INT < 31) return;
            runOnUiThread(() -> {
                try { startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName()))); }
                catch (Exception e) { /* not on this phone */ }
            });
        }

        /* ----- call recordings ----- */

        @JavascriptInterface
        public boolean recPermission() { return has(recPerm()); }

        @JavascriptInterface
        public void requestRecPermission() {
            runOnUiThread(() -> MainActivity.this.requestPermissions(new String[]{recPerm()}, REQ_REC));
        }

        /** {found, uri, name, date, size, duration, matchedNumber} */
        @JavascriptInterface
        public String findRecording(String number, double startMs, double durationSec) {
            try {
                if (!has(recPerm())) return "{\"found\":false,\"error\":\"no-permission\"}";
                JSONObject o = MainActivity.this.findRecording(number, (long) startMs, (long) durationSec);
                if (o == null) return "{\"found\":false}";
                o.put("found", true);
                return o.toString();
            } catch (Exception e) {
                return "{\"found\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        /** Still on the phone? */
        @JavascriptInterface
        public boolean recExists(String uri) {
            try (InputStream in = openRecording(uri)) { return in != null; } catch (Exception e) { return false; }
        }

        /** Play, or stop if this one is already playing. window.onRecPlay(uri, playing) */
        @JavascriptInterface
        public void playRecording(String uri) {
            runOnUiThread(() -> {
                boolean same = uri.equals(playing);
                stopPlayer();
                if (same) return;
                try {
                    player = new MediaPlayer();
                    Uri u = Uri.parse(uri);
                    if ("file".equals(u.getScheme())) player.setDataSource(u.getPath());
                    else player.setDataSource(MainActivity.this, u);
                    player.setOnCompletionListener(mp -> stopPlayer());
                    player.prepare();
                    player.start();
                    playing = uri;
                    js("window.onRecPlay && window.onRecPlay(" + JSONObject.quote(uri) + ", true)");
                } catch (Exception e) {
                    stopPlayer();
                    js("window.onRecPlay && window.onRecPlay(" + JSONObject.quote(uri) + ", false, " + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
                }
            });
        }

        @JavascriptInterface
        public void stopRecording() { runOnUiThread(MainActivity.this::stopPlayer); }

        /** Upload to the website (only techmanic.talenttrade.co.za). */
        @JavascriptInterface
        public void uploadRecording(String key, String uri, String url, String token, String fieldsJson) {
            if (!url.startsWith("https://techmanic.talenttrade.co.za/")) return;
            MainActivity.this.uploadRecording(key, uri, url, token, fieldsJson);
        }

        /** Open the Phone app's settings so recording can be switched on. */
        @JavascriptInterface
        public void openCallSettings() {
            runOnUiThread(() -> {
                try { startActivity(new Intent("android.telecom.action.SHOW_CALL_SETTINGS")); }
                catch (Exception e) { try { startActivity(new Intent(Intent.ACTION_DIAL)); } catch (Exception ignored) { } }
            });
        }

        @JavascriptInterface
        public String permissions() {
            try {
                JSONObject o = new JSONObject();
                o.put("call", has(Manifest.permission.CALL_PHONE));
                o.put("callLog", has(Manifest.permission.READ_CALL_LOG));
                o.put("phoneState", has(Manifest.permission.READ_PHONE_STATE));
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void requestPermissions() {
            runOnUiThread(() -> MainActivity.this.requestPermissions(PERMS, REQ_PERMS));
        }

        /** Place a call. Returns "call" (dialled directly) or "dial" (opened the dialer). */
        @JavascriptInterface
        public String call(String number) {
            final Uri uri = Uri.parse("tel:" + Uri.encode(number));
            final boolean direct = has(Manifest.permission.CALL_PHONE);
            callInProgress = true;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(direct ? Intent.ACTION_CALL : Intent.ACTION_DIAL, uri));
                } catch (Exception e) {
                    startActivity(new Intent(Intent.ACTION_DIAL, uri));
                }
            });
            return direct ? "call" : "dial";
        }

        /** "idle", "ringing", "offhook" or "unknown" */
        @JavascriptInterface
        public String callState() {
            try {
                TelephonyManager tm = (TelephonyManager) getSystemService(TELEPHONY_SERVICE);
                switch (tm.getCallState()) {
                    case TelephonyManager.CALL_STATE_IDLE: return "idle";
                    case TelephonyManager.CALL_STATE_RINGING: return "ringing";
                    case TelephonyManager.CALL_STATE_OFFHOOK: return "offhook";
                }
            } catch (Exception ignored) { }
            return "unknown";
        }

        /**
         * The most recent outgoing call to this number since `sinceMs`.
         * {found, duration (seconds, 0 = not answered), date, number}
         */
        @JavascriptInterface
        public String lastCall(String number, double sinceMs) {
            JSONObject o = new JSONObject();
            try {
                o.put("found", false);
                if (!has(Manifest.permission.READ_CALL_LOG)) { o.put("error", "no-permission"); return o.toString(); }
                String want = tail(number);
                long since = (long) sinceMs - 10000;
                try (Cursor c = getContentResolver().query(
                        CallLog.Calls.CONTENT_URI,
                        new String[]{CallLog.Calls.NUMBER, CallLog.Calls.DURATION, CallLog.Calls.DATE, CallLog.Calls.TYPE},
                        CallLog.Calls.DATE + " >= ? AND " + CallLog.Calls.TYPE + " = ?",
                        new String[]{String.valueOf(since), String.valueOf(CallLog.Calls.OUTGOING_TYPE)},
                        CallLog.Calls.DATE + " DESC")) {
                    while (c != null && c.moveToNext()) {
                        String num = c.getString(0);
                        if (want.isEmpty() || tail(num).equals(want)) {
                            o.put("found", true);
                            o.put("number", num);
                            o.put("duration", c.getLong(1));
                            o.put("date", c.getLong(2));
                            break;
                        }
                    }
                }
                callInProgress = false;
            } catch (Exception e) {
                try { o.put("error", e.getMessage()); } catch (Exception ignored) { }
            }
            return o.toString();
        }

        @JavascriptInterface
        public boolean callInProgress() { return callInProgress; }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
            });
        }

        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
            catch (Exception e) { return "?"; }
        }

        /* ----- updates ----- */

        /** The page calls this once it has started, so a broken update can be detected. */
        @JavascriptInterface
        public void booted() { pageBooted = true; }

        @JavascriptInterface
        public int webVersion() { return usingLive ? liveWebVersion() : builtInWebVersion(); }

        /** True when newer screens have been downloaded and are waiting. */
        @JavascriptInterface
        public boolean webUpdateReady() { return webUpdateReady; }

        /** Switch to the newest downloaded screens now (call only when nothing is in progress). */
        @JavascriptInterface
        public void applyWebUpdate() { main.post(MainActivity.this::loadHome); }

        /** {available, versionCode, versionName, url, current} or {} if not checked yet. */
        @JavascriptInterface
        public String apkUpdate() { return apkInfo; }

        @JavascriptInterface
        public void checkUpdates() { checkForUpdates(); }

        /** Download the new APK and open Android's installer. Progress: window.onApkProgress(pct). */
        @JavascriptInterface
        public void installApk() {
            try {
                String url = new JSONObject(apkInfo).optString("url", "");
                if (url.startsWith("https://github.com/thechmanic-sketch/") || url.startsWith("https://techmanic.talenttrade.co.za/")) {
                    downloadAndInstallApk(url);
                }
            } catch (Exception ignored) { }
        }
    }
}
