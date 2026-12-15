package app.flowtype.android

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import kotlin.math.sqrt

/**
 * One dictation: the mic starts IMMEDIATELY (audio is buffered in RAM while the
 * Gemini Live socket connects, so the first words are never lost), interim text
 * is streamed to the UI, and stop() finalizes like the desktop engine:
 * audioStreamEnd → wait for the last final / generationComplete → result.
 * All listener callbacks run on the main thread.
 */
class Dictation(
    private val prefs: Prefs,
    private val ui: Listener,
    /** DEBUG builds only: raw PCM16 16 kHz mono file played as if it were the mic (end-to-end tests). */
    private val fakeMic: java.io.File? = null,
) {
    enum class State { CONNECTING, LISTENING, FINISHING, DONE }

    interface Listener {
        fun onState(state: State)
        /** committed finals + current interim preview */
        fun onText(committed: String, interim: String)
        fun onLevel(level: Float)
        fun onResult(text: String)
        fun onError(message: String)
    }

    private val main = Handler(Looper.getMainLooper())
    private val lock = Object()
    private val pending = ArrayList<ByteArray>() // audio captured before setupComplete
    private var live: LiveClient? = null
    private var keys: List<String> = emptyList()
    private var keyTry = 0

    @Volatile private var recording = false
    private var stopping = false
    private var recThread: Thread? = null

    var state = State.CONNECTING
        private set

    private var committed = ""
    private var interim = ""
    private var ended = false      // audioStreamEnd sent
    private var turnDone = false   // generationComplete after the end
    private var finalsAfterEnd = 0
    private var settled = false
    private val settleRunnables = ArrayList<Runnable>()

    val text: String get() = joinText(committed, interim)

    @SuppressLint("MissingPermission") // caller checks RECORD_AUDIO
    fun start() {
        keys = prefs.keysInOrder()
        if (keys.isEmpty()) return fail("Chưa có API key — mở ứng dụng FlowType để dán key.")
        if (fakeMic != null) {
            recording = true
            setState(State.CONNECTING)
            recThread = Thread({ fakeLoop(fakeMic) }, "ft-fake-mic").apply { start() }
            connect()
            main.postDelayed(maxLen, MAX_MS)
            return
        }
        val minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, CHUNK * 4))
        } catch (e: Exception) {
            return fail("Không mở được micro: ${e.message}")
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return fail("Micro đang bận hoặc chưa được cấp quyền.")
        }
        recording = true
        setState(State.CONNECTING)
        rec.startRecording()
        recThread = Thread({ readLoop(rec) }, "ft-mic").apply { start() }
        connect()
        main.postDelayed(maxLen, MAX_MS)
    }

    private val maxLen = Runnable { if (recording) stop() }

    private fun connect() {
        val c = LiveClient(object : LiveClient.Listener {
            override fun onReady() {
                flushPending()
                main.post {
                    if (state == State.CONNECTING) setState(State.LISTENING)
                    if (ended) sendEnd()
                }
            }
            override fun onInterim(text: String) = main.post { gotInterim(text) }.let { }
            override fun onFinal(text: String) = main.post { gotFinal(text) }.let { }
            override fun onTurnComplete() = main.post { gotTurnComplete() }.let { }
            override fun onError(message: String, quotaOrKey: Boolean) = main.post { gotError(message, quotaOrKey) }.let { }
        })
        live = c
        c.connect(keys[keyTry], prefs.liveModel)
    }

    private fun readLoop(rec: AudioRecord) {
        val buf = ByteArray(CHUNK)
        try {
            while (recording) {
                val n = rec.read(buf, 0, buf.size)
                if (n <= 0) continue
                val chunk = buf.copyOf(n)
                level(chunk, n)
                synchronized(lock) {
                    val l = live
                    if (l != null && l.ready && pending.isEmpty()) l.sendPcm(chunk, n) else pending.add(chunk)
                }
            }
        } finally {
            try { rec.stop() } catch (_: Exception) {}
            rec.release()
        }
    }

    /** Plays [f] in real time (100 ms chunks), then silence — like a person who stopped talking. */
    private fun fakeLoop(f: java.io.File) {
        val data = f.readBytes()
        var pos = 0
        while (recording) {
            val chunk = if (pos < data.size) data.copyOfRange(pos, minOf(data.size, pos + CHUNK)) else ByteArray(CHUNK)
            pos += CHUNK
            level(chunk, chunk.size)
            synchronized(lock) {
                val l = live
                if (l != null && l.ready && pending.isEmpty()) l.sendPcm(chunk, chunk.size) else pending.add(chunk)
            }
            Thread.sleep(100)
        }
    }

    private fun flushPending() {
        synchronized(lock) {
            val l = live ?: return
            for (c in pending) l.sendPcm(c, c.size)
            pending.clear()
        }
    }

    private var lastLevelAt = 0L
    private fun level(pcm: ByteArray, n: Int) {
        val now = System.currentTimeMillis()
        if (now - lastLevelAt < 60) return
        lastLevelAt = now
        var sum = 0.0
        var i = 0
        while (i + 1 < n) {
            val s = ((pcm[i + 1].toInt() shl 8) or (pcm[i].toInt() and 0xff)).toShort().toDouble()
            sum += s * s
            i += 2
        }
        val rms = sqrt(sum / (n / 2).coerceAtLeast(1)) / 32768.0
        val lv = (rms * 8).coerceIn(0.0, 1.0).toFloat()
        main.post { if (recording) ui.onLevel(lv) }
    }

    // ------------------------------------------------------------ server events

    private fun gotInterim(t: String) {
        if (settled) return
        interim = t
        ui.onText(committed, interim)
        if (ended) armDeadline()
    }

    private fun gotFinal(t: String) {
        if (settled) return
        committed = joinText(committed, t)
        interim = ""
        ui.onText(committed, interim)
        if (ended) {
            finalsAfterEnd++
            armQuiet()
        }
    }

    private fun gotTurnComplete() {
        if (settled || !ended) return
        turnDone = true
        if (interim.isEmpty()) settle()
    }

    private fun gotError(message: String, quotaOrKey: Boolean) {
        if (settled) return
        val l = live
        // Not connected yet and another key exists → retry silently (audio is still buffered).
        if (l != null && !l.ready && quotaOrKey && keyTry + 1 < keys.size && committed.isEmpty()) {
            l.close()
            keyTry++
            prefs.rotateKey()
            connect()
            return
        }
        if (quotaOrKey) prefs.rotateKey()
        if (committed.isNotEmpty() || interim.isNotEmpty()) {
            // Keep what we already have rather than losing the dictation.
            stopMic()
            settle()
        } else {
            stopMic()
            fail(message)
        }
    }

    // ---------------------------------------------------------------- stopping

    /** User finished speaking → finalize and deliver the result. */
    fun stop() {
        if (stopping || settled) return
        stopping = true
        main.removeCallbacks(maxLen)
        // Short tail so the last syllable isn't clipped.
        main.postDelayed({
            stopMic()
            ended = true
            setState(State.FINISHING)
            val l = live
            if (l != null && l.ready) sendEnd()
            // else: onReady() flushes the buffer and sends the end
            later(WATCHDOG_MS) { settle() }
            later(CONNECT_WAIT_MS) { if (live?.ready != true) gotError("Không kết nối được Gemini (mạng?).", false) }
        }, TAIL_MS)
    }

    private fun sendEnd() {
        flushPending()
        live?.endStream()
        turnDone = false
        finalsAfterEnd = 0
        armDeadline()
    }

    /** Hard limit while an interim waits to be finalized; shorter when nothing is pending. */
    private var deadline: Runnable? = null
    private fun armDeadline() {
        deadline?.let { main.removeCallbacks(it) }
        val ms = if (interim.isEmpty()) NOTHING_PENDING_MS else FINAL_DEADLINE_MS
        deadline = later(ms) { settle() }
    }

    private var quiet: Runnable? = null
    private fun armQuiet() {
        quiet?.let { main.removeCallbacks(it) }
        quiet = later(QUIET_AFTER_FINAL_MS) { if (interim.isEmpty()) settle() }
    }

    private fun later(ms: Long, f: () -> Unit): Runnable {
        val r = Runnable(f)
        settleRunnables.add(r)
        main.postDelayed(r, ms)
        return r
    }

    private fun settle() {
        if (settled) return
        settled = true
        clearTimers()
        live?.close()
        val result = text.trim()
        setState(State.DONE)
        ui.onResult(result)
    }

    /** Abort without a result (keyboard closed, user cancelled). */
    fun cancel() {
        settled = true
        clearTimers()
        stopMic()
        live?.close()
        state = State.DONE
    }

    private fun stopMic() {
        recording = false
        recThread?.join(400)
        recThread = null
    }

    private fun clearTimers() {
        main.removeCallbacks(maxLen)
        settleRunnables.forEach { main.removeCallbacks(it) }
        settleRunnables.clear()
    }

    private fun fail(msg: String) {
        settled = true
        clearTimers()
        live?.close()
        state = State.DONE
        main.post { ui.onError(msg) }
    }

    private fun setState(s: State) {
        state = s
        ui.onState(s)
    }

    companion object {
        const val RATE = LiveClient.RATE
        private const val CHUNK = RATE * 2 / 10 // 100 ms of PCM16
        private const val TAIL_MS = 250L
        private const val MAX_MS = 10 * 60_000L
        private const val FINAL_DEADLINE_MS = 3500L
        private const val NOTHING_PENDING_MS = 1500L
        private const val QUIET_AFTER_FINAL_MS = 700L
        private const val CONNECT_WAIT_MS = 9000L
        private const val WATCHDOG_MS = 12_000L

        /** Append a final segment with sane spacing (port of text.ts joinText). */
        fun joinText(prev: String, next: String): String {
            if (prev.isEmpty()) return next.trim()
            if (next.isEmpty()) return prev
            if (prev.last().isWhitespace() || next.first().isWhitespace()) return (prev + next).replace(Regex("\\s{2,}"), " ")
            if (Regex("^[.,!?;:…)\\]}%]").containsMatchIn(next)) return prev + next
            return "$prev $next"
        }
    }
}
