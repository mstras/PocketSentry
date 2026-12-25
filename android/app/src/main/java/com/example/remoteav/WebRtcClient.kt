package com.example.remoteav

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule

class WebRtcClient(
    private val context: Context,
    private val onSignal: (JSONObject) -> Unit
) {
    private val eglBase: EglBase = EglBase.create()
    private val factory: PeerConnectionFactory
    private var peerConnection: PeerConnection? = null
    private var videoCapturer: CameraVideoCapturer? = null
    private var surfaceHelper: SurfaceTextureHelper? = null
    private var videoSource: VideoSource? = null
    private var audioSource: AudioSource? = null
    private var videoTrack: VideoTrack? = null
    private var audioTrack: AudioTrack? = null

    @Volatile
    private var usingFront = false

    init {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context)
                .createInitializationOptions()
        )
        val audioDeviceModule = JavaAudioDeviceModule.builder(context).createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioDeviceModule)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        audioDeviceModule.release()
    }

    fun startStream(includeVideo: Boolean, sessionId: String, iceServers: JSONArray?, front: Boolean) {
        stopStream()

        val rtcConfig = PeerConnection.RTCConfiguration(parseIceServers(iceServers)).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }

        peerConnection = factory.createPeerConnection(rtcConfig, object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) {
                onSignal(JSONObject().apply {
                    put("type", "ice")
                    put("sessionId", sessionId)
                    put("candidate", candidate.sdp)
                    put("sdpMid", candidate.sdpMid)
                    put("sdpMLineIndex", candidate.sdpMLineIndex)
                })
            }

            override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) {}
            override fun onAddStream(stream: org.webrtc.MediaStream?) {}
            override fun onRemoveStream(stream: org.webrtc.MediaStream?) {}
            override fun onDataChannel(dc: org.webrtc.DataChannel?) {}
            override fun onRenegotiationNeeded() {}
            override fun onTrack(transceiver: RtpTransceiver?) {}
        }) ?: return

        val streamIds = listOf("remote_av_stream")

        // Always attach audio
        audioSource = factory.createAudioSource(MediaConstraints())
        audioTrack = factory.createAudioTrack("audio0", audioSource)
        peerConnection?.addTrack(audioTrack, streamIds)

        if (includeVideo) {
            val enumerator = Camera2Enumerator(context)
            val cameraName = findCamera(front) ?: enumerator.deviceNames.firstOrNull()
            usingFront = cameraName != null && enumerator.isFrontFacing(cameraName)

            if (cameraName != null) {
                videoCapturer = enumerator.createCapturer(cameraName, null)
                surfaceHelper = SurfaceTextureHelper.create("CaptureThread", eglBase.eglBaseContext)
                videoSource = factory.createVideoSource(videoCapturer!!.isScreencast)
                videoCapturer?.initialize(surfaceHelper, context, videoSource?.capturerObserver)
                videoCapturer?.startCapture(1280, 720, 24)
                videoTrack = factory.createVideoTrack("video0", videoSource)
                peerConnection?.addTrack(videoTrack, streamIds)
            }
        }

        val offerConstraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"))
        }

        peerConnection?.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(desc: SessionDescription) {
                peerConnection?.setLocalDescription(SimpleSdpObserver(), desc)
                onSignal(JSONObject().apply {
                    put("type", "offer")
                    put("sessionId", sessionId)
                    put("sdp", desc.description)
                    if (includeVideo) {
                        put("camera", cameraLabel(usingFront))
                        put("cameras", JSONArray(listOf(false, true).filter { findCamera(it) != null }.map(::cameraLabel)))
                    }
                })
            }
        }, offerConstraints)
    }

    /** Changes camera without restarting the stream, then reports which one is in use. */
    fun switchCamera(front: Boolean, sessionId: String) {
        fun report() = onSignal(JSONObject().apply {
            put("type", "camera")
            put("sessionId", sessionId)
            put("camera", cameraLabel(usingFront))
        })
        val capturer = videoCapturer ?: return
        val name = findCamera(front)
        if (name == null || front == usingFront) {
            report()
            return
        }
        capturer.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
            override fun onCameraSwitchDone(isFrontCamera: Boolean) {
                usingFront = isFrontCamera
                report()
            }

            override fun onCameraSwitchError(error: String?) {
                Log.w("WebRtcClient", "Could not switch camera: $error")
                report()
            }
        }, name)
    }

    private fun findCamera(front: Boolean): String? {
        val enumerator = Camera2Enumerator(context)
        return enumerator.deviceNames.firstOrNull {
            if (front) enumerator.isFrontFacing(it) else enumerator.isBackFacing(it)
        }
    }

    private fun cameraLabel(front: Boolean) = if (front) "front" else "rear"

    /** The server sends these with each stream, including a temporary login for its relay. */
    private fun parseIceServers(servers: JSONArray?): List<PeerConnection.IceServer> {
        if (servers == null) return emptyList()
        return (0 until servers.length()).map { i ->
            val server = servers.getJSONObject(i)
            val urls = server.getJSONArray("urls")
            PeerConnection.IceServer.builder((0 until urls.length()).map { urls.getString(it) })
                .setUsername(server.optString("username"))
                .setPassword(server.optString("credential"))
                .createIceServer()
        }
    }

    fun setRemoteAnswer(sdp: String) {
        val desc = SessionDescription(SessionDescription.Type.ANSWER, sdp)
        peerConnection?.setRemoteDescription(SimpleSdpObserver(), desc)
    }

    fun addIceCandidate(sdpMid: String?, sdpMLineIndex: Int, candidate: String) {
        peerConnection?.addIceCandidate(IceCandidate(sdpMid, sdpMLineIndex, candidate))
    }

    fun stopStream() {
        try {
            videoCapturer?.stopCapture()
        } catch (_: Exception) {
        }
        videoCapturer?.dispose()
        videoCapturer = null

        surfaceHelper?.dispose()
        surfaceHelper = null

        videoTrack?.setEnabled(false)
        videoTrack?.dispose()
        videoTrack = null

        audioTrack?.setEnabled(false)
        audioTrack?.dispose()
        audioTrack = null

        videoSource?.dispose()
        videoSource = null

        audioSource?.dispose()
        audioSource = null

        peerConnection?.close()
        peerConnection?.dispose()
        peerConnection = null
    }

    fun release() {
        stopStream()
        factory.dispose()
        eglBase.release()
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String?) {}
        override fun onSetFailure(error: String?) {}
    }
}
