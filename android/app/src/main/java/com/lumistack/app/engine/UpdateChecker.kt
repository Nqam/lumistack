package com.lumistack.app.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object UpdateChecker {

    const val GITHUB_REPO_URL = "https://github.com/Nqam/lumistack"
    const val GITHUB_RELEASES_URL = "https://github.com/Nqam/lumistack/releases"
    private const val LATEST_API_URL = "https://api.github.com/repos/Nqam/lumistack/releases/latest"

    private val VERSION_REGEX = Regex("(\\d+)\\.(\\d+)\\.(\\d+)")

    fun parseVersionTriple(tagOrVersion: String): Triple<Int, Int, Int>? {
        val m = VERSION_REGEX.find(tagOrVersion) ?: return null
        val major = m.groupValues[1].toIntOrNull() ?: return null
        val minor = m.groupValues[2].toIntOrNull() ?: return null
        val patch = m.groupValues[3].toIntOrNull() ?: return null
        return Triple(major, minor, patch)
    }

    fun isNewerVersion(remoteTag: String, currentVersion: String): Boolean {
        val r = parseVersionTriple(remoteTag) ?: return false
        val c = parseVersionTriple(currentVersion) ?: return false
        if (r.first != c.first) return r.first > c.first
        if (r.second != c.second) return r.second > c.second
        return r.third > c.third
    }

    suspend fun checkLatestRelease(currentVersion: String): UpdateInfo = withContext(Dispatchers.IO) {
        val conn = (URL(LATEST_API_URL).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 6000
            readTimeout = 6000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "LumiStack-Android/$currentVersion")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("GitHub API вернул код $code")
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val tagName = json.optString("tag_name", "")
            val htmlUrl = json.optString("html_url", GITHUB_RELEASES_URL)
            val notes = json.optString("body", "")

            var apkUrl: String? = null
            val assets = json.optJSONArray("assets")
            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val asset = assets.optJSONObject(i) ?: continue
                    val name = asset.optString("name", "")
                    if (name.endsWith(".apk", ignoreCase = true)) {
                        apkUrl = asset.optString("browser_download_url", "").takeIf { it.isNotEmpty() }
                        break
                    }
                }
            }

            val parsed = parseVersionTriple(tagName)
            val cleanVer = parsed?.let { "${it.first}.${it.second}.${it.third}" } ?: tagName.removePrefix("v")
            val hasUpdate = isNewerVersion(tagName, currentVersion)

            UpdateInfo(
                latestVersion = cleanVer,
                tagName = tagName,
                releaseNotes = notes,
                releaseUrl = htmlUrl,
                apkDownloadUrl = apkUrl,
                hasUpdate = hasUpdate,
            )
        } finally {
            conn.disconnect()
        }
    }
}
