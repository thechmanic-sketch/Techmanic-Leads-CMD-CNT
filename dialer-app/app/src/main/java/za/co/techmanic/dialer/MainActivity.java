package za.co.techmanic.dialer;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.CallLog;
import android.telephony.TelephonyManager;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

/**
 * A thin native shell. The screens live in assets/www (HTML/JS) and talk to
 * Supabase directly. This class only does what a web page can't:
 * place calls, tell when a call ended, and read the call's real duration.
 */
public class MainActivity extends Activity {

    private static final String HOME = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final int REQ_PERMS = 7;
    private static final String[] PERMS = {
            Manifest.permission.CALL_PHONE,
            Manifest.permission.READ_CALL_LOG,
            Manifest.permission.READ_PHONE_STATE
    };

    private WebView web;
    private boolean callInProgress = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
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

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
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
        });

        web.addJavascriptInterface(new Bridge(), "Android");
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(HOME);

        if (!hasAllPermissions()) requestPermissions(PERMS, REQ_PERMS);
    }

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

    /** Methods the page can call as window.Android.xxx() */
    private class Bridge {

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
    }
}
