package za.co.techmanic.dialer;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Reminders for site demos and call-backs: a phone notification 1 hour before.
 * The web part (demos.js) sends the list with Android.setReminders(json); it is kept in
 * SharedPreferences so the alarms can be set again after the phone restarts.
 * Each item: {id, at (ms, when to notify), title, text}.
 */
public class ReminderReceiver extends BroadcastReceiver {

    static final String ACTION = "za.co.techmanic.dialer.REMIND";
    static final String CHANNEL = "reminders";
    private static final String PREFS = "dialer", KEY = "reminders";

    @Override
    public void onReceive(Context ctx, Intent i) {
        String a = i.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
            schedule(ctx, ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]"));
            return;
        }
        if (!ACTION.equals(a)) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        channel(nm);
        Intent open = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String text = i.getStringExtra("text");
        Notification n = new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(i.getStringExtra("title"))
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build();
        try { nm.notify(i.getIntExtra("nid", 1), n); } catch (SecurityException e) { /* notifications not allowed */ }
    }

    static void channel(NotificationManager nm) {
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel c = new NotificationChannel(CHANNEL, "Demo and call-back reminders", NotificationManager.IMPORTANCE_HIGH);
        c.setDescription("1 hour before a site demo or a call-back");
        nm.createNotificationChannel(c);
    }

    /** Cancel the alarms set before, then set one for each item still in the future. Returns how many were set. */
    static int schedule(Context ctx, String json) {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        try {
            JSONArray old = new JSONArray(p.getString(KEY, "[]"));
            for (int k = 0; k < old.length(); k++) am.cancel(pending(ctx, old.getJSONObject(k), null));
        } catch (Exception e) { /* nothing saved yet */ }
        int set = 0;
        JSONArray keep = new JSONArray();
        try {
            JSONArray list = new JSONArray(json == null ? "[]" : json);
            long now = System.currentTimeMillis();
            boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            for (int k = 0; k < list.length() && set < 200; k++) {
                JSONObject o = list.getJSONObject(k);
                long at = o.optLong("at", 0);
                if (at <= now) continue;
                PendingIntent pi = pending(ctx, o, o);
                if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                keep.put(o);
                set++;
            }
        } catch (Exception e) { /* bad list: keep what was set */ }
        p.edit().putString(KEY, keep.toString()).apply();
        return set;
    }

    private static PendingIntent pending(Context ctx, JSONObject o, JSONObject extras) {
        int code = o.optString("id", "").hashCode();
        Intent i = new Intent(ctx, ReminderReceiver.class).setAction(ACTION);
        if (extras != null) {
            i.putExtra("title", extras.optString("title", "Reminder"));
            i.putExtra("text", extras.optString("text", ""));
            i.putExtra("nid", code);
        }
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
