package com.example.remoteav

import android.content.Context
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** What this phone needs to connect: where the server is, and its own key. */
data class Pairing(
    val serverUrl: String,
    val deviceId: String,
    val name: String,
    val key: String
)

/** Keeps the pairing on this phone, encrypted with a key that never leaves the Android Keystore. */
class PairingStore(context: Context) {
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    fun save(pairing: Pairing) {
        val json = JSONObject()
            .put("serverUrl", pairing.serverUrl)
            .put("deviceId", pairing.deviceId)
            .put("name", pairing.name)
            .put("key", pairing.key)
            .toString()
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, secretKey()) }
        val encrypted = cipher.doFinal(json.toByteArray())
        prefs.edit()
            .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString("data", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .apply()
    }

    val isPaired: Boolean get() = prefs.contains("data")

    /** Returns null if this phone isn't paired, or the saved pairing can't be read. */
    fun load(): Pairing? {
        val iv = prefs.getString("iv", null) ?: return null
        val data = prefs.getString("data", null) ?: return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply {
                init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
            }
            val json = JSONObject(String(cipher.doFinal(Base64.decode(data, Base64.NO_WRAP))))
            Pairing(
                serverUrl = json.getString("serverUrl"),
                deviceId = json.getString("deviceId"),
                name = json.getString("name"),
                key = json.getString("key")
            )
        } catch (_: Exception) {
            null
        }
    }

    fun clear() = prefs.edit().clear().apply()

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
            .apply { init(spec) }
            .generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "pocketsentry_pairing"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}

object PairingApi {
    class PairingException(message: String) : Exception(message)

    private val client = OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()

    /** Reads the dashboard's QR code: pocketsentry://pair?server=...&code=... */
    fun parseQr(contents: String): Pair<String, String>? {
        val uri = Uri.parse(contents)
        if (uri.scheme != "pocketsentry" || uri.host != "pair") return null
        val server = uri.getQueryParameter("server") ?: return null
        val code = uri.getQueryParameter("code") ?: return null
        return server to code
    }

    /** Accepts a bare host, http(s):// or ws(s)://, with or without /ws. */
    fun cleanServerUrl(input: String): String? {
        var url = input.trim().trimEnd('/').removeSuffix("/ws")
        url = when {
            url.startsWith("ws://", ignoreCase = true) -> "http://" + url.substring(5)
            url.startsWith("wss://", ignoreCase = true) -> "https://" + url.substring(6)
            "://" !in url -> "https://$url"
            else -> url
        }
        return if (url.toHttpUrlOrNull() != null) url else null
    }

    /** Swaps a pairing code for this phone's own key. Blocking: call it off the main thread. */
    fun pair(serverUrl: String, code: String, model: String): Pairing {
        val body = JSONObject().put("code", code).put("model", model).toString()
            .toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("$serverUrl/api/pair").post(body).build()
        val (ok, text) = try {
            client.newCall(request).execute().use { it.isSuccessful to it.body?.string().orEmpty() }
        } catch (e: IOException) {
            throw PairingException("Couldn't reach the server (${e.message}).")
        }
        val json = try {
            JSONObject(text)
        } catch (_: Exception) {
            throw PairingException("That address answered, but not as PocketSentry. Check it, and any login page in front of it.")
        }
        if (!ok) throw PairingException(json.optString("error").ifEmpty { "Pairing failed." })
        return Pairing(serverUrl, json.getString("deviceId"), json.getString("name"), json.getString("key"))
    }
}
