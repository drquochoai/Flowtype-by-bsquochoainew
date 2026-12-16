package app.flowtype

import helium314.keyboard.latin.R

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.Drawable
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator

/** Round mic button: colored disc + a halo that follows the voice level (or pulses while busy). */
class MicButton @JvmOverloads constructor(ctx: Context, attrs: AttributeSet? = null) : View(ctx, attrs) {
    enum class Look { IDLE, CONNECTING, LISTENING, BUSY, ERROR }

    private val disc = Paint(Paint.ANTI_ALIAS_FLAG)
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG)
    private var icon: Drawable? = ctx.getDrawable(R.drawable.ft_ic_mic)
    private var level = 0f
    private var shown = 0f
    private var pulse = 0f
    private var look = Look.IDLE

    private val pulser = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1100
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { pulse = it.animatedValue as Float; invalidate() }
    }

    init {
        isClickable = true
        isFocusable = true
        setLook(Look.IDLE)
    }

    fun setLook(l: Look) {
        look = l
        val c = when (l) {
            Look.IDLE -> 0xFF4F46E5.toInt()
            Look.CONNECTING -> 0xFFDC2626.toInt()
            Look.LISTENING -> 0xFFDC2626.toInt()
            Look.BUSY -> 0xFF6B7280.toInt()
            Look.ERROR -> 0xFF9CA3AF.toInt()
        }
        disc.color = c
        halo.color = c
        icon = context.getDrawable(if (l == Look.LISTENING || l == Look.CONNECTING) R.drawable.ft_ic_stop else R.drawable.ft_ic_mic)
        if (l == Look.CONNECTING || l == Look.BUSY) { if (!pulser.isStarted) pulser.start() } else pulser.cancel()
        if (l != Look.LISTENING) level = 0f
        invalidate()
    }

    fun setLevel(v: Float) {
        level = v
        invalidate()
    }

    override fun onDetachedFromWindow() {
        pulser.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = minOf(width, height) / 2f
        val base = r * 0.70f
        // smooth the level so the halo breathes instead of flickering
        shown += (level - shown) * 0.35f
        when (look) {
            Look.LISTENING -> {
                halo.alpha = 60
                canvas.drawCircle(cx, cy, base + (r - base) * shown.coerceIn(0.08f, 1f), halo)
                if (kotlin.math.abs(level - shown) > 0.01f) postInvalidateOnAnimation()
            }
            Look.CONNECTING, Look.BUSY -> {
                halo.alpha = (90 * (1 - pulse)).toInt()
                canvas.drawCircle(cx, cy, base + (r - base) * pulse, halo)
            }
            else -> {}
        }
        canvas.drawCircle(cx, cy, base, disc)
        icon?.let {
            val s = (base * 0.95f).toInt()
            it.setBounds((cx - s / 2).toInt(), (cy - s / 2).toInt(), (cx + s / 2).toInt(), (cy + s / 2).toInt())
            it.draw(canvas)
        }
    }
}
