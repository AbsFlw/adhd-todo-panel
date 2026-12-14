/* Daily-statistics view model: range definitions, column cutting, summary
 * numbers, streaks and column labels/tips. Pure functions over the tally. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var translateFor = TodoApp.i18n.translateFor
  var dayKeyOf = TodoApp.document.dayKeyOf
  var historyOn = TodoApp.document.historyOn
  var historyValue = TodoApp.document.historyValue
  // -------------------------------------------------------- daily statistics --

  /** The windows the statistics view offers, and how wide one column is. */
  var STATS_RANGES = {
    week: { days: 7, unit: 'day' },
    month: { days: 30, unit: 'day' },
    half: { days: 182, unit: 'week' },
    year: { days: 365, unit: 'month' },
  }
  /** The order the range tabs are drawn in, narrowest first. */
  var STATS_ORDER = ['week', 'month', 'half', 'year']
  /** The dictionary entry that names each range. */
  var STATS_LABEL = {
    week: 'rangeWeek',
    month: 'rangeMonth',
    half: 'rangeHalf',
    year: 'rangeYear',
  }
  /** The dictionary entry that says how fine one column is. */
  var STATS_UNIT = { day: 'statsPerDay', week: 'statsPerWeek', month: 'statsPerMonth' }

  /** @param {Date} date @returns {Date} the same local day at midnight. */
  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate())
  }

  /** @param {Date} date @param {number} amount @returns {Date} another local day. */
  function shiftDay(date, amount) {
    var next = startOfDay(date)
    next.setDate(next.getDate() + amount)
    return next
  }

  /** @param {Date} [now] @returns {number} milliseconds until the next local midnight. */
  function msUntilTomorrow(now) {
    var current = now === undefined ? new Date() : now
    var tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1)
    return Math.max(1000, tomorrow.getTime() - current.getTime())
  }

  // ------------------------------------------------------------ daily wrap-up --
  // The wrap-up is written for a day that is over (or within its last
  // minute): at 23:59 local time the scheduler fires for *today*; at any
  // earlier moment the most recent day still lacking a wrap-up is
  // *yesterday*, which is what makes the launch catch-up work — a missed
  // 23:59 (app quit, Mac asleep) is generated for yesterday on the next
  // launch instead of being lost, and a normal morning never summarises a
  // day that has barely started.

  /** The local time of day the wrap-up is generated. */
  var SUMMARY_HOUR = 23
  var SUMMARY_MINUTE = 59

  /** @param {Date} date @returns {Date} that local day at 23:59:00. */
  function summaryTimeOn(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), SUMMARY_HOUR, SUMMARY_MINUTE, 0, 0)
  }

  /** @param {Date} [now] @returns {number} milliseconds until the next local 23:59. */
  function msUntilSummaryTime(now) {
    var current = now === undefined ? new Date() : now
    var target = summaryTimeOn(current)
    if (target.getTime() <= current.getTime()) target = summaryTimeOn(shiftDay(current, 1))
    return Math.max(1000, target.getTime() - current.getTime())
  }

  /**
   * The day whose wrap-up is due right now: today once 23:59 has passed,
   * otherwise yesterday (the catch-up case).
   * @param {Date} [now]
   * @returns {string} YYYY-MM-DD
   */
  function dueSummaryDay(now) {
    var current = now === undefined ? new Date() : now
    if (current.getTime() >= summaryTimeOn(current).getTime()) return dayKeyOf(current)
    return dayKeyOf(shiftDay(current, -1))
  }

  /**
   * The local date a day key names, at 23:59 (end-of-day reading), or null
   * for a malformed key. Constructed from parts so no timezone shift can
   * move it to a neighbouring day.
   * @param {string} key YYYY-MM-DD
   * @returns {Date | null}
   */
  function dateOfDayKey(key) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
    if (match === null) return null
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), SUMMARY_HOUR, SUMMARY_MINUTE, 0, 0)
  }

  /**
   * Experience earned up to and including one day — the tally summed over
   * every day key on or before it. One finished row is one experience
   * point (see awardOf), so this is the level the user stood at when that
   * day ended, even if the wrap-up is only generated the next morning
   * after more work has landed on today.
   * @param {Record<string, number> | undefined} history
   * @param {string} day YYYY-MM-DD
   * @returns {number}
   */
  function xpThroughDay(history, day) {
    var tally = historyValue(history)
    var total = 0
    for (var key in tally) {
      if (!Object.prototype.hasOwnProperty.call(tally, key)) continue
      if (key <= day) total += tally[key]
    }
    return total
  }

  /** @param {Date} start @param {Date} end @returns {number} whole days covered, inclusive. */
  function daysBetween(start, end) {
    return Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / 86400000) + 1
  }

  /** @returns {number} completions recorded from `start` to `end`, both inclusive. */
  function sumDays(tally, start, end) {
    var total = 0
    var cursor = startOfDay(start)
    var last = startOfDay(end)
    var guard = 0
    while (cursor <= last && guard < 800) {
      total += historyOn(tally, dayKeyOf(cursor))
      cursor = shiftDay(cursor, 1)
      guard += 1
    }
    return total
  }

  /**
   * Turn a tally into the columns one range draws.
   *
   * The two short windows get one column per day, so a weekday's rhythm is
   * visible; the long ones group days into weeks and months, because fifty-two
   * hairline bars would say less than twelve readable ones. Each column keeps
   * the day span it covers so the axis and the tooltips can name it precisely.
   * @param {Record<string, number> | undefined} history
   * @param {string} rangeKey
   * @param {Date} [now]
   * @returns {{ key: string, start: Date, end: Date, count: number, unit: string }[]}
   */
  function statsColumns(history, rangeKey, now) {
    var spec = STATS_RANGES[rangeKey] || STATS_RANGES.week
    var tally = historyValue(history)
    var today = startOfDay(now === undefined ? new Date() : now)
    var columns = []
    if (spec.unit === 'month') {
      for (var back = 11; back >= 0; back -= 1) {
        var monthStart = new Date(today.getFullYear(), today.getMonth() - back, 1)
        var monthEnd = new Date(today.getFullYear(), today.getMonth() - back + 1, 0)
        columns.push({
          key: dayKeyOf(monthStart),
          start: monthStart,
          end: monthEnd,
          count: sumDays(tally, monthStart, monthEnd),
          unit: 'month',
        })
      }
      return columns
    }
    if (spec.unit === 'week') {
      var weeks = Math.round(spec.days / 7)
      for (var index = weeks - 1; index >= 0; index -= 1) {
        var weekEnd = shiftDay(today, -index * 7)
        var weekStart = shiftDay(weekEnd, -6)
        columns.push({
          key: dayKeyOf(weekStart),
          start: weekStart,
          end: weekEnd,
          count: sumDays(tally, weekStart, weekEnd),
          unit: 'week',
        })
      }
      return columns
    }
    for (var offset = spec.days - 1; offset >= 0; offset -= 1) {
      var day = shiftDay(today, -offset)
      var key = dayKeyOf(day)
      columns.push({ key: key, start: day, end: day, count: historyOn(tally, key), unit: 'day' })
    }
    return columns
  }

  /**
   * The numbers under the chart, for the columns currently drawn.
   * @param {Record<string, number> | undefined} history
   * @param {{ start: Date, end: Date, count: number }[]} columns
   * @param {Date} [now]
   * @returns {{ total: number, best: number, bestStart: Date | null, average: number, days: number, streak: number }}
   */
  function statsSummary(history, columns, now) {
    var total = 0
    var best = 0
    var bestColumn = null
    for (var i = 0; i < columns.length; i += 1) {
      total += columns[i].count
      if (columns[i].count > best) {
        best = columns[i].count
        bestColumn = columns[i]
      }
    }
    // Only count days that have happened: a month bucket holds the whole
    // month, so dividing by the full calendar span would water the average
    // down with the days still ahead of us.
    var today = startOfDay(now === undefined ? new Date() : now)
    var days = 0
    if (columns.length > 0) {
      var first = columns[0].start
      var last = columns[columns.length - 1].end
      days = daysBetween(first, last > today ? today : last)
    }
    return {
      total: total,
      best: best,
      bestColumn: bestColumn,
      average: days > 0 ? total / days : 0,
      days: days,
      streak: streakOf(history, now),
    }
  }

  /**
   * Consecutive days with at least one completion, counted back from today.
   *
   * A day that is still in progress should not break the run, so an empty
   * today falls back to yesterday before the streak is declared over.
   * @param {Record<string, number> | undefined} history
   * @param {Date} [now]
   * @returns {number}
   */
  function streakOf(history, now) {
    var tally = historyValue(history)
    var cursor = startOfDay(now === undefined ? new Date() : now)
    if (historyOn(tally, dayKeyOf(cursor)) === 0) {
      cursor = shiftDay(cursor, -1)
      if (historyOn(tally, dayKeyOf(cursor)) === 0) return 0
    }
    var streak = 0
    while (historyOn(tally, dayKeyOf(cursor)) > 0 && streak < 4000) {
      streak += 1
      cursor = shiftDay(cursor, -1)
    }
    return streak
  }

  /** @param {string} lang @param {string} key @returns {string[]} a space-separated list from the dictionary. */
  function labelList(lang, key) {
    return translateFor(lang, key).split(' ')
  }

  /** @param {Date} date @param {string[]} months @param {function} t @returns {string} e.g. "12月9日" / "Dec 9". */
  function dayText(date, months, t) {
    return t('dateShort', { month: months[date.getMonth()], day: String(date.getDate()) })
  }

  /**
   * The caption under one column.
   *
   * A seven-day window names its weekdays; a month names every seventh day; a
   * half year only names the months it crosses; a year names its twelve
   * months. Anything else would be unreadable at panel width, so columns that
   * have nothing to say keep an empty label and hold their place in the row.
   * @param {{ start: Date, end: Date, unit: string }} column
   * @param {{ start: Date, end: Date, unit: string } | null} previous
   * @param {{ start: Date, end: Date, unit: string }[]} columns all of them, for the window width
   * @param {number} index
   * @param {string[]} weekdays
   * @param {string[]} months
   * @param {function} t
   * @returns {string}
   */
  function columnLabel(column, previous, columns, index, weekdays, months, t) {
    if (column.unit === 'month') return months[column.start.getMonth()]
    if (column.unit === 'week') {
      // The last column is a trailing seven days rather than a named week, so
      // it says so instead of borrowing a month name it does not belong to.
      if (index === columns.length - 1) return t('statsRecentWeek')
      if (index === 0) return months[column.end.getMonth()]
      if (previous !== null && previous.end.getMonth() !== column.end.getMonth()) {
        return months[column.end.getMonth()]
      }
      return ''
    }
    if (index === columns.length - 1) return t('statsToday')
    // The one-week window can name every one of its seven days.
    if (columns.length === 7) return weekdays[column.start.getDay()]
    // A month of days only has room for a word every week, and the week that
    // lands right next to "today" is dropped rather than written over it.
    var crowded = index > columns.length - 4
    return index % 7 === 0 && !crowded ? dayText(column.start, months, t) : ''
  }

  /**
   * The hover caption for one column, spelled out as a date range and a count.
   * @param {{ start: Date, end: Date, count: number, unit: string }} column
   * @param {string[]} months
   * @param {function} t
   * @returns {string}
   */
  function columnTip(column, months, t) {
    if (column.unit === 'month') {
      return t('statsMonthTip', {
        month: t('monthYear', {
          year: String(column.start.getFullYear()),
          month: months[column.start.getMonth()],
        }),
        n: column.count,
      })
    }
    if (column.unit === 'week') {
      return t('statsSpanTip', {
        from: dayText(column.start, months, t),
        to: dayText(column.end, months, t),
        n: column.count,
      })
    }
    return t('statsDayTip', { date: dayText(column.start, months, t), n: column.count })
  }

  /**
   * The per-day average, at the precision that still says something true.
   *
   * A year of occasional work averages a fraction of a task a day, and one
   * decimal would print that as a flat 0 — which reads as "you did nothing"
   * next to a total of 17. Small averages therefore get two decimals.
   * @param {number} value
   * @returns {string}
   */
  function averageText(value) {
    if (!(value > 0)) return '0'
    if (value >= 10) return String(Math.round(value))
    if (value >= 1) {
      var one = Math.round(value * 10) / 10
      return Number.isInteger(one) ? String(one) : one.toFixed(1)
    }
    var two = Math.round(value * 100) / 100
    return two < 0.01 ? '<0.01' : two.toFixed(2)
  }

  /** @param {number} n @returns {string} a subtask count with a real singular form. */
  function childCountLabel(t, n) {
    return n === 1 ? t('childOne') : t('childCount', { n: n })
  }

  TodoApp.stats = {
    STATS_RANGES: STATS_RANGES,
    STATS_ORDER: STATS_ORDER,
    STATS_LABEL: STATS_LABEL,
    STATS_UNIT: STATS_UNIT,
    startOfDay: startOfDay,
    shiftDay: shiftDay,
    msUntilTomorrow: msUntilTomorrow,
    SUMMARY_HOUR: SUMMARY_HOUR,
    SUMMARY_MINUTE: SUMMARY_MINUTE,
    summaryTimeOn: summaryTimeOn,
    msUntilSummaryTime: msUntilSummaryTime,
    dueSummaryDay: dueSummaryDay,
    dateOfDayKey: dateOfDayKey,
    xpThroughDay: xpThroughDay,
    daysBetween: daysBetween,
    sumDays: sumDays,
    statsColumns: statsColumns,
    statsSummary: statsSummary,
    streakOf: streakOf,
    labelList: labelList,
    dayText: dayText,
    columnLabel: columnLabel,
    columnTip: columnTip,
    averageText: averageText,
    childCountLabel: childCountLabel,
  }
})()
