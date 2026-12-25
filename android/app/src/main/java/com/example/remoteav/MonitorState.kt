package com.example.remoteav

/** What the monitor service is doing. Only touched on the main thread. */
enum class MonitorState {
    OFF, CONNECTING, READY, RECONNECTING, STREAMING_VIDEO, STREAMING_AUDIO;

    val isStreaming get() = this == STREAMING_VIDEO || this == STREAMING_AUDIO

    companion object {
        var current = OFF
            set(value) {
                field = value
                listener?.invoke(value)
            }

        /** The open screen, if there is one. */
        var listener: ((MonitorState) -> Unit)? = null
    }
}
