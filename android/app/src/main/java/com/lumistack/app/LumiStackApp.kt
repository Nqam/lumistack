package com.lumistack.app

import android.app.Application
import kotlinx.coroutines.CompletableDeferred
import org.opencv.android.OpenCVLoader
import org.opencv.core.Core

class LumiStackApp : Application() {
    companion object {
        @Volatile
        var openCvReady: Boolean = false
            private set

        private val initDeferred = CompletableDeferred<Boolean>()

        suspend fun ensureOpenCvReady(): Boolean {
            if (openCvReady) return true
            return initDeferred.await()
        }
    }

    override fun onCreate() {
        super.onCreate()
        Thread({
            val ok = try {
                OpenCVLoader.initLocal()
            } catch (_: Throwable) {
                false
            }
            if (ok) {
                try {
                    val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(2)
                    Core.setNumThreads(cores)
                } catch (_: Throwable) {
                    // non-fatal
                }
            }
            openCvReady = ok
            initDeferred.complete(ok)
        }, "opencv-init").apply { isDaemon = true }.start()
    }
}
