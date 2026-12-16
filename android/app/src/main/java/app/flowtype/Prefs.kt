package app.flowtype

import helium314.keyboard.latin.R

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Settings (plain SharedPreferences) + API keys encrypted with an Android Keystore
 * AES-256-GCM key that never leaves the device's secure hardware. The keys are
 * never logged.
 */
class Prefs(ctx: Context) {
    private val sp: SharedPreferences = ctx.applicationContext.getSharedPreferences("flowtype", Context.MODE_PRIVATE)

    /** Start listening as soon as the voice keyboard opens. */
    var autoStart: Boolean
        get() = sp.getBoolean("autoStart", false)
        set(v) = sp.edit().putBoolean("autoStart", v).apply()

    /** AI edit of every dictation before it is inserted. */
    var polish: Boolean
        get() = sp.getBoolean("polish", false)
        set(v) = sp.edit().putBoolean("polish", v).apply()

    /** Polish preset id (see Polish.PRESETS). */
    var style: String
        get() = sp.getString("style", "default") ?: "default"
        set(v) = sp.edit().putString("style", v).apply()

    /** Output language code, "keep" = same as spoken. */
    var lang: String
        get() = sp.getString("lang", Langs.KEEP) ?: Langs.KEEP
        set(v) = sp.edit().putString("lang", v).apply()

    /** Voice UI: "strip" = keep the keys, one row above them + live text in the field; "panel" = big panel over the keys. */
    var voiceUi: String
        get() = sp.getString("voiceUi", "strip") ?: "strip"
        set(v) = sp.edit().putString("voiceUi", v).apply()

    /** Vietnamese layout input method: "telex" / "vni" / "off". */
    var viMode: String
        get() = sp.getString("viMode", "telex") ?: "telex"
        set(v) = sp.edit().putString("viMode", v).apply()

    /** New tone placement style (hoà, thuý) instead of old (hòa, thúy). */
    var viNewStyle: Boolean
        get() = sp.getBoolean("viNewStyle", false)
        set(v) = sp.edit().putBoolean("viNewStyle", v).apply()

    /** Vietnamese layout already enabled once on first start (the user may remove it later). */
    var viAutoAdded: Boolean
        get() = sp.getBoolean("viAutoAdded", false)
        set(v) = sp.edit().putBoolean("viAutoAdded", v).apply()

    var haptics: Boolean
        get() = sp.getBoolean("haptics", true)
        set(v) = sp.edit().putBoolean("haptics", v).apply()

    var liveModel: String
        get() = sp.getString("liveModel", LiveClient.DEFAULT_MODEL) ?: LiveClient.DEFAULT_MODEL
        set(v) = sp.edit().putString("liveModel", v).apply()

    /** Index of the key to try first (rotated on quota / invalid-key errors). */
    var keyIndex: Int
        get() = sp.getInt("keyIndex", 0)
        set(v) = sp.edit().putInt("keyIndex", v).apply()

    // ------------------------------------------------------------------ keys

    /** All saved API keys (one per line in the UI). */
    var apiKeys: List<String>
        get() {
            val enc = sp.getString("keys", null) ?: return emptyList()
            return try {
                decrypt(enc).split('\n').map { it.trim() }.filter { it.isNotEmpty() }
            } catch (_: Exception) {
                emptyList() // Keystore key lost (e.g. device restore) → user pastes again
            }
        }
        set(list) {
            val clean = list.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            if (clean.isEmpty()) sp.edit().remove("keys").apply()
            else sp.edit().putString("keys", encrypt(clean.joinToString("\n"))).apply()
            keyIndex = 0
        }

    val hasKey: Boolean get() = sp.contains("keys") && apiKeys.isNotEmpty()

    /** Keys in the order to try: the current one first. */
    fun keysInOrder(): List<String> {
        val all = apiKeys
        if (all.isEmpty()) return all
        val i = keyIndex.mod(all.size)
        return all.drop(i) + all.take(i)
    }

    /** The first key failed (quota / invalid) → start with the next one from now on. */
    fun rotateKey() {
        val n = apiKeys.size
        if (n > 1) keyIndex = (keyIndex + 1) % n
    }

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, secretKey())
        val out = c.iv + c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun decrypt(enc: String): String {
        val raw = Base64.decode(enc, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, raw, 0, 12))
        return String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)
    }

    companion object {
        private const val ALIAS = "flowtype_api_keys"
    }
}
