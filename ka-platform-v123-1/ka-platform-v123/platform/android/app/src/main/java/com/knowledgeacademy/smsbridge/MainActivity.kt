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
        val unpair = Button(this).apply { text = "فصل الجهاز" }
        unpair.setOnClickListener {
            prefs.edit().remove("token").apply()
            BridgeService.stop(this)
            renderPairing()
        }
        root.addView(status); root.addView(log); root.addView(unpair)
        setContentView(root)
        requestSmsPermissions()
        BridgeService.start(this)
    }

    /* ---------------- صلاحيات SMS (أندرويد 6+) ---------------- */

    private fun requestSmsPermissions() {
        val need = mutableListOf<String>()
        for (p in listOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS)) {
            if (ContextCompat.checkSelfPermission(this, p) != PackageManager.PERMISSION_GRANTED) need.add(p)
        }
        if (need.isNotEmpty()) ActivityCompat.requestPermissions(this, need.toTypedArray(), 1)
    }

    private fun dip(v: Int): Int = (v * resources.displayMetrics.density).toInt()
    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    companion object {
        /** فلترة المرسلين — نفس قائمة الخادم المدمجة (الخادم يتحقق مجددًا: دفاع مزدوج). */
        fun senderAllowed(sender: String?): Boolean {
            val s = (sender ?: "").trim().lowercase(Locale.ROOT)
            if (s.isBlank()) return false
            val keys = listOf(
                "vodafonecash", "vodafone cash", "vf cash", "vfcash",
                "etisalatcash", "etisalat cash", "etisalat_cash",
                "orangecash", "orange cash",
                "we pay", "wepay", "we cash",
                "instapay", "insta pay",
                "bank", "cib", "nbe", "bm bank", "alexbank"
            )
            return keys.any { s.contains(it) || it.contains(s) }
        }
    }
}
