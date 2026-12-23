package com.example.remoteav

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.textfield.TextInputEditText

class MainActivity : AppCompatActivity() {

    private lateinit var serverUrlInput: TextInputEditText
    private lateinit var tokenInput: TextInputEditText
    private lateinit var statusText: TextView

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
        tokenInput = findViewById(R.id.tokenInput)
        statusText = findViewById(R.id.statusText)

        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        prefs.getString(KEY_SERVER_URL, null)?.let { serverUrlInput.setText(it) }
        prefs.getString(KEY_TOKEN, null)?.let { tokenInput.setText(it) }

        findViewById<Button>(R.id.startServiceBtn).setOnClickListener {
            ensurePermissionsAndStart()
        }

        findViewById<Button>(R.id.stopServiceBtn).setOnClickListener {
            stopService(Intent(this, MonitorService::class.java))
            statusText.text = "Service stopped."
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
        val url = serverUrlInput.text?.toString()?.trim().orEmpty()
        val token = tokenInput.text?.toString()?.trim().orEmpty()

        if (url.isEmpty() || token.isEmpty()) {
            statusText.text = "Server URL and Auth Token are required."
            return
        }

        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .putString(KEY_SERVER_URL, url)
            .putString(KEY_TOKEN, token)
            .apply()

        val intent = Intent(this, MonitorService::class.java).apply {
            putExtra(MonitorService.EXTRA_SERVER_URL, url)
            putExtra(MonitorService.EXTRA_TOKEN, token)
        }
        ContextCompat.startForegroundService(this, intent)
        statusText.text = "Remote monitor service started. Check notification."
    }

    companion object {
        private const val PREFS_NAME = "remote_av_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_TOKEN = "auth_token"
    }
}
