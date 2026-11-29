package com.trainingcoach.healthsync

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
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
    /** True when the day carries at least one Health Connect value (empty days are skipped for table and sync). */
    fun hasData(): Boolean = weightKg != null || bodyFatPct != null || kcal != null || proteinG != null ||
        carbsG != null || fatG != null || steps != null || sleepMinutes != null || sleepDeepMin != null ||
        sleepRemMin != null || sleepLightMin != null || sleepAwakeMin != null || sleepQuality != null
}

/**
 * Reads the Health Connect records the app has permission for and aggregates them per local day using batch queries.
 * Sleep is attributed to the morning it ends: window = previous day 18:00 → day 15:00 local.
 */
class HealthRepository(context: Context) {
    private val client by lazy { HealthConnectClient.getOrCreate(context) }
    private val zone: ZoneId = ZoneId.systemDefault()

    /**
     * Reads all Health Connect records across the [since]..[until] window in 5 batch queries
     * instead of day-by-day looping, returning days sorted ascending.
     */
    suspend fun readDays(since: Instant, until: Instant): List<DayData> {
        val firstDay = since.atZone(zone).toLocalDate()
        val lastDay = until.atZone(zone).toLocalDate()

        // Batch read all records across the full time window
        val weightMap = readAllWeights(since, until)
        val bodyFatMap = readAllBodyFat(since, until)
        val nutritionMap = readAllNutrition(since, until)
        val stepsMap = readAllSteps(since, until)
        val sleepMap = readAllSleep(since.minus(Duration.ofHours(12)), until)

        val out = mutableListOf<DayData>()
        var day = firstDay
        while (!day.isAfter(lastDay)) {
            val weight = weightMap[day]
            val bodyFat = bodyFatMap[day]
            val nutrition = nutritionMap[day]
            val steps = stepsMap[day]
            val sleep = sleepMap[day]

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

    private suspend fun readAllWeights(since: Instant, until: Instant): Map<LocalDate, Double> = try {
        val records = client.readRecords(ReadRecordsRequest(WeightRecord::class, TimeRangeFilter.between(since, until))).records
        records.groupBy { it.time.atZone(zone).toLocalDate() }
            .mapValues { (_, dayRecords) -> dayRecords.maxByOrNull { it.time }!!.weight.inKilograms }
    } catch (e: Exception) { emptyMap() }

    private suspend fun readAllBodyFat(since: Instant, until: Instant): Map<LocalDate, Double> = try {
        val records = client.readRecords(ReadRecordsRequest(BodyFatRecord::class, TimeRangeFilter.between(since, until))).records
        records.groupBy { it.time.atZone(zone).toLocalDate() }
            .mapValues { (_, dayRecords) -> sanitizeBodyFat(dayRecords.maxByOrNull { it.time }!!.percentage.value) }
    } catch (e: Exception) { emptyMap() }

    private fun sanitizeBodyFat(raw: Double): Double = when {
        raw <= 1.0 -> raw * 100.0
        raw >= 100.0 -> raw / 100.0
        else -> raw
    }

    private suspend fun readAllNutrition(since: Instant, until: Instant): Map<LocalDate, Quadruple<Long, Double, Double, Double>> = try {
        val records = client.readRecords(ReadRecordsRequest(NutritionRecord::class, TimeRangeFilter.between(since, until))).records
        if (records.isEmpty()) emptyMap()
        else {
            val byDay = records.groupBy { it.startTime.atZone(zone).toLocalDate() }

            byDay.mapValues { (_, dayRecords) ->
                val byPackage = dayRecords.groupBy { it.metadata.dataOrigin.packageName }
                val packageTotals = byPackage.map { (_, pkgRecords) ->
                    // 0 = MEAL_TYPE_UNKNOWN (daily summary records), 1..5 = explicit meals (Breakfast, Lunch, Dinner, Snack)
                    val explicitMeals = pkgRecords.filter { it.mealType != 0 }

                    if (explicitMeals.isNotEmpty()) {
                        // Deduplicate explicit meals by mealType + kcal to prevent double counting duplicated meal syncs
                        val uniqueMeals = explicitMeals.distinctBy {
                            Pair(it.mealType, it.energy?.inKilocalories ?: 0.0)
                        }
                        var kcal = 0.0; var protein = 0.0; var carbs = 0.0; var fat = 0.0
                        for (r in uniqueMeals) {
                            kcal += r.energy?.inKilocalories ?: 0.0
                            protein += r.protein?.inGrams ?: 0.0
                            carbs += r.totalCarbohydrate?.inGrams ?: 0.0
                            fat += r.totalFat?.inGrams ?: 0.0
                        }
                        Quadruple(kcal, protein, carbs, fat)
                    } else {
                        // No explicit meal types: take the single record with max calories for the day (e.g. daily summary)
                        val maxRecord = pkgRecords.maxByOrNull { it.energy?.inKilocalories ?: 0.0 }
                        Quadruple(
                            maxRecord?.energy?.inKilocalories ?: 0.0,
                            maxRecord?.protein?.inGrams ?: 0.0,
                            maxRecord?.totalCarbohydrate?.inGrams ?: 0.0,
                            maxRecord?.totalFat?.inGrams ?: 0.0
                        )
                    }
                }

                val best = packageTotals.maxByOrNull { it.first }
                if (best != null && best.first > 0) {
                    Quadruple(best.first.roundToLong(), best.second, best.third, best.fourth)
                } else {
                    Quadruple(0L, 0.0, 0.0, 0.0)
                }
            }.filterValues { it.first > 0 }
        }
    } catch (e: Exception) { emptyMap() }

    private suspend fun readAllSteps(since: Instant, until: Instant): Map<LocalDate, Long> = try {
        val records = client.readRecords(ReadRecordsRequest(StepsRecord::class, TimeRangeFilter.between(since, until))).records
        records.groupBy { it.startTime.atZone(zone).toLocalDate() }
            .mapValues { (_, dayRecords) -> dayRecords.sumOf { it.count } }
    } catch (e: Exception) { emptyMap() }

    private suspend fun readAllSleep(since: Instant, until: Instant): Map<LocalDate, SleepAgg> = try {
        val records = client.readRecords(ReadRecordsRequest(SleepSessionRecord::class, TimeRangeFilter.between(since, until))).records
        if (records.isEmpty()) emptyMap()
        else {
            val byDay = records.groupBy { session ->
                val endZdt = session.endTime.atZone(zone)
                if (endZdt.hour < 15) endZdt.toLocalDate() else endZdt.toLocalDate().plusDays(1)
            }

            byDay.mapValues { (day, dayRecords) ->
                val dayStart = day.minusDays(1).atTime(18, 0).atZone(zone).toInstant()
                val dayEnd = day.atTime(15, 0).atZone(zone).toInstant()

                val intervals = dayRecords
                    .map { maxOf(it.startTime, dayStart) to minOf(it.endTime, dayEnd) }
                    .filter { it.second.isAfter(it.first) }
                    .sortedBy { it.first }

                if (intervals.isEmpty()) return@mapValues SleepAgg(0, 0, 0, 0, 0, null)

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
                for (r in dayRecords) {
                    for (st in r.stages) {
                        val s = maxOf(st.startTime, dayStart)
                        val e = minOf(st.endTime, dayEnd)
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
        }
    } catch (e: Exception) { emptyMap() }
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
