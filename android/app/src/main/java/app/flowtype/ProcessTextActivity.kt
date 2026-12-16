package app.flowtype

import helium314.keyboard.latin.R

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/**
 * ① Select text in any app → "✨ FlowType" in the selection menu → AI edit starts at once
 * → "Thay thế" puts the result back in place of the selection (or "Sao chép" when the
 * source is read-only). Works with any keyboard, including Gboard.
 */
class ProcessTextActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var status: TextView
    private lateinit var edit: EditText
    private lateinit var replace: Button
    private var original = ""
    private var readOnly = false
    private var style = "default"
    private var lang = Langs.KEEP
    @Volatile private var gen = 0
    private var setStyleChip: (String) -> Unit = {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.ft_process_text)
        prefs = Prefs(this)
        original = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString().orEmpty()
        readOnly = intent.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, false)
        style = prefs.style

        status = findViewById(R.id.pt_status)
        edit = findViewById(R.id.pt_text)
        replace = findViewById(R.id.pt_replace)
        edit.setText(original)

        val styleItems = Polish.PRESETS.map { it.id to it.label } + ("translate" to "🌐 Dịch…") + ("original" to "↺ Bản gốc")
        setStyleChip = Ui.chips(findViewById<LinearLayout>(R.id.pt_styles), styleItems, style) { id ->
            when (id) {
                "translate" -> pickLanguage()
                "original" -> { gen++; Polish.cancel(); edit.setText(original); status.text = "Bản gốc" }
                else -> { style = id; lang = Langs.KEEP; run() }
            }
        }
        Ui.info(findViewById(R.id.pt_info), "Biên tập bằng AI",
            Ui.options("Văn bản bạn bôi đen được gửi tới Gemini (bằng API key của bạn) để viết lại. Chọn kiểu:",
                Polish.PRESETS.map { it.label to it.hint } +
                    listOf("🌐 Dịch…" to "Biên tập rồi viết lại bằng ngôn ngữ khác.", "↺ Bản gốc" to "Trả lại đúng chữ đã chọn."),
                "Bạn có thể sửa kết quả trước khi bấm <b>Thay thế</b>. Ứng dụng chỉ cho đọc thì dùng <b>Sao chép</b>."))

        if (readOnly) replace.text = "Sao chép & đóng"
        replace.setOnClickListener { done() }
        findViewById<Button>(R.id.pt_copy).setOnClickListener { copy(); Toast.makeText(this, "Đã sao chép", Toast.LENGTH_SHORT).show() }
        findViewById<Button>(R.id.pt_close).setOnClickListener { finish() }

        when {
            original.isBlank() -> status.text = "Không có chữ nào được chọn."
            !prefs.hasKey -> {
                status.text = "Chưa có API key — mở ứng dụng FlowType để dán key."
                startActivity(Intent(this, MainActivity::class.java))
            }
            else -> run()
        }
    }

    private fun pickLanguage() {
        val items = Langs.ALL
        AlertDialog.Builder(this)
            .setTitle("Dịch sang")
            .setItems(items.map { it.label }.toTypedArray()) { _, i -> lang = items[i].code; run() }
            .setOnCancelListener { setStyleChip(style) }
            .show()
    }

    private fun run() {
        val g = ++gen
        Polish.cancel()
        val st = style
        val lg = lang
        status.text = if (lg != Langs.KEEP) "✨ Đang biên tập & dịch sang ${Langs.find(lg)?.label}…" else "✨ Đang biên tập (${Polish.preset(st).label})…"
        replace.isEnabled = false
        Thread {
            val r = try { Result.success(Polish.run(prefs, original, st, lg)) } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                if (g != gen || isFinishing) return@runOnUiThread
                replace.isEnabled = true
                r.onSuccess {
                    edit.setText(it.text)
                    status.text = "✓ ${it.model} · ${"%.1f".format(it.ms / 1000.0)} s — có thể sửa trước khi thay thế"
                }
                r.onFailure { status.text = it.message ?: "Lỗi" }
            }
        }.start()
    }

    private fun copy() {
        (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager)
            .setPrimaryClip(ClipData.newPlainText("FlowType", edit.text.toString()))
    }

    private fun done() {
        if (readOnly) {
            copy()
            Toast.makeText(this, "Đã sao chép", Toast.LENGTH_SHORT).show()
        } else {
            setResult(RESULT_OK, Intent().putExtra(Intent.EXTRA_PROCESS_TEXT, edit.text.toString()))
        }
        finish()
    }

    override fun onDestroy() {
        gen++
        Polish.cancel()
        super.onDestroy()
    }
}
