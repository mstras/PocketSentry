package com.example.remoteav

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.textfield.TextInputEditText
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var serverUrlInput: TextInputEditText
    private lateinit var codeInput: TextInputEditText
    private lateinit var pairedText: TextView
    private lateinit var statusText: TextView
    private lateinit var pairingStore: PairingStore

    private val scanner = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents ?: return@registerForActivityResult
        val scanned = PairingApi.parseQr(contents)
        if (scanned == null) {
            statusText.text = "That isn't a PocketSentry pairing code."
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
            statusText.text = "Camera, Microphone, and Notification permissions are required."
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        serverUrlInput = findViewById(R.id.serverUrlInput)
        codeInput = findViewById(R.id.codeInput)
        pairedText = findViewById(R.id.pairedText)
        statusText = findViewById(R.id.statusText)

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
            statusText.text = "Unpaired. Remove this phone from the dashboard too."
        }

        findViewById<Button>(R.id.startServiceBtn).setOnClickListener {
            ensurePermissionsAndStart()
        }

        findViewById<Button>(R.id.stopServiceBtn).setOnClickListener {
            stopMonitorService()
            statusText.text = "Service stopped."
        }

        findViewById<Button>(R.id.batteryOptBtn).setOnClickListener {
            requestBatteryOptimizationExemption()
        }
    }

    override fun onResume() {
        super.onResume()
        // The phone may have been removed from the dashboard while this screen was closed.
        showPairingState()
    }

    private fun showPairingState() {
        val pairing = pairingStore.load()
        findViewById<View>(R.id.pairGroup).visibility = if (pairing == null) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pairedGroup).visibility = if (pairing == null) View.GONE else View.VISIBLE
        if (pairing != null) pairedText.text = "Paired as ${pairing.name}\n${pairing.serverUrl}"
    }

    private fun pair() {
        val serverUrl = PairingApi.cleanServerUrl(serverUrlInput.text?.toString().orEmpty())
        val code = codeInput.text?.toString()?.trim().orEmpty()
        if (serverUrl == null || code.isEmpty()) {
            statusText.text = "Enter the server address and pairing code from the dashboard."
            return
        }

        val pairBtn = findViewById<Button>(R.id.pairBtn)
        pairBtn.isEnabled = false
        statusText.text = "Pairing..."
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
                    statusText.text = "Paired. Start the monitor service when you're ready."
                }.onFailure {
                    statusText.text = it.message ?: "Pairing failed."
                }
            }
        }
    }

    private fun stopMonitorService() {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .putBoolean(KEY_AUTO_START, false)
            .apply()
        stopService(Intent(this, MonitorService::class.java))
    }

    private fun requestBatteryOptimizationExemption() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            statusText.text = "Battery optimization is already disabled for PocketSentry."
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
        statusText.text = "Remote monitor service started. Check notification."
    }

    companion object {
        const val PREFS_NAME = "remote_av_prefs"
        const val KEY_AUTO_START = "auto_start"
    }
}
