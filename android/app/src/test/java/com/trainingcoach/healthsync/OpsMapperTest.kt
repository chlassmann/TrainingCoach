package com.trainingcoach.healthsync

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

/**
 * Unit tests for the pure sync-mapping logic (OpsMapper + DayData). Run: ./gradlew :app:testDebugUnitTest
 * Covers the D-series Android changes: Friday-start weeks (UTC), sleep readiness letters, override precedence,
 * body_week op shape/dedup hash, and the table-preview rule that empty days carry no syncable fields.
 */
class OpsMapperTest {

    // ---------- weekOf: Friday-start weeks, computed in UTC (same as Rules.weekOf) ----------

    @Test
    fun `weekOf - a Friday is its own week start`() {
        assertEquals(LocalDate.parse("2026-11-27"), OpsMapper.weekOf(LocalDate.parse("2026-11-27")))
    }

    @Test
    fun `weekOf - days after Friday roll back to that Friday`() {
        assertEquals(LocalDate.parse("2026-11-27"), OpsMapper.weekOf(LocalDate.parse("2026-11-28"))) // Sat
        assertEquals(LocalDate.parse("2026-11-27"), OpsMapper.weekOf(LocalDate.parse("2026-12-03"))) // Thu
    }

    @Test
    fun `weekOf - days before Friday belong to the previous week`() {
        assertEquals(LocalDate.parse("2026-11-20"), OpsMapper.weekOf(LocalDate.parse("2026-11-26"))) // Thu
    }

    // ---------- sleepCategory: A >= 7h, B >= 6h, else C ----------

    @Test
    fun `sleepCategory boundaries`() {
        assertEquals("A", OpsMapper.sleepCategory(420))
        assertEquals("A", OpsMapper.sleepCategory(600))
        assertEquals("B", OpsMapper.sleepCategory(419))
        assertEquals("B", OpsMapper.sleepCategory(360))
        assertEquals("C", OpsMapper.sleepCategory(359))
        assertEquals("C", OpsMapper.sleepCategory(0))
    }

    // ---------- DayData.hasData: empty days are dropped from table and sync ----------

    @Test
    fun `hasData false for an empty day, true for any single field`() {
        assertFalse(DayData(date = LocalDate.parse("2026-11-27")).hasData())
        assertTrue(DayData(date = LocalDate.parse("2026-11-27"), steps = 1).hasData())
        assertTrue(DayData(date = LocalDate.parse("2026-11-27"), sleepMinutes = 1).hasData())
    }

    // ---------- applyOverrides: an override always wins; unknown fields are ignored ----------

    @Test
    fun `applyOverrides - override wins over the Health Connect value, unknown keys ignored`() {
        val d = LocalDate.parse("2026-11-27")
        val days = listOf(DayData(date = d, weightKg = 80.0, steps = 5000))
        val out = OpsMapper.applyOverrides(days, mapOf(d to mapOf("weight" to 82.5, "bogus" to 1.0)))
        assertEquals(82.5, out[0].weightKg)
        assertEquals(5000L, out[0].steps) // untouched field survives
        assertEquals(80.0, OpsMapper.applyOverrides(days, emptyMap())[0].weightKg) // no override -> original
    }

    // ---------- toOps: readiness ops ----------

    @Test
    fun `toOps - readiness op only for days with sleep, letter + healthSync flag set`() {
        val today = LocalDate.parse("2026-11-27")
        val days = listOf(
            DayData(date = today, sleepMinutes = 450),          // -> A
            DayData(date = today.minusDays(1), sleepMinutes = 0), // no readiness op
            DayData(date = today.minusDays(2))                    // no readiness op
        )
        val ops = OpsMapper.toOps(days, today).map { JSONObject(it) }
        val readiness = ops.filter { it.getString("type") == "readiness" }
        assertEquals(1, readiness.size)
        val p = readiness[0].getJSONObject("payload")
        assertEquals("2026-11-27", p.getString("date"))
        assertEquals("A", p.getString("sleep"))
        assertTrue(p.getBoolean("healthSync"))
        assertFalse(p.getBoolean("flag"))
        assertTrue(readiness[0].getString("opId").startsWith("hc-r-2026-11-27-"))
    }

    // ---------- toOps: body_week ops ----------

    @Test
    fun `toOps - one body_week op per touched Friday-week, days keyed by ISO date with mapped fields`() {
        val today = LocalDate.parse("2026-11-27") // Friday
        val days = listOf(
            DayData(date = today, weightKg = 80.1, sleepMinutes = 430, sleepDeepMin = 90, steps = 8000),
            DayData(date = today.plusDays(1), kcal = 2500, proteinG = 120.0) // 2026-11-28 Sat, same Friday-week
        )
        val ops = OpsMapper.toOps(days, today).map { JSONObject(it) }
        val weeks = ops.filter { it.getString("type") == "body_week" }
        assertEquals(1, weeks.size)
        val p = weeks[0].getJSONObject("payload")
        assertEquals("2026-11-27", p.getString("weekStart"))
        assertEquals("2026-11-27", p.getString("date"))
        assertEquals("manual", p.getString("source"))
        val daysJson = p.getJSONObject("days")
        assertEquals(2, daysJson.length())
        val d27 = daysJson.getJSONObject("2026-11-27")
        assertEquals(80.1, d27.getDouble("weight"), 1e-9)
        assertEquals(430, d27.getLong("sleep"))
        assertEquals(90, d27.getLong("sleepDeep"))
        assertEquals(8000, d27.getLong("steps"))
        val d28 = daysJson.getJSONObject("2026-11-28")
        assertEquals(2500L, d28.getLong("kcal"))
        assertEquals(120.0, d28.getDouble("protein"), 1e-9)
        assertFalse(d28.has("weight"))
        assertTrue(weeks[0].getString("opId").startsWith("hc-2026-11-27-"))
    }

    @Test
    fun `toOps - weeks are split at Friday and sorted ascending`() {
        val today = LocalDate.parse("2026-11-28") // Saturday
        val days = listOf(
            DayData(date = LocalDate.parse("2026-11-26"), weightKg = 80.0), // week 2026-11-20
            DayData(date = LocalDate.parse("2026-11-28"), weightKg = 80.2)  // week 2026-11-27
        )
        val ops = OpsMapper.toOps(days, today).map { JSONObject(it) }
        val starts = ops.filter { it.getString("type") == "body_week" }
            .map { it.getJSONObject("payload").getString("weekStart") }
        assertEquals(listOf("2026-11-20", "2026-11-27"), starts)
    }

    @Test
    fun `toOps - a week whose days carry no syncable field produces no op`() {
        val today = LocalDate.parse("2026-11-27")
        val ops = OpsMapper.toOps(listOf(DayData(date = today.minusDays(1))), today)
        assertTrue(ops.isEmpty())
    }

    @Test
    fun `toOps - manual measures land on today even without Health Connect data for it`() {
        val today = LocalDate.parse("2026-11-27")
        val days = listOf(DayData(date = today.plusDays(1), weightKg = 80.0)) // same Friday-week as today
        val ops = OpsMapper.toOps(days, today, mapOf("waist" to 82.0, "chest" to 100.0)).map { JSONObject(it) }
        val weeks = ops.filter { it.getString("type") == "body_week" }
        assertEquals(1, weeks.size)
        val todayJson = weeks[0].getJSONObject("payload").getJSONObject("days").getJSONObject("2026-11-27")
        assertEquals(82.0, todayJson.getDouble("waist"), 1e-9)
        assertEquals(100.0, todayJson.getDouble("chest"), 1e-9)
    }

    // ---------- opId dedup: same payload -> same opId, changed payload -> new opId ----------

    @Test
    fun `toOps - opId is stable for an unchanged payload and changes when a value changes`() {
        val today = LocalDate.parse("2026-11-27")
        val days = listOf(DayData(date = today, weightKg = 80.0, sleepMinutes = 400))
        val a = OpsMapper.toOps(days, today)
        val b = OpsMapper.toOps(days, today)
        assertEquals(a, b)
        val changed = OpsMapper.toOps(listOf(DayData(date = today, weightKg = 81.0, sleepMinutes = 400)), today)
        assertNotEquals(a, changed)
        // readiness opId must also react to the sleep letter
        val moreSleep = OpsMapper.toOps(listOf(DayData(date = today, weightKg = 80.0, sleepMinutes = 500)), today)
        assertNotEquals(a, moreSleep)
    }

    @Test
    fun `toOps - null measures do not create a synthetic today`() {
        val today = LocalDate.parse("2026-11-27")
        val days = listOf(DayData(date = today.minusDays(1), weightKg = 80.0))
        val ops = OpsMapper.toOps(days, today, null).map { JSONObject(it) }
        val daysJson = ops.first { it.getString("type") == "body_week" }
            .getJSONObject("payload").getJSONObject("days")
        assertNull(daysJson.optJSONObject("2026-11-27"))
    }
}
