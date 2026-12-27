package com.irnetfree.vpn.ui.city

import org.junit.Assert.*
import org.junit.Test
import androidx.compose.ui.graphics.vector.PathParser
import java.security.MessageDigest

class CityAtlasTest {
    @Test fun lookupUsesCountryAndNormalizesAliases() {
        assertEquals(200, CityAtlas.entries.size)
        assertEquals(58, CityAtlas.entries.map { it.country }.toSet().size)
        // A palette, coordinate or scale change alone is not a different view.
        val skylines = CityAtlas.entries.groupBy { city ->
            city.motif.split(' ').drop(2).map { it.substringBefore(':') }.sorted()
        }
        assertTrue(skylines.values.filter { it.size > 1 }.toString(), skylines.size == 200)
        assertTrue(CityAtlas.resolve("IT","Milano").motif.startsWith("tram old duomo:"))
        assertTrue(CityAtlas.resolve("ES","Barcelona").motif.startsWith("mosaic hills familia:"))
        for (city in CityAtlas.entries) {
            assertEquals(city, CityAtlas.resolve(city.country, city.name))
            assertEquals(city, CityAtlas.resolve(city.country, city.persian))
        }
        assertEquals("Munich", CityAtlas.resolve(" de ", "MÜNCHEN").name)
        assertEquals("New York", CityAtlas.resolve("US", "new york city").name)
        assertEquals("Frankfurt", CityAtlas.resolve("DE", "Frankfurt am Main").name)
        assertEquals("horizon", CityAtlas.resolve("US", "Paris").motif)
    }

    @Test fun aSuburbGetsThePictureOfTheCityItIsAtUnderItsOwnName() {
        for ((cc, name, place, city) in listOf(
            listOf("GB", "Tooting", "51.43,-0.17", "London"), listOf("JP", "Minato", "35.66,139.75", "Tokyo"),
            listOf("US", "Brooklyn", "40.65,-73.95", "New York"), listOf("AU", "Parramatta", "-33.81,151.00", "Sydney"))) {
            val (lat, lon) = place.split(',').map { it.toDouble() }
            val near = CityAtlas.resolve(cc, name, lat, lon)
            assertEquals(name, CityAtlas.resolve(cc, city).motif, near.motif)
            assertEquals(CityAtlas.resolve(cc, city).seed, near.seed)
            assertEquals(name, near.name)
            assertEquals("", near.persian)
        }
        assertEquals("London", CityAtlas.resolve("GB", "London", 53.48, -2.24).name)
        // a town of its own, another country, and no place given
        assertEquals("horizon", CityAtlas.resolve("GB", "Nottingham", 52.95, -1.15).motif)
        assertEquals("horizon", CityAtlas.resolve("DE", "Lörrach", 47.61, 7.66).motif)
        assertEquals("horizon", CityAtlas.resolve("GB", "Tooting").motif)
        assertEquals("horizon", CityAtlas.resolve("GB", "Tooting", Double.NaN, 0.0).motif)
        assertEquals("horizon", CityAtlas.resolve("GB", "", 51.5, -0.12).motif)
        assertEquals("horizon", CityAtlas.resolve("GB", "unknown", 51.5, -0.12).motif)
        for (city in CityAtlas.entries) {
            assertEquals(city.name, city.motif, CityAtlas.resolve(city.country, "Somewhere", city.lat, city.lon).motif)
        }
    }

    @Test fun aPartOfACityOrItsAuthorityIsThatCity() {
        for (name in listOf("City of London", "the City of London", "CITY OF WESTMINSTER", "Greater London", "Tower Hamlets")) {
            assertEquals(name, "London", CityAtlas.resolve("GB", name).name)
        }
        assertEquals("Manchester", CityAtlas.resolve("GB", "Greater Manchester").name)
        assertEquals("horizon", CityAtlas.resolve("CA", "City of London").motif)
        assertEquals("Hong Kong", CityAtlas.resolve("HK", "Central").name)
        assertEquals("City of", CityAtlas.resolve("GB", "City of").name)
    }

    @Test fun unknownNamesStayStableAndMalformedValuesAreBounded() {
        val one = CityAtlas.resolve("NL","Delft")
        assertEquals("horizon",one.motif)
        assertEquals(one.seed, CityAtlas.resolve("nl","DELFT").seed)
        assertNotEquals(one.seed, CityAtlas.resolve("NL","Leiden").seed)
        assertNotEquals(one.seed, CityAtlas.resolve("ZA","Delft").seed)
        assertEquals("", CityAtlas.resolve("12","null").country)
        assertEquals("", CityAtlas.resolve("","unknown").name)
        assertEquals("Amsterdam",CityAtlas.resolve("nl","Am\u0000ster\ndam").name)
        assertTrue(CityAtlas.resolve("", "x".repeat(3000)).name.length <= 96)
    }

    @Test fun allScenesHaveValidGeometryAndProduceUniqueOutput() {
        val samples = CityAtlas.entries + listOf(CityAtlas.resolve("",""),
            CityAtlas.resolve("NL","Delft"),CityAtlas.resolve("NL","Leiden"))
        val seen = mutableSetOf<List<Byte>>()
        for (city in samples) for (night in listOf(false,true)) {
            val digest = MessageDigest.getInstance("SHA-256")
            val art = object : CityArt(city,night) {
                fun record(vararg args: Any) {
                    for (arg in args) {
                        if (arg is Number) assertTrue(arg.toDouble().isFinite())
                        digest.update(arg.toString().toByteArray())
                    }
                }
                override fun begin(x: Int, height: Int) {
                    assertTrue(x in 1..389 && height in 1..155)
                    record(x,height)
                }
                override fun end() = Unit
                override fun gradient(name: String, colors: List<String>) = record(name,colors)
                override fun rect(x: Number,y: Number,w: Number,h: Number,color: String,radius: Number,opacity: Number) {
                    assertTrue(w.toDouble()>0 && h.toDouble()>0)
                    record(x,y,w,h,color,radius,opacity)
                }
                override fun circle(x: Number,y: Number,r: Number,color: String,opacity: Number) {
                    assertTrue(r.toDouble()>0)
                    record(x,y,r,color,opacity)
                }
                override fun path(data: String,color: String,stroke: String,width: Number) {
                    assertTrue(PathParser().parsePathString(data).toNodes().isNotEmpty())
                    record(data,color,stroke,width)
                }
            }
            art.draw()
            assertTrue("Duplicate ${city.name}, night=$night",seen.add(digest.digest().toList()))
        }
    }
}
