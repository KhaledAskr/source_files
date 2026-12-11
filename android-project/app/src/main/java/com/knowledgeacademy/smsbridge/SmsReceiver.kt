package com.knowledgeacademy.smsbridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.telephony.SmsMessage

/**
 * مستقبِل رسائل المحافظ — الفلترة على الجهاز قبل أي شيء:
 * رسائل مرسلي المحافظ فقط تمرّ (البقية لا تلمس التطبيق أصلاً)،
 * والخادم يعيد التحقق (دفاع مزدوج).
 */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val msgs: Array<SmsMessage> = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val sender = msgs.firstOrNull()?.originatingAddress ?: return
        if (!MainActivity.senderAllowed(context, sender)) return

        val body = StringBuilder()
        var ts = System.currentTimeMillis()
        for (m in msgs) { body.append(m.displayMessageBody ?: ""); ts = m.timestampMillis }
        val text = body.toString().trim()
        if (text.isEmpty()) return

        // تسليم للطابور الدائم — الإرسال يحاول فورًا ويعيد المحاولة عند استعادة الشبكة
        Queue.enqueue(context, sender, text, ts)
        BridgeService.start(context)
    }
}
