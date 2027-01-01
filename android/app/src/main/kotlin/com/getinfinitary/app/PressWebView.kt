package com.getinfinitary.app

import android.annotation.SuppressLint
import android.content.Context
import android.os.Bundle
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.TextAttribute
import android.webkit.WebView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager

/**
 * A WebView whose page counts the captain's own tap: a card's body and a panel's page let a press leave the page (a
 * link, a draft, a task opened, a file shown) only while the page holds focus. A WebView left to itself takes focus only
 * as the tap's click reaches the page, so a first tap while focus is elsewhere, such as the message field, can lose that
 * race and do nothing. Taking focus as the finger lifts, before the lift reaches the page, has the focus arrive first. A
 * scroll ends in a cancel, not a lift, so it leaves focus where it is. WebView performs its own clicks and accessibility
 * actions.
 */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
open class PressWebView(context: Context, ownLayer: Boolean = false, scrollsInside: Boolean = false) : ClippedWebView(context) {
    /**
     * Hears the captain's finger lift on the page, which no script in the page can make: a panel's page sends its first
     * one as the panel's press (docs/live-prototype-security.md, "Sound"). A scroll ends in a cancel, so it never calls it.
     */
    var onLift: (() -> Unit)? = null

    /** Hears every other press of the person's own: a key on the page, a word from the on-screen keyboard, or a screen reader's click on one of its controls. */
    var onKeyOrClick: (() -> Unit)? = null
    private var provider: Clicks? = null

    init {
        settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            domStorageEnabled = false
            setSupportZoom(false)
            builtInZoomControls = false
            setGeolocationEnabled(false)
            mediaPlaybackRequiresUserGesture = true
            setSupportMultipleWindows(false)
            // The page already applies the device's font scale.
            textZoom = 100
            // The client serves or refuses every request locally; a warning page would replace the host.
            safeBrowsingEnabled = false
        }
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        if (!scrollsInside) {
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
        }
        overScrollMode = OVER_SCROLL_NEVER
        // For a page the frost should copy rather than draw again. Never for a body, which has no limit on its height:
        // one taller than the GPU's largest texture fits no layer (PhoneGpu).
        if (ownLayer) setLayerType(LAYER_TYPE_HARDWARE, null)
        // Before loading, so Chromium invalidates cached leaf answers for nodes reused from a closed page.
        if (context.getSystemService(AccessibilityManager::class.java)?.isEnabled == true) getAccessibilityNodeProvider()
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_UP) {
            if (!isFocused) requestFocus()
            onLift?.invoke()
        }
        return super.onTouchEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // Escape is no press in any browser, and a system key such as volume is not the page's.
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 && !event.isSystem && event.keyCode != KeyEvent.KEYCODE_ESCAPE) onKeyOrClick?.invoke()
        return super.dispatchKeyEvent(event)
    }

    /** The on-screen keyboard writes into the page's field through this, and no key reaches the view. */
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? =
        super.onCreateInputConnection(outAttrs)?.let(::Typing)

    private inner class Typing(page: InputConnection) : InputConnectionWrapper(page, false) {
        // WebView hears its keyboard on a thread of its own, so the press is posted ahead of what the page makes of the word.
        private fun typed() { post { onKeyOrClick?.invoke() } }
        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean { typed(); return super.commitText(text, newCursorPosition) }
        override fun commitText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean { typed(); return super.commitText(text, newCursorPosition, textAttribute) }
        override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean { typed(); return super.setComposingText(text, newCursorPosition) }
        override fun setComposingText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean { typed(); return super.setComposingText(text, newCursorPosition, textAttribute) }
        override fun replaceText(start: Int, end: Int, text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean { typed(); return super.replaceText(start, end, text, newCursorPosition, textAttribute) }
        override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean { typed(); return super.deleteSurroundingText(beforeLength, afterLength) }
        override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean { typed(); return super.deleteSurroundingTextInCodePoints(beforeLength, afterLength) }
        override fun performEditorAction(editorAction: Int): Boolean { typed(); return super.performEditorAction(editorAction) }
        override fun sendKeyEvent(event: KeyEvent): Boolean { if (event.action == KeyEvent.ACTION_DOWN) typed(); return super.sendKeyEvent(event) }
    }

    /** The page's controls are nodes of WebView's own provider, so a click on one never reaches this view's own actions. */
    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider? {
        val page = super.getAccessibilityNodeProvider() ?: return null
        return provider?.takeIf { it.page === page } ?: Clicks(page).also { provider = it }
    }

    private inner class Clicks(val page: AccessibilityNodeProvider) : AccessibilityNodeProvider() {
        override fun performAction(virtualViewId: Int, action: Int, arguments: Bundle?): Boolean {
            if (action == AccessibilityNodeInfo.ACTION_CLICK) onKeyOrClick?.invoke()
            return page.performAction(virtualViewId, action, arguments)
        }
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? = page.createAccessibilityNodeInfo(virtualViewId)
        override fun findAccessibilityNodeInfosByText(text: String, virtualViewId: Int): List<AccessibilityNodeInfo>? = page.findAccessibilityNodeInfosByText(text, virtualViewId)
        override fun findFocus(focus: Int): AccessibilityNodeInfo? = page.findFocus(focus)
        override fun addExtraDataToAccessibilityNodeInfo(virtualViewId: Int, info: AccessibilityNodeInfo, extraDataKey: String, arguments: Bundle?) =
            page.addExtraDataToAccessibilityNodeInfo(virtualViewId, info, extraDataKey, arguments)
    }
}

/**
 * For the view holding a [PressWebView]: on a touch screen, focus leaves the page only for what the person presses. A
 * view that holds focus as it leaves the window, as a card's body does each time its card changes, makes Android ask the
 * window to focus again, and Compose 1.13, still holding focus on the page's view, searches down from it and focuses the
 * first field below, whose keyboard opens with nothing pressed (INF-13233). Compose's own fix for that order,
 * `ComposeUiFlags.isViewFocusFixEnabled`, is off by default. A press asks for focus with Enter and still takes it; a search
 * by direction otherwise comes only from arrow keys, which leave touch mode first, so they still move focus out.
 */
fun Modifier.focusLeavesPageOnPress(input: InputModeManager): Modifier = focusProperties {
    // The interop view's own focus group set its exit first; it runs for every exit this one lets through.
    val exit = onExit
    onExit = {
        val searched = when (requestedFocusDirection) {
            FocusDirection.Up, FocusDirection.Down, FocusDirection.Left, FocusDirection.Right -> true
            else -> false
        }
        if (searched && input.inputMode == InputMode.Touch) cancelFocusChange() else exit(this)
    }
}

/**
 * The one renderer process every WebView of the app shares. When Android ends it, every page in it is gone at once, and
 * any WebView whose client does not claim the loss ends the app; so every client claims it, and each host keys its view
 * on [generation] to draw it afresh in the renderer Android starts next. A panel's page draws itself afresh on its own.
 */
object WebRenderer {
    var generation by mutableIntStateOf(0)
        private set

    /** Called on the main thread once a client heard the renderer go. */
    fun gone() { generation += 1 }
}
