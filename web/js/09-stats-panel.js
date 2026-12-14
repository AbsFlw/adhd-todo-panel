/* Statistics view components: the chart toggle glyph and StatsPanel. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var h = TodoApp.core.h
  var ChevronGlyph = TodoApp.glyphs.ChevronGlyph
  var STATS_ORDER = TodoApp.stats.STATS_ORDER
  var STATS_LABEL = TodoApp.stats.STATS_LABEL
  var STATS_UNIT = TodoApp.stats.STATS_UNIT
  var STATS_RANGES = TodoApp.stats.STATS_RANGES
  var averageText = TodoApp.stats.averageText
  var columnLabel = TodoApp.stats.columnLabel
  var columnTip = TodoApp.stats.columnTip
  var labelList = TodoApp.stats.labelList
  var statsColumns = TodoApp.stats.statsColumns
  var statsSummary = TodoApp.stats.statsSummary
  var historyDays = TodoApp.document.historyDays
  var historyValue = TodoApp.document.historyValue
  var dailySummariesValue = TodoApp.document.dailySummariesValue
  var dateOfDayKey = TodoApp.stats.dateOfDayKey
  var dayText = TodoApp.stats.dayText
  // ------------------------------------------------------------ statistics --

  /** @param {number} size @returns {import('react').ReactElement} rising bars, for the statistics toggle. */
  function ChartGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M2.4 13.2h11.2' }),
      h('path', { d: 'M4.3 13.2V9.1' }),
      h('path', { d: 'M8 13.2V5.2' }),
      h('path', { d: 'M11.7 13.2V7.3' }),
    )
  }

  /** One of the four numbers under the chart. */
  function StatMetric(props) {
    return h(
      'div',
      { className: 'dtl-statsMetric', 'data-metric-box': props.metric },
      h('dt', { className: 'dtl-statsMetricLabel' }, props.label),
      h(
        'dd',
        {
          className: 'dtl-statsMetricValue',
          'data-metric': props.metric,
          title: props.hint === undefined ? null : props.hint,
        },
        props.value,
      ),
    )
  }

  /**
   * The 23:59 daily wrap-up, at the foot of the statistics view.
   *
   * It lives here and nowhere else by design: no popup interrupts the
   * evening, and no notification chases the user — the reward is waiting
   * in the same place as the chart when they come to look. The newest
   * entry carries its day-end snapshot as chips (finished rows, experience,
   * streak, level); earlier days stay readable below it as a plain diary.
   * A failed generation keeps its error here with a regenerate button —
   * the one place a retry is ever offered, since the scheduler itself
   * only ever tries once per session per day.
   */
  function DailySummarySection(props) {
    var t = props.t
    var months = props.months
    var all = dailySummariesValue(props.summaries)
    // Day keys sort lexicographically, newest first.
    var days = Object.keys(all).sort().reverse()
    var latestDay = days.length > 0 ? days[0] : null
    var latest = latestDay === null ? null : all[latestDay]
    var previousDays = days.slice(1, 8)
    var generatingDay = props.summaryState !== null && props.summaryState !== undefined
      && props.summaryState.phase === 'generating' ? props.summaryState.day : null
    var failed = props.summaryState !== null && props.summaryState !== undefined
      && props.summaryState.phase === 'failed' ? props.summaryState : null
    var dateText = function (day) {
      var date = dateOfDayKey(day)
      return date === null ? day : dayText(date, months, t)
    }
    var regenerateButton = h(
      'button',
      {
        type: 'button',
        className: 'dtl-ghostButton dtl-dailySummaryRegen',
        onClick: props.onRegenerate,
      },
      t('dailySummaryRegenerate'),
    )
    var latestNode = null
    if (latest !== null) {
      var chips = []
      if (latest.count > 0) {
        chips.push(h('span', { key: 'done', className: 'dtl-dailySummaryChip' },
          t('dailySummaryDoneCount', { n: latest.count })))
        chips.push(h('span', { key: 'xp', className: 'dtl-dailySummaryChip' },
          t('xpGain', { n: latest.count })))
      }
      if (latest.streak > 0) {
        chips.push(h('span', { key: 'streak', className: 'dtl-dailySummaryChip' },
          t('statsStreak') + ' ' + t('statsStreakDays', { n: latest.streak })))
      }
      if (latest.level > 0) {
        chips.push(h('span', { key: 'level', className: 'dtl-dailySummaryChip' },
          t('xpLevel', { level: latest.level })))
      }
      if (latest.source === 'local') {
        chips.push(h('span', { key: 'local', className: 'dtl-dailySummaryChip dtl-dailySummaryChipLocal' },
          t('dailySummarySourceLocal')))
      }
      latestNode = h(
        'div',
        {
          className: 'dtl-dailySummaryEntry',
          'data-day': latestDay,
          'data-source': latest.source,
        },
        h(
          'div',
          { className: 'dtl-dailySummaryHead' },
          h('span', { className: 'dtl-dailySummaryDate' }, dateText(latestDay)),
          chips,
        ),
        h('p', { className: 'dtl-dailySummaryText' }, latest.text),
        // A local rest note has nothing to regenerate (the AI is never
        // called for an empty day), and a disabled wrap-up is not
        // re-enabled by a button; regenerating an AI entry replaces it.
        latest.source !== 'local' && props.enabled && generatingDay !== latestDay && props.onRegenerate
          ? regenerateButton
          : null,
      )
    }
    var previousNodes = previousDays.map(function (day) {
      var entry = all[day]
      return h(
        'div',
        {
          key: day,
          className: 'dtl-dailySummaryPrev',
          'data-day': day,
          'data-source': entry.source,
        },
        h(
          'div',
          { className: 'dtl-dailySummaryPrevHead' },
          h('span', { className: 'dtl-dailySummaryDate' }, dateText(day)),
          entry.count > 0
            ? h('span', { className: 'dtl-dailySummaryChip' },
                t('dailySummaryDoneCount', { n: entry.count }))
            : null,
          entry.source === 'local'
            ? h('span', { className: 'dtl-dailySummaryChip dtl-dailySummaryChipLocal' },
                t('dailySummarySourceLocal'))
            : null,
        ),
        h('p', { className: 'dtl-dailySummaryPrevText' }, entry.text),
      )
    })
    return h(
      'section',
      {
        className: 'dtl-dailySummary',
        'aria-label': t('dailySummaryTitle'),
        'data-daily-summary': latestDay === null ? '' : latestDay,
      },
      h(
        'div',
        { className: 'dtl-statsHead' },
        h(
          'h2',
          { className: 'dtl-blockTitle' },
          h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
          h('span', null, t('dailySummaryTitle')),
        ),
        h('span', { className: 'dtl-rule', 'aria-hidden': true }),
      ),
      generatingDay !== null
        ? h(
            'p',
            { className: 'dtl-dailySummaryStatus', role: 'status' },
            h('span', { className: 'dtl-aiSpinner', 'aria-hidden': true }),
            h('span', null, t('dailySummaryGenerating')),
          )
        : null,
      failed !== null
        ? h(
            'div',
            { className: 'dtl-dailySummaryFailed', role: 'alert' },
            h('p', { className: 'dtl-dailySummaryFailedText' },
              t('dailySummaryFailed', { error: failed.error })),
            props.onRegenerate ? regenerateButton : null,
          )
        : null,
      latestNode,
      latest === null && generatingDay === null && failed === null
        ? h(
            'p',
            { className: 'dtl-dailySummaryHint' },
            props.enabled ? t('dailySummaryEmptyHint') : t('dailySummaryDisabledHint'),
          )
        : null,
      previousDays.length > 0
        ? h('p', { className: 'dtl-dailySummaryHistoryTitle' }, t('dailySummaryHistory'))
        : null,
      previousNodes,
    )
  }

  /**
   * The completion statistics view.
   *
   * It replaces the list rather than sitting above it: the panel is a narrow
   * column, and a chart plus a list in the same 380 pixels would leave both
   * cramped. The header stays put, so folding, pinning and coming back are all
   * where they always are.
   */
  function StatsPanel(props) {
    var t = props.t
    var lang = props.lang
    var weekdays = labelList(lang, 'weekdayShort')
    var months = labelList(lang, 'monthShort')
    var columns = statsColumns(props.history, props.range)
    var summary = statsSummary(props.history, columns)
    var peak = summary.best
    var unit = columns.length === 0 ? 'day' : columns[0].unit
    var rangeLabel = t(STATS_LABEL[props.range] || STATS_LABEL.week)
    var bestHint = summary.bestColumn === null ? null : columnTip(summary.bestColumn, months, t)
    // "Nothing yet" and "nothing in this window" are different statements: a
    // week with no work in it says nothing about the six months behind it.
    var emptyCopy = historyDays(historyValue(props.history)) === 0 ? t('statsEmpty') : t('statsEmptyRange')

    return h(
      'div',
      { className: 'dtl-stats', 'data-range': props.range, 'data-unit': unit },
      h(
        'div',
        { className: 'dtl-statsHead' },
        h(
          'h2',
          { className: 'dtl-blockTitle' },
          h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
          h('span', null, t('statsHeading')),
          h('span', { className: 'dtl-count', 'data-total': summary.total }, summary.total),
        ),
        h('span', { className: 'dtl-rule', 'aria-hidden': true }),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-statsBack',
            title: t('statsClose'),
            onClick: props.onClose,
          },
          h(ChevronGlyph, { size: 11 }),
          h('span', null, t('statsBack')),
        ),
      ),
      // A group of pressed buttons rather than a tab widget: this is a filter
      // over one chart, not two panels taking turns, and announcing tabs
      // without a tabpanel would promise a structure that is not there.
      h(
        'div',
        { className: 'dtl-statsTabs', role: 'group', 'aria-label': t('statsOpen') },
        STATS_ORDER.map(function (key) {
          var active = key === props.range
          return h(
            'button',
            {
              key: key,
              type: 'button',
              className: active ? 'dtl-statsTab dtl-statsTabOn' : 'dtl-statsTab',
              'data-range': key,
              'aria-pressed': active,
              onClick: function () { props.onRange(key) },
            },
            t(STATS_LABEL[key]),
          )
        }),
      ),
      h(
        'div',
        { className: 'dtl-statsFigure' },
        h(
          'div',
          { className: 'dtl-statsPlot', 'aria-hidden': 'true' },
          h('span', { className: 'dtl-statsRail dtl-statsRailPeak', 'aria-hidden': true }),
          h('span', { className: 'dtl-statsRail dtl-statsRailHalf', 'aria-hidden': true }),
          h(
            'div',
            { className: 'dtl-statsCols' },
            columns.map(function (column, index) {
              var tip = columnTip(column, months, t)
              var ratio = peak > 0 ? column.count / peak : 0
              // The last bucket is the one being lived in — this month is a
              // third over, the trailing seven days still contain today — so it
              // is hatched: a short bar there means "still counting", not "a bad
              // stretch". A single day needs no such caveat.
              var current = index === columns.length - 1
              var classes = ['dtl-statsCol']
              if (column.count === 0) classes.push('dtl-statsColEmpty')
              if (current && column.unit !== 'day') classes.push('dtl-statsColPartial')
              return h(
                'div',
                {
                  key: column.key,
                  className: classes.join(' '),
                  'data-key': column.key,
                  'data-count': column.count,
                  'data-current': current ? 'true' : null,
                  'data-partial': current && column.unit !== 'day' ? 'true' : null,
                  title: tip,
                },
                h('span', {
                  className: 'dtl-statsBar',
                  style: { height: column.count === 0 ? '0%' : (ratio * 100).toFixed(1) + '%' },
                }),
              )
            }),
          ),
        ),
        h(
          'div',
          { className: 'dtl-statsAxis', 'aria-hidden': 'true' },
          columns.map(function (column, index) {
            return h(
              'span',
              {
                key: column.key,
                className: index === columns.length - 1 ? 'dtl-statsLabel dtl-statsLabelNow' : 'dtl-statsLabel',
              },
              columnLabel(column, index === 0 ? null : columns[index - 1], columns, index, weekdays, months, t),
            )
          }),
        ),
      ),
      h('p', { className: 'dtl-sr' }, t('statsAria', { total: summary.total, range: rangeLabel })),
      summary.total === 0 ? h('p', { className: 'dtl-statsEmpty' }, emptyCopy) : null,
      h(
        'dl',
        { className: 'dtl-statsMetrics' },
        h(StatMetric, { metric: 'total', label: t('statsTotal'), value: String(summary.total) }),
        h(StatMetric, { metric: 'average', label: t('statsAverage'), value: averageText(summary.average) }),
        h(StatMetric, {
          metric: 'best',
          label: unit === 'day' ? t('statsBestDay') : t('statsBest'),
          value: String(summary.best),
          hint: bestHint,
        }),
        h(StatMetric, {
          metric: 'streak',
          label: t('statsStreak'),
          value: t('statsStreakDays', { n: summary.streak }),
        }),
      ),
      h('p', { className: 'dtl-statsNote' }, t(STATS_UNIT[unit] || STATS_UNIT.day)),
      h(DailySummarySection, {
        t: t,
        months: months,
        summaries: props.dailySummaries,
        summaryState: props.dailySummaryState,
        enabled: props.dailySummaryEnabled !== false,
        onRegenerate: props.onRegenerateDailySummary,
      }),
    )
  }

  TodoApp.statsPanel = {
    ChartGlyph: ChartGlyph,
    StatMetric: StatMetric,
    StatsPanel: StatsPanel,
    DailySummarySection: DailySummarySection,
  }
})()
