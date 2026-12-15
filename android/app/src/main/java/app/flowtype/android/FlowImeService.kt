package app.flowtype.android

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.inputmethodservice.InputMethodService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.ImageButton
import android.widget.TextView
import android.widget.Toast

/**
 * ② FlowType voice keyboard.
 * Opening it (Gboard's globe / keyboard-switch key) starts listening at once;
 * tap the mic to finish → the text (optionally AI-edited / translated) is inserted.
 * ⌨ returns to the previous keyboard (Gboard).
 */
class FlowImeService : InputMethodService(), Dictation.Listener {
    private lateinit var prefs: Prefs
    private val main = Handler(Looper.getMainLooper())

    private var root: View? = null
    private lateinit var mic: MicButton
    private lateinit var status: TextView
    private lateinit var preview: TextView
    private lateinit var aiChip: TextView
    private lateinit var langChip: TextView

    private var dict: Dictation? = null
    private var polishing: Thread? = null
    @Volatile private var polishGen = 0
    /** text currently shown as composing (underlined) in the editor */
    private var composing = ""
    /** last raw transcript (inserted as-is if the user skips the AI edit) */
    private var rawText = ""

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
    }

    override fun onCreateInputView(): View {
        val v = layoutInflater.inflate(R.layout.keyboard, null)
        root = v
        // Android 15+: the keyboard window is edge-to-edge → keep keys above the navigation bar
        // (its back ⌄ and keyboard-switch buttons are drawn over the IME).
        val basePad = v.paddingBottom
        v.setOnApplyWindowInsetsListener { view, insets ->
            val nav = if (Build.VERSION.SDK_INT >= 30) {
                insets.getInsets(android.view.WindowInsets.Type.navigationBars()).bottom
            } else {
                @Suppress("DEPRECATION") insets.systemWindowInsetBottom
            }
            view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, basePad + nav)
            insets
        }
        mic = v.findViewById(R.id.kb_mic)
        status = v.findViewById(R.id.kb_status)
        preview = v.findViewById(R.id.kb_preview)
        aiChip = v.findViewById(R.id.kb_ai)
        langChip = v.findViewById(R.id.kb_lang)

        mic.setOnClickListener { haptic(it); onMicTap() }
        v.findViewById<ImageButton>(R.id.kb_switch).apply {
            setOnClickListener { haptic(it); backToKeyboard() }
            setOnLongClickListener { imm().showInputMethodPicker(); true }
        }
        v.findViewById<ImageButton>(R.id.kb_settings).setOnClickListener { openApp() }
        aiChip.setOnClickListener {
            haptic(it)
            prefs.polish = !prefs.polish
            if (!prefs.polish) prefs.lang = Langs.KEEP
            refreshChips()
            hint(if (prefs.polish) "✨ Biên tập AI: bật — ${Polish.preset(prefs.style).label}" else "✨ Biên tập AI: tắt")
        }
        langChip.setOnClickListener { haptic(it); cycleLang() }
        langChip.setOnLongClickListener { prefs.lang = Langs.KEEP; refreshChips(); true }

        repeatKey(v.findViewById(R.id.kb_del)) { deleteOne() }
        v.findViewById<ImageButton>(R.id.kb_enter).setOnClickListener { haptic(it); enter() }
        mapOf(R.id.kb_comma to ",", R.id.kb_dot to ".", R.id.kb_q to "?", R.id.kb_ex to "!").forEach { (id, s) ->
            v.findViewById<TextView>(id).setOnClickListener { haptic(it); punct(s) }
        }
        v.findViewById<TextView>(R.id.kb_space).setOnClickListener { haptic(it); commit(" ", smartSpace = false) }
        refreshChips()
        showIdle()
        return v
    }

    // --------------------------------------------------------------- lifecycle

    /** A voice keyboard is useful even with a hardware keyboard attached (tablets, Chromebooks). */
    override fun onEvaluateInputViewShown(): Boolean {
        super.onEvaluateInputViewShown()
        return true
    }

    override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        refreshChips()
        if (dict != null || polishing != null) return
        when {
            !hasMic() -> showProblem("Cần quyền micro — chạm ⚙ để cấp quyền")
            !prefs.hasKey -> showProblem("Chưa có API key — chạm ⚙ để dán key")
            prefs.autoStart && !restarting && !isPassword(info) -> startDictation()
            else -> showIdle()
        }
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        // Keyboard hidden while listening → finish and insert what was said (clipboard if the field is gone).
        if (dict?.state == Dictation.State.CONNECTING || dict?.state == Dictation.State.LISTENING) dict?.stop()
        super.onFinishInputView(finishingInput)
    }

    override fun onDestroy() {
        dict?.cancel()
        dict = null
        Polish.cancel()
        super.onDestroy()
    }

    // -------------------------------------------------------------- dictation

    private fun onMicTap() {
        val d = dict
        when {
            polishing != null -> skipPolish()
            d == null -> when {
                !hasMic() || !prefs.hasKey -> openApp()
                else -> startDictation()
            }
            d.state == Dictation.State.CONNECTING || d.state == Dictation.State.LISTENING -> d.stop()
            else -> {} // finishing — wait
        }
    }

    private fun startDictation() {
        if (!hasMic()) return showProblem("Cần quyền micro — chạm ⚙ để cấp quyền")
        val fake = if (isDebuggable()) java.io.File(getExternalFilesDir(null), "fake_mic.pcm").takeIf { it.exists() } else null
        val d = Dictation(prefs, this, fake)
        dict = d
        preview.text = ""
        composing = ""
        d.start()
    }

    override fun onState(state: Dictation.State) {
        when (state) {
            Dictation.State.CONNECTING -> {
                mic.setLook(MicButton.Look.CONNECTING)
                status.text = "Đang nghe… (đang kết nối)"
            }
            Dictation.State.LISTENING -> {
                mic.setLook(MicButton.Look.LISTENING)
                status.text = "Đang nghe — chạm ■ khi nói xong"
            }
            Dictation.State.FINISHING -> {
                mic.setLook(MicButton.Look.BUSY)
                status.text = "Đang chốt câu…"
            }
            Dictation.State.DONE -> {}
        }
    }

    override fun onText(committed: String, interim: String) {
        val all = Dictation.joinText(committed, interim)
        preview.text = all
        rawText = all
        // Show it in the field too, underlined as "composing" until it is final.
        currentInputConnection?.setComposingText(all, 1)
        composing = all
    }

    override fun onLevel(level: Float) = mic.setLevel(level)

    override fun onResult(text: String) {
        dict = null
        rawText = text
        if (text.isBlank()) {
            currentInputConnection?.commitText("", 1)
            composing = ""
            showIdle("Không nghe thấy gì — chạm micro để nói lại")
            return
        }
        val lang = prefs.lang
        if (prefs.polish || lang != Langs.KEEP) runPolish(text, lang) else insertFinal(text, null)
    }

    override fun onError(message: String) {
        dict = null
        currentInputConnection?.finishComposingText()
        composing = ""
        mic.setLook(MicButton.Look.ERROR)
        status.text = message
    }

    private fun runPolish(raw: String, lang: String) {
        val gen = ++polishGen
        mic.setLook(MicButton.Look.BUSY)
        status.text = if (lang != Langs.KEEP) "✨ Đang biên tập & dịch… (chạm để chèn bản gốc)" else "✨ Đang biên tập… (chạm để chèn bản gốc)"
        val style = prefs.style
        polishing = Thread({
            val r = try { Result.success(Polish.run(prefs, raw, style, lang)) } catch (e: Exception) { Result.failure(e) }
            main.post {
                if (gen != polishGen) return@post // skipped by the user
                polishing = null
                r.onSuccess { insertFinal(it.text, "✨ ${it.model.removePrefix("gemini-")} · ${"%.1f".format(it.ms / 1000.0)} s") }
                r.onFailure { insertFinal(raw, "Biên tập lỗi — đã chèn bản gốc. ${it.message ?: ""}") }
            }
        }, "ft-polish").apply { start() }
    }

    private fun skipPolish() {
        polishGen++
        Polish.cancel()
        polishing = null
        insertFinal(rawText, "Đã chèn bản gốc")
    }

    private fun insertFinal(text: String, note: String?) {
        val ic = currentInputConnection
        val clean = text.trim()
        // commitText replaces the composing region (the interim preview) with the final text.
        val out = withLeadingSpace(clean, composing.length)
        val ok = ic != null && ic.commitText(out, 1)
        composing = ""
        if (!ok) {
            (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("FlowType", clean))
            Toast.makeText(this, "FlowType: đã chép vào bộ nhớ tạm", Toast.LENGTH_SHORT).show()
        }
        preview.text = clean
        showIdle(note ?: "Đã chèn — chạm micro để nói tiếp")
    }

    /**
     * Add a space before the new text when it would otherwise stick to the previous word.
     * [skip] = length of the composing text that sits right before the cursor and will be replaced.
     */
    private fun withLeadingSpace(t: String, skip: Int = 0): String {
        val got = currentInputConnection?.getTextBeforeCursor(skip + 1, 0)?.toString().orEmpty()
        if (got.length <= skip || t.isEmpty()) return t
        val prev = got[got.length - skip - 1]
        if (prev.isWhitespace() || Regex("^[.,!?;:…)\\]}%]").containsMatchIn(t)) return t
        return " $t"
    }

    // ------------------------------------------------------------------ keys

    private fun commit(s: String, smartSpace: Boolean) {
        val ic = currentInputConnection ?: return
        ic.commitText(if (smartSpace) withLeadingSpace(s) else s, 1)
    }

    private fun punct(s: String) {
        val ic = currentInputConnection ?: return
        // "word ." → "word." ; add a trailing space so the next dictation starts cleanly
        val before = ic.getTextBeforeCursor(1, 0)?.toString().orEmpty()
        if (before == " ") ic.deleteSurroundingText(1, 0)
        ic.commitText("$s ", 1)
    }

    private fun deleteOne() {
        val ic = currentInputConnection ?: return
        val sel = ic.getSelectedText(0)
        if (!sel.isNullOrEmpty()) ic.commitText("", 1) else sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
    }

    private fun enter() {
        val info = currentInputEditorInfo
        val action = (info?.imeOptions ?: 0) and EditorInfo.IME_MASK_ACTION
        val noEnterAction = (info?.imeOptions ?: 0) and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0
        val multiLine = (info?.inputType ?: 0) and InputType.TYPE_TEXT_FLAG_MULTI_LINE != 0
        if (!noEnterAction && !multiLine && action != EditorInfo.IME_ACTION_NONE && action != EditorInfo.IME_ACTION_UNSPECIFIED) {
            currentInputConnection?.performEditorAction(action)
        } else {
            sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
        }
    }

    private fun repeatKey(v: View, f: () -> Unit) {
        val rep = object : Runnable {
            override fun run() { f(); main.postDelayed(this, 60) }
        }
        v.setOnTouchListener { view, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { haptic(view); f(); main.postDelayed(rep, 420); view.isPressed = true }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { main.removeCallbacks(rep); view.isPressed = false }
            }
            true
        }
    }

    // ------------------------------------------------------------- switching

    private fun backToKeyboard() {
        dict?.let { if (it.state == Dictation.State.LISTENING || it.state == Dictation.State.CONNECTING) it.stop() }
        val switched = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            switchToPreviousInputMethod()
        } else {
            @Suppress("DEPRECATION")
            window?.window?.attributes?.token?.let { imm().switchToLastInputMethod(it) } ?: false
        }
        if (!switched) imm().showInputMethodPicker()
    }

    private fun imm() = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager

    private fun openApp() {
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // ------------------------------------------------------------------- UI

    private val quickLangs = listOf(Langs.KEEP, "en", "vi", "zh-Hans", "ja", "ko")

    private fun cycleLang() {
        val i = quickLangs.indexOf(prefs.lang)
        val next = quickLangs[(i + 1) % quickLangs.size]
        prefs.lang = next
        refreshChips()
        hint(if (next == Langs.KEEP) "🌐 Giữ nguyên ngôn ngữ nói" else "🌐 Dịch sang ${Langs.find(next)?.label} (dùng AI)")
    }

    private fun refreshChips() {
        if (root == null) return
        val translating = prefs.lang != Langs.KEEP
        val aiOn = prefs.polish || translating
        aiChip.setBackgroundResource(if (aiOn) R.drawable.chip_on_bg else R.drawable.chip_bg)
        aiChip.setTextColor(if (aiOn) 0xFFFFFFFF.toInt() else getColor(R.color.text))
        langChip.text = if (translating) "🌐 ${Langs.find(prefs.lang)?.short ?: prefs.lang}" else "🌐"
        langChip.setBackgroundResource(if (translating) R.drawable.chip_on_bg else R.drawable.chip_bg)
        langChip.setTextColor(if (translating) 0xFFFFFFFF.toInt() else getColor(R.color.text))
    }

    private fun showIdle(msg: String = "Chạm micro để nói") {
        if (root == null) return
        mic.setLook(MicButton.Look.IDLE)
        status.text = msg
    }

    private fun showProblem(msg: String) {
        if (root == null) return
        mic.setLook(MicButton.Look.ERROR)
        status.text = msg
    }

    private fun hint(msg: String) {
        if (dict == null && polishing == null) status.text = msg
    }

    private fun haptic(v: View) {
        if (prefs.haptics) v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
    }

    private fun isDebuggable() = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0

    private fun hasMic() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun isPassword(info: EditorInfo): Boolean {
        val v = info.inputType and InputType.TYPE_MASK_VARIATION
        val c = info.inputType and InputType.TYPE_MASK_CLASS
        return (c == InputType.TYPE_CLASS_TEXT && (v == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            v == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || v == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) ||
            (c == InputType.TYPE_CLASS_NUMBER && v == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
    }
}
