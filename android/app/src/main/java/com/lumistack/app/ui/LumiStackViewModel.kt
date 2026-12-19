package com.lumistack.app.ui

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.lumistack.app.LumiStackApp
import com.lumistack.app.engine.AppMode
import com.lumistack.app.engine.ExporterEngine
import com.lumistack.app.engine.ExportFormat
import com.lumistack.app.engine.FocusStackEngine
import com.lumistack.app.engine.FocusStackOptions
import com.lumistack.app.engine.HdrMergeEngine
import com.lumistack.app.engine.HdrMergeOptions
import com.lumistack.app.engine.ImageDecoderEngine
import com.lumistack.app.engine.LoadedFrameItem
import com.lumistack.app.engine.ProgressEvent
import com.lumistack.app.engine.StackResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

class LumiStackViewModel(application: Application) : AndroidViewModel(application) {

    private val prefs = application.getSharedPreferences("lumistack_prefs", Context.MODE_PRIVATE)

    var mode by mutableStateOf(AppMode.HOME)
        private set

    var darkTheme by mutableStateOf(prefs.getBoolean("dark_theme", true))
        private set

    var showCompat by mutableStateOf(false)
        private set

    var autoSortByName by mutableStateOf(true)
        private set

    var focusFrames by mutableStateOf<List<LoadedFrameItem>>(emptyList())
        private set

    var hdrFrames by mutableStateOf<List<LoadedFrameItem>>(emptyList())
        private set

    var loadingThumbs by mutableStateOf(false)
        private set

    var focusOptions by mutableStateOf(FocusStackOptions())
    var hdrOptions by mutableStateOf(HdrMergeOptions())

    var processing by mutableStateOf(false)
        private set

    var progress by mutableStateOf<ProgressEvent?>(null)
        private set

    var errorMsg by mutableStateOf<String?>(null)
        private set

    var result by mutableStateOf<StackResult?>(null)
        private set

    var exportBusy by mutableStateOf(false)
        private set

    var saveFeedback by mutableStateOf<String?>(null)
        private set

    private val mainHandler = Handler(Looper.getMainLooper())
    private var activeJob: Job? = null

    val currentFrames: List<LoadedFrameItem>
        get() = if (mode == AppMode.HDR) hdrFrames else focusFrames

    private fun updateFramesForMode(targetMode: AppMode, transform: (List<LoadedFrameItem>) -> List<LoadedFrameItem>) {
        if (targetMode == AppMode.HDR) {
            hdrFrames = transform(hdrFrames)
        } else if (targetMode == AppMode.FOCUS) {
            focusFrames = transform(focusFrames)
        }
    }

    private fun updateCurrentFrames(transform: (List<LoadedFrameItem>) -> List<LoadedFrameItem>) {
        updateFramesForMode(mode, transform)
    }

    fun toggleTheme() {
        darkTheme = !darkTheme
        prefs.edit().putBoolean("dark_theme", darkTheme).apply()
    }

    fun setCompatVisible(visible: Boolean) {
        showCompat = visible
    }

    fun switchMode(next: AppMode) {
        if (processing) return
        mode = next
        result = null
        errorMsg = null
        saveFeedback = null
    }

    fun addUris(uris: List<Uri>) {
        val targetMode = mode
        if (targetMode == AppMode.HOME || uris.isEmpty()) return
        val ctx = getApplication<Application>()
        errorMsg = null
        loadingThumbs = true

        viewModelScope.launch {
            val placeholders = withContext(Dispatchers.IO) {
                uris.map { uri ->
                    val (name, size) = ImageDecoderEngine.queryDisplayNameAndSize(ctx, uri)
                    val ext = ImageDecoderEngine.getExtension(name).uppercase().ifEmpty { "IMG" }
                    LoadedFrameItem(uri = uri, fileName = name, sizeBytes = size, format = ext)
                }
            }

            updateFramesForMode(targetMode) { prev ->
                val combined = prev + placeholders
                if (targetMode == AppMode.FOCUS && autoSortByName) {
                    combined.sortedWith { a, b -> naturalCompare(a.fileName, b.fileName) }
                } else {
                    combined
                }
            }

            val sem = Semaphore(4)
            placeholders.map { item ->
                async {
                    try {
                        val info = sem.withPermit {
                            withContext(Dispatchers.IO) {
                                ImageDecoderEngine.createThumbnail(ctx, item.uri, item.fileName, 320)
                            }
                        }
                        updateFramesForMode(targetMode) { list ->
                            list.map { f ->
                                if (f.id == item.id) {
                                    f.copy(
                                        thumbnail = info.bitmap,
                                        width = info.width,
                                        height = info.height,
                                        exif = info.exif,
                                        format = info.format,
                                    )
                                } else f
                            }
                        }
                    } catch (err: Throwable) {
                        updateFramesForMode(targetMode) { list ->
                            list.map { f ->
                                if (f.id == item.id) f.copy(error = err.message ?: "Ошибка декодирования") else f
                            }
                        }
                    }
                }
            }.awaitAll()
            loadingThumbs = false
        }
    }

    fun removeFrame(id: String) {
        if (processing) return
        updateCurrentFrames { list ->
            list.filterNot { it.id == id }
        }
    }

    fun moveFrame(index: Int, delta: Int) {
        if (processing) return
        updateCurrentFrames { list ->
            val target = index + delta
            if (index !in list.indices || target !in list.indices) return@updateCurrentFrames list
            list.toMutableList().apply {
                val tmp = this[index]
                this[index] = this[target]
                this[target] = tmp
            }
        }
    }

    fun clearAllFrames() {
        if (processing) return
        updateCurrentFrames { emptyList() }
        errorMsg = null
    }

    fun sortByName() {
        if (processing || mode != AppMode.FOCUS) return
        updateCurrentFrames { list ->
            list.sortedWith { a, b -> naturalCompare(a.fileName, b.fileName) }
        }
    }

    fun toggleAutoSortByName(enabled: Boolean) {
        autoSortByName = enabled
        if (enabled && mode == AppMode.FOCUS) {
            sortByName()
        }
    }

    fun runProcessing() {
        if (mode == AppMode.HOME || processing) return
        val valid = currentFrames.filter { it.error == null }
        if (valid.size < 2) {
            errorMsg = "Необходимо минимум 2 корректных изображения для объединения."
            return
        }

        errorMsg = null
        saveFeedback = null
        processing = true
        progress = ProgressEvent("Подготовка нативного движка…", 2)

        val ctx = getApplication<Application>()
        val targetMode = mode
        activeJob = viewModelScope.launch {
            try {
                if (!LumiStackApp.ensureOpenCvReady()) {
                    errorMsg = "Не удалось инициализировать нативную библиотеку OpenCV."
                    return@launch
                }
                val postProgress: (ProgressEvent) -> Unit = { ev ->
                    mainHandler.post { progress = ev }
                }
                val res = if (targetMode == AppMode.FOCUS) {
                    FocusStackEngine.runFocusStack(ctx, valid, focusOptions, postProgress)
                } else {
                    HdrMergeEngine.runHdrMerge(ctx, valid, hdrOptions, postProgress)
                }
                result = res
            } catch (_: CancellationException) {
                // User cancelled
            } catch (err: Throwable) {
                errorMsg = err.message ?: "Ошибка обработки изображения."
            } finally {
                processing = false
                progress = null
            }
        }
    }

    fun cancelProcessing() {
        activeJob?.cancel()
        activeJob = null
        processing = false
        progress = null
    }

    fun backToSources() {
        result = null
        saveFeedback = null
    }

    fun reprocess() {
        result = null
        saveFeedback = null
        runProcessing()
    }

    fun saveToGallery(format: ExportFormat, jpegQuality: Int) {
        val res = result ?: return
        if (exportBusy) return
        exportBusy = true
        saveFeedback = null
        val ctx = getApplication<Application>()
        val names = currentFrames.filter { it.error == null }.map { it.fileName }
        val activeMode = mode

        viewModelScope.launch {
            try {
                val out = ExporterEngine.saveToGallery(ctx, res, format, jpegQuality, names, activeMode)
                val mb = String.format("%.2f", out.sizeBytes / (1024.0 * 1024.0))
                saveFeedback = "Сохранено в галерею (Pictures/LumiStack): ${out.fileName} ($mb МБ)"
            } catch (err: Throwable) {
                saveFeedback = "Ошибка сохранения: ${err.message ?: "неизвестная ошибка"}"
            } finally {
                exportBusy = false
            }
        }
    }

    fun shareResult(format: ExportFormat, jpegQuality: Int) {
        val res = result ?: return
        if (exportBusy) return
        exportBusy = true
        saveFeedback = null
        val ctx = getApplication<Application>()
        val names = currentFrames.filter { it.error == null }.map { it.fileName }
        val activeMode = mode

        viewModelScope.launch {
            try {
                val out = ExporterEngine.shareExport(ctx, res, format, jpegQuality, names, activeMode)
                saveFeedback = out.exifNotice
            } catch (err: Throwable) {
                saveFeedback = "Ошибка отправки: ${err.message ?: "неизвестная ошибка"}"
            } finally {
                exportBusy = false
            }
        }
    }

    companion object {
        private val CHUNK_REGEX = Regex("(\\d+|\\D+)")

        fun naturalCompare(a: String, b: String): Int {
            val partsA = CHUNK_REGEX.findAll(a.lowercase()).map { it.value }.toList()
            val partsB = CHUNK_REGEX.findAll(b.lowercase()).map { it.value }.toList()
            val count = minOf(partsA.size, partsB.size)
            for (i in 0 until count) {
                val pa = partsA[i]
                val pb = partsB[i]
                val na = pa.toLongOrNull()
                val nb = pb.toLongOrNull()
                val cmp = if (na != null && nb != null) {
                    na.compareTo(nb).let { if (it != 0) it else pa.length.compareTo(pb.length) }
                } else {
                    pa.compareTo(pb)
                }
                if (cmp != 0) return cmp
            }
            return partsA.size.compareTo(partsB.size)
        }
    }
}
