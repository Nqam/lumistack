package com.lumistack.app

import android.app.Application
import org.opencv.android.OpenCVLoader
import org.opencv.core.Core

class LumiStackApp : Application() {
    companion object {
        @Volatile
        var openCvReady: Boolean = false
            private set
    }

    override fun onCreate() {
        super.onCreate()
        openCvReady = OpenCVLoader.initLocal()
        if (openCvReady) {
            val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(2)
            Core.setNumThreads(cores)
        }
    }
}
