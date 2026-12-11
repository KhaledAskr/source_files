package com.knowledgeacademy.smsbridge

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.telephony.SmsMessage
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * جسر المدفوعات — نقطة الدخول الوحيدة للواجهة: شاشة الاقتران ثم الحالة.
 * صفر مكتبات خارجية: AndroidX الأساسية فقط المضمّنة في القالب.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var prefs: SharedPreferences

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("sms_bridge", Context.MODE_PRIVATE)
        if (prefs.getString("token", null) == null) renderPairing() else renderStatus()
    }

    /* ---------------- شاشة الاقتران: كود 6 أرقام من لوحة المالك ---------------- */

    private fun renderPairing() {
        val pad = dip(20)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
        }
        val title = TextView(this).apply {
            text = "جسر المدفوعات — اقتران"
            textSize = 20f
            textDirection = TextView.TEXT_DIRECTION_RTL
        }
        val hint = TextView(this).apply {
            text = "من لوحة المالك: جسر الرسائل ← اقتران جهاز جديد ← أدخل الرمز هنا"
            textSize = 14f
            textDirection = TextView.TEXT_DIRECTION_RTL
            setPadding(0, dip(8), 0, dip(16))
        }
        val server = EditText(this).apply {
            this.hint = "https://رابط-المنصة"
            setText(prefs.getString("serverUrl", ""))
        }
        val code = EditText(this).apply { this.hint = "رمز الاقتران (6 أرقام)" }
        val btn = Button(this).apply { text = "اقتران" }
        btn.setOnClickListener { pair(server.text.toString().trim(), code.text.toString().trim()) }
        root.addView(title); root.addView(hint); root.addView(server); root.addView(code); root.addView(btn)
        setContentView(root)
    }

    private fun pair(serverUrl: String, code: String) {
        if (serverUrl.isBlank() || !code.all { it.isDigit() } || code.length != 6) {
            toast("أدخل رابط الخادم ورمزًا من 6 أرقام"); return
        }
        prefs.edit().putString("serverUrl", serverUrl.trimEnd('/')).apply()
        Thread {
            try {
                val resp = Http.post("$serverUrl/api/sms-bridge/claim", """{"code":"$code"}""")
                val token = Json.str(resp, "token")
                if (token.isNullOrBlank()) runOnUiThread { toast("فشل الاقتران: رمز غير صالح أو منتهي") }
                else {
                    prefs.edit().putString("token", token).apply()
                    runOnUiThread { toast("تم الاقتران ✓"); renderStatus() }
                    BridgeService.start(this@MainActivity)
                }
            } catch (e: Exception) {
                runOnUiThread { toast("تعذّر الوصول للخادم: ${e.message}") }
            }
        }.start()
    }

    /* ---------------- شاشة الحالة: الجهاز مقترن ويعمل ---------------- */

    @SuppressLint("SetTextI18n")
    private fun renderStatus() {
        val pad = dip(20)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
        }
        val status = TextView(this).apply {
            text = "الجهاز مقترن ✓\nالجسر يعمل في الخلفية ويقرأ رسائل المحافظ فقط.\nرسائل الدفع تُرسَل فورًا للمنصة."
            textSize = 16f
            textDirection = TextView.TEXT_DIRECTION_RTL
        }
        val log = TextView(this).apply {
            textSize = 12f
            textDirection = TextView.TEXT_DIRECTION_RTL
            setPadding(0, dip(12), 0, dip(12))
            text = prefs.getString("lastLog", "لا سجل بعد")
        }
        val settings = Button(this).apply { text = "إعدادات الجسر" }
        settings.setOnClickListener { renderSettings() }
        val unpair = Button(this).apply { text = "فصل الجهاز" }
        unpair.setOnClickListener {
            prefs.edit().remove("token").apply()
            BridgeService.stop(this)
            renderPairing()
        }
        root.addView(status); root.addView(log); root.addView(settings); root.addView(unpair)
        setContentView(root)
        requestSmsPermissions()
        BridgeService.start(this)
    }

    /* ---------------- صلاحيات SMS (أندرويد 6+) ---------------- */

    private fun requestSmsPermissions() {
        val need = mutableListOf<String>()
        val permissions = mutableListOf(Manifest.permission.RECEIVE_SMS)
        if (Build.VERSION.SDK_INT >= 33) permissions.add(Manifest.permission.POST_NOTIFICATIONS)
        for (p in permissions) {
            if (ContextCompat.checkSelfPermission(this, p) != PackageManager.PERMISSION_GRANTED) need.add(p)
        }
        if (need.isNotEmpty()) ActivityCompat.requestPermissions(this, need.toTypedArray(), 1)
    }

    private fun batteryPct(): Int {
        val intent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return 100
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        return if (level >= 0 && scale > 0) level * 100 / scale else 100
    }

    private fun dip(v: Int): Int = (v * resources.displayMetrics.density).toInt()
    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    companion object {
        /** يطابق أسماء المرسلين التي يحددها المستخدم في إعدادات الهاتف. */
        fun senderAllowed(context: Context, sender: String?): Boolean {
            val normalize: (String) -> String = { value ->
                value.lowercase(Locale.ROOT).filter { it.isLetterOrDigit() }
            }
            val prefs = context.getSharedPreferences("sms_bridge", Context.MODE_PRIVATE)
            val configured = prefs.getString("allowedSenders", "VF-Cash") ?: "VF-Cash"
            val candidates = configured.split(',', '\n', ';', '|')
                .map { normalize(it.trim()) }.filter { it.isNotBlank() }
            val incoming = normalize(sender ?: "")
            return incoming.isNotBlank() && candidates.any { incoming == it }
        }
    }

    /** شاشة إعدادات محلية: رابط المنصة، أسماء مرسلي SMS، وفترة إعادة المحاولة. */
    private fun renderSettings() {
        val pad = dip(20)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
        }
        val title = TextView(this).apply { text = "إعدادات جسر المدفوعات"; textSize = 20f }
        val url = EditText(this).apply {
            hint = "رابط المنصة مثل https://example.com"
            setSingleLine(true)
            setText(prefs.getString("serverUrl", ""))
        }
        val sendersLabel = TextView(this).apply {
            text = "أسماء مرسلي رسائل المحافظ (افصل بين الأسماء بفاصلة أو سطر جديد)"
            textSize = 14f
        }
        val senders = EditText(this).apply {
            hint = "VF-Cash\nEtisalat Cash\nOrange Cash"
            minLines = 3
            setText(prefs.getString("allowedSenders", "VF-Cash"))
        }
        val intervalLabel = TextView(this).apply { text = "فترة إعادة المحاولة بالثواني (10–3600)" }
        val interval = EditText(this).apply {
            hint = "30"
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
            setText((prefs.getLong("retryIntervalMs", 30_000L) / 1000L).toString())
        }
        val testConnection = Button(this).apply { text = "اختبار الاتصال بالمنصة" }
        testConnection.setOnClickListener {
            val server = url.text.toString().trim().trimEnd('/')
            val token = prefs.getString("token", null)
            if (server.isBlank() || token.isNullOrBlank()) {
                toast("أدخل رابط المنصة وتأكد من اقتران الجهاز أولاً"); return@setOnClickListener
            }
            testConnection.isEnabled = false
            Thread {
                try {
                    Http.post("$server/api/sms-bridge/heartbeat", """{"batteryPct":${batteryPct()},"appVersion":"${BuildConfig.VERSION_NAME}"}""", token)
                    runOnUiThread { toast("الاتصال ناجح ✓ والمنصة تعرف الجهاز"); testConnection.isEnabled = true }
                } catch (e: Exception) {
                    runOnUiThread { toast("فشل الاتصال: ${e.message?.take(140)}"); testConnection.isEnabled = true }
                }
            }.start()
        }
        val save = Button(this).apply { text = "حفظ الإعدادات" }
        save.setOnClickListener {
            val server = url.text.toString().trim().trimEnd('/')
            val names = senders.text.toString().trim()
            val seconds = interval.text.toString().toLongOrNull()
            if (server.isBlank() || !server.startsWith("https://") && !server.startsWith("http://")) {
                toast("أدخل رابط منصة صحيحاً يبدأ بـ https:// أو http://"); return@setOnClickListener
            }
            if (names.isBlank()) { toast("أدخل اسم مرسل واحداً على الأقل"); return@setOnClickListener }
            if (seconds == null || seconds !in 10L..3600L) { toast("فترة المحاولة يجب أن تكون بين 10 و3600 ثانية"); return@setOnClickListener }
            prefs.edit().putString("serverUrl", server)
                .putString("allowedSenders", names)
                .putLong("retryIntervalMs", seconds * 1000L).apply()
            toast("تم حفظ الإعدادات"); renderStatus()
        }
        val back = Button(this).apply { text = "رجوع"; setOnClickListener { renderStatus() } }
        root.addView(title); root.addView(url); root.addView(sendersLabel); root.addView(senders)
        root.addView(intervalLabel); root.addView(interval); root.addView(testConnection); root.addView(save); root.addView(back)
        setContentView(root)
    }
}