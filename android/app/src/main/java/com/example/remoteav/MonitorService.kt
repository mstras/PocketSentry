package com.example.remoteav

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject

class MonitorService : Service(), SignalingClient.Listener {

    private var signalingClient: SignalingClient? = null
    private var webRtcClient: WebRtcClient? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    /** The server's id for the current stream. Messages about any other stream are ignored. */
    private var sessionId: String? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        acquireLocks()
        webRtcClient = WebRtcClient(this) { payload ->
            signalingClient?.send(payload)
        }
    }

    @Suppress("DEPRECATION")
    private fun acquireLocks() {
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "PocketSentry::MonitorWakeLock"
        ).apply {
            setReferenceCounted(false)
            acquire()
        }

        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wifiManager.createWifiLock(wifiMode, "PocketSentry::MonitorWifiLock").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForegroundWithType("Connecting...")
        } catch (_: Exception) {
            // Newer Android versions refuse camera/microphone services started in the background,
            // such as when Android restarts this one after it ran out of memory.
            if (ResumeNotification.shouldResume(this)) ResumeNotification.show(this)
            stopSelf()
            return START_NOT_STICKY
        }

        ResumeNotification.cancel(this)

        val pairing = PairingStore(this).load()
        if (pairing == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        MonitorState.current = MonitorState.CONNECTING
        signalingClient?.disconnect()
        signalingClient = SignalingClient(pairing, this).also { it.connect() }

        return START_STICKY
    }

    // Signaling callbacks arrive on network threads, so handle them one at a time on the main thread.

    override fun onConnected() {
        mainHandler.post { setState(MonitorState.READY, "Ready. Camera and microphone are off.") }
    }

    override fun onDisconnected(reason: String) {
        mainHandler.post {
            // Nobody can stop the stream while we're offline, so don't keep recording.
            stopStream()
            setState(MonitorState.RECONNECTING, "Reconnecting ($reason)...")
        }
    }

    override fun onUnpaired() {
        mainHandler.post {
            PairingStore(this).clear()
            getSharedPreferences(MainActivity.PREFS_NAME, MODE_PRIVATE).edit()
                .putBoolean(MainActivity.KEY_AUTO_START, false)
                .apply()
            stopSelf()
        }
    }

    override fun onMessage(message: JSONObject) {
        mainHandler.post { handleMessage(message) }
    }

    private fun stopStream() {
        sessionId = null
        webRtcClient?.stopStream()
    }

    private fun startStream(message: JSONObject, includeVideo: Boolean) {
        val id = message.optString("sessionId")
        sessionId = id
        webRtcClient?.startStream(
            includeVideo = includeVideo,
            sessionId = id,
            iceServers = message.optJSONArray("iceServers"),
            front = message.optString("camera") == "front"
        )
    }

    private fun handleMessage(message: JSONObject) {
        val type = message.optString("type")
        if (!type.startsWith("start_") && message.optString("sessionId") != sessionId) return
        when (type) {
            "start_video" -> {
                setState(MonitorState.STREAMING_VIDEO, "Streaming video and audio")
                startStream(message, includeVideo = true)
            }
            "start_audio" -> {
                setState(MonitorState.STREAMING_AUDIO, "Streaming audio only")
                startStream(message, includeVideo = false)
            }
            "stop" -> {
                stopStream()
                setState(MonitorState.READY, "Ready. Camera and microphone are off.")
            }
            "camera" -> sessionId?.let {
                webRtcClient?.switchCamera(front = message.optString("camera") == "front", sessionId = it)
            }
            "answer" -> {
                val sdp = message.optString("sdp")
                if (sdp.isNotEmpty()) {
                    webRtcClient?.setRemoteAnswer(sdp)
                }
            }
            "ice" -> {
                val candidate = message.optString("candidate")
                val sdpMid = message.optString("sdpMid")
                val sdpMLineIndex = message.optInt("sdpMLineIndex", 0)
                if (candidate.isNotEmpty()) {
                    webRtcClient?.addIceCandidate(sdpMid, sdpMLineIndex, candidate)
                }
            }
        }
    }

    private fun startForegroundWithType(status: String) {
        val notification = buildNotification(status)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun setState(state: MonitorState, status: String) {
        MonitorState.current = state
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFICATION_ID, buildNotification(status))
    }

    private fun buildNotification(status: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("PocketSentry")
            .setContentText(status)
            .setSmallIcon(R.drawable.ic_notification)
            .setOngoing(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
                )
            )
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "PocketSentry Monitoring",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        MonitorState.current = MonitorState.OFF
        signalingClient?.disconnect()
        webRtcClient?.release()
        webRtcClient = null
        if (wakeLock?.isHeld == true) wakeLock?.release()
        if (wifiLock?.isHeld == true) wifiLock?.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "remote_av_monitor_channel"
        private const val NOTIFICATION_ID = 1001
    }
}
