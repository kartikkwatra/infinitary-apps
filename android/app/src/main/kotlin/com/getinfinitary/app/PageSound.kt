package com.getinfinitary.app

import android.os.Looper
import android.os.SystemClock

/**
 * Tells a call whose sound was taken whether a page of this app took it. WebView asks Android for the whole phone's sound
 * as a page plays or captures, no setting turns that off, and Android never says who took it. WebView does fetch the audio
 * service from the app first (`PhoneApp.getSystemService`), on the main thread. Main thread only.
 */
internal object PageSound {
    /** While a call holds the sound; nothing looks who fetches the audio service without one. */
    var watching = false
        set(value) { field = value; askedAt = null }
    private var askedAt: Long? = null

    fun fetched() {
        if (watching && Looper.getMainLooper().isCurrentThread && byWebView()) asked()
    }

    fun asked() { askedAt = SystemClock.elapsedRealtime() }

    /** True once for each ask, and only for a loss that came right after it. */
    fun tookIt(): Boolean {
        val asked = askedAt ?: return false
        askedAt = null
        return SystemClock.elapsedRealtime() - asked < LOSS_FOLLOWS_MS
    }

    /**
     * WebView's own code runs in this process and is no class the app can load: `getWebViewClassLoader` hides it, and a
     * released WebView shortens its names. It also fetches the service to let its sound go, as it hears from Android that
     * another app took it, which is no ask.
     */
    private fun byWebView(): Boolean {
        val calls = Throwable().stackTrace.map { it.className }
        if (calls.any { it.startsWith("android.media.") }) return false
        val own = setOf(PageSound::class.java.name, PhoneApp::class.java.name)
        val loader = PageSound::class.java.classLoader
        return calls.filter { it !in own && !it.startsWith("android.") }.take(CALLERS)
            .any { runCatching { Class.forName(it, false, loader) }.isFailure }
    }

    /** A busy main thread hears of the loss late: 0.35 s on an emulator. */
    private const val LOSS_FOLLOWS_MS = 2_000L
    /** The context WebView wraps the app's in, and the caller itself. */
    private const val CALLERS = 2
}
