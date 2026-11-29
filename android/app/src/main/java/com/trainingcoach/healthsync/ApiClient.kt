package com.trainingcoach.healthsync

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * POSTs op batches to the Apps Script web app (`doPost` in webapp/server/Api_health.gs). The app sends
 * `Authorization: Bearer <secret>` for intermediaries; because Apps Script does not expose request headers, the secret is
 * also sent as body field `secret`. Ops are chunked to MAX_OPS (20, ApiCore) per request.
 */
class ApiClient(private val client: OkHttpClient = HTTP_CLIENT) {

    class ForbiddenException(msg: String) : Exception(msg)

    /**
     * Sends a single [chunk] of ops (up to [MAX_OPS]); returns the number of ops the server acked/duplicated.
     * @throws ForbiddenException on err.code FORBIDDEN (bad secret — retrying is pointless)
     * @throws Exception on network errors or retryable server errors
     */
    suspend fun sendOpsChunk(serverUrl: String, secret: String, chunk: List<String>): Int {
        if (chunk.isEmpty()) return 0
        val body = JSONObject()
            .put("secret", secret)
            .put("ops", JSONArray(chunk.map { JSONObject(it) }))
            .toString()
        val req = Request.Builder()
            .url(serverUrl)
            .header("Authorization", "Bearer $secret")
            .post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        val env = withContext(Dispatchers.IO) {
            client.newCall(req).execute().use { resp ->
                val text = resp.body?.string() ?: throw Exception("Leere Antwort (HTTP ${resp.code})")
                if (resp.code == 401 || resp.code == 403) throw ForbiddenException(text)
                if (!resp.isSuccessful) throw Exception("HTTP ${resp.code}: $text")
                JSONObject(text)
            }
        }
        if (!env.optBoolean("ok")) {
            val err = env.optJSONObject("err")
            val code = err?.optString("code") ?: "INTERNAL"
            if (code == "FORBIDDEN") throw ForbiddenException(err?.optString("msg") ?: "FORBIDDEN")
            throw Exception("Server: $code ${err?.optString("msg") ?: ""}".trim())
        }
        return chunk.size
    }

    /**
     * Sends [ops] (raw JSON op strings) in chunks of [MAX_OPS]; returns total number of ops acked.
     */
    suspend fun sendOps(serverUrl: String, secret: String, ops: List<String>): Int {
        if (ops.isEmpty()) return 0
        var acked = 0
        for (chunk in ops.chunked(MAX_OPS)) {
            acked += sendOpsChunk(serverUrl, secret, chunk)
        }
        return acked
    }

    companion object {
        const val MAX_OPS = 20 // ApiCore.MAX_OPS on the server

        val HTTP_CLIENT: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS) // batchWrite can take seconds (script lock)
                .writeTimeout(30, TimeUnit.SECONDS)
                .build()
        }
    }
}
