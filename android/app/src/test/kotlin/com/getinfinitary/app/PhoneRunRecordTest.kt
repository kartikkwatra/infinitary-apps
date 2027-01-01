package com.getinfinitary.app

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.kit.PhoneLastRun
import com.getinfinitary.kit.PhoneRunFacts
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowActivityManager
import org.robolectric.shadows.ShadowActivityManager.ApplicationExitInfoBuilder

/**
 * INF-23334: "Android version as a number, and how the previous run ended ..., from Android's own exit record on Android
 * 11 and up". `PhoneLastRunTest` owns which run speaks; this owns what is read from Android and kept.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], shadows = [PhoneRunRecordTest.Manager::class])
class PhoneRunRecordTest {
    /** Keeps what a run tells Android of itself, which Robolectric's own shadow drops. */
    @Implements(ActivityManager::class)
    class Manager : ShadowActivityManager() {
        var summary: ByteArray? = null

        @Implementation(minSdk = 30) fun setProcessStateSummary(state: ByteArray?) { summary = state }
    }

    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val manager = app.getSystemService(ActivityManager::class.java)
    private val saved = MemorySaved()
    private val build = app.packageManager.getPackageInfo(app.packageName, 0).longVersionCode.toString()

    /** Android names the app's main process for its package; Robolectric leaves it unnamed. */
    @Before fun nameTheProcess() { app.applicationInfo.processName = app.packageName }

    private fun facts(): PhoneRunFacts = PhoneRunRecord(app, saved).facts()

    private fun ended(at: Long, reason: Int, build: String? = this.build, process: String = app.packageName) =
        shadowOf(manager).addApplicationExitInfo(
            ApplicationExitInfoBuilder.newBuilder().setPid(100 + at.toInt()).setTimestamp(at).setReason(reason)
                .setProcessName(process).setProcessStateSummary(build?.toByteArray()).build(),
        )

    @Test fun aCrashIsSaidOnEachStartUntilToldAndThenNoMore() {
        ended(1, ApplicationExitInfo.REASON_CRASH)
        assertEquals("crash", facts().lastRun.raw)
        val next = facts()
        assertEquals(35 to "crash", next.androidApi to next.lastRun.raw)
        next.told()
        assertEquals("unknown", facts().lastRun.raw)
        ended(2, ApplicationExitInfo.REASON_USER_REQUESTED)
        assertEquals("fine", facts().lastRun.raw)
    }

    @Test fun anotherBuildsCrashAndAnotherProcesssCrashAreNotThisBuilds() {
        ended(1, ApplicationExitInfo.REASON_CRASH, build = "1$build")
        assertEquals("unknown", facts().lastRun.raw)
        ended(2, ApplicationExitInfo.REASON_CRASH, build = null)
        assertEquals("unknown", facts().lastRun.raw)
        ended(3, ApplicationExitInfo.REASON_CRASH, process = "${app.packageName}:web")
        assertEquals("unknown", facts().lastRun.raw)
    }

    /** The run says its build as it starts, since a crash leaves it no later moment. */
    @Test fun theRunTellsAndroidItsBuildForTheNextStart() {
        facts()
        assertEquals(build, Shadow.extract<Manager>(manager).summary?.decodeToString())
    }

    @Test @Config(sdk = [29]) fun android10KeepsNoRecordSoTheWordIsUnknown() {
        val facts = facts()
        assertEquals(29 to "unknown", facts.androidApi to facts.lastRun.raw)
    }

    /** The kit knows the reasons by number only, since it compiles without Android. */
    @Test fun theKitsNumbersAreAndroidsReasons() {
        val words = with(ApplicationExitInfo::class.java) {
            listOf("UNKNOWN", "CRASH", "CRASH_NATIVE", "ANR", "EXIT_SELF", "LOW_MEMORY", "PERMISSION_CHANGE", "USER_REQUESTED",
                "USER_STOPPED", "FREEZER", "PACKAGE_STATE_CHANGE", "PACKAGE_UPDATED", "SIGNALED", "INITIALIZATION_FAILURE",
                "EXCESSIVE_RESOURCE_USAGE", "DEPENDENCY_DIED", "OTHER")
                .associateWith { PhoneLastRun.word(getField("REASON_$it").getInt(null)).raw }
        }
        val fine = listOf("EXIT_SELF", "LOW_MEMORY", "PERMISSION_CHANGE", "USER_REQUESTED", "USER_STOPPED", "FREEZER", "PACKAGE_STATE_CHANGE", "PACKAGE_UPDATED")
        val named = mapOf("UNKNOWN" to "unknown", "CRASH" to "crash", "CRASH_NATIVE" to "native_crash", "ANR" to "not_responding")
        for ((reason, word) in words) assertEquals(reason, named[reason] ?: if (reason in fine) "fine" else "other", word)
    }
}
