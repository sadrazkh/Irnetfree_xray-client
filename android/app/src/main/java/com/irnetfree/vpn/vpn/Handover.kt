package com.irnetfree.vpn.vpn

import java.util.concurrent.ConcurrentHashMap

/**
 * What a connect's prepare() made, handed to the service inside the process
 * (plan 04 R5). The caller and the service share a process, yet the whole
 * config used to ride the start Intent through system_server: a large group
 * or pool config can outgrow the binder buffer (about 1 MB) and fail as a
 * plain "connect failed". The start now carries the action, the generation
 * and the label; the service takes the rest from here by generation.
 *
 * Keyed by generation: a newer move overtakes an older one anyway, so what an
 * older move left is let go whenever a newer one puts or takes — nothing
 * piles up. A start this process did not hand anything to (the process died
 * between the two; it is then also overtaken, its generation unknown here)
 * takes null.
 */
class Handover<T : Any> {
    private val byGen = ConcurrentHashMap<Long, T>()

    /** Hold [value] for the move [gen]; what older moves left goes. */
    fun put(gen: Long, value: T) {
        dropOlder(gen)
        byGen[gen] = value
    }

    /** What the move [gen] left, taken (null: nothing); what older moves left goes too. */
    fun take(gen: Long): T? {
        val v = byGen.remove(gen)
        dropOlder(gen)
        return v
    }

    /** The start was never sent: nothing will take what [gen] left. */
    fun drop(gen: Long) {
        byGen.remove(gen)
    }

    /** How many are held (for the tests). */
    val size: Int get() = byGen.size

    private fun dropOlder(gen: Long) {
        val it = byGen.keys.iterator()
        while (it.hasNext()) if (it.next() < gen) it.remove()
    }
}
