package app.flowtype

import helium314.keyboard.latin.R

/** Output languages for AI edit (same codes as the desktop app's langs.json). */
object Langs {
    const val KEEP = "keep"

    data class Lang(val code: String, val label: String, val short: String, val prompt: String)

    val ALL = listOf(
        Lang("vi", "Tiếng Việt", "VI", "Vietnamese (Tiếng Việt)"),
        Lang("en", "English — Tiếng Anh", "EN", "English"),
        Lang("zh-Hans", "中文 (简体) — Trung giản thể", "中文", "Simplified Chinese (简体中文)"),
        Lang("zh-Hant", "中文 (繁體) — Trung phồn thể", "繁體", "Traditional Chinese (繁體中文)"),
        Lang("ja", "日本語 — Tiếng Nhật", "日本", "Japanese (日本語)"),
        Lang("ko", "한국어 — Tiếng Hàn", "한국", "Korean (한국어)"),
        Lang("fr", "Français — Tiếng Pháp", "FR", "French (Français)"),
        Lang("de", "Deutsch — Tiếng Đức", "DE", "German (Deutsch)"),
        Lang("es", "Español — Tiếng Tây Ban Nha", "ES", "Spanish (Español)"),
        Lang("ru", "Русский — Tiếng Nga", "RU", "Russian (Русский)"),
        Lang("th", "ไทย — Tiếng Thái", "TH", "Thai (ไทย)"),
        Lang("km", "ភាសាខ្មែរ — Tiếng Khmer", "KM", "Khmer (ភាសាខ្មែរ)"),
        Lang("lo", "ພາສາລາວ — Tiếng Lào", "LO", "Lao (ພາສາລາວ)"),
    )

    fun find(code: String?): Lang? = ALL.firstOrNull { it.code == code }

    /** Labels for a picker: "Giữ nguyên" first. */
    val PICKER: List<Pair<String, String>> = listOf(KEEP to "Giữ nguyên ngôn ngữ nói") + ALL.map { it.code to it.label }
}
