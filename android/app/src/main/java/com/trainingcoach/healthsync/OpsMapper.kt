package com.trainingcoach.healthsync

import org.json.JSONObject
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneOffset

/**
 * Maps aggregated Health Connect days to `body_week` ops of the Training Coach batchWrite API (webapp/server/api_core.js,
 * ScreensCore.validateBodyDays): one op per Friday-start week (Rules.weekOf), `days` keyed by ISO date with the fields
 * weight / bodyFat / kcal / protein / carbs / fat / sleep / sleepDeep / sleepRem / sleepLight / sleepAwake / sleepQuality /
 * steps / waist / chest / arm / thigh — all stored in BodyMetrics.Days_Json.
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
     * Applies the manual per-day edits (SyncPrefs overrides) on top of the Health Connect values; an override
     * always wins, so an edited table cell is what gets synced.
     * @param days aggregated days @param overrides manual edits keyed by ISO date and field name
     */
    fun applyOverrides(days: List<DayData>, overrides: Map<LocalDate, Map<String, Double>>): List<DayData> =
        days.map { d ->
            val o = overrides[d.date] ?: return@map d
            var nd = d
            o.forEach { (k, v) ->
                nd = when (k) {
                    "weight" -> nd.copy(weightKg = v)
                    "bodyFat" -> nd.copy(bodyFatPct = v)
                    "kcal" -> nd.copy(kcal = v.toLong())
                    "protein" -> nd.copy(proteinG = v)
                    "carbs" -> nd.copy(carbsG = v)
                    "fat" -> nd.copy(fatG = v)
                    "steps" -> nd.copy(steps = v.toLong())
                    "sleep" -> nd.copy(sleepMinutes = v.toLong())
                    "sleepDeep" -> nd.copy(sleepDeepMin = v.toLong())
                    "sleepRem" -> nd.copy(sleepRemMin = v.toLong())
                    "sleepLight" -> nd.copy(sleepLightMin = v.toLong())
                    "sleepAwake" -> nd.copy(sleepAwakeMin = v.toLong())
                    "sleepQuality" -> nd.copy(sleepQuality = v.toLong())
                    else -> nd
                }
            }
            nd
        }

    /**
     * @param days aggregated days (ascending) @param today local today (payload `date`)
     * @param measures manually entered circumferences (cm) for today, or null — Health Connect has no circumference data
     * @return one body_week op per touched week plus one readiness op per day with sleep data, ready for the pending queue
     */
    fun toOps(days: List<DayData>, today: LocalDate, measures: Map<String, Double>? = null): List<String> {
        val ops = mutableListOf<String>()
        // readiness: sleep letter only (healthSync) — Energy stays empty until rated manually in the web app
        for (d in days) {
            if (d.sleepMinutes == null || d.sleepMinutes <= 0) continue
            val payload = JSONObject()
                .put("date", d.date.toString())
                .put("sleep", sleepCategory(d.sleepMinutes))
                .put("flag", false)
                .put("healthSync", true)
            val opId = "hc-r-${d.date}-${sha10(payload.toString())}"
            ops.add(JSONObject().put("opId", opId).put("type", "readiness").put("payload", payload).toString())
        }
        // manual circumferences belong to today even when Health Connect has no data for it
        val allDays = if (measures != null && measures.isNotEmpty() && days.none { it.date == today })
            days + DayData(date = today) else days
        val byWeek = allDays.groupBy { weekOf(it.date) }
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
                d.sleepMinutes?.let { day.put("sleep", it) }         // minutes; server range 0-1440 (ShotCore.RANGE.sleep_min)
                d.sleepDeepMin?.let { day.put("sleepDeep", it) }
                d.sleepRemMin?.let { day.put("sleepRem", it) }
                d.sleepLightMin?.let { day.put("sleepLight", it) }
                d.sleepAwakeMin?.let { day.put("sleepAwake", it) }
                d.sleepQuality?.let { day.put("sleepQuality", it) }   // 0-100 heuristic; server range 0-100 (ShotCore.RANGE.sleep_quality)
                d.steps?.let { day.put("steps", it) }                 // count; server range 0-100000 (ShotCore.RANGE.steps)
                if (d.date == today && measures != null) measures.forEach { (k, v) -> day.put(k, v) } // manual circumferences for today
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
