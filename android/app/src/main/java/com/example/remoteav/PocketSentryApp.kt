package com.example.remoteav

import android.app.Application
import android.content.Context
import androidx.appcompat.app.AppCompatDelegate

class PocketSentryApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppCompatDelegate.setDefaultNightMode(ThemeChoice.load(this).nightMode)
    }
}

enum class ThemeChoice(val nightMode: Int, val buttonId: Int) {
    LIGHT(AppCompatDelegate.MODE_NIGHT_NO, R.id.themeLight),
    DARK(AppCompatDelegate.MODE_NIGHT_YES, R.id.themeDark),
    SYSTEM(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, R.id.themeSystem);

    fun saveAndApply(context: Context) {
        prefs(context).edit().putString(KEY, name).apply()
        AppCompatDelegate.setDefaultNightMode(nightMode)
    }

    companion object {
        private const val KEY = "theme"
        private fun prefs(context: Context) =
            context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)

        fun load(context: Context): ThemeChoice {
            val saved = prefs(context).getString(KEY, null)
            return entries.firstOrNull { it.name == saved } ?: SYSTEM
        }
    }
}
