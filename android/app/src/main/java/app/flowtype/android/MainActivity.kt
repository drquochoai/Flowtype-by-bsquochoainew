package app.flowtype.android

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.Switch
import android.widget.TextView
import okhttp3.Request

/** Setup checklist + settings. Explanations live behind ⓘ (tap). */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.main)
        prefs = Prefs(this)
        // Android 15+ draws edge-to-edge: keep content clear of the status / navigation bars.
        Ui.padForSystemBars(findViewById(android.R.id.content))

        findViewById<TextView>(R.id.version).text = "FlowType Android ${packageManager.getPackageInfo(packageName, 0).versionName}"

        // ---- setup
        findViewById<Button>(R.id.key_save).setOnClickListener { saveKeys() }
        findViewById<Button>(R.id.b_mic).setOnClickListener {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
        }
        findViewById<Button>(R.id.b_ime).setOnClickListener { startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS)) }
        findViewById<Button>(R.id.b_pick).setOnClickListener { imm().showInputMethodPicker() }

        Ui.info(findViewById(R.id.i_setup), "Bắt đầu",
            "Làm lần lượt 4 bước. Bước nào xong sẽ có dấu <b>✓</b>.<br><br>" +
                "FlowType <b>không thay</b> Gboard: bạn vẫn gõ bằng Gboard, khi muốn nói thì chuyển sang FlowType, nói xong chuyển về.")
        Ui.info(findViewById(R.id.i_key), "API key Gemini",
            "Lấy key miễn phí tại <b>aistudio.google.com/apikey</b> (đăng nhập Google → <i>Create API key</i>), rồi dán vào đây.<br><br>" +
                "Có nhiều key thì dán mỗi dòng một key — hết lượt key này FlowType tự chuyển key khác.<br><br>" +
                "Key được mã hóa bằng kho khóa an toàn của điện thoại (Android Keystore) và chỉ gửi tới Google.")
        Ui.info(findViewById(R.id.i_switch), "Chuyển qua lại với Gboard",
            "<b>Gboard → FlowType</b>: chạm phím <b>🌐 quả địa cầu</b> (hoặc giữ phím cách) trên Gboard rồi chọn FlowType. " +
                "Phím 🌐 chỉ hiện khi máy bật từ 2 bàn phím trở lên.<br><br>" +
                "<b>FlowType → Gboard</b>: chạm phím <b>⌨</b> góc trái FlowType. Giữ phím ⌨ để hiện danh sách bàn phím.<br><br>" +
                "Một số máy còn có nút <b>bàn phím</b> nhỏ ở thanh điều hướng dưới cùng.")
        Ui.info(findViewById(R.id.i_try), "Thử ngay",
            "Chạm vào ô, chuyển sang FlowType: máy <b>bắt đầu nghe ngay</b> (nút đỏ). Nói xong chạm <b>■</b> — chữ được chèn vào ô.")
        Ui.info(findViewById(R.id.i_auto), "Nói ngay khi mở bàn phím",
            "<b>Bật</b> — vừa chuyển sang FlowType là micro bật, cứ thế nói, không cần chạm nút.<br>" +
                "<b>Tắt</b> — chỉ nghe khi bạn chạm nút micro.<br><br>Ô mật khẩu không bao giờ tự bật micro.")
        Ui.info(findViewById(R.id.i_polish), "Biên tập AI",
            "<b>Bật</b> — sau khi bạn nói xong, Gemini sửa câu chữ, dấu câu, bỏ “ừ, à…” rồi mới chèn (thêm ~1–3 giây).<br>" +
                "<b>Tắt</b> — chèn đúng lời bạn nói, nhanh nhất.<br><br>" +
                "Trên bàn phím có chip <b>✨ AI</b> để bật/tắt nhanh. Đang biên tập mà chạm nút micro = chèn bản gốc ngay.")
        Ui.info(findViewById(R.id.i_style), "Kiểu biên tập",
            Ui.options("Áp dụng cho cả bàn phím và menu ✨ FlowType:", Polish.PRESETS.map { it.label to it.hint }))
        Ui.info(findViewById(R.id.i_lang), "Ngôn ngữ đầu ra",
            "<b>Giữ nguyên</b> — viết đúng ngôn ngữ bạn nói.<br><b>Ngôn ngữ khác</b> — nói tiếng Việt, chèn ra tiếng Anh/Trung/… (luôn dùng AI).<br><br>" +
                "Trên bàn phím, chip <b>🌐</b> đổi nhanh: Giữ → EN → VI → 中文 → 日本 → 한국. Giữ chip để về “Giữ nguyên”.")
        Ui.info(findViewById(R.id.i_process), "Bôi đen chữ → ✨ FlowType",
            "Trong mọi ứng dụng (Zalo, Gmail, Chrome…), dù đang dùng Gboard: <b>bôi đen</b> đoạn chữ → trong menu hiện ra chọn <b>⋮</b> → <b>✨ FlowType</b>.<br><br>" +
                "AI viết lại ngay; chọn kiểu khác, sửa nếu cần rồi bấm <b>Thay thế</b>.")

        // ---- dictation
        bindSwitch(R.id.sw_auto, prefs.autoStart) { prefs.autoStart = it }
        bindSwitch(R.id.sw_haptic, prefs.haptics) { prefs.haptics = it }

        // ---- AI edit
        bindSwitch(R.id.sw_polish, prefs.polish) { prefs.polish = it }
        Ui.chips(findViewById<LinearLayout>(R.id.style_row), Polish.PRESETS.map { it.id to it.label }, prefs.style) { prefs.style = it }
        val sp = findViewById<Spinner>(R.id.sp_lang)
        val langs = Langs.PICKER
        sp.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, langs.map { it.second })
        sp.setSelection(langs.indexOfFirst { it.first == prefs.lang }.coerceAtLeast(0))
        sp.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) { prefs.lang = langs[pos].first }
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
    }

    override fun onResume() {
        super.onResume()
        injectTestKeys()
        refresh()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) refresh() // back from the keyboard picker
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
            // "Don't ask again" → only the system settings page can grant it now.
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName")))
        }
        refresh()
    }

    private fun refresh() {
        val hasKey = prefs.hasKey
        val mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val me = ComponentName(this, FlowImeService::class.java)
        val enabled = imm().enabledInputMethodList.any { it.component == me }
        val current = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
            ?.let { ComponentName.unflattenFromString(it) } == me

        mark(R.id.s_key, hasKey, "1")
        mark(R.id.s_mic, mic, "2")
        mark(R.id.s_ime, enabled, "3")
        mark(R.id.s_pick, current, "4")
        findViewById<TextView>(R.id.s_key_label).text =
            if (hasKey) "API key Gemini — đã lưu ${prefs.apiKeys.size} key" else "API key Gemini"
        findViewById<Button>(R.id.b_mic).visibility = if (mic) View.GONE else View.VISIBLE
        findViewById<Button>(R.id.b_ime).visibility = if (enabled) View.GONE else View.VISIBLE
        findViewById<Button>(R.id.b_pick).isEnabled = enabled
        findViewById<EditText>(R.id.key_input).hint = if (hasKey) "Dán key mới để thay (mỗi dòng một key)" else "Dán key (mỗi dòng một key)"
    }

    /** DEBUG builds only: keys pushed by the test script (file is deleted right after reading). */
    private fun injectTestKeys() {
        if ((applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
        val f = java.io.File(getExternalFilesDir(null), "inject_keys.txt")
        if (!f.exists()) return
        val keys = f.readLines().map { it.trim() }.filter { it.length >= 20 }
        f.delete()
        if (keys.isNotEmpty()) prefs.apiKeys = keys
    }

    private fun mark(id: Int, ok: Boolean, n: String) {
        findViewById<TextView>(id).apply {
            text = if (ok) "✓" else n
            setTextColor(getColor(if (ok) R.color.ok else R.color.muted))
        }
    }

    private fun saveKeys() {
        val input = findViewById<EditText>(R.id.key_input)
        val keys = input.text.toString().split(Regex("[\\s,;]+")).map { it.trim() }.filter { it.length >= 20 }
        val label = findViewById<TextView>(R.id.s_key_label)
        if (keys.isEmpty()) {
            label.text = "Key không hợp lệ — dán lại"
            return
        }
        label.text = "Đang kiểm tra key…"
        Thread {
            val bad = keys.count { !checkKey(it) }
            runOnUiThread {
                if (bad == keys.size) {
                    label.text = "Key không dùng được (sai key hoặc không có mạng)"
                    return@runOnUiThread
                }
                prefs.apiKeys = keys
                input.setText("")
                refresh()
                if (bad > 0) label.text = "Đã lưu ${keys.size} key — $bad key không kiểm tra được"
            }
        }.start()
    }

    /** Cheapest possible check: list one model (no tokens used). */
    private fun checkKey(key: String): Boolean = try {
        val req = Request.Builder()
            .url("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1")
            .header("x-goog-api-key", key)
            .build()
        LiveClient.http.newCall(req).execute().use { it.isSuccessful }
    } catch (_: Exception) {
        false
    }

    private fun bindSwitch(id: Int, value: Boolean, set: (Boolean) -> Unit) {
        findViewById<Switch>(id).apply {
            isChecked = value
            setOnCheckedChangeListener { _, v -> set(v) }
        }
    }

    private fun imm() = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
}
