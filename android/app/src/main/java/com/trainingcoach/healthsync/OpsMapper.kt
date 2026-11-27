package com.trainingcoach.healthsync

import org.json.JSONObject
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneOffset

/**
 * Maps aggregated Health Connect days to `body_week` ops of the Training Coach batchWrite API (webapp/server/api_core.js,
 * ScreensCore.validateBodyDays): one op per Friday-start week (Rules.weekOf), `days` keyed by ISO date with the fields
 * weight / bodyFat / kcal / protein / carbs / fat / sleep (minutes) / steps (count) — all stored in BodyMetrics.Days_Json.
 * The opId carries a hash of the payload so a changed payload syncs again while an unchanged one is deduped server-side
 * by opId (OpsDedup replay protection).
 */
object OpsMapper {

    /** Same as Rules.weekOf (webapp/rules/volumeWeek.js): week starts on Friday, computed in UTC. */
    fun weekOf(isoDate: LocalDate): LocalDate {
        val dow = isoDate.atStartOfDay(ZoneOffset.UTC).dayOfWeek.value // Mon=1 .. Sun=7, FRIDAY=5
        return isoDate.minusDays(((dow - 5 + 7) % 7).toLong())
    }

    private fun sha10(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }.take(10)

    /** Sleep letter for the readiness code: A >= 7 h, B >= 6 h, else C (minutes). */
    fun sleepCategory(minutes: Long): String = when {
        minutes >= 420 -> "A"
        minutes >= 360 -> "B"
        else -> "C"
    }

    /**
     * @param days aggregated days (ascending) @param today local today (payload `date`)
     * @return one body_week op per touched week plus one readiness op per day with sleep data, ready for the pending queue
     */
    fun toOps(days: List<DayData>, today: LocalDate): List<String> {
        val ops = mutableListOf<String>()
        // readiness: sleep letter only (healthSync) — Energy stays empty until rated manually in the web app
        for (d in days) {
            if (d.sleepMinutes == null) continue
            val payload = JSONObject()
                .put("date", d.date.toString())
                .put("sleep", sleepCategory(d.sleepMinutes))
                .put("flag", false)
                .put("healthSync", true)
            val opId = "hc-r-${d.date}-${sha10(payload.toString())}"
            ops.add(JSONObject().put("opId", opId).put("type", "readiness").put("payload", payload).toString())
        }
        val byWeek = days.groupBy { weekOf(it.date) }
        val weekOps = byWeek.entries.sortedBy { it.key }.map { (weekStart, weekDays) ->
            val daysJson = JSONObject()
            for (d in weekDays) {
                val day = JSONObject()
                d.weightKg?.let { day.put("weight", it) }
                d.bodyFatPct?.let { day.put("bodyFat", it) }
                d.kcal?.let { day.put("kcal", it) }
                d.proteinG?.let { day.put("protein", it) }
                d.carbsG?.let { day.put("carbs", it) }
                d.fatG?.let { day.put("fat", it) }
                d.sleepMinutes?.let { day.put("sleep", it) } // minutes; server range 0-1440 (ShotCore.RANGE.sleep_min)
                d.steps?.let { day.put("steps", it) }       // count; server range 0-100000 (ShotCore.RANGE.steps)
                if (day.length() > 0) daysJson.put(d.date.toString(), day)
            }
            if (daysJson.length() == 0) return@map null // week without any syncable field (e.g. only steps/sleep)
            val payload = JSONObject()
                .put("weekStart", weekStart.toString())
                .put("date", today.toString())
                .put("days", daysJson)
                .put("source", "manual") // enum of the BodyMetrics.Source column; note documents the origin
                .put("note", "via Health Connect")
            val opId = "hc-$weekStart-${sha10(payload.toString())}"
            JSONObject()
                .put("opId", opId)
                .put("type", "body_week")
                .put("payload", payload)
                .toString()
        }.filterNotNull()
        ops.addAll(weekOps)
        return ops
    }
}
