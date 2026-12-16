package app.flowtype

import android.content.Context
import android.content.SharedPreferences
import helium314.keyboard.latin.RichInputMethodManager

/** Which Telex / VNI mode applies right now: only on a Vietnamese keyboard language. Called on every key → cheap. */
object VietMode {
    private var sp: SharedPreferences? = null

    private fun prefs(ctx: Context) = sp ?: ctx.applicationContext.getSharedPreferences("flowtype", Context.MODE_PRIVATE).also { sp = it }

    @JvmStatic
    fun current(ctx: Context): Int {
        val lang = try { RichInputMethodManager.getInstance().currentSubtypeLocale.language } catch (_: Exception) { return VietIme.OFF }
        if (lang != "vi") return VietIme.OFF
        return when (prefs(ctx).getString("viMode", "telex")) {
            "telex" -> VietIme.TELEX
            "vni" -> VietIme.VNI
            else -> VietIme.OFF
        }
    }

    @JvmStatic
    fun newStyle(ctx: Context) = prefs(ctx).getBoolean("viNewStyle", false)
}
