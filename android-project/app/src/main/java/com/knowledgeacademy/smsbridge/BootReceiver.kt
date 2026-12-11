package com.knowledgeacademy.smsbridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** إقلاع الهاتف → إعادة تشغيل الخدمة فورًا (بلا فتح التطبيق). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            val prefs = context.getSharedPreferences("sms_bridge", Context.MODE_PRIVATE)
            if (prefs.getString("token", null) != null) BridgeService.start(context)
        }
    }
}
