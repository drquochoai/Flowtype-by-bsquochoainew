package app.flowtype.android

import android.app.AlertDialog
import android.content.Context
import android.text.Html
import android.util.TypedValue
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/** Small helpers shared by the activities. */
object Ui {
    fun dp(ctx: Context, v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()

    /** Android 15+ draws edge-to-edge: keep [v]'s content clear of the status / navigation bars and the IME. */
    fun padForSystemBars(v: View) {
        v.setOnApplyWindowInsetsListener { view, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val b = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.ime())
                view.setPadding(b.left, b.top, b.right, b.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
    }

    /** ⓘ → tap shows the explanation (HTML) in a dialog. */
    fun info(v: View, title: String, html: String) {
        v.setOnClickListener {
            AlertDialog.Builder(v.context)
                .setTitle(title)
                .setMessage(Html.fromHtml(html, Html.FROM_HTML_MODE_COMPACT))
                .setPositiveButton("Đã hiểu", null)
                .show()
        }
    }

    /** A row of single-choice chips. Returns a function to change the selection from code. */
    fun chips(row: LinearLayout, items: List<Pair<String, String>>, selected: String, onPick: (String) -> Unit): (String) -> Unit {
        val ctx = row.context
        val views = ArrayList<Pair<String, TextView>>()
        fun paint(sel: String) = views.forEach { (id, tv) ->
            val on = id == sel
            tv.setBackgroundResource(if (on) R.drawable.chip_on_bg else R.drawable.chip_bg)
            tv.setTextColor(if (on) 0xFFFFFFFF.toInt() else ctx.getColor(R.color.text))
        }
        row.removeAllViews()
        for ((id, label) in items) {
            val tv = TextView(ctx).apply {
                text = label
                textSize = 14f
                gravity = android.view.Gravity.CENTER
                setPadding(dp(ctx, 14), 0, dp(ctx, 14), 0)
                setOnClickListener { paint(id); onPick(id) }
            }
            row.addView(tv, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.MATCH_PARENT)
                .apply { rightMargin = dp(ctx, 6) })
            views.add(id to tv)
        }
        paint(selected)
        return { paint(it) }
    }

    /** "<b>A</b> — explanation" list for an ⓘ that explains every choice of a group. */
    fun options(intro: String, items: List<Pair<String, String>>, outro: String = ""): String =
        "$intro<br><br>" + items.joinToString("<br>") { (k, v) -> "• <b>$k</b> — $v" } + if (outro.isNotEmpty()) "<br><br>$outro" else ""
}
