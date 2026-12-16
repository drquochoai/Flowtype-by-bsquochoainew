package app.flowtype

import org.junit.Assert.assertEquals
import org.junit.Test

class VietImeTest {
    private fun type(mode: Int, keys: String, newStyle: Boolean = false): String {
        var w = ""
        for (k in keys) w = VietIme.apply(mode, w, k, newStyle) ?: (w + k)
        return w
    }

    private fun telex(keys: String, expected: String, newStyle: Boolean = false) =
        assertEquals("telex '$keys'", expected, type(VietIme.TELEX, keys, newStyle))

    private fun vni(keys: String, expected: String) = assertEquals("vni '$keys'", expected, type(VietIme.VNI, keys))

    @Test fun telexBasics() {
        telex("tieengs", "tiếng")
        telex("vieetj", "việt")
        telex("nguowif", "người")
        telex("nguoiwf", "người")
        telex("dduowcj", "được")
        telex("quoocs", "quốc")
        telex("gias", "giá")
        telex("thuyr", "thủy")
        telex("hoaf", "hòa")
        telex("hoafn", "hoàn")
        telex("toans", "toán")
        telex("khuyar", "khuỷa")
        telex("muaw", "mưa")
        telex("xoanw", "xoăn")
        telex("chuyeenr", "chuyển")
        telex("Tieengs", "Tiếng")
        telex("VIEETJ", "VIỆT")
        telex("Ddaay", "Đây")
        telex("w", "ư")
        telex("tw", "tư")
        telex("nhuwngx", "những")
        telex("cuar", "của")
        telex("thees", "thế")
        telex("tooi", "tôi")
        telex("laf", "là")
        telex("nawm", "năm")
        telex("muwowif", "mười")
    }

    @Test fun telexUndo() {
        telex("ass", "as")
        telex("aaa", "aa")
        telex("ddd", "dd")
        telex("ww", "w")
        telex("asz", "a")
    }

    @Test fun telexLeavesEnglishAlone() {
        telex("class", "class")
        telex("hello", "hello")
        telex("first", "first")
        telex("strong", "strong")
    }

    @Test fun newStyle() {
        telex("hoaf", "hoà", newStyle = true)
        telex("thuys", "thuý", newStyle = true)
        telex("mias", "mía", newStyle = true)
    }

    @Test fun vniBasics() {
        vni("tie6ng1", "tiếng")
        vni("vie65t", "việt")
        vni("nguo72i", "người")
        vni("d9", "đ")
        vni("a11", "a1")
        vni("hoa2", "hòa")
        vni("a8n", "ăn")
        vni("D9a6y", "Đây")
    }
}
