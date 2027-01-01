package com.getinfinitary.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import com.getinfinitary.kit.PhoneLastRun
import com.getinfinitary.kit.PhoneRunFacts
import com.getinfinitary.kit.PhoneSaved

/**
 * Android's own record of how the app's runs ended, which it keeps from Android 11 (docs/sharing.md, "A phone's events").
 * Only the reason of each is read: never its description, its trace or anything else of it.
 */
class PhoneRunRecord(private val context: Context, private val saved: PhoneSaved) {
    /** What this run says with its use events, read once as the process starts. */
    fun facts(): PhoneRunFacts {
        val ended = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ended() else emptyList()
        return PhoneLastRun.facts(ended, saved, Build.VERSION.SDK_INT) {
            PhoneLayout.device(context.resources.configuration.smallestScreenWidthDp)
        }
    }

    /** The ended runs Android still lists, newest first, and this run told its build for the start that reads it back. */
    @RequiresApi(Build.VERSION_CODES.R)
    private fun ended(): List<PhoneLastRun.Ended> = try {
        val manager = context.getSystemService(ActivityManager::class.java)
        val build = context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode.toString()
        val runs = manager.getHistoricalProcessExitReasons(context.packageName, 0, 0)
        manager.setProcessStateSummary(build.toByteArray())
        // The same list holds the web view's and the script engine's own processes, whose ends are not the app's.
        runs.filter { it.processName == context.applicationInfo.processName }.map { run ->
            PhoneLastRun.Ended("${run.pid}:${run.timestamp}", run.reason, run.processStateSummary?.decodeToString() == build)
        }
    } catch (_: RuntimeException) {
        // The system service can fail a call; the app starts all the same, and the last run reads as unknown.
        emptyList()
    }
}
