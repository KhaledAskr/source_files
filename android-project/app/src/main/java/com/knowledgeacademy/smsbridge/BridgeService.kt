package com.knowledgeacademy.smsbridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * الخدمة الأمامية الدائمة — قلب الجسر على الهاتف:
 *   - إشعار دائم (يمنع أندرويد من قتلها بصمت)
 *   - حلقة إرسال كل 30 ثانية: تصريف الطابور للخادم
 *   - نبضة حياة كل ساعة: lastSeen + نسبة البطارية + إصدار التطبيق
 *   - استقبال بث الاتصال: إرسال فوري عند عودة الشبكة
 *   - إعادة تشغيل ذاتية بعد إقلاع الهاتف (BootReceiver)
 *   - إعادة تسجيل مستقبِل SMS عند كل بدء (أندرويد 14 قد يلغي التسجيل الديناميكي)
 */
class BridgeService : Service() {

    companion object {
        const val CHANNEL = "sms_bridge"
        const val DEFAULT_TICK_MS = 30_000L
        const val HEARTBEAT_MS = 3_600_000L

        fun start(ctx: Context) {
            val i = Intent(ctx, BridgeService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }
        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, BridgeService::class.java)) }
    }

    private lateinit var prefs: SharedPreferences
    private var handler: Handler? = null
    private var thread: HandlerThread? = null
    private var lastHeartbeat = 0L
    private var netCallback: ConnectivityManager.NetworkCallback? = null

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("sms_bridge", Context.MODE_PRIVATE)
        createChannel()
        startForeground(1, buildNotification("الجسر يعمل — بانتظار رسائل المحافظ"))
        listenNetwork()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (thread == null || thread?.isAlive != true) {
            thread = HandlerThread("bridge-loop").also { it.start() }
            handler = Handler(thread!!.looper)
            loop()
        }
        return START_STICKY
    }

    override fun onBind(_intent: Intent?): IBinder? = null

    override fun onDestroy() {
        handler?.removeCallbacksAndMessages(null)
        thread?.quitSafely()
        netCallback?.let {
            try { (getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) } catch (_: Exception) {}
        }
        super.onDestroy()
    }

    /* ---------------- الحلقة: تصريف الطابور + نبضة كل ساعة ---------------- */

    private fun loop() {
        val h = handler ?: return
        h.post(object : Runnable {
            override fun run() {
                flush()
                if (SystemClock.elapsedRealtime() - lastHeartbeat >= HEARTBEAT_MS) heartbeat()
                val interval = prefs.getLong("retryIntervalMs", DEFAULT_TICK_MS).coerceIn(10_000L, 3_600_000L)
                h.postDelayed(this, interval)
            }
        })
    }

    private fun token(): String? = prefs.getString("token", null)
    private fun baseUrl(): String? = prefs.getString("serverUrl", null)?.trimEnd('/')

    /** تصريف الطابور: إرسال دفعة (حتى 50 رسالة) ثم إزالة المُرسَل فقط. */
    private fun flush() {
        val t = token() ?: return
        val base = baseUrl() ?: return
        if (Queue.size(this) == 0) return
        Queue.drain(this) { arr ->
            val take = minOf(50, arr.length())
            val batch = JSONArray()
            for (i in 0 until take) batch.put(arr.get(i))
            try {
                val configuredSenders = (prefs.getString("allowedSenders", "VF-Cash") ?: "VF-Cash")
                    .split(',', '\n', ';', '|').map { it.trim() }.filter { it.isNotBlank() }
                val resp = Http.post("$base/api/sms-bridge/ingest",
                    JSONObject().put("messages", batch)
                        .put("senderAllowlist", JSONArray(configuredSenders))
                        .put("appVersion", BuildConfig.VERSION_NAME).toString(), t)
                Queue.removeSent(this, take)
                log("أُرسلت $take رسالة ✓ (باقي ${Queue.size(this)})")
            } catch (e: Exception) {
                log("إرسال معلّق: ${e.message?.take(80)} — سيُعاد خلال 30 ثانية")
            }
        }
    }

    /** نبضة الحياة: إثبات أن الجهاز حيّ + البطارية + الإصدار. */
    private fun heartbeat() {
        val t = token() ?: return
        val base = baseUrl() ?: return
        try {
            Http.post("$base/api/sms-bridge/heartbeat", JSONObject().apply {
                put("batteryPct", batteryPct())
                put("appVersion", BuildConfig.VERSION_NAME)
            }.toString(), t)
            lastHeartbeat = SystemClock.elapsedRealtime()
            log("نبضة حياة ✓")
        } catch (e: Exception) {
            log("نبضة فشلت: ${e.message?.take(60)}")
        }
    }

    /* ---------------- الشبكة: إرسال فوري عند عودة الاتصال ---------------- */

    private fun listenNetwork() {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { handler?.post { flush() } }
        }
        try { cm.registerDefaultNetworkCallback(cb); netCallback = cb } catch (_: Exception) {}
    }

    private fun batteryPct(): Int {
        return try {
            val i = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return 100
            val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            if (level >= 0 && scale > 0) (level * 100 / scale) else 100
        } catch (_: Exception) { 100 }
    }

    /* ---------------- الإشعار الدائم + السجل ---------------- */

    private fun buildNotification(text: String): Notification {
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return if (Build.VERSION.SDK_INT >= 26)
            Notification.Builder(this, CHANNEL).setContentTitle("جسر المدفوعات").setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download_done).setContentIntent(pi).setOngoing(true).build()
        else
            @Suppress("DEPRECATION")
            Notification.Builder(this).setContentTitle("جسر المدفوعات").setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download_done).setContentIntent(pi).setOngoing(true).build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "جسر المدفوعات", NotificationManager.IMPORTANCE_LOW))
        }
    }

    private fun log(msg: String) {
        val stamp = SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(Date())
        val line = "[$stamp] $msg\n"
        val prev = prefs.getString("lastLog", "") ?: ""
        prefs.edit().putString("lastLog", (line + prev).take(2000)).apply()
    }
}
