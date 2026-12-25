package com.example.remoteav

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.RadioGroup
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var serverUrlInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var messageText: TextView
    private lateinit var pairingStore: PairingStore

    private val scanner = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents ?: return@registerForActivityResult
        val scanned = PairingApi.parseQr(contents)
        if (scanned == null) {
            showMessage("That isn't a PocketSentry pairing code.")
        } else {
            serverUrlInput.setText(scanned.first)
            codeInput.setText(scanned.second)
            pair()
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val allGranted = results.values.all { it }
        if (allGranted) {
            startMonitorService()
        } else {
            showMessage("Allow the camera, microphone and notifications to start monitoring.")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        serverUrlInput = findViewById(R.id.serverUrlInput)
        codeInput = findViewById(R.id.codeInput)
        messageText = findViewById(R.id.messageText)
        fitSystemBars()
        setUpThemeChoice()

        pairingStore = PairingStore(this)

        // Left over from versions before 0.2, which used one shared token.
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .remove("server_url")
            .remove("auth_token")
            .apply()

        findViewById<Button>(R.id.scanBtn).setOnClickListener {
            scanner.launch(
                ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("Scan the code from your PocketSentry dashboard")
                    .setBeepEnabled(false)
                    .setOrientationLocked(false)
            )
        }

        findViewById<Button>(R.id.pairBtn).setOnClickListener { pair() }

        findViewById<Button>(R.id.unpairBtn).setOnClickListener {
            stopMonitorService()
            pairingStore.clear()
            showPairingState()
            showMessage("Unpaired. Remove this phone from the dashboard too.")
        }

        findViewById<Button>(R.id.monitorBtn).setOnClickListener {
            ensurePermissionsAndStart()
        }

        findViewById<Button>(R.id.stopBtn).setOnClickListener {
            showMessage(null)
            stopMonitorService()
        }

        findViewById<Button>(R.id.batteryOptBtn).setOnClickListener {
            requestBatteryOptimizationExemption()
        }

        if (savedInstanceState == null) resumeIfAsked(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        resumeIfAsked(intent)
    }

    /** The "Tap to resume monitoring" notification opens this screen. */
    private fun resumeIfAsked(intent: Intent) {
        if (!intent.getBooleanExtra(ResumeNotification.EXTRA_RESUME, false)) return
        if (MonitorState.current == MonitorState.OFF && ResumeNotification.shouldResume(this)) {
            ensurePermissionsAndStart()
        }
    }

    override fun onStart() {
        super.onStart()
        // Also catches a phone that was removed from the dashboard while this screen was closed.
        MonitorState.listener = { showPairingState() }
        showPairingState()
    }

    override fun onStop() {
        MonitorState.listener = null
        super.onStop()
    }

    /** Android 15 draws apps behind the status bar, navigation bar and keyboard. */
    private fun fitSystemBars() {
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.root)) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun setUpThemeChoice() {
        val group = findViewById<RadioGroup>(R.id.themeGroup)
        group.check(ThemeChoice.load(this).buttonId)
        group.setOnCheckedChangeListener { _, id ->
            val choice = ThemeChoice.entries.first { it.buttonId == id }
            // Android fires this again while it restores the screen in the new theme.
            if (choice != ThemeChoice.load(this)) choice.saveAndApply(this)
        }
    }

    private fun showMessage(text: String?) {
        messageText.text = text
        messageText.visibility = if (text == null) View.GONE else View.VISIBLE
    }

    private fun showPairingState() = render(pairingStore.load(), MonitorState.current)

    internal fun render(pairing: Pairing?, state: MonitorState) {
        fun show(id: Int, visible: Boolean) {
            findViewById<View>(id).visibility = if (visible) View.VISIBLE else View.GONE
        }
        show(R.id.pairGroup, pairing == null)
        show(R.id.pairedGroup, pairing != null)
        show(R.id.pairedActions, pairing != null)
        if (pairing == null) return

        show(R.id.monitorBtn, state == MonitorState.OFF)
        show(R.id.stopBtn, state != MonitorState.OFF)

        val name = pairing.name
        val (title, detail) = when (state) {
            MonitorState.OFF -> "Off" to "$name can't be watched until you start monitoring."
            MonitorState.CONNECTING -> "Connecting" to "Reaching ${pairing.serverUrl}"
            MonitorState.READY -> "Ready" to
                "$name is online. The camera and microphone are off until you start a stream."
            MonitorState.RECONNECTING -> "Reconnecting" to
                "Can't reach ${pairing.serverUrl}. Trying again every few seconds."
            MonitorState.STREAMING_VIDEO -> "Streaming video" to
                "Someone signed in to your dashboard is watching $name now."
            MonitorState.STREAMING_AUDIO -> "Streaming audio" to
                "Someone signed in to your dashboard is listening to $name now."
        }

        // Solid amber while streaming, so anyone near the phone can tell.
        val textColor = getColor(if (state.isStreaming) R.color.on_amber else R.color.ink)
        findViewById<View>(R.id.statusCard).backgroundTintList =
            if (state.isStreaming) ColorStateList.valueOf(getColor(R.color.amber)) else null
        findViewById<ImageView>(R.id.statusMark)
            .setImageResource(if (state.isStreaming) R.drawable.mark_on_amber else R.drawable.mark)
        findViewById<TextView>(R.id.statusTitle).apply {
            text = title
            setTextColor(textColor)
        }
        findViewById<TextView>(R.id.statusDetail).apply {
            text = detail
            setTextColor(textColor)
        }
    }

    private fun pair() {
        val serverUrl = PairingApi.cleanServerUrl(serverUrlInput.text?.toString().orEmpty())
        val code = codeInput.text?.toString()?.trim().orEmpty()
        if (serverUrl == null || code.isEmpty()) {
            showMessage("Enter the server address and pairing code from the dashboard.")
            return
        }

        val pairBtn = findViewById<Button>(R.id.pairBtn)
        pairBtn.isEnabled = false
        showMessage("Pairing...")
        thread {
            val result = runCatching {
                PairingApi.pair(serverUrl, code, "${Build.MANUFACTURER} ${Build.MODEL}")
                    .also { pairingStore.save(it) }
            }
            runOnUiThread {
                pairBtn.isEnabled = true
                result.onSuccess {
                    codeInput.setText("")
                    showPairingState()
                    showMessage(null)
                }.onFailure {
                    showMessage(it.message ?: "Pairing failed.")
                }
            }
        }
    }

    private fun stopMonitorService() {
        ResumeNotification.cancel(this)
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .putBoolean(KEY_AUTO_START, false)
            .apply()
        stopService(Intent(this, MonitorService::class.java))
    }

    private fun requestBatteryOptimizationExemption() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            showMessage("PocketSentry is already allowed to run in the background.")
            return
        }
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun ensurePermissionsAndStart() {
        val required = mutableListOf(
            Manifest.permission.CAMERA,
            Manifest.permission.RECORD_AUDIO
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            required.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        val missing = required.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }

        if (missing.isEmpty()) {
            startMonitorService()
        } else {
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun startMonitorService() {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .putBoolean(KEY_AUTO_START, true)
            .apply()

        ContextCompat.startForegroundService(this, Intent(this, MonitorService::class.java))
        showMessage(null)
    }

    companion object {
        const val PREFS_NAME = "remote_av_prefs"
        const val KEY_AUTO_START = "auto_start"
    }
}
