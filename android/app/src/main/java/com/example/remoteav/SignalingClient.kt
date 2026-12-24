package com.example.remoteav

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class SignalingClient(
    private val pairing: Pairing,
    private val listener: Listener
) {
    interface Listener {
        fun onConnected()
        fun onDisconnected(reason: String)
        fun onMessage(message: JSONObject)

        /** This phone was removed from the dashboard, so its key no longer works. */
        fun onUnpaired()
    }

    private val client = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private val mainHandler = Handler(Looper.getMainLooper())
    private var webSocket: WebSocket? = null
    @Volatile
    private var shouldReconnect = false

    fun connect() {
        shouldReconnect = true
        openSocket()
    }

    private fun openSocket() {
        if (!shouldReconnect) return
        val request = Request.Builder()
            .url("${pairing.serverUrl}/ws")
            .header("Authorization", "Bearer ${pairing.deviceId}.${pairing.key}")
            .build()
        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                listener.onConnected()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    listener.onMessage(JSONObject(text))
                } catch (_: Exception) {
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // Answer the server's close, or onClosed is never called.
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!shouldReconnect) return // we closed it ourselves
                if (code == CLOSE_UNPAIRED) {
                    stopUnpaired()
                    return
                }
                listener.onDisconnected(reason.ifEmpty { "Connection closed" })
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!shouldReconnect) return
                // The header tells our server's answer apart from a proxy's own login page.
                if (response?.code == 401 && response.header("X-PocketSentry") == "unpaired") {
                    stopUnpaired()
                    return
                }
                listener.onDisconnected(t.message ?: "Connection failed")
                scheduleReconnect()
            }
        })
    }

    private fun stopUnpaired() {
        if (!shouldReconnect) return
        shouldReconnect = false
        listener.onUnpaired()
    }

    private fun scheduleReconnect() {
        if (!shouldReconnect) return
        mainHandler.postDelayed({ openSocket() }, 5000)
    }

    fun send(payload: JSONObject) {
        webSocket?.send(payload.toString())
    }

    fun disconnect() {
        shouldReconnect = false
        mainHandler.removeCallbacksAndMessages(null)
        webSocket?.close(1000, "Service stopped")
        webSocket = null
        client.dispatcher.executorService.shutdown()
    }

    private companion object {
        const val CLOSE_UNPAIRED = 4001
    }
}
