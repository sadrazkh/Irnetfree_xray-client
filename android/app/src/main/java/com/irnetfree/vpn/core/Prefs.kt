package com.irnetfree.vpn.core

import android.content.SharedPreferences

/**
 * The part of SharedPreferences that [Store] uses, and no more: read a string,
 * a boolean or a long, ask whether a key is there, and write through an editor.
 * The names and shapes are SharedPreferences' own, so Store's lines read as
 * they did and every write is batched and applied as before.
 *
 * Why it exists: a Store could only be made from a Context, which a JVM test
 * cannot make, so none of its logic (the plan, the repairs, the delete paths)
 * was tested. The app hands Store the real file ([SharedPrefs]); StoreTest
 * hands it a map.
 */
interface Prefs {
    fun getString(key: String, defValue: String?): String?
    fun getBoolean(key: String, defValue: Boolean): Boolean
    fun getLong(key: String, defValue: Long): Long
    fun contains(key: String): Boolean
    fun edit(): Editor

    /**
     * Puts are held until [apply], which writes them together (Store's
     * selection and the extensions' mark go in one write). A null string
     * REMOVES its key, as SharedPreferences does: Store's putJson exists
     * because that once emptied the server list.
     */
    interface Editor {
        fun putString(key: String, value: String?): Editor
        fun putBoolean(key: String, value: Boolean): Editor
        fun putLong(key: String, value: Long): Editor
        fun apply()
    }
}

/** [Prefs] on the app's real preferences file: every call passed straight through, apply() as apply() (never commit()). */
class SharedPrefs(private val sp: SharedPreferences) : Prefs {
    override fun getString(key: String, defValue: String?): String? = sp.getString(key, defValue)
    override fun getBoolean(key: String, defValue: Boolean): Boolean = sp.getBoolean(key, defValue)
    override fun getLong(key: String, defValue: Long): Long = sp.getLong(key, defValue)
    override fun contains(key: String): Boolean = sp.contains(key)
    override fun edit(): Prefs.Editor = SharedEditor(sp.edit())

    private class SharedEditor(private val e: SharedPreferences.Editor) : Prefs.Editor {
        override fun putString(key: String, value: String?): Prefs.Editor { e.putString(key, value); return this }
        override fun putBoolean(key: String, value: Boolean): Prefs.Editor { e.putBoolean(key, value); return this }
        override fun putLong(key: String, value: Long): Prefs.Editor { e.putLong(key, value); return this }
        override fun apply() { e.apply() }
    }
}
