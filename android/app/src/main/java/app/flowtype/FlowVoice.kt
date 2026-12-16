package app.flowtype

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import helium314.keyboard.latin.LatinIME
import helium314.keyboard.latin.common.ColorType
import helium314.keyboard.latin.settings.Settings

/**
 * FlowType dictation inside the HeliBoard keyboard. Two looks (setting "Khi nói"):
 *
 *  - **strip** (default): the keys stay; only the suggestion strip / toolbar row turns into a recording bar
 *    (✕ cancel · live text · ✨ · ■). What is said appears live in the text field as composing text; when
 *    finished (and AI-edited if on) the final text replaces it. Typing a key commits what was said so far.
 *  - **panel**: a big panel with a large mic covers the key area; ⌨ goes back to the keys.
 *
 * Both have ✕ Hủy: drop what is being said, insert nothing. Final text goes through HeliBoard's own input
 * path (onTextInput), so its word composer and suggestions stay consistent.
 */
class FlowVoice(private val ime: LatinIME) : Dictation.Listener {
    private val ctx: Context get() = ime
    private val prefs by lazy { Prefs(ime) }
    private val main = Handler(Looper.getMainLooper())

    private var panel: LinearLayout? = null
    private lateinit var cancelChip: TextView
    private lateinit var mic: MicButton

    // strip look
    private var strip: LinearLayout? = null
    private lateinit var sCancel: TextView
    private lateinit var sText: TextView
    private lateinit var sAi: TextView
    private lateinit var sMic: MicButton
    /** Current session uses the strip (text shown live in the field as composing text). */
    private var live = false
    private var livePrefix = ""
    private lateinit var status: TextView
    private lateinit var preview: TextView
    private lateinit var aiChip: TextView
    private lateinit var langChip: TextView
    private var fg = 0xFF111827.toInt()
    private var accent = 0xFF4F46E5.toInt()
    private var keyBg = 0xFFFFFFFF.toInt()

    private var dict: Dictation? = null
    private var polishing: Thread? = null
    @Volatile private var polishGen = 0
    private var rawText = ""

    val isShowing get() = panel?.visibility == View.VISIBLE || strip?.visibility == View.VISIBLE

    // ------------------------------------------------------------ wiring (called by LatinIME)

    /** New input view inflated (also after theme changes) → (re)build the panel inside the key area. */
    fun attach(inputView: View) {
        cancelAll()
        val wrapper = inputView.findViewById<FrameLayout>(helium314.keyboard.latin.R.id.keyboard_view_wrapper) ?: return
        panel?.let { (it.parent as? ViewGroup)?.removeView(it) }
        panel = build().also {
            it.visibility = View.GONE
            it.tag = "flowtype_panel"
            wrapper.addView(it, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        strip?.let { (it.parent as? ViewGroup)?.removeView(it) }
        strip = null
        inputView.findViewById<FrameLayout>(helium314.keyboard.latin.R.id.strip_container)?.let { sc ->
            strip = buildStrip().also {
                it.visibility = View.GONE
                sc.addView(it, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
        }
    }

    /** The 🎤 key. */
    fun onMicKey() {
        if (panel == null) return
        if (isShowing) return onMicTap()
        ime.flowCommitTypedWord()
        // strip needs the suggestion row on screen (some fields hide it) and a field to write into
        val stripOk = (strip?.parent as? View)?.isShown == true && ime.currentInputConnection != null
        if (prefs.voiceUi == "strip" && stripOk) {
            live = true
            showStrip()
        } else {
            live = false
            show()
        }
        startIfPossible()
    }

    fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        if (restarting || dict != null || polishing != null) return
        if (prefs.autoStart && !isPassword(info) && hasMic() && prefs.hasKey) {
            onMicKey()
        } else hide()
    }

    /** Keyboard hidden while listening → finish and insert what was said (clipboard if the field is gone). */
    fun onFinishInputView() {
        if (live) return commitLiveNow()
        val d = dict
        if (d != null && (d.state == Dictation.State.CONNECTING || d.state == Dictation.State.LISTENING)) d.stop()
        else if (dict == null && polishing == null) hide()
    }

    fun onDestroy() = cancelAll()

    /**
     * Any other key / toolbar action while dictating. Strip: keep what was said so far (as heard, no AI) and let
     * the key go on. Panel: back to the keys.
     */
    fun onOtherKey() = if (live) commitLiveNow() else backToKeys()

    // -------------------------------------------------------------------------- dictation

    private fun startIfPossible() = when {
        !hasMic() -> { showProblem("Cần quyền micro — mở FlowType để cấp quyền"); openApp() }
        !prefs.hasKey -> { showProblem("Chưa có API key — mở FlowType để dán key"); openApp() }
        else -> startDictation()
    }

    private fun onMicTap() {
        val d = dict
        when {
            polishing != null -> skipPolish()
            d == null -> startIfPossible()
            d.state == Dictation.State.CONNECTING || d.state == Dictation.State.LISTENING -> d.stop()
            else -> {} // finishing — wait
        }
    }

    private fun startDictation() {
        if (!hasMic()) return showProblem("Cần quyền micro — chạm ⚙ để cấp quyền")
        val fake = if (isDebuggable()) java.io.File(ime.getExternalFilesDir(null), "fake_mic.pcm").takeIf { it.exists() } else null
        val d = Dictation(prefs, this, fake)
        dict = d
        preview.text = ""
        rawText = ""
        if (live) {
            // decided once, before any composing text: a space if the dictation would stick to the previous word
            val prev = ime.currentInputConnection?.getTextBeforeCursor(1, 0)?.toString().orEmpty()
            livePrefix = if (prev.isEmpty() || prev[0].isWhitespace()) "" else " "
        }
        refreshCancel()
        d.start()
    }

    override fun onState(state: Dictation.State) {
        if (live) {
            if (strip == null) return
            when (state) {
                Dictation.State.CONNECTING -> { sMic.setLook(MicButton.Look.CONNECTING); setStripText("Đang nghe… (đang kết nối)", true) }
                Dictation.State.LISTENING -> { sMic.setLook(MicButton.Look.LISTENING); if (rawText.isEmpty()) setStripText("Đang nghe — nói đi, chạm ■ khi xong", true) }
                Dictation.State.FINISHING -> { sMic.setLook(MicButton.Look.BUSY); setStripText("Đang chốt câu…", true) }
                Dictation.State.DONE -> {}
            }
            return
        }
        if (panel == null) return
        when (state) {
            Dictation.State.CONNECTING -> { mic.setLook(MicButton.Look.CONNECTING); status.text = "Đang nghe… (đang kết nối)" }
            Dictation.State.LISTENING -> { mic.setLook(MicButton.Look.LISTENING); status.text = "Đang nghe — chạm ■ khi nói xong" }
            Dictation.State.FINISHING -> { mic.setLook(MicButton.Look.BUSY); status.text = "Đang chốt câu…" }
            Dictation.State.DONE -> {}
        }
    }

    override fun onText(committed: String, interim: String) {
        val all = Dictation.joinText(committed, interim)
        rawText = all
        if (live) {
            if (all.isNotEmpty()) ime.flowSetLiveText(livePrefix + all)
            if (strip != null && all.isNotEmpty()) setStripText(all, false)
            return
        }
        if (panel != null) preview.text = all
    }

    override fun onLevel(level: Float) {
        if (live) { if (strip != null) sMic.setLevel(level) } else if (panel != null) mic.setLevel(level)
    }

    override fun onResult(text: String) {
        dict = null
        rawText = text
        if (text.isBlank()) {
            if (live) { ime.flowCommitLiveText(null); return stripMessage("Không nghe thấy gì") }
            return showIdle("Không nghe thấy gì — chạm micro để nói lại")
        }
        if (live) ime.flowSetLiveText(livePrefix + text.trim())
        val lang = prefs.lang
        if (prefs.polish || lang != Langs.KEEP) runPolish(text, lang) else insertFinal(text, null)
    }

    override fun onError(message: String) {
        dict = null
        refreshCancel()
        if (live) {
            // keep whatever was heard before the error
            ime.flowCommitLiveText(rawText.trim().takeIf { it.isNotEmpty() }?.let { livePrefix + it })
            return stripMessage(message)
        }
        if (panel == null) return
        mic.setLook(MicButton.Look.ERROR)
        status.text = message
    }

    private fun runPolish(raw: String, lang: String) {
        val gen = ++polishGen
        if (live) {
            sMic.setLook(MicButton.Look.BUSY)
            setStripText(if (lang != Langs.KEEP) "✨ Đang biên tập & dịch… (■ = giữ bản gốc)" else "✨ Đang biên tập… (■ = giữ bản gốc)", true)
        } else {
            mic.setLook(MicButton.Look.BUSY)
            status.text = if (lang != Langs.KEEP) "✨ Đang biên tập & dịch… (chạm để chèn bản gốc)" else "✨ Đang biên tập… (chạm để chèn bản gốc)"
        }
        val style = prefs.style
        polishing = Thread({
            val r = try { Result.success(Polish.run(prefs, raw, style, lang)) } catch (e: Exception) { Result.failure(e) }
            main.post {
                if (gen != polishGen) return@post // skipped / cancelled
                polishing = null
                r.onSuccess { insertFinal(it.text, "✨ ${it.model.removePrefix("gemini-")} · ${"%.1f".format(it.ms / 1000.0)} s") }
                r.onFailure { insertFinal(raw, "Biên tập lỗi — đã chèn bản gốc. ${it.message ?: ""}") }
            }
        }, "ft-polish").apply { start() }
        refreshCancel()
    }

    private fun skipPolish() {
        polishGen++
        Polish.cancel()
        polishing = null
        insertFinal(rawText, "Đã chèn bản gốc")
    }

    private fun insertFinal(text: String, note: String?) {
        val clean = text.trim()
        refreshCancel()
        if (live) {
            ime.flowCommitLiveText(if (clean.isEmpty()) null else livePrefix + clean)
            live = false
            hideStrip()
            return
        }
        if (ime.currentInputConnection != null) {
            // HeliBoard's own path keeps its cache / suggestions in sync. A word typed meanwhile is kept as typed.
            ime.flowCommitTypedWord()
            ime.onTextInput(withLeadingSpace(clean))
        } else {
            (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("FlowType", clean))
            Toast.makeText(ctx, "FlowType: đã chép vào bộ nhớ tạm", Toast.LENGTH_SHORT).show()
        }
        if (panel == null) return
        preview.text = clean
        showIdle(note ?: "Đã chèn — chạm micro để nói tiếp, ⌨ để gõ phím")
    }

    /** ✕ Hủy: stop listening / AI editing and insert nothing. */
    private fun cancelDictation() {
        cancelAll()
        rawText = ""
        refreshCancel()
        if (live) {
            ime.flowCommitLiveText(null)
            live = false
            hideStrip()
            return
        }
        preview.text = ""
        showIdle("Đã hủy — chạm micro để nói lại")
    }

    /** Strip: keep what was heard so far (no AI), stop everything, back to typing. */
    private fun commitLiveNow() {
        val text = rawText.trim()
        cancelAll()
        rawText = ""
        ime.flowCommitLiveText(if (text.isEmpty()) null else livePrefix + text)
        live = false
        hideStrip()
    }

    /** Add a space when the new text would otherwise stick to the previous word. */
    private fun withLeadingSpace(t: String): String {
        val prev = ime.currentInputConnection?.getTextBeforeCursor(1, 0)?.toString().orEmpty()
        if (prev.isEmpty() || t.isEmpty() || prev[0].isWhitespace() || Regex("^[.,!?;:…)\\]}%]").containsMatchIn(t)) return t
        return " $t"
    }

    private fun cancelAll() {
        dict?.cancel()
        dict = null
        if (polishing != null) { polishGen++; Polish.cancel(); polishing = null }
    }

    // -------------------------------------------------------------------------------- UI

    private fun show() {
        val p = panel ?: return
        refreshColors()
        refreshChips()
        if (dict == null && polishing == null) showIdle()
        p.visibility = View.VISIBLE
        // Android 15+ draws the IME edge-to-edge: the system back ⌄ / keyboard 🌐 buttons sit over the
        // bottom of the key area → keep the panel content above the navigation bar.
        p.post {
            val nav = androidx.core.view.ViewCompat.getRootWindowInsets(p)
                ?.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0
            p.setPadding(p.paddingLeft, p.paddingTop, p.paddingRight, dp(8) + nav)
        }
    }

    private fun hide() {
        panel?.visibility = View.GONE
        hideStrip()
    }

    /** ⌨: back to the keys. Still listening → finish first (text is inserted when it arrives). */
    private fun backToKeys() {
        dict?.let { if (it.state == Dictation.State.LISTENING || it.state == Dictation.State.CONNECTING) it.stop() }
        hide()
    }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()

    private fun build(): LinearLayout {
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(6), dp(10), dp(8))
            isClickable = true // swallow touches so the keys underneath never fire
        }
        // top row: ⌨  ✨ AI  🌐  ……  ⚙
        val top = LinearLayout(ctx).apply { gravity = Gravity.CENTER_VERTICAL }
        val kb = chip("⌨  Bàn phím").apply { setOnClickListener { haptic(it); backToKeys() } }
        aiChip = chip("✨ AI").apply {
            setOnClickListener {
                haptic(it)
                prefs.polish = !prefs.polish
                if (!prefs.polish) prefs.lang = Langs.KEEP
                refreshChips()
                hint(if (prefs.polish) "✨ Biên tập AI: bật — ${Polish.preset(prefs.style).label}" else "✨ Biên tập AI: tắt")
            }
        }
        langChip = chip("🌐").apply {
            setOnClickListener { haptic(it); cycleLang() }
            setOnLongClickListener { prefs.lang = Langs.KEEP; refreshChips(); hint("🌐 Giữ nguyên ngôn ngữ nói"); true }
        }
        val gear = chip("⚙").apply { setOnClickListener { openApp() } }
        cancelChip = chip("✕ Hủy").apply { setOnClickListener { haptic(it); cancelDictation() }; visibility = View.GONE }
        top.addView(kb)
        top.addView(aiChip, gap())
        top.addView(langChip, gap())
        top.addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
        top.addView(cancelChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(6) })
        top.addView(gear)
        root.addView(top)

        preview = TextView(ctx).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.START
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(4), dp(8), dp(4))
        }
        root.addView(preview, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        mic = MicButton(ctx).apply { setOnClickListener { haptic(it); onMicTap() } }
        root.addView(mic, LinearLayout.LayoutParams(dp(84), dp(84)).apply { gravity = Gravity.CENTER_HORIZONTAL })

        status = TextView(ctx).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            maxLines = 2
            setPadding(0, dp(4), 0, 0)
        }
        root.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        return root
    }

    /** One row in place of the suggestion strip: ✕ Hủy · live text · ✨ · ■ */
    private fun buildStrip(): LinearLayout {
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), 0, dp(4), 0)
            isClickable = true // the toolbar / suggestions underneath must not get taps
        }
        sCancel = chip("✕ Hủy").apply {
            minHeight = dp(30)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            setOnClickListener { haptic(it); cancelDictation() }
        }
        root.addView(sCancel)
        sText = TextView(ctx).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.START
            setPadding(dp(10), 0, dp(6), 0)
        }
        root.addView(sText, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        sAi = chip("✨").apply {
            minHeight = dp(30)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            setOnClickListener {
                haptic(it)
                prefs.polish = !prefs.polish
                if (!prefs.polish) prefs.lang = Langs.KEEP
                refreshStripColors()
                Toast.makeText(ctx, if (prefs.polish) "✨ Biên tập AI: bật" else "✨ Biên tập AI: tắt", Toast.LENGTH_SHORT).show()
            }
        }
        root.addView(sAi)
        sMic = MicButton(ctx).apply { setOnClickListener { haptic(it); onMicTap() } }
        root.addView(sMic, LinearLayout.LayoutParams(dp(40), dp(40)).apply { leftMargin = dp(2) })
        return root
    }

    private fun showStrip() {
        val st = strip ?: return
        panel?.visibility = View.GONE
        refreshStripColors()
        sMic.setLook(MicButton.Look.CONNECTING)
        setStripText("Đang nghe…", true)
        st.visibility = View.VISIBLE
    }

    private fun hideStrip() {
        main.removeCallbacks(hideStripLater)
        strip?.visibility = View.GONE
    }

    private val hideStripLater = Runnable { if (!live) strip?.visibility = View.GONE }

    /** A short message in the strip, then back to the suggestions. */
    private fun stripMessage(msg: String) {
        live = false
        if (strip == null) return
        sMic.setLook(MicButton.Look.ERROR)
        setStripText(msg, true)
        main.removeCallbacks(hideStripLater)
        main.postDelayed(hideStripLater, 2500)
    }

    private fun setStripText(t: String, isStatus: Boolean) {
        sText.text = t
        sText.setTextColor(if (isStatus) (fg and 0x00FFFFFF) or 0xB0000000.toInt() else fg)
    }

    private fun refreshStripColors() {
        val st = strip ?: return
        try {
            val c = Settings.getValues().mColors
            fg = c.get(ColorType.KEY_TEXT)
            accent = c.get(ColorType.ACTION_KEY_BACKGROUND)
            keyBg = c.get(ColorType.KEY_BACKGROUND)
            st.setBackgroundColor(c.get(ColorType.MAIN_BACKGROUND))
        } catch (_: Exception) {}
        styleChip(sCancel, false)
        styleChip(sAi, prefs.polish || prefs.lang != Langs.KEEP)
    }

    /** Panel ✕ only while there is something to cancel. */
    private fun refreshCancel() {
        if (panel == null) return
        cancelChip.visibility = if (dict != null || polishing != null) View.VISIBLE else View.GONE
    }

    private fun gap() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(6) }

    private fun chip(label: String) = TextView(ctx).apply {
        text = label
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER
        minHeight = dp(34)
        setPadding(dp(12), dp(6), dp(12), dp(6))
    }

    /** Follow the keyboard theme (light / dark / user colors). */
    private fun refreshColors() {
        val p = panel ?: return
        try {
            val c = Settings.getValues().mColors
            fg = c.get(ColorType.KEY_TEXT)
            accent = c.get(ColorType.ACTION_KEY_BACKGROUND)
            keyBg = c.get(ColorType.KEY_BACKGROUND)
            p.setBackgroundColor(c.get(ColorType.MAIN_BACKGROUND))
        } catch (_: Exception) { /* settings not loaded yet → defaults */ }
        preview.setTextColor(fg)
        status.setTextColor((fg and 0x00FFFFFF) or 0xB0000000.toInt())
    }

    private fun styleChip(tv: TextView, on: Boolean) {
        tv.background = GradientDrawable().apply {
            cornerRadius = dp(17).toFloat()
            setColor(if (on) accent else keyBg)
        }
        // readable on light accents (e.g. pastel action-key color) and dark ones
        tv.setTextColor(if (!on) fg else if (androidx.core.graphics.ColorUtils.calculateLuminance(accent) > 0.5) 0xFF111827.toInt() else 0xFFFFFFFF.toInt())
    }

    private val quickLangs = listOf(Langs.KEEP, "en", "vi", "zh-Hans", "ja", "ko")

    private fun cycleLang() {
        val i = quickLangs.indexOf(prefs.lang)
        val next = quickLangs[(i + 1) % quickLangs.size]
        prefs.lang = next
        refreshChips()
        hint(if (next == Langs.KEEP) "🌐 Giữ nguyên ngôn ngữ nói" else "🌐 Dịch sang ${Langs.find(next)?.label} (dùng AI)")
    }

    private fun refreshChips() {
        val p = panel ?: return
        val translating = prefs.lang != Langs.KEEP
        styleChip(aiChip, prefs.polish || translating)
        langChip.text = if (translating) "🌐 ${Langs.find(prefs.lang)?.short ?: prefs.lang}" else "🌐"
        styleChip(langChip, translating)
        for (i in 0 until (p.getChildAt(0) as LinearLayout).childCount) {
            val v = (p.getChildAt(0) as LinearLayout).getChildAt(i)
            if (v is TextView && v !== aiChip && v !== langChip) styleChip(v, false)
        }
    }

    private fun showIdle(msg: String = "Chạm micro để nói") {
        if (panel == null) return
        mic.setLook(MicButton.Look.IDLE)
        status.text = msg
    }

    private fun showProblem(msg: String) {
        if (panel == null) return
        mic.setLook(MicButton.Look.ERROR)
        status.text = msg
    }

    private fun hint(msg: String) {
        if (dict == null && polishing == null) status.text = msg
    }

    private fun haptic(v: View) = v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)

    private fun openApp() {
        ime.startActivity(Intent(ime, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun isDebuggable() = (ime.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    private fun hasMic() = ime.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun isPassword(info: EditorInfo): Boolean {
        val v = info.inputType and InputType.TYPE_MASK_VARIATION
        val c = info.inputType and InputType.TYPE_MASK_CLASS
        return (c == InputType.TYPE_CLASS_TEXT && (v == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            v == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || v == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) ||
            (c == InputType.TYPE_CLASS_NUMBER && v == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
    }
}
