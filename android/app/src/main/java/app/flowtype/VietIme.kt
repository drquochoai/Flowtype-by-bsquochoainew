package app.flowtype

/**
 * Vietnamese Telex / VNI input engine.
 *
 * Works on the word already on screen (the composing word, or the letters right before the cursor) plus the
 * key just pressed, like UniKey: `apply("tieng", 's')` → "tiéng"… → `apply("tiêng", 's')` → "tiếng".
 * Returns null when the key should simply be appended as typed.
 *
 *  - Telex: s f r x j = sắc huyền hỏi ngã nặng, z = remove tone, aa ee oo = â ê ô, aw ow uw = ă ơ ư,
 *    uow = ươ, w alone = ư, dd = đ. Pressing the same key again undoes it ("ass" → "as").
 *  - VNI: 1-5 tones, 0 remove tone, 6 = â ê ô, 7 = ơ ư (uo7 = ươ), 8 = ă, 9 = đ.
 *  - Tone marks are placed by the standard rules and move when the syllable grows ("hóa" + n → "hoán").
 *    Old style (hòa, thúy) by default; [newStyle] = hoà, thuý.
 *  - Only valid Vietnamese syllables are changed, so most English words come through untouched.
 */
object VietIme {
    const val OFF = 0
    const val TELEX = 1
    const val VNI = 2

    // modifiers
    private const val M_NONE = 0
    private const val M_HAT = 1   // â ê ô
    private const val M_BREVE = 2 // ă
    private const val M_HORN = 3  // ơ ư

    private val TONED = arrayOf(
        "aáàảãạ", "ăắằẳẵặ", "âấầẩẫậ", "eéèẻẽẹ", "êếềểễệ", "iíìỉĩị",
        "oóòỏõọ", "ôốồổỗộ", "ơớờởỡợ", "uúùủũụ", "ưứừửữự", "yýỳỷỹỵ",
    )
    private const val VOWELS = "aăâeêioôơuưy"

    /** One letter: base letter (a-z, đ counts as d with [stroke]), modifier, case. Tone is per syllable. */
    private class L(var base: Char, var mod: Int, val upper: Boolean, var stroke: Boolean = false) {
        val isVowel get() = base in "aeiouy"
        fun plain(): Char = when {
            base == 'd' && stroke -> 'đ'
            base == 'a' && mod == M_HAT -> 'â'
            base == 'a' && mod == M_BREVE -> 'ă'
            base == 'e' && mod == M_HAT -> 'ê'
            base == 'o' && mod == M_HAT -> 'ô'
            base == 'o' && mod == M_HORN -> 'ơ'
            base == 'u' && mod == M_HORN -> 'ư'
            else -> base
        }
        fun copy() = L(base, mod, upper, stroke)
    }

    private class Word(val letters: MutableList<L>, var tone: Int) {
        fun copy() = Word(letters.map { it.copy() }.toMutableList(), tone)
    }

    private fun decompose(s: String): Word? {
        val out = ArrayList<L>(s.length)
        var tone = 0
        for (ch in s) {
            val upper = ch.isUpperCase()
            val c = ch.lowercaseChar()
            if (c == 'đ') { out += L('d', M_NONE, upper, true); continue }
            var found = false
            for (row in TONED) {
                val i = row.indexOf(c)
                if (i >= 0) {
                    if (i > 0) tone = i
                    val p = row[0]
                    out += when (p) {
                        'ă' -> L('a', M_BREVE, upper); 'â' -> L('a', M_HAT, upper); 'ê' -> L('e', M_HAT, upper)
                        'ô' -> L('o', M_HAT, upper); 'ơ' -> L('o', M_HORN, upper); 'ư' -> L('u', M_HORN, upper)
                        else -> L(p, M_NONE, upper)
                    }
                    found = true
                    break
                }
            }
            if (found) continue
            if (c in 'a'..'z') out += L(c, M_NONE, upper) else return null // digits, symbols, other scripts → leave alone
        }
        return Word(out, tone)
    }

    private class Parts(val vStart: Int, val vEnd: Int) // vowel cluster [vStart, vEnd)

    private val INITIALS = setOf("", "b", "c", "ch", "d", "g", "gh", "gi", "h", "k", "kh", "l", "m", "n", "ng", "ngh",
        "nh", "p", "ph", "qu", "r", "s", "t", "th", "tr", "v", "x")
    private val FINALS = setOf("", "c", "ch", "m", "n", "ng", "nh", "p", "t")
    private val CLUSTERS = setOf(
        "a", "ă", "â", "e", "ê", "i", "o", "ô", "ơ", "u", "ư", "y",
        "ai", "ao", "au", "âu", "ay", "ây", "eo", "êu", "ia", "iê", "iu", "oa", "oă", "oe", "oi", "ôi", "ơi", "oo",
        "ua", "uâ", "uê", "ui", "uô", "uơ", "uy", "ưa", "ưi", "ươ", "ưu", "yê",
        "iêu", "oai", "oay", "oeo", "uây", "uôi", "uya", "uyê", "uyu", "ươi", "ươu", "yêu",
    )
    private val CLUSTER_BASES = CLUSTERS.map { strip(it) }.toSet()

    private fun strip(s: String) = s.map { c ->
        when (c) { 'ă', 'â' -> 'a'; 'ê' -> 'e'; 'ô', 'ơ' -> 'o'; 'ư' -> 'u'; else -> c }
    }.joinToString("")

    /** Split into initial consonants / vowel cluster / final consonants; null if it can't be one syllable. */
    private fun parse(w: Word): Parts? {
        val l = w.letters
        var i = 0
        while (i < l.size && !l[i].isVowel) i++
        var vs = i
        // "gi" + vowel and "qu": the i / u belongs to the initial
        if (vs == 1 && l[0].base == 'g' && !l[0].stroke && vs < l.size && l[vs].base == 'i' && vs + 1 < l.size && l[vs + 1].isVowel) vs++
        if (vs == 1 && l[0].base == 'q' && vs < l.size && l[vs].base == 'u' && l[vs].mod == M_NONE) vs++
        var ve = vs
        while (ve < l.size && l[ve].isVowel) ve++
        for (k in ve until l.size) if (l[k].isVowel) return null
        return Parts(vs, ve)
    }

    private fun str(l: List<L>, from: Int, to: Int) = buildString { for (k in from until to) append(l[k].plain()) }

    /** A Vietnamese syllable (possibly still being typed, e.g. "tie" before the second e). */
    private fun valid(w: Word, p: Parts): Boolean {
        val l = w.letters
        val ini = str(l, 0, p.vStart).replace('đ', 'd')
        val fin = str(l, p.vEnd, l.size)
        if (ini !in INITIALS || fin !in FINALS) return false
        if (p.vStart == p.vEnd) return true
        val cl = str(l, p.vStart, p.vEnd)
        if (strip(cl) !in CLUSTER_BASES) return false
        // every letter that already carries a mark must fit some real cluster with the same base letters
        return CLUSTERS.any { full ->
            full.length == cl.length && strip(full) == strip(cl) &&
                cl.indices.all { k -> cl[k] == strip(cl[k].toString())[0] || cl[k] == full[k] }
        }
    }

    /** Index of the letter that carries the tone mark. */
    private fun toneIndex(w: Word, p: Parts, newStyle: Boolean): Int {
        val l = w.letters
        val n = p.vEnd - p.vStart
        if (n <= 0) return -1
        for (k in p.vEnd - 1 downTo p.vStart) if (l[k].mod != M_NONE) return k // ơ in ươ, ê in iê / uyê, â, ư…
        if (p.vEnd < l.size) return p.vEnd - 1 // closed syllable: last vowel (toán, hoàng)
        return when (n) {
            1 -> p.vStart
            2 -> {
                val cl = str(l, p.vStart, p.vEnd)
                if (newStyle && cl in setOf("oa", "oe", "uy")) p.vStart + 1 else p.vStart
            }
            else -> p.vStart + 1 // oai, uya, oeo…
        }
    }

    private fun compose(w: Word, newStyle: Boolean): String? {
        val p = parse(w)
        val ti = if (w.tone != 0 && p != null) toneIndex(w, p, newStyle) else -1
        if (w.tone != 0 && ti < 0) return null
        return buildString {
            w.letters.forEachIndexed { k, l ->
                var c = l.plain()
                if (k == ti) c = TONED.first { it[0] == c }[w.tone]
                append(if (l.upper) c.uppercaseChar() else c)
            }
        }
    }

    /**
     * @param word the word left of the cursor (letters only)
     * @param key the key pressed (as typed, may be upper case)
     * @return the new word, or null to just append [key]
     */
    fun apply(mode: Int, word: String, key: Char, newStyle: Boolean = false): String? {
        if (mode == OFF) return null
        val w = decompose(word) ?: return null
        val k = key.lowercaseChar()
        val up = key.isUpperCase()
        val r = if (mode == TELEX) telex(w, k, up) else vni(w, k)
        if (r != null) return compose(r, newStyle)
        // plain letter after a toned word: move the tone if the syllable changed ("hóa" + n → "hoán")
        if (w.tone != 0 && k in 'a'..'z') {
            val n = w.copy().also { it.letters += L(k, M_NONE, up) }
            val p = parse(n)
            if (p != null && valid(n, p)) {
                val s = compose(n, newStyle) ?: return null
                return if (s == word + key) null else s
            }
        }
        return null
    }

    private fun telex(w: Word, k: Char, up: Boolean): Word? = when (k) {
        's' -> tone(w, 1, k, up)
        'f' -> tone(w, 2, k, up)
        'r' -> tone(w, 3, k, up)
        'x' -> tone(w, 4, k, up)
        'j' -> tone(w, 5, k, up)
        'z' -> if (w.tone != 0 && parse(w) != null) w.copy().also { it.tone = 0 } else null
        'a', 'e', 'o' -> hat(w, k, k, up)
        'w' -> horn(w, k, up, allowBreve = true, standaloneU = true)
        'd' -> stroke(w, k, up)
        else -> null
    }

    private fun vni(w: Word, k: Char): Word? = when (k) {
        in '1'..'5' -> tone(w, k - '0', k, false)
        '0' -> if (w.tone != 0 && parse(w) != null) w.copy().also { it.tone = 0 } else null
        '6' -> hat(w, null, k, false)
        '7' -> horn(w, k, false, allowBreve = false, standaloneU = false)
        '8' -> breve(w, k)
        '9' -> stroke(w, k, false)
        else -> null
    }

    private fun appendLiteral(w: Word, k: Char, up: Boolean) { w.letters += L(k, M_NONE, up) }

    private fun tone(w0: Word, t: Int, k: Char, up: Boolean): Word? {
        val p = parse(w0) ?: return null
        if (p.vStart == p.vEnd || !valid(w0, p)) return null
        val w = w0.copy()
        if (w.tone == t) {
            w.tone = 0
            return if (k in 'a'..'z') w.also { appendLiteral(it, k, up) } else digitUndo(w, k)
        }
        // c ch p t endings only take sắc / nặng
        val fin = str(w.letters, p.vEnd, w.letters.size)
        if (fin in setOf("c", "ch", "p", "t") && t != 1 && t != 5) return null
        w.tone = t
        return w
    }

    /** aa ee oo / VNI 6. [only] = which vowel (Telex), null = last a/e/o (VNI). */
    private fun hat(w0: Word, only: Char?, k: Char, up: Boolean): Word? {
        val p = parse(w0) ?: return null
        if (!valid(w0, p)) return null
        val l = w0.letters
        val idx = (p.vEnd - 1 downTo p.vStart).firstOrNull { val b = l[it].base; (only == null && b in "aeo") || b == only } ?: return null
        val w = w0.copy()
        val x = w.letters[idx]
        if (x.mod == M_HAT) {
            x.mod = M_NONE
            return if (k in 'a'..'z') w.also { appendLiteral(it, k, up) } else digitUndo(w, k)
        }
        x.mod = M_HAT
        return w.takeIf { ok(it) }
    }

    /** ow uw aw (Telex w) / VNI 7. */
    private fun horn(w0: Word, k: Char, up: Boolean, allowBreve: Boolean, standaloneU: Boolean): Word? {
        val p = parse(w0) ?: return null
        if (!valid(w0, p)) return null
        val l = w0.letters
        val range = p.vStart until p.vEnd
        val candidates = ArrayList<Word>()
        // uo → ươ
        for (i in p.vStart until p.vEnd - 1) if (l[i].base == 'u' && l[i + 1].base == 'o') {
            candidates += w0.copy().also { it.letters[i].mod = M_HORN; it.letters[i + 1].mod = M_HORN }
        }
        range.lastOrNull { l[it].base == 'o' }?.let { i -> candidates += w0.copy().also { it.letters[i].mod = M_HORN } }
        range.lastOrNull { l[it].base == 'u' }?.let { i -> candidates += w0.copy().also { it.letters[i].mod = M_HORN } }
        if (allowBreve) range.lastOrNull { l[it].base == 'a' }?.let { i -> candidates += w0.copy().also { it.letters[i].mod = M_BREVE } }
        val before = range.map { l[it].mod }
        candidates.firstOrNull { c -> range.map { c.letters[it].mod } != before && ok(c) }?.let { return it }
        // nothing new to mark: already marked → undo ("ow" + w → "ow")
        val marked = range.filter { l[it].mod == M_HORN || (allowBreve && l[it].mod == M_BREVE) }
        if (marked.isNotEmpty()) {
            val w = w0.copy()
            if (standaloneU && range.count() == 1 && marked[0] == l.lastIndex && l[marked[0]].base == 'u') {
                w.letters.removeAt(marked[0]) // "w" → ư, "ww" → w
                return w.also { appendLiteral(it, k, up) }
            }
            marked.forEach { w.letters[it].mod = M_NONE }
            return if (k in 'a'..'z') w.also { appendLiteral(it, k, up) } else digitUndo(w, k)
        }
        if (range.isEmpty() && standaloneU) return w0.copy().also { it.letters += L('u', M_HORN, up) } // w alone → ư
        return null
    }

    private fun breve(w0: Word, k: Char): Word? {
        val p = parse(w0) ?: return null
        if (!valid(w0, p)) return null
        val l = w0.letters
        val i = (p.vEnd - 1 downTo p.vStart).firstOrNull { l[it].base == 'a' } ?: return null
        val w = w0.copy()
        if (w.letters[i].mod == M_BREVE) { w.letters[i].mod = M_NONE; return digitUndo(w, k) }
        w.letters[i].mod = M_BREVE
        return w.takeIf { ok(it) }
    }

    /** dd → đ (the initial d, wherever the second d is typed in the syllable). */
    private fun stroke(w0: Word, k: Char, up: Boolean): Word? {
        val l = w0.letters
        if (l.isEmpty() || l[0].base != 'd') return null
        val p = parse(w0) ?: return null
        if (!valid(w0, p)) return null
        val w = w0.copy()
        if (w.letters[0].stroke) {
            w.letters[0].stroke = false
            return if (k in 'a'..'z') w.also { appendLiteral(it, k, up) } else digitUndo(w, k)
        }
        w.letters[0].stroke = true
        return w
    }

    private fun ok(w: Word): Boolean { val p = parse(w) ?: return false; return valid(w, p) }

    /** VNI undo ("a11" → "a1"): the digit is kept as a plain (non-letter) entry at the end. */
    private fun digitUndo(w: Word, k: Char): Word = w.also { it.letters += L(k, M_NONE, false) }
}
