package com.example.remoteav

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Opens the real screen in each state and saves a picture to build/screens. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w390dp-h844dp-xhdpi")
class ScreenTest {
    private val pairing = Pairing("https://sentry.example.com", "id", "Kitchen", "key")

    private fun capture(file: String, pairing: Pairing?, state: MonitorState, check: (MainActivity) -> Unit) {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                activity.render(pairing, state)
                val root = activity.window.decorView
                root.measure(
                    View.MeasureSpec.makeMeasureSpec(780, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(1688, View.MeasureSpec.EXACTLY)
                )
                root.layout(0, 0, 780, 1688)
                val bitmap = Bitmap.createBitmap(780, 1688, Bitmap.Config.ARGB_8888)
                root.draw(Canvas(bitmap))
                val out = File("build/screens/$file.png").apply { parentFile!!.mkdirs() }
                out.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                check(activity)
            }
        }
    }

    private fun visible(activity: MainActivity, id: Int) = activity.findViewById<View>(id).isShown
    private fun title(activity: MainActivity) = activity.findViewById<TextView>(R.id.statusTitle).text.toString()

    @Test
    fun unpaired() = capture("unpaired-light", null, MonitorState.OFF) {
        assertTrue(visible(it, R.id.scanBtn))
        assertTrue(!visible(it, R.id.unpairBtn))
    }

    @Test
    @Config(qualifiers = "+night")
    fun unpairedDark() = capture("unpaired-dark", null, MonitorState.OFF) {
        assertTrue(visible(it, R.id.scanBtn))
    }

    @Test
    fun off() = capture("off-light", pairing, MonitorState.OFF) {
        assertTrue(visible(it, R.id.monitorBtn))
        assertTrue(!visible(it, R.id.stopBtn))
    }

    @Test
    fun ready() = capture("ready-light", pairing, MonitorState.READY) {
        assertEquals("Ready", title(it))
        assertTrue(visible(it, R.id.stopBtn))
    }

    @Test
    @Config(qualifiers = "+night")
    fun reconnectingDark() = capture("reconnecting-dark", pairing, MonitorState.RECONNECTING) {
        assertEquals("Reconnecting", title(it))
    }

    @Test
    @Config(qualifiers = "+night")
    fun streamingDark() = capture("streaming-dark", pairing, MonitorState.STREAMING_VIDEO) {
        assertEquals("Streaming video", title(it))
        assertEquals(it.getColor(R.color.on_amber), it.findViewById<TextView>(R.id.statusTitle).currentTextColor)
    }

    @Test
    fun qrCodeAndAddresses() {
        assertEquals(
            "https://sentry.example.com" to "K7QM-4XRD",
            PairingApi.parseQr("pocketsentry://pair?server=https%3A%2F%2Fsentry.example.com&code=K7QM-4XRD")
        )
        assertEquals(null, PairingApi.parseQr("https://example.com"))
        assertEquals("https://sentry.example.com", PairingApi.cleanServerUrl("wss://sentry.example.com/ws"))
        assertEquals("http://192.168.1.5:8001", PairingApi.cleanServerUrl("http://192.168.1.5:8001/"))
    }
}
