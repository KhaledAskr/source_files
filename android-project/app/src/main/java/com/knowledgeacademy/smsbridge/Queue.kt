package com.knowledgeacademy.smsbridge

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * الطابور المحلي الدائم — لا رسالة تضيع أبداً:
 * كل رسالة مفلترة تُخزَّن فورًا ثم يُحاول إرسالها؛ الفشل (لا شبكة/خادم نائم)
 * يتركها بالطابور وتُعاد المحاولة كل 30 ثانية أو عند إعادة الاتصال.
 */
object Queue {
    private const val MAX = 500
    private lateinit var prefs: SharedPreferences

    fun init(ctx: Context) {
        if (!::prefs.isInitialized) prefs = ctx.getSharedPreferences("sms_queue", Context.MODE_PRIVATE)
    }

    @Synchronized
    fun enqueue(ctx: Context, sender: String, body: String, receivedAt: Long) {
        init(ctx)
        val arr = load()
        // إزالة تكرار محلية (نفس المرسل+النص+الوقت)
        if (arr.length() > 0) {
            val dup = (0 until arr.length()).any { i ->
                val o = arr.optJSONObject(i) ?: return@any false
                o.optString("sender") == sender && o.optString("body") == body && o.optLong("receivedAt") == receivedAt
            }
            if (dup) return
        }
        arr.put(JSONObject().apply {
            put("sender", sender); put("body", body); put("receivedAt", receivedAt)
        })
        while (arr.length() > MAX) arr.remove(0)
        prefs.edit().putString("q", arr.toString()).apply()
    }

    @Synchronized
    fun drain(ctx: Context, block: (JSONArray) -> Unit) {
        init(ctx)
        val arr = load()
        if (arr.length() == 0) return
        block(arr)
    }

    @Synchronized
    fun removeSent(ctx: Context, sentCount: Int) {
        init(ctx)
        val arr = load()
        val rest = JSONArray()
        for (i in sentCount until arr.length()) rest.put(arr.get(i))
        prefs.edit().putString("q", rest.toString()).apply()
    }

    @Synchronized
    fun size(ctx: Context): Int { init(ctx); return load().length() }

    private fun load(): JSONArray =
        try { JSONArray(prefs.getString("q", "[]")) } catch (_: Exception) { JSONArray() }
}
