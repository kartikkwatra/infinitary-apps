package com.getinfinitary.app

import android.annotation.SuppressLint
import android.animation.ValueAnimator
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.text.InputType
import android.view.ActionMode
import android.view.GestureDetector
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewStructure
import android.view.accessibility.AccessibilityNodeInfo
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
import com.getinfinitary.kit.PhoneBrowserField
import com.getinfinitary.kit.PhoneBrowserGlass
import com.getinfinitary.kit.PhoneBrowserInput
import com.getinfinitary.kit.PhoneBrowserPage
import com.getinfinitary.kit.PhoneBrowserPicture
import com.getinfinitary.kit.PhoneBrowserPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlin.math.hypot

/** Words for this phone's clipboard, from the page. */
internal fun keepWords(context: Context, words: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(null, words))
}

/**
 * The page's picture, and while the person holds it their touches and keys on their way to it (docs/android/task-browser.md). The picture alone zooms and moves; the page keeps its own size. The full screen gives the page this phone's
 * room and takes input ([takesInput]); the record's tab only shows the picture. The iPhone's twin is
 * `PhoneBrowserGlassView`.
 *
 * The view is the page's text field too: whatever a keyboard commits to it goes to the page and nothing is kept, so
 * autofill, dictation and every language's keyboard work as in any field. It holds the focus for as long as the person
 * holds the page, so a hardware keyboard types with no field focused; the software one shows only when wanted.
 */
@SuppressLint("ViewConstructor")
internal class PhoneBrowserGlassView(
    context: Context,
    private val page: PhoneBrowserPage,
    private val takesInput: Boolean,
) : View(context) {
    /** The page's focus moved to a field or off one, or the person tapped a field: whether the keyboard should show. */
    var onKeyboard: (Boolean) -> Unit = {}
    var onZoomed: (Boolean) -> Unit = {}
    /** The screen's own shortcuts, true for one it took. */
    var onShortcut: (KeyEvent) -> Boolean = { false }

    private val density = resources.displayMetrics.density
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val keyboards = context.getSystemService(InputMethodManager::class.java)
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val frame = RectF()

    private var latest: PhoneBrowserPicture? = null
    private var shown: PhoneBrowserPicture? = null
    private var bitmap: Bitmap? = null
    private var decoding = false
    private var glass: PhoneBrowserGlass? = null

    private var held = false
    private var field: PhoneBrowserField? = null
    /** The kind of field the software keyboard shows for, or null while it is down. */
    private var kind: String? = null
    private var ime = 0

    /** The view is gone for good: nothing more is drawn, sent or typed. */
    fun stop() {
        take(held = false, keyboard = false)
        if (takesInput) page.onFinishWords = null
        scope.cancel()
    }

    // MARK: The picture

    private fun draws(next: PhoneBrowserPicture?) {
        latest = next
        if (next == null) { shown = null; bitmap = null; invalidate() } else decode()
    }

    /** The newest picture alone is drawn: one that comes while another decodes takes the waiting one's place. */
    private fun decode() {
        val next = latest
        if (decoding || next == null || next === shown) return
        decoding = true
        scope.launch {
            val drawn = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(next.jpeg, 0, next.jpeg.size) }
            decoding = false
            // The page may have gone while this one decoded.
            if (latest != null) { shown = next; if (drawn != null) bitmap = drawn; place(seek = false) }
            decode()
        }
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        super.onSizeChanged(width, height, oldWidth, oldHeight)
        place(seek = false)
        if (takesInput && width > 0 && height > 0) scope.launch { page.fits(width / density.toDouble(), height / density.toDouble()) }
    }

    /** Puts the picture in its room; [seek] brings the focused field above the keyboard again. */
    private fun place(seek: Boolean) {
        val shown = shown ?: return
        if (width <= 0 || height <= 0) return
        val now = glass ?: PhoneBrowserGlass(shown.width, shown.height, width.toDouble(), height.toDouble()).also { glass = it }
        now.resize(shown.width, shown.height, width.toDouble(), height.toDouble())
        val covers = if (held) covered() else 0.0
        if (seek || now.covered != covers) now.show(if (held) field?.box else null, covers, margin = 12.0 * density)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val bitmap = bitmap ?: return
        val glass = glass ?: return
        frame.set(glass.x.toFloat(), glass.y.toFloat(), (glass.x + glass.width).toFloat(), (glass.y + glass.height).toFloat())
        canvas.drawBitmap(bitmap, null, frame, paint)
    }

    fun fit() {
        val glass = glass ?: return
        if (glass.zoom == 1.0) return
        glass.fit(); invalidate()
    }

    /** How far the software keyboard reaches up from the window's foot, in pixels. */
    fun keyboardReaches(pixels: Int) {
        if (ime == pixels) return
        ime = pixels
        place(seek = false)
    }

    private fun covered(): Double {
        if (ime == 0) return 0.0
        val at = IntArray(2)
        getLocationInWindow(at)
        return (ime - (rootView.height - at[1] - height)).coerceAtLeast(0).toDouble()
    }

    // MARK: Who holds the keys

    /** Whether the person's input goes to the page now, and whether they want the software keyboard. */
    fun take(held: Boolean, keyboard: Boolean) {
        val began = held && !this.held
        val ended = !held && this.held
        this.held = held
        isFocusable = held; isFocusableInTouchMode = held
        if (began) requestFocus()
        if (ended) { endCoast(); menu?.finish(); dead = 0; pressed.clear() }
        dress(if (held && keyboard) field?.kind ?: "text" else null)
        importantForAutofill = if (kind != null) IMPORTANT_FOR_AUTOFILL_YES else IMPORTANT_FOR_AUTOFILL_NO
        if (began || ended) place(seek = true)
    }

    private fun focuses(next: PhoneBrowserField?) {
        val before = field
        field = next
        if (!held) return
        place(seek = before?.box != next?.box)
        // The person's own hide stays while the page scrolls the same field, which moves its box and keeps its size.
        val another = before?.kind != next?.kind || before?.box?.width != next?.box?.width || before?.box?.height != next?.box?.height
        if (!another) return
        if (kind != null && next != null) dress(next.kind)
        onKeyboard(next != null)
    }

    /** Shows the keyboard for a field of this kind, or takes it down. */
    private fun dress(next: String?) {
        if (next == kind) return
        if (next == null) words?.finishComposingText()
        val fills = context.getSystemService(AutofillManager::class.java)
        if (kind != null && isFocused) fills?.notifyViewExited(this)
        kind = next
        keyboards.restartInput(this)
        if (next == null) { keyboards.hideSoftInputFromWindow(windowToken, 0); return }
        if (!isFocused) requestFocus()
        // A view that took the focus in this same turn is not yet the keyboard's, so the ask waits for the next one.
        post {
            if (kind == null) return@post
            fills?.notifyViewEntered(this)
            keyboards.showSoftInput(this, 0)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // A page held as the screen opens is taken before the view joins the window, where no focus can be asked for.
        if (held) post { if (held && !isFocused) requestFocus() }
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        // A keyboard asked for while another window had the keys, such as the confirmation's, was not shown.
        if (hasWindowFocus && kind != null) post { if (kind != null) keyboards.showSoftInput(this, 0) }
    }

    // MARK: Touches

    private var several = false
    private var middle: Pair<Float, Float>? = null
    private var lastTap: Tap? = null
    private class Tap(val at: Long, val x: Float, val y: Float, val count: Int)

    private val pinches = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            glass?.zoom(detector.scaleFactor.toDouble(), detector.focusX.toDouble(), detector.focusY.toDouble())
            invalidate()
            onZoomed((glass?.zoom ?: 1.0) > 1.0)
            return true
        }
    }).apply { isQuickScaleEnabled = false }

    private val touches = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent) = true
        override fun onSingleTapUp(event: MotionEvent): Boolean {
            val point = point(event) ?: return true
            if (!held) return true
            // A second tap in the same place selects a word, and a third its line, as a mouse's clicks do.
            val count = lastTap?.takeIf { event.eventTime - it.at < 350 && hypot(event.x - it.x, event.y - it.y) < 24 * density }?.let { it.count % 3 + 1 } ?: 1
            lastTap = Tap(event.eventTime, event.x, event.y, count)
            requestFocus()
            page.send(PhoneBrowserInput.tap(point, count))
            if (field != null) {
                // A keyboard the person just hid is still wanted until its wait ends, so wanting it again shows nothing.
                if (kind != null) keyboards.showSoftInput(this@PhoneBrowserGlassView, 0)
                onKeyboard(true)
            }
            return true
        }
        override fun onScroll(first: MotionEvent?, now: MotionEvent, acrossBy: Float, downBy: Float): Boolean {
            if (several) return true
            if (held) wheel(now, acrossBy, downBy) else { glass?.pan(-acrossBy.toDouble(), -downBy.toDouble()); invalidate() }
            return true
        }
        override fun onFling(first: MotionEvent?, last: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
            if (several || !held || !ValueAnimator.areAnimatorsEnabled()) return true
            point(last)?.let {
                val started = Coast(it, velocityX, velocityY)
                coast = started
                postOnAnimation(started)
            }
            return true
        }
        override fun onLongPress(event: MotionEvent) {
            if (held && point(event) != null) offerEditing(event.x, event.y)
        }
    }).apply {
        // Without this the second tap of two never arrives as a tap of its own.
        setOnDoubleTapListener(null)
    }

    private fun point(event: MotionEvent): PhoneBrowserPoint? = glass?.point(event.x.toDouble(), event.y.toDouble())

    private fun wheel(at: MotionEvent, acrossBy: Float, downBy: Float) {
        val scale = glass?.scale ?: return
        page.scroll(point(at) ?: return, acrossBy / scale, downBy / scale)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!takesInput) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { endCoast(); several = false; middle = null }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> { several = true; middle = null }
            MotionEvent.ACTION_MOVE -> if (event.pointerCount > 1) {
                val x = (0 until event.pointerCount).map(event::getX).average().toFloat()
                val y = (0 until event.pointerCount).map(event::getY).average().toFloat()
                middle?.let { (wasX, wasY) -> glass?.pan((x - wasX).toDouble(), (y - wasY).toDouble()); invalidate() }
                middle = x to y
            }
        }
        pinches.onTouchEvent(event)
        touches.onTouchEvent(event)
        return true
    }

    /** A mouse's wheel or a trackpad's two fingers. */
    override fun onGenericMotionEvent(event: MotionEvent): Boolean {
        if (!held || event.actionMasked != MotionEvent.ACTION_SCROLL || !event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) return super.onGenericMotionEvent(event)
        val steps = ViewConfiguration.get(context)
        wheel(event, event.getAxisValue(MotionEvent.AXIS_HSCROLL) * steps.scaledHorizontalScrollFactor,
            -event.getAxisValue(MotionEvent.AXIS_VSCROLL) * steps.scaledVerticalScrollFactor)
        return true
    }

    private var coast: Coast? = null

    /** The page goes on scrolling as the finger left it, and slows as a list on this phone does. */
    private inner class Coast(private val point: PhoneBrowserPoint, velocityX: Float, velocityY: Float) : Runnable {
        private val scroller = OverScroller(context).apply {
            fling(0, 0, -velocityX.toInt(), -velocityY.toInt(), Int.MIN_VALUE, Int.MAX_VALUE, Int.MIN_VALUE, Int.MAX_VALUE)
        }
        private var wasX = 0
        private var wasY = 0
        override fun run() {
            val scale = glass?.scale
            if (coast !== this || !held || scale == null || !scroller.computeScrollOffset()) { if (coast === this) coast = null; return }
            page.scroll(point, (scroller.currX - wasX) / scale, (scroller.currY - wasY) / scale)
            wasX = scroller.currX; wasY = scroller.currY
            postOnAnimation(this)
        }
    }
    private fun endCoast() { coast?.let { removeCallbacks(it) }; coast = null }

    // MARK: Copy, cut, paste and select all

    private var menu: ActionMode? = null

    /** Android's own editing menu and words for them, beside the finger. */
    private fun offerEditing(x: Float, y: Float) {
        endCoast()
        menu?.finish()
        menu = startActionMode(object : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                menu.add(Menu.NONE, android.R.id.cut, 0, android.R.string.cut)
                menu.add(Menu.NONE, android.R.id.copy, 1, android.R.string.copy)
                if (context.getSystemService(ClipboardManager::class.java)?.hasPrimaryClip() == true) menu.add(Menu.NONE, android.R.id.paste, 2, android.R.string.paste)
                menu.add(Menu.NONE, android.R.id.selectAll, 3, android.R.string.selectAll)
                return true
            }
            override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean = edits(item.itemId).also { if (it) mode.finish() }
            override fun onDestroyActionMode(mode: ActionMode) { menu = null }
            override fun onGetContentRect(mode: ActionMode, view: View, out: Rect) {
                val around = (24 * density).toInt()
                out.set(x.toInt() - around, y.toInt() - around, x.toInt() + around, y.toInt() + around)
            }
        }, ActionMode.TYPE_FLOATING)
    }

    /** An editing command from the menu or a keyboard's own row; false for one the page has no key for. */
    private fun edits(id: Int): Boolean {
        val command = when (id) {
            android.R.id.copy -> "copy"
            android.R.id.cut -> "cut"
            android.R.id.selectAll -> "selectAll"
            android.R.id.undo -> "undo"
            android.R.id.redo -> "redo"
            android.R.id.paste, android.R.id.pasteAsPlainText -> { paste(); return true }
            else -> return false
        }
        page.send(PhoneBrowserInput.editing(command))
        return true
    }

    private fun paste() {
        val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip?.takeIf { it.itemCount > 0 } ?: return
        page.send(PhoneBrowserInput.words(clip.getItemAt(0).coerceToText(context).toString()))
    }

    // MARK: The software keyboard

    override fun onCheckIsTextEditor(): Boolean = kind != null

    /** The keyboard for a field of this kind, which learns nothing from what is typed. */
    override fun onCreateInputConnection(out: EditorInfo): InputConnection? {
        val kind = kind ?: return null
        out.inputType = when (kind) {
            "email" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
            "password" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
            "number" -> InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_SIGNED or InputType.TYPE_NUMBER_FLAG_DECIMAL
            "phone" -> InputType.TYPE_CLASS_PHONE
            "multiline" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        val action = when (kind) {
            "search" -> EditorInfo.IME_ACTION_SEARCH
            "multiline" -> EditorInfo.IME_FLAG_NO_ENTER_ACTION
            else -> EditorInfo.IME_ACTION_GO
        }
        out.imeOptions = action or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        out.initialSelStart = 0; out.initialSelEnd = 0
        return Words().also { words = it }
    }

    /** The keyboard's connection now. */
    private var words: Words? = null

    /** Words still being composed stay here until their keyboard commits them; then they go to the page and are let go. */
    private inner class Words : BaseInputConnection(this@PhoneBrowserGlassView, true) {
        private fun handOn(): Boolean {
            val done = editable ?: return true
            if (done.isEmpty()) return true
            val words = done.toString()
            done.clear()
            page.send(PhoneBrowserInput.typed(words))
            keyboards.updateSelection(this@PhoneBrowserGlassView, 0, 0, -1, -1)
            return true
        }
        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean { super.commitText(text, newCursorPosition); return handOn() }
        override fun finishComposingText(): Boolean { super.finishComposingText(); return handOn() }

        /** The page holds the words before the caret, so with nothing composed a delete is that many presses of its key. */
        override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
            if (!editable.isNullOrEmpty()) return super.deleteSurroundingText(beforeLength, afterLength)
            // A keyboard clearing its field may ask for far more than any field holds.
            repeat(beforeLength.coerceIn(0, MOST_DELETES)) { page.send(PhoneBrowserInput.press("Backspace")) }
            repeat(afterLength.coerceIn(0, MOST_DELETES)) { page.send(PhoneBrowserInput.press("Delete")) }
            return true
        }
        override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean =
            if (editable.isNullOrEmpty()) deleteSurroundingText(beforeLength, afterLength) else super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
        override fun performEditorAction(actionCode: Int): Boolean { finishComposingText(); page.send(PhoneBrowserInput.press("Enter")); return true }
        override fun performContextMenuAction(id: Int): Boolean { finishComposingText(); return edits(id) }
    }

    // MARK: Autofill

    override fun getAutofillType(): Int = if (kind != null) AUTOFILL_TYPE_TEXT else AUTOFILL_TYPE_NONE

    override fun getAutofillHints(): Array<String>? = when (kind) {
        "email" -> arrayOf(AUTOFILL_HINT_USERNAME, AUTOFILL_HINT_EMAIL_ADDRESS)
        "password" -> arrayOf(AUTOFILL_HINT_PASSWORD)
        // androidx.autofill's AUTOFILL_HINT_SMS_OTP, which the platform has no name for.
        "code" -> arrayOf("smsOTPCode")
        "phone" -> arrayOf(AUTOFILL_HINT_PHONE)
        else -> null
    }

    override fun autofill(value: AutofillValue?) {
        if (held && value?.isText == true) page.send(PhoneBrowserInput.words(value.textValue.toString()))
    }

    /** The password manager is told the page's own site, so it offers that site's sign-ins rather than this app's. */
    override fun onProvideAutofillStructure(structure: ViewStructure, flags: Int) {
        super.onProvideAutofillStructure(structure, flags)
        val fact = page.state.value.fact ?: return
        if (fact.url.startsWith("https://") && fact.site.isNotEmpty()) structure.setWebDomain("https://${fact.site}")
    }

    // MARK: A hardware keyboard

    /** The keys whose press the page took, so their release goes nowhere else. */
    private val pressed = mutableSetOf<Int>()
    /** An accent waiting for its letter. */
    private var dead = 0

    /**
     * The screen's shortcuts come first. Compose hands a key to the screen before this view only while its own focus rests
     * on the view, which a view that takes the focus by itself does not always move.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = onShortcut(event) || super.dispatchKeyEvent(event)

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val inputs = if (held) inputs(event) else null
        if (inputs == null) return super.onKeyDown(keyCode, event)
        pressed += keyCode
        page.send(inputs)
        return true
    }
    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean = pressed.remove(keyCode) || super.onKeyUp(keyCode, event)

    /** What a key sends the page, empty for one it takes and sends nothing for, or null for one that is not the page's. */
    private fun inputs(event: KeyEvent): List<JsonObject>? {
        val modifiers = (if (event.isAltPressed) PhoneBrowserInput.ALT else 0) or (if (event.isCtrlPressed) PhoneBrowserInput.CONTROL else 0) or
            (if (event.isMetaPressed) PhoneBrowserInput.META else 0) or (if (event.isShiftPressed) PhoneBrowserInput.SHIFT else 0)
        NAMED[event.keyCode]?.let { dead = 0; return PhoneBrowserInput.press(it, modifiers) }
        if ((event.isCtrlPressed || event.isMetaPressed) && !event.isAltPressed) {
            return when (event.keyCode) {
                KeyEvent.KEYCODE_A -> PhoneBrowserInput.editing("selectAll")
                KeyEvent.KEYCODE_C -> PhoneBrowserInput.editing("copy")
                KeyEvent.KEYCODE_X -> PhoneBrowserInput.editing("cut")
                KeyEvent.KEYCODE_Z -> PhoneBrowserInput.editing(if (event.isShiftPressed) "redo" else "undo")
                KeyEvent.KEYCODE_V -> { paste(); emptyList() }
                else -> null
            }
        }
        val typed = event.unicodeChar
        if (typed == 0) return null
        if (typed and KeyCharacterMap.COMBINING_ACCENT != 0) { dead = typed and KeyCharacterMap.COMBINING_ACCENT_MASK; return emptyList() }
        val accent = dead
        dead = 0
        val joined = if (accent == 0) 0 else KeyCharacterMap.getDeadChar(accent, typed)
        val words = when {
            joined != 0 -> String(Character.toChars(joined))
            accent != 0 -> String(Character.toChars(accent)) + String(Character.toChars(typed))
            else -> String(Character.toChars(typed))
        }
        return PhoneBrowserInput.typed(words)
    }

    /** Compose publishes no test tag for a view it hosts, so the page names itself as Compose names its own nodes. */
    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.viewIdResourceName = "browser-page"
    }

    // Last in the class: both collectors run at once here, and what they call reads the properties above.
    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO
        defaultFocusHighlightEnabled = false
        scope.launch { page.picture.collect { draws(it) } }
        if (takesInput) {
            page.onFinishWords = { words?.finishComposingText() }
            scope.launch { page.field.collect { focuses(it) } }
        }
    }

    private companion object {
        const val MOST_DELETES = 64
        val NAMED = mapOf(
            KeyEvent.KEYCODE_DEL to "Backspace", KeyEvent.KEYCODE_FORWARD_DEL to "Delete", KeyEvent.KEYCODE_TAB to "Tab",
            KeyEvent.KEYCODE_ENTER to "Enter", KeyEvent.KEYCODE_NUMPAD_ENTER to "Enter", KeyEvent.KEYCODE_ESCAPE to "Escape",
            KeyEvent.KEYCODE_PAGE_UP to "PageUp", KeyEvent.KEYCODE_PAGE_DOWN to "PageDown",
            KeyEvent.KEYCODE_MOVE_HOME to "Home", KeyEvent.KEYCODE_MOVE_END to "End",
            KeyEvent.KEYCODE_DPAD_LEFT to "ArrowLeft", KeyEvent.KEYCODE_DPAD_RIGHT to "ArrowRight",
            KeyEvent.KEYCODE_DPAD_UP to "ArrowUp", KeyEvent.KEYCODE_DPAD_DOWN to "ArrowDown",
        )
    }
}
