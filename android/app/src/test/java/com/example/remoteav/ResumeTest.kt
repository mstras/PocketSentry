package com.example.remoteav

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ResumeTest {
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val notifications = shadowOf(app.getSystemService(NotificationManager::class.java))

    private fun setUp(paired: Boolean, wasOn: Boolean) {
        if (paired) app.getSharedPreferences("pairing", Context.MODE_PRIVATE).edit().putString("data", "x").commit()
        app.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putBoolean(MainActivity.KEY_AUTO_START, wasOn).commit()
    }

    private fun receive(action: String) = BootReceiver().onReceive(app, Intent(action))
    private fun shown() = notifications.getNotification(ResumeNotification.ID)

    @Test
    fun restartAsksForATap() {
        setUp(paired = true, wasOn = true)
        receive(Intent.ACTION_BOOT_COMPLETED)
        assertNotNull(shown())
        assertNull(shadowOf(app).nextStartedService)
    }

    @Test
    fun appUpdateAsksForATap() {
        setUp(paired = true, wasOn = true)
        receive(Intent.ACTION_MY_PACKAGE_REPLACED)
        assertNotNull(shown())
    }

    @Test
    fun staysQuietWhenMonitoringWasOffOrUnpaired() {
        setUp(paired = true, wasOn = false)
        receive(Intent.ACTION_BOOT_COMPLETED)
        assertNull(shown())
        app.getSharedPreferences("pairing", Context.MODE_PRIVATE).edit().clear().commit()
        setUp(paired = false, wasOn = true)
        receive(Intent.ACTION_BOOT_COMPLETED)
        assertNull(shown())
    }

    @Test
    fun tappingStartsMonitoring() {
        setUp(paired = true, wasOn = true)
        shadowOf(app).grantPermissions(
            Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS
        )
        receive(Intent.ACTION_BOOT_COMPLETED)
        val tapped = shadowOf(shown().contentIntent).savedIntent
        ActivityScenario.launch<MainActivity>(tapped).use {
            assertEquals(MonitorService::class.java.name, shadowOf(app).nextStartedService?.component?.className)
        }
    }

    @Test
    fun openingTheAppNormallyDoesNotStartAnything() {
        setUp(paired = true, wasOn = true)
        ActivityScenario.launch(MainActivity::class.java).use {
            assertNull(shadowOf(app).nextStartedService)
        }
    }

    @Test
    @Config(sdk = [29])
    fun olderAndroidStartsByItself() {
        setUp(paired = true, wasOn = true)
        receive(Intent.ACTION_BOOT_COMPLETED)
        assertNotNull(shadowOf(app).nextStartedService)
        assertNull(shown())
    }
}
