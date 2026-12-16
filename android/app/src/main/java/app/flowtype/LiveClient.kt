package app.flowtype

import helium314.keyboard.latin.R

import android.util.Base64
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Gemini Live transcription over a raw WebSocket (same protocol as the desktop app's live.ts):
 *   setup:   { setup: { model, generationConfig:{responseModalities:[TEXT]}, inputAudioTranscription:{} } }
 *   audio:   { realtimeInput: { audio: { data: base64 PCM16, mimeType: "audio/pcm;rate=16000" } } }
 *   end:     { realtimeInput: { audioStreamEnd: true } }  → the server finalizes now
 *   receive: serverContent.interimInputTranscription.text (cumulative preview, replaces)
 *            serverContent.inputTranscription.text        (final segment, appended)
 *            serverContent.generationComplete / turnComplete (end of turn)
 * The AI Studio Developer API rejects languageCodes/mode/customVocabulary → `{}`.
 * Callbacks arrive on OkHttp's reader thread.
 */
class LiveClient(private val listener: Listener) {
    interface Listener {
        fun onReady()
        fun onInterim(text: String)
        fun onFinal(text: String)
        fun onTurnComplete()
        /** Closed without us asking (error, network, invalid key…). */
        fun onError(message: String, quotaOrKey: Boolean)
    }

    private var ws: WebSocket? = null
    @Volatile var ready = false
        private set
    @Volatile private var closedByUs = false

    fun connect(apiKey: String, model: String) {
        val url = "wss://generativelanguage.googleapis.com/ws/" +
            "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
            java.net.URLEncoder.encode(apiKey, "UTF-8")
        // Same as @google/genai (verified on desktop). The URL is never logged.
        val req = Request.Builder().url(url).build()
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val setup = JSONObject()
                    .put("model", if (model.startsWith("models/")) model else "models/$model")
                    .put("generationConfig", JSONObject().put("responseModalities", org.json.JSONArray().put("TEXT")))
                    .put("inputAudioTranscription", JSONObject())
                webSocket.send(JSONObject().put("setup", setup).toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) = handle(text)
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = handle(bytes.utf8())

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                closed(code, reason)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code ?: 0
                closed(if (code > 0) code else 1006, t.message ?: "")
            }
        })
    }

    private fun handle(raw: String) {
        val msg = try { JSONObject(raw) } catch (_: Exception) { return }
        if (msg.has("setupComplete")) {
            ready = true
            listener.onReady()
        }
        val sc = msg.optJSONObject("serverContent") ?: return
        sc.optJSONObject("interimInputTranscription")?.let { listener.onInterim(it.optString("text", "")) }
        sc.optJSONObject("inputTranscription")?.let { fin ->
            val t = fin.optString("text", "")
            if (t.isNotEmpty()) listener.onFinal(t)
        }
        if (sc.optBoolean("generationComplete") || sc.optBoolean("turnComplete")) listener.onTurnComplete()
    }

    private fun closed(code: Int, reason: String) {
        val wasReady = ready
        ready = false
        if (closedByUs) return
        closedByUs = true
        val r = reason.trim()
        val keyOrQuota = code == 1008 || code == 401 || code == 403 || code == 429 ||
            Regex("api key|API_KEY|permission|unauth|quota|exhaust|rate", RegexOption.IGNORE_CASE).containsMatchIn(r)
        val text = when {
            Regex("quota|exhaust|rate|429", RegexOption.IGNORE_CASE).containsMatchIn(r) || code == 429 -> "Hết lượt dùng Gemini cho key này."
            keyOrQuota -> "API key không hợp lệ hoặc không có quyền."
            code == 1006 && !wasReady -> "Không kết nối được Gemini (mạng?)."
            code == 1006 -> "Mất kết nối mạng."
            r.isNotEmpty() -> "Gemini đóng kết nối: ${r.take(120)}"
            else -> "Gemini đóng kết nối (mã $code)."
        }
        listener.onError(text, keyOrQuota)
    }

    /** PCM16 little-endian mono 16 kHz. */
    fun sendPcm(pcm: ByteArray, len: Int): Boolean {
        val w = ws ?: return false
        if (!ready) return false
        val b64 = Base64.encodeToString(pcm, 0, len, Base64.NO_WRAP)
        val audio = JSONObject().put("data", b64).put("mimeType", "audio/pcm;rate=$RATE")
        return w.send(JSONObject().put("realtimeInput", JSONObject().put("audio", audio)).toString())
    }

    fun endStream(): Boolean {
        val w = ws ?: return false
        if (!ready) return false
        return w.send(JSONObject().put("realtimeInput", JSONObject().put("audioStreamEnd", true)).toString())
    }

    fun close() {
        closedByUs = true
        ready = false
        ws?.close(1000, null)
        ws = null
    }

    companion object {
        const val RATE = 16000
        const val DEFAULT_MODEL = "gemini-3.5-transcribe-live"

        val http: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .build()
        }
    }
}
