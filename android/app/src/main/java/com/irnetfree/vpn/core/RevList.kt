package com.irnetfree.vpn.core

import java.util.concurrent.atomic.AtomicLong

/**
 * A list that counts its changes (plan 04 C4): [rev] moves with every add,
 * remove and set, whichever way they come — clear, addAll, removeAll, a sort,
 * an iterator's or a sublist's remove all end in one of them. Store keeps its
 * servers in one and rebuilds its index of them by id only when [rev] moved,
 * instead of scanning the whole list for every id it is asked.
 *
 * The change is made first and counted after, so an index built from the
 * list never carries a [rev] newer than what it saw.
 */
class RevList<T>(items: Collection<T> = emptyList()) : AbstractMutableList<T>(), RandomAccess {
    private val inner = ArrayList<T>(items)
    private val changes = AtomicLong()

    /** Moves with every change to the list. */
    val rev: Long get() = changes.get()

    override val size: Int get() = inner.size

    override fun get(index: Int): T = inner[index]

    override fun set(index: Int, element: T): T {
        val was = inner.set(index, element)
        changes.incrementAndGet()
        return was
    }

    override fun add(index: Int, element: T) {
        inner.add(index, element)
        modCount++
        changes.incrementAndGet()
    }

    override fun removeAt(index: Int): T {
        val was = inner.removeAt(index)
        modCount++
        changes.incrementAndGet()
        return was
    }

    /** All at once: one by one, each removal moved every element after it. */
    override fun clear() {
        if (inner.isEmpty()) return
        inner.clear()
        modCount++
        changes.incrementAndGet()
    }

    override fun addAll(elements: Collection<T>): Boolean {
        if (elements.isEmpty()) return false
        inner.addAll(elements)
        modCount++
        changes.incrementAndGet()
        return true
    }
}
