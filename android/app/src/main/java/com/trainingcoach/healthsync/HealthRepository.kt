package com.trainingcoach.healthsync

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToLong

/** Aggregated Health Connect values for one local day. Null = no data that day. */
data class DayData(
    val date: LocalDate,
    val weightKg: Double? = null,
    val bodyFatPct: Double? = null,
    val kcal: Long? = null,
    val proteinG: Double? = null,
    val carbsG: Double? = null,
    val fatG: Double? = null,
    val steps: Long? = null,
    val sleepMinutes: Long? = null,
    val sleepDeepMin: Long? = null,
    val sleepRemMin: Long? = null,
    val sleepLightMin: Long? = null,
    val sleepAwakeMin: Long? = null,
    val sleepQuality: Long? = null, // 0-100, heuristic: deep+REM share of asleep time
) {
    /** True when the day carries at least one Health Connect value. */
    fun hasData(): Boolean = weightKg != null || bodyFatPct != null || kcal != null || proteinG != null ||
        carbsG != null || fatG != null || steps != null || sleepMinutes != null || sleepDeepMin != null ||
        sleepRemMin != null || sleepLightMin != null || sleepAwakeMin != null || sleepQuality != null
}

/**
 * Reads the Health Connect records the app has permission for and aggregates them per local day.
 * Sleep is attributed to the morning it ends: window = previous day 18:00 → day 15:00 local, overlapping sessions
 * from multiple apps are merged before summing. Each record type is read independently: a missing permission or type
 * only drops that field, never the whole sync.
 */
class HealthRepository(context: Context) {
    private val client by lazy { HealthConnectClient.getOrCreate(context) }
    private val zone: ZoneId = ZoneId.systemDefault()

    /**
     * @param since read window start (inclusive), until end (exclusive)
     * @return days sorted ascending; includes all days in range for a contiguous timeline
     */
    suspend fun readDays(since: Instant, until: Instant): List<DayData> {
        val firstDay = since.atZone(zone).toLocalDate()
        val out = mutableListOf<DayData>()
        var day = firstDay
        val lastDay = until.atZone(zone).toLocalDate()
        // include every local day up to lastDay / until
        while (!day.isAfter(lastDay)) {
            val dayStart = day.atStartOfDay(zone).toInstant()
            val dayEnd = day.plusDays(1).atStartOfDay(zone).toInstant()
            // sleep window: previous day 18:00 -> this day 15:00
            val sleepStart = day.minusDays(1).atTime(18, 0).atZone(zone).toInstant()
            val sleepEnd = day.atTime(15, 0).atZone(zone).toInstant()

            val weight = readLatestWeight(dayStart, dayEnd)
            val bodyFat = readLatestBodyFat(dayStart, dayEnd)
            val nutrition = readNutrition(dayStart, dayEnd)
            val steps = readSteps(dayStart, dayEnd)
            val sleep = if (sleepEnd.isAfter(sleepStart)) readSleep(sleepStart, sleepEnd) else null

            out.add(DayData(
                date = day,
                weightKg = weight,
                bodyFatPct = bodyFat,
                kcal = nutrition?.first,
                proteinG = nutrition?.second,
                carbsG = nutrition?.third,
                fatG = nutrition?.fourth,
                steps = steps,
                sleepMinutes = sleep?.totalMin,
                sleepDeepMin = sleep?.deepMin,
                sleepRemMin = sleep?.remMin,
                sleepLightMin = sleep?.lightMin,
                sleepAwakeMin = sleep?.awakeMin,
                sleepQuality = sleep?.quality,
            ))
            day = day.plusDays(1)
        }
        return out
    }

    private suspend fun readLatestWeight(start: Instant, end: Instant): Double? = try {
        client.readRecords(ReadRecordsRequest(WeightRecord::class, TimeRangeFilter.between(start, end)))
            .records.maxByOrNull { it.time }?.weight?.inKilograms
    } catch (e: Exception) { null }

    private suspend fun readLatestBodyFat(start: Instant, end: Instant): Double? = try {
        client.readRecords(ReadRecordsRequest(BodyFatRecord::class, TimeRangeFilter.between(start, end)))
            .records.maxByOrNull { it.time }?.percentage?.value?.let { sanitizeBodyFat(it) }
    } catch (e: Exception) { null }

    private fun sanitizeBodyFat(raw: Double): Double = when {
        raw <= 1.0 -> raw * 100.0
        raw >= 100.0 -> raw / 100.0
        else -> raw
    }

    /** @return (kcal, proteinG, carbsG, fatG) sums of the day, grouped by app package to prevent multi-app duplication */
    private suspend fun readNutrition(start: Instant, end: Instant): Quadruple<Long, Double, Double, Double>? = try {
        val records = client.readRecords(ReadRecordsRequest(NutritionRecord::class, TimeRangeFilter.between(start, end))).records
        if (records.isEmpty()) null
        else {
            // Deduplicate exact duplicate records
            val uniqueRecords = records.distinctBy {
                listOf(it.startTime, it.endTime, it.energy?.inKilocalories ?: 0.0)
            }

            // Group records by writing app package to prevent duplicate counting across apps (e.g. Yazio + Samsung Health + Google Fit)
            val byPackage = uniqueRecords.groupBy { it.metadata.dataOrigin.packageName }

            val packageTotals = byPackage.map { (_, pkgRecords) ->
                var kcal = 0.0; var protein = 0.0; var carbs = 0.0; var fat = 0.0
                for (r in pkgRecords) {
                    kcal += r.energy?.inKilocalories ?: 0.0
                    protein += r.protein?.inGrams ?: 0.0
                    carbs += r.totalCarbohydrate?.inGrams ?: 0.0
                    fat += r.totalFat?.inGrams ?: 0.0
                }
                Quadruple(kcal, protein, carbs, fat)
            }

            // Select the primary package with the most complete nutrition total for the day
            val best = packageTotals.maxByOrNull { it.first }
            if (best != null && best.first > 0) {
                Quadruple(best.first.roundToLong(), best.second, best.third, best.fourth)
            } else null
        }
    } catch (e: Exception) { null }

    private suspend fun readSteps(start: Instant, end: Instant): Long? = try {
        client.aggregate(AggregateRequest(setOf(StepsRecord.COUNT_TOTAL), TimeRangeFilter.between(start, end)))
            .let { it[StepsRecord.COUNT_TOTAL] }
    } catch (e: Exception) { null }

    /**
     * Merges overlapping sleep intervals across apps, sums the merged total, and sums the stage samples
     * (deep / REM / light / awake incl. out-of-bed; unknown stages ignored) clipped to the window.
     * `quality` is a 0-100 heuristic: the deep+REM share of the asleep time.
     */
    private suspend fun readSleep(start: Instant, end: Instant): SleepAgg? = try {
        val records = client.readRecords(ReadRecordsRequest(SleepSessionRecord::class, TimeRangeFilter.between(start, end))).records
        val intervals = records
            .map { maxOf(it.startTime, start) to minOf(it.endTime, end) }
            .filter { it.second.isAfter(it.first) }
            .sortedBy { it.first }
        if (intervals.isEmpty()) null
        else {
            var total = 0L
            var curStart = intervals[0].first
            var curEnd = intervals[0].second
            for (i in 1 until intervals.size) {
                val (s, e) = intervals[i]
                if (!s.isAfter(curEnd)) { if (e.isAfter(curEnd)) curEnd = e }
                else { total += Duration.between(curStart, curEnd).toMinutes(); curStart = s; curEnd = e }
            }
            total += Duration.between(curStart, curEnd).toMinutes()

            var deep = 0L; var rem = 0L; var light = 0L; var awake = 0L
            for (r in records) {
                for (st in r.stages) {
                    val s = maxOf(st.startTime, start)
                    val e = minOf(st.endTime, end)
                    if (!e.isAfter(s)) continue
                    val m = Duration.between(s, e).toMinutes()
                    when (st.stage) {
                        SleepSessionRecord.STAGE_TYPE_DEEP -> deep += m
                        SleepSessionRecord.STAGE_TYPE_REM -> rem += m
                        SleepSessionRecord.STAGE_TYPE_LIGHT -> light += m
                        SleepSessionRecord.STAGE_TYPE_AWAKE, SleepSessionRecord.STAGE_TYPE_OUT_OF_BED, SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED -> awake += m
                        else -> {}
                    }
                }
            }
            val asleep = deep + rem + light
            val quality = if (asleep > 0) ((deep + rem) * 100.0 / asleep).roundToLong() else null
            SleepAgg(total, deep, rem, light, awake, quality)
        }
    } catch (e: Exception) { null }
}

private data class SleepAgg(
    val totalMin: Long,
    val deepMin: Long,
    val remMin: Long,
    val lightMin: Long,
    val awakeMin: Long,
    val quality: Long?,
)

private data class Quadruple<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)
