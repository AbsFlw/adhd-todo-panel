/* Panel component: state, subscriptions, task actions, window drag, and
 * render. Sub-concerns with their own state machines (AI breakdown,
 * nesting drag) live in panel-ai.js / panel-drag.js as factories. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var React = TodoApp.core.React
  var h = TodoApp.core.h
  var SHADOW_PAD = TodoApp.core.SHADOW_PAD
  var SAVE_DELAY = TodoApp.core.SAVE_DELAY
  var FOLDED_DOING_LIMIT = TodoApp.core.FOLDED_DOING_LIMIT
  var translateFor = TodoApp.i18n.translateFor
  var native = TodoApp.bridge.native
  var bridge = TodoApp.bridge.bridge
  var defaultAiSettings = TodoApp.ai.defaultAiSettings
  var normalizeAiSettings = TodoApp.ai.normalizeAiSettings
  var makeId = TodoApp.document.makeId
  var makeNode = TodoApp.document.makeNode
  var emptyDocument = TodoApp.document.emptyDocument
  var documentOf = TodoApp.document.documentOf
  var normalizeState = TodoApp.document.normalizeState
  var isInteractive = TodoApp.document.isInteractive
  var countNodes = TodoApp.document.countNodes
  var countDoing = TodoApp.document.countDoing
  var findFirstDoing = TodoApp.document.findFirstDoing
  var collectDoings = TodoApp.document.collectDoings
  var syncDoing = TodoApp.document.syncDoing
  var parentIds = TodoApp.document.parentIds
  var dropInheritedMarks = TodoApp.document.dropInheritedMarks
  var xpValue = TodoApp.document.xpValue
  var progressOf = TodoApp.document.progressOf
  var rankKey = TodoApp.document.rankKey
  var awardOf = TodoApp.document.awardOf
  var TODAY_MILESTONE_EVERY = TodoApp.document.TODAY_MILESTONE_EVERY
  var comboNext = TodoApp.document.comboNext
  var completionNote = TodoApp.document.completionNote
  var dayKeyOf = TodoApp.document.dayKeyOf
  var historyValue = TodoApp.document.historyValue
  var dailySummariesValue = TodoApp.document.dailySummariesValue
  var latestDailySummaryDay = TodoApp.document.latestDailySummaryDay
  var withDailySummary = TodoApp.document.withDailySummary
  var completedTitlesOnDay = TodoApp.document.completedTitlesOnDay
  var dailyAiChat = TodoApp.ai.aiChat
  var buildDailySummaryMessages = TodoApp.ai.buildDailySummaryMessages
  var parseDailySummary = TodoApp.ai.parseDailySummary
  var msUntilTomorrow = TodoApp.stats.msUntilTomorrow
  var msUntilSummaryTime = TodoApp.stats.msUntilSummaryTime
  var dueSummaryDay = TodoApp.stats.dueSummaryDay
  var dateOfDayKey = TodoApp.stats.dateOfDayKey
  var xpThroughDay = TodoApp.stats.xpThroughDay
  var streakOf = TodoApp.stats.streakOf
  var childCountLabel = TodoApp.stats.childCountLabel
  var findNode = TodoApp.tree.findNode
  var replaceNode = TodoApp.tree.replaceNode
  var setNodeCollapsed = TodoApp.tree.setNodeCollapsed
  var setAllNodesCollapsed = TodoApp.tree.setAllNodesCollapsed
  var collectLeaves = TodoApp.tree.collectLeaves
  var revealAncestors = TodoApp.tree.revealAncestors
  var extractNode = TodoApp.tree.extractNode
  var insertNode = TodoApp.tree.insertNode
  var completeTask = TodoApp.tree.completeTask
  var restoreTask = TodoApp.tree.restoreTask
  var nestBlockReason = TodoApp.tree.nestBlockReason
  var moveNode = TodoApp.tree.moveNode
  var MarkGlyph = TodoApp.glyphs.MarkGlyph
  var CheckGlyph = TodoApp.glyphs.CheckGlyph
  var ChevronGlyph = TodoApp.glyphs.ChevronGlyph
  var GripGlyph = TodoApp.glyphs.GripGlyph
  var DoingGlyph = TodoApp.glyphs.DoingGlyph
  var PinGlyph = TodoApp.glyphs.PinGlyph
  var TaskTree = TodoApp.taskList.TaskTree
  var FlatTaskList = TodoApp.taskList.FlatTaskList
  var ChartGlyph = TodoApp.statsPanel.ChartGlyph
  var StatsPanel = TodoApp.statsPanel.StatsPanel
  var SparkleGlyph = TodoApp.aiPanels.SparkleGlyph
  var AiBreakdownPanel = TodoApp.aiPanels.AiBreakdownPanel
  var AiSettingsPanel = TodoApp.aiPanels.AiSettingsPanel
  var createAiBreakdown = TodoApp.panelAi.createAiBreakdown
  var createTaskDrag = TodoApp.panelDrag.createTaskDrag
  /** The floating todo card, now the whole window. */
  function Panel() {
    var configState = React.useState(native.config)
    var config = configState[0]
    var setConfig = configState[1]
    var systemState = React.useState(window.matchMedia('(prefers-color-scheme: dark)').matches)
    var systemDark = systemState[0]
    var setSystemDark = systemState[1]

    var lang = config.lang === 'en' ? 'en' : 'zh'
    var t = function (key, params) { return translateFor(lang, key, params) }
    var mode = config.theme === 'light' || config.theme === 'dark'
      ? config.theme
      : systemDark ? 'dark' : 'light'
    var pinned = config.pinned !== false

    var dataState = React.useState(emptyDocument)
    var data = dataState[0]
    var setData = dataState[1]
    var phaseState = React.useState('loading')
    var phase = phaseState[0]
    var setPhase = phaseState[1]
    var retryState = React.useState(0)
    var retry = retryState[0]
    var setRetry = retryState[1]
    var saveErrorState = React.useState(false)
    var saveError = saveErrorState[0]
    var setSaveError = saveErrorState[1]
    var draftState = React.useState('')
    var draft = draftState[0]
    var setDraft = draftState[1]
    var addingState = React.useState(null)
    var addingUnder = addingState[0]
    var setAddingUnder = addingState[1]
    var editingState = React.useState(null)
    var editingId = editingState[0]
    var setEditingId = editingState[1]
    var removedState = React.useState(null)
    var removed = removedState[0]
    var setRemoved = removedState[1]
    var draggingState = React.useState(false)
    var dragging = draggingState[0]
    var setDragging = draggingState[1]
    var dragSourceState = React.useState(null)
    var dragSource = dragSourceState[0]
    var setDragSource = dragSourceState[1]
    var dropTargetState = React.useState(null)
    var dropTarget = dropTargetState[0]
    var setDropTarget = dropTargetState[1]
    // The two celebrations: a small "+N EXP" that floats off the bar, and the
    // level-up plate stamped over the card. Both are transient views; the
    // numbers they celebrate live in the document.
    var gainState = React.useState(null)
    var gain = gainState[0]
    var setGain = gainState[1]
    var levelUpState = React.useState(null)
    var levelUp = levelUpState[0]
    var setLevelUp = levelUpState[1]
    var gainSeq = React.useRef(0)
    // The running combo is view state, like the gain pop: it lives only in
    // this panel session, and restoring a task breaks the run.
    var comboRef = React.useRef({ count: 0, lastAt: 0 })
    // The statistics view is a place the panel can go, not a setting: it opens
    // over the list and folds away again, so the panel always comes back up on
    // the work instead of on a chart.
    var statsState = React.useState(false)
    var statsOpen = statsState[0]
    var setStatsOpen = statsState[1]
    var statsRangeState = React.useState('week')
    var statsRange = statsRangeState[0]
    var setStatsRange = statsRangeState[1]
    // Bumped at midnight so the chart re-cuts its window on the new day.
    var statsClockState = React.useState(0)
    var statsClock = statsClockState[0]
    var setStatsClock = statsClockState[1]
    // The 23:59 daily wrap-up: its generation status is view state (the
    // summary itself is document history, shown only in the stats view),
    // and the clock bump re-arms the timer for the next 23:59.
    var dailySummaryStateState = React.useState({ phase: 'idle', day: null, error: '' })
    var dailySummaryStatus = dailySummaryStateState[0]
    var setDailySummaryStatus = dailySummaryStateState[1]
    var summaryClockState = React.useState(0)
    var summaryClock = summaryClockState[0]
    var setSummaryClock = summaryClockState[1]
    // The archive starts folded away: finished rows are history, not to-dos,
    // and a wall of struck-through titles competes with the work still open.
    // It is view state only — the rows stay in the document either way.
    var showCompletedState = React.useState(false)
    var showCompleted = showCompletedState[0]
    var setShowCompleted = showCompletedState[1]
    // How the to-do block is drawn: the tree ('tree', the default — nesting,
    // drag-to-nest, the works) or the flat shortlist of leaves that can be
    // started now ('flat'). View state only, like the archive fold: the
    // document is the same either way, and reopening comes back to the tree.
    var viewModeState = React.useState('tree')
    var viewMode = viewModeState[0]
    var setViewMode = viewModeState[1]
    // AI breakdown sheet state for one task (see AiBreakdownPanel), plus the
    // local-AI settings it runs against. Both are view state: the settings
    // persist through the bridge, the sheet is gone on relaunch.
    var aiState = React.useState(null)
    var ai = aiState[0]
    var setAi = aiState[1]
    var aiSettingsState = React.useState(defaultAiSettings())
    var aiSettings = aiSettingsState[0]
    var setAiSettings = aiSettingsState[1]
    var aiSettingsOpenState = React.useState(false)
    var aiSettingsOpen = aiSettingsOpenState[0]
    var setAiSettingsOpen = aiSettingsOpenState[1]

    var dirty = React.useRef(false)
    var latest = React.useRef(data)
    var cardRef = React.useRef(null)
    var scrollRef = React.useRef(null)
    var undoRef = React.useRef(null)
    var dragRef = React.useRef(null)
    var taskDragRef = React.useRef(null)
    var loadedRef = React.useRef(false)
    var collapseCommand = React.useRef(null)
    var collapseIfIdleCommand = React.useRef(null)
    var lastManualExpandAt = React.useRef(0)
    var aiSettingsCommand = React.useRef(null)
    var aiRequestRef = React.useRef(null)
    var aiSeqRef = React.useRef(0)
    var aiSettingsRef = React.useRef(aiSettings)
    var statsToggleRef = React.useRef(null)
    // Daily wrap-up bookkeeping: which day (if any) is generating now, which
    // day already failed this session (so a busy panel never hammers a dead
    // endpoint — the stats view's regenerate button or the next launch is
    // the retry), whether real AI settings have arrived yet, and the
    // latest generator closure for the timer effect below.
    var dailySummaryInFlightRef = React.useRef(null)
    var dailySummaryFailedDayRef = React.useRef(null)
    var aiSettingsLoadedRef = React.useRef(false)
    var runDailySummaryRef = React.useRef(null)
    /** Where the list was scrolled to when the chart took the floor. */
    var scrollMemory = React.useRef(0)

    latest.current = data
    aiSettingsRef.current = aiSettings

    // Every tree mutation goes through here, so the derived-parent invariant is
    // restored once, after the edit, instead of inside each operation: adding,
    // completing, deleting, undoing, renaming or nesting a task all keep
    // "parent is in progress iff a subtask is" true in the same commit. A task
    // that lost its last subtask gives its inherited mark back first, so the
    // ancestors above it re-derive from a clean tree.
    var commit = React.useCallback(function (updater) {
      dirty.current = true
      setData(function (current) {
        var next = updater(current)
        if (next === current) return current
        var tasks = syncDoing(dropInheritedMarks(next.tasks, parentIds(current.tasks)))
        return tasks === next.tasks ? next : { ...next, tasks: tasks }
      })
    }, [])

    // Native pushes configuration (appearance, pin state, language).
    React.useEffect(function () {
      var stop = native.onConfig(function (next) {
        setConfig({
          theme: next.theme,
          pinned: next.pinned,
          lang: next.lang,
        })
      })
      return stop
    }, [])

    // AI settings arrive from the same store the proxy reads, so the form
    // and the requests can never disagree about which endpoint is live.
    React.useEffect(function () {
      var stop = native.onAISettings(function (value) {
        // Until this first delivery lands, aiSettings still holds the
        // built-in defaults — enough for a form, not enough for the
        // unattended 23:59 call to trust as the user's endpoint.
        aiSettingsLoadedRef.current = true
        setAiSettings(normalizeAiSettings(value))
      })
      bridge.aiSettingsGet()
      return stop
    }, [])

    React.useEffect(function () {
      var media = window.matchMedia('(prefers-color-scheme: dark)')
      var onChange = function (event) { setSystemDark(event.matches) }
      media.addEventListener('change', onChange)
      return function () { media.removeEventListener('change', onChange) }
    }, [])

    // Documents arrive from the native side, not from a fetch.
    React.useEffect(function () {
      var stop = native.onState(function (value) {
        if (loadedRef.current) return
        loadedRef.current = true
        var opened = normalizeState(value)
        // A repair made on load is a real change: write it back so the file on
        // disk obeys the same rule as the screen instead of drifting.
        if (opened.repaired) dirty.current = true
        setData(opened.state)
        setSaveError(false)
        setPhase('ready')
      })
      return stop
    }, [])

    React.useEffect(function () {
      var stop = native.onSaveError(function () {
        dirty.current = true
        setSaveError(true)
      })
      return stop
    }, [])

    // Ask for the document once, and again on every retry.
    React.useEffect(function () {
      loadedRef.current = false
      setPhase('loading')
      bridge.load()
      var timer = window.setTimeout(function () {
        if (loadedRef.current) return
        console.error('[todo-list] load timed out')
        setPhase('error')
      }, 4000)
      return function () { window.clearTimeout(timer) }
    }, [retry])

    // Debounced write, exactly like the plugin's save loop.
    React.useEffect(function () {
      if (!dirty.current) return undefined
      var timer = window.setTimeout(function () {
        dirty.current = false
        try {
          bridge.save(documentOf(latest.current))
        } catch (error) {
          console.error('[todo-list] save failed:', error)
          dirty.current = true
          setSaveError(true)
        }
      }, SAVE_DELAY)
      return function () { window.clearTimeout(timer) }
    }, [data])

    // Flush anything pending when the panel goes away.
    React.useEffect(function () {
      var flush = function () {
        if (!dirty.current) return
        dirty.current = false
        bridge.save(documentOf(latest.current))
      }
      window.addEventListener('pagehide', flush)
      return function () {
        window.removeEventListener('pagehide', flush)
        flush()
      }
    }, [])

    var closeStats = React.useCallback(function () {
      setStatsOpen(false)
      // The button that was pressed disappears with the view, which would drop
      // the caret to <body>. The toggle is in the header and always mounted, so
      // land it there — once now, and once after React has unmounted the view,
      // because a removed focused element hands focus to the document.
      var refocus = function () {
        if (statsToggleRef.current !== null) statsToggleRef.current.focus()
      }
      refocus()
      window.requestAnimationFrame(refocus)
    }, [])

    var toggleStats = React.useCallback(function () {
      if (statsOpen) {
        closeStats()
        return
      }
      // Opening the chart unmounts the list, so remember the scroll offset
      // here and put the list back where it was on the way out.
      if (scrollRef.current !== null) scrollMemory.current = scrollRef.current.scrollTop
      setStatsOpen(true)
    }, [statsOpen, closeStats])

    // Escape backs out of the statistics view, the same key that cancels an
    // inline edit or a drag. Neither of those can be open while the chart is.
    React.useEffect(function () {
      if (!statsOpen) return undefined
      var onKey = function (event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        closeStats()
      }
      window.addEventListener('keydown', onKey)
      return function () { window.removeEventListener('keydown', onKey) }
    }, [statsOpen, closeStats])

    // Escape backs out of the AI sheet/settings too, cancelling any request
    // still in flight. Declared here (before the AI handlers below) through
    // refs and setters, which stay valid across renders.
    React.useEffect(function () {
      if (ai === null && !aiSettingsOpen) return undefined
      var onKey = function (event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        aiSeqRef.current += 1
        if (aiRequestRef.current !== null) {
          try { aiRequestRef.current.cancel() } catch (error) { /* already settled */ }
          aiRequestRef.current = null
        }
        setAi(null)
        setAiSettingsOpen(false)
      }
      window.addEventListener('keydown', onKey)
      return function () { window.removeEventListener('keydown', onKey) }
    }, [ai, aiSettingsOpen])

    // Restore the list's scroll position once it is back on screen.
    React.useLayoutEffect(function () {
      if (statsOpen) return
      var node = scrollRef.current
      if (node !== null && scrollMemory.current > 0) node.scrollTop = scrollMemory.current
    }, [statsOpen])

    // A panel left open across midnight would otherwise keep yesterday's
    // window: re-render once the local day actually turns over.
    React.useEffect(function () {
      if (!statsOpen) return undefined
      var timer = window.setTimeout(function () { setStatsClock(function (value) { return value + 1 }) },
        msUntilTomorrow())
      return function () { window.clearTimeout(timer) }
    }, [statsOpen, statsClock])

    // ------------------------------------------------------ daily wrap-up --
    // One generation at a time, for one due day. `force` (the stats view's
    // regenerate button) replaces an existing entry and clears the
    // session's failed mark; the automatic paths never retry a failure —
    // a dead local model would otherwise be called on every keystroke.
    var runDailySummary = function (day, force) {
      if (typeof day !== 'string' || day === '') return
      if (dailySummaryInFlightRef.current !== null) return
      var snapshot = latest.current
      var existing = dailySummariesValue(snapshot.dailySummaries)[day]
      if (existing !== undefined && !force) return
      if (!force && dailySummaryFailedDayRef.current === day) return
      var settings = aiSettingsRef.current
      if (settings.dailySummaryEnabled === false) return
      var tally = historyValue(snapshot.history)
      var count = tally[day] || 0
      var dayEnd = dateOfDayKey(day)
      var streak = dayEnd === null ? 0 : streakOf(snapshot.history, dayEnd)
      var level = progressOf(xpThroughDay(snapshot.history, day)).level
      var doingTitles = collectDoings(snapshot.tasks, 3).map(function (entry) {
        return entry.trail
          .map(function (node) { return node.title })
          .concat(entry.node.title)
          .join(' › ')
      })
      var storeSummary = function (text, source) {
        dailySummaryFailedDayRef.current = null
        var entry = {
          text: text, at: Date.now(), count: count, streak: streak, level: level, source: source,
        }
        commit(function (current) {
          return { ...current, dailySummaries: withDailySummary(current.dailySummaries, day, entry) }
        })
        setDailySummaryStatus({ phase: 'idle', day: null, error: '' })
      }
      if (count === 0) {
        // No finishes, no AI call: a local rest note is stored instead, so
        // the day still gets an entry (and the scheduler never asks the
        // model to invent accomplishments). In-progress titles are named
        // as already started, never as what is owed.
        var restText = doingTitles.length > 0
          ? t('dailySummaryRestDoing', { titles: doingTitles.join(lang === 'en' ? ', ' : '、') })
          : t('dailySummaryRest')
        storeSummary(restText, 'local')
        return
      }
      var titles = completedTitlesOnDay(snapshot.completed, day, snapshot.completionLog)
      var context = {
        day: day,
        count: count,
        streak: streak,
        level: level,
        titles: titles.slice(0, 40),
        titlesTruncated: titles.length > 40,
        doingTitles: doingTitles,
      }
      dailySummaryInFlightRef.current = day
      setDailySummaryStatus({ phase: 'generating', day: day, error: '' })
      var handle = dailyAiChat(settings, buildDailySummaryMessages(lang, context))
      var fail = function (error) {
        dailySummaryInFlightRef.current = null
        dailySummaryFailedDayRef.current = day
        setDailySummaryStatus({
          phase: 'failed',
          day: day,
          error: String(error !== null && typeof error === 'object' && error.message ? error.message : error),
        })
      }
      handle.promise.then(function (content) {
        if (dailySummaryInFlightRef.current !== day) return
        dailySummaryInFlightRef.current = null
        var text = null
        try {
          text = parseDailySummary(content)
        } catch (error) {
          fail(error)
          return
        }
        storeSummary(text, 'ai')
      }, function (error) {
        if (dailySummaryInFlightRef.current !== day) return
        if (error !== null && typeof error === 'object' && error.name === 'AbortError') {
          dailySummaryInFlightRef.current = null
          setDailySummaryStatus({ phase: 'idle', day: null, error: '' })
          return
        }
        fail(error)
      })
    }
    runDailySummaryRef.current = runDailySummary

    /**
     * The stats view's regenerate button: retry the failed day, or rewrite
     * the newest AI entry. A local rest note is never sent to the model;
     * the button is hidden for those in the view as well.
     */
    var regenerateDailySummary = function () {
      if (aiSettingsRef.current.dailySummaryEnabled === false) return
      if (dailySummaryInFlightRef.current !== null) return
      var failedDay = dailySummaryFailedDayRef.current
      var day = failedDay !== null
        ? failedDay
        : latestDailySummaryDay(latest.current.dailySummaries) || dueSummaryDay(new Date())
      var existing = dailySummariesValue(latest.current.dailySummaries)[day]
      if (existing !== undefined && existing.source === 'local') return
      dailySummaryFailedDayRef.current = null
      runDailySummaryRef.current(day, true)
    }

    // Catch up on load, then arm the next 23:59. The due day is yesterday
    // at any normal launch time (so a missed 23:59 is generated then, once)
    // and today from 23:59 on. The timer recomputes the due day when it
    // fires, so a Mac that slept through 23:59 and wakes late still
    // summarises the day that just ended. Turning the switch off disarms
    // both paths; summaries already stored stay readable in Stats.
    React.useEffect(function () {
      if (phase !== 'ready' || !aiSettingsLoadedRef.current) return undefined
      if (aiSettings.dailySummaryEnabled === false) return undefined
      var due = dueSummaryDay(new Date())
      if (dailySummariesValue(latest.current.dailySummaries)[due] === undefined) {
        runDailySummaryRef.current(due, false)
      }
      var timer = window.setTimeout(function () {
        var day = dueSummaryDay(new Date())
        if (dailySummariesValue(latest.current.dailySummaries)[day] === undefined) {
          runDailySummaryRef.current(day, false)
        }
        setSummaryClock(function (value) { return value + 1 })
      }, msUntilSummaryTime(new Date()))
      return function () { window.clearTimeout(timer) }
    }, [phase, aiSettings, summaryClock])

    React.useEffect(function () {
      if (removed === null) return undefined
      var timer = window.setTimeout(function () { setRemoved(null) }, 9000)
      return function () { window.clearTimeout(timer) }
    }, [removed])

    // Both celebrations retract themselves; neither waits for a click.
    React.useEffect(function () {
      if (gain === null) return undefined
      var timer = window.setTimeout(function () { setGain(null) }, 1200)
      return function () { window.clearTimeout(timer) }
    }, [gain])

    React.useEffect(function () {
      if (levelUp === null) return undefined
      var timer = window.setTimeout(function () { setLevelUp(null) }, 2800)
      return function () { window.clearTimeout(timer) }
    }, [levelUp])

    // The menu bar mirrors the folded state, so report it whenever it changes.
    React.useEffect(function () {
      bridge.collapsed(data.collapsed === true)
    }, [data.collapsed])

    // A plain browser has no native shell to notice attention leaving the
    // panel, so its window losing focus stands in for the outside click the
    // shell watches for. The native build must not listen here as well: its
    // page blurs for things that are not "elsewhere" (the panel's own
    // context menu), and the shell's outside-click/resign-active pair is
    // what decides there.
    React.useEffect(function () {
      if (bridge.native) return undefined
      var onBlur = function () {
        if (collapseIfIdleCommand.current !== null) collapseIfIdleCommand.current()
      }
      window.addEventListener('blur', onBlur)
      return function () { window.removeEventListener('blur', onBlur) }
    }, [])

    // Commands the native menu drives: fold/unfold, and the synchronous
    // document handover used while the app is quitting.
    React.useEffect(function () {
      window.__todo.commands = {
        snapshot: function () {
          var current = latest.current
          return JSON.stringify(documentOf(current))
        },
        toggleCollapse: function () {
          if (collapseCommand.current !== null) collapseCommand.current()
        },
        collapseIfIdle: function () {
          if (collapseIfIdleCommand.current !== null) collapseIfIdleCommand.current()
        },
        // The shell asks where the fold stands when the app comes forward,
        // because a report posted while inactive may never have arrived.
        reportCollapsed: function () {
          bridge.collapsed(latest.current.collapsed === true)
        },
        openAISettings: function () {
          if (aiSettingsCommand.current !== null) aiSettingsCommand.current()
        },
      }
      return function () { window.__todo.commands = null }
    }, [])

    // The window is sized to the card, so report every size change upward.
    React.useLayoutEffect(function () {
      var card = cardRef.current
      if (card === null) return undefined
      var last = ''
      var report = function () {
        var rect = card.getBoundingClientRect()
        var width = Math.ceil(rect.width)
        var height = Math.ceil(rect.height)
        var key = width + 'x' + height
        if (key === last) return
        last = key
        bridge.resize(width + SHADOW_PAD, height + SHADOW_PAD)
      }
      report()
      var observer = new ResizeObserver(report)
      observer.observe(card)
      return function () { observer.disconnect() }
    }, [])

    var pendingCount = countNodes(data.tasks)
    var completedCount = data.completed.length
    var doingCount = countDoing(data.tasks)
    var progress = progressOf(data.xp)
    var ready = phase === 'ready'
    var collapsed = data.collapsed === true

    /** Keep keyboard users inside the panel when an action removes the control they used. */
    var restoreFocus = function (target) {
      window.requestAnimationFrame(function () {
        var active = document.activeElement
        if (active !== null && active !== document.body && active.isConnected) return
        var element = target === 'undo' ? undoRef.current : cardRef.current
        if (element !== null && typeof element.focus === 'function') element.focus()
      })
    }

    var addRoot = function (event) {
      event.preventDefault()
      var title = draft.trim()
      if (title === '') return
      var node = makeNode(title)
      commit(function (current) {
        return { ...current, tasks: current.tasks.concat(node) }
      })
      setDraft('')
      // A new row lands at the end of the list, which may be below the fold:
      // "did that save?" should never need hunting. Scroll it into view and
      // flash it once, then leave it alone.
      window.setTimeout(function () {
        var row = document.querySelector('[data-task-id="' + node.id + '"]')
        if (row === null) return
        if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
        row.classList.add('dtl-flash')
        window.setTimeout(function () { row.classList.remove('dtl-flash') }, 1500)
      }, 0)
    }

    /**
     * Finish a task: archive it, and pay out the experience it is worth.
     *
     * The award is read from the current document before the commit so the
     * "+N EXP" pop and the level-up plate describe what actually happened, no
     * matter how the tree is nested.
     */
    var complete = function (id) {
      setAddingUnder(function (current) { return current === id ? null : current })
      setEditingId(function (current) { return current === id ? null : current })
      var found = findNode(latest.current.tasks, id)
      var note = null
      if (found !== null) {
        var award = awardOf(found.node)
        var before = progressOf(latest.current.xp)
        var after = progressOf(before.xp + award)
        comboRef.current = comboNext(comboRef.current, Date.now())
        gainSeq.current += 1
        setGain({ seq: gainSeq.current, amount: award, combo: comboRef.current.count })
        // The day's tally before this completion decides which extra word, if
        // any, the toast gets — the same rows completeTask is about to credit.
        var todayBefore = historyValue(latest.current.history)[dayKeyOf(new Date())] || 0
        var named = completionNote(todayBefore, award)
        if (named !== null) note = t(named.key, named.n === undefined ? undefined : { n: named.n })
        if (after.level > before.level) setLevelUp({ level: after.level, xp: after.xp })
      }
      commit(function (current) { return { ...current, ...completeTask(current, id) } })
      // Completing is not deleting, but a mis-tap should be just as undoable:
      // the row leaves the open list at once, and where it went is easy to
      // forget — the toast says out loud what happened and offers the way back.
      if (found !== null) setRemoved({ kind: 'restore', id: id, title: found.node.title, note: note })
      restoreFocus('card')
    }

    /** Undo a completion: the task is open again, so its experience comes back off. */
    var restore = function (id) {
      comboRef.current = { count: 0, lastAt: 0 }
      commit(function (current) { return { ...current, ...restoreTask(current, id) } })
    }

    var submitSubtask = function (parentId, title) {
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, parentId, function (node) {
            return {
              ...node,
              collapsed: false,
              children: node.children.concat(makeNode(title)),
            }
          }),
        }
      })
    }

    var rename = function (id, title) {
      setEditingId(null)
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) { return { ...node, title: title } }),
        }
      })
    }

    var removeTask = function (id) {
      var extracted = extractNode(latest.current.tasks, id)
      if (extracted.node === null) return
      setEditingId(function (current) { return current === id ? null : current })
      setAddingUnder(function (current) { return current === id ? null : current })
      commit(function (current) { return { ...current, tasks: extracted.nodes } })
      setRemoved({
        kind: 'pending',
        task: extracted.node,
        parentId: extracted.parentId,
        index: extracted.index,
        title: extracted.node.title,
      })
      restoreFocus('undo')
    }

    var removeCompleted = function (id) {
      var entry = null
      for (var i = 0; i < latest.current.completed.length; i += 1) {
        if (latest.current.completed[i].task.id === id) { entry = latest.current.completed[i]; break }
      }
      if (entry === null) return
      commit(function (current) {
        return {
          ...current,
          completed: current.completed.filter(function (item) { return item !== entry }),
        }
      })
      setRemoved({ kind: 'done', entry: entry, title: entry.task.title })
      restoreFocus('undo')
    }

    var undoRemove = function () {
      if (removed === null) return
      if (removed.kind === 'pending') {
        var task = removed.task
        var parentId = removed.parentId
        var index = removed.index
        commit(function (current) {
          var tasks = insertNode(current.tasks, parentId, index, task)
          // An undo must show the task again, even under a folded ancestor.
          return { ...current, tasks: parentId === null ? tasks : revealAncestors(tasks, task.id) }
        })
      } else if (removed.kind === 'bulk') {
        var entries = removed.entries
        commit(function (current) { return { ...current, completed: entries.concat(current.completed) } })
      } else if (removed.kind === 'move') {
        var move = removed
        commit(function (current) {
          var extracted = extractNode(current.tasks, move.taskId)
          if (extracted.node === null) return current
          var tasks = insertNode(extracted.nodes, move.fromParentId, move.fromIndex, extracted.node)
          return {
            ...current,
            tasks: move.fromParentId === null ? tasks : revealAncestors(tasks, move.taskId),
          }
        })
      } else if (removed.kind === 'aiSteps') {
        var addedIds = removed.ids
        commit(function (current) {
          var tasks = current.tasks
          addedIds.forEach(function (addedId) {
            var extracted = extractNode(tasks, addedId)
            if (extracted.node !== null) tasks = extracted.nodes
          })
          return { ...current, tasks: tasks }
        })
      } else if (removed.kind === 'restore') {
        var restoreId = removed.id
        // Undoing a completion breaks the run the same way restoring does.
        comboRef.current = { count: 0, lastAt: 0 }
        commit(function (current) { return { ...current, ...restoreTask(current, restoreId) } })
      } else {
        var entry = removed.entry
        commit(function (current) { return { ...current, completed: [entry].concat(current.completed) } })
      }
      setRemoved(null)
    }

    var clearCompleted = function () {
      var entries = latest.current.completed
      if (entries.length === 0) return
      commit(function (current) { return { ...current, completed: [] } })
      setRemoved({ kind: 'bulk', entries: entries, count: entries.length })
      restoreFocus('undo')
    }

    var setPanelCollapsed = function (value) {
      // Unfolding through here is always the user's own press (the doing
      // line); the auto-fold below only ever asks for `true`.
      if (value === false) lastManualExpandAt.current = Date.now()
      commit(function (current) {
        return current.collapsed === value ? current : { ...current, collapsed: value }
      })
    }

    var toggleCollapsed = function () {
      if (latest.current.collapsed === true) lastManualExpandAt.current = Date.now()
      commit(function (current) { return { ...current, collapsed: !current.collapsed } })
    }
    collapseCommand.current = toggleCollapsed

    // Attention left the panel (a click in another app, say): fold it out of
    // the way — unless something here would lose work by folding. Renaming
    // and the subtask box hold their text in row-local state that unmounting
    // would discard, an open AI sheet or settings form is mid-thought, and a
    // drag is still deciding where its task lands. The composer draft is
    // panel state, so it survives the fold untouched; so does an open stats
    // view, which is still there when the panel unfolds again.
    var collapseIfIdle = function () {
      if (latest.current.collapsed === true) return
      // An ask landing just after a manual unfold is a stale one — the
      // shell's delayed retry for an evaluation it thought was dropped,
      // whose cancellation report never arrived. Folding now would undo
      // the user's press under their next click. A real click-away a
      // moment later asks again and folds then.
      if (Date.now() - lastManualExpandAt.current < 1000) return
      if (editingId !== null || addingUnder !== null || ai !== null || aiSettingsOpen || dragSource !== null) return
      setPanelCollapsed(true)
    }
    collapseIfIdleCommand.current = collapseIfIdle

    /** Fold or unfold one task's subtasks; only tasks with subtasks carry this state. */
    var toggleNodeCollapsed = function (id) {
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) {
            return node.children.length === 0 ? node : { ...node, collapsed: node.collapsed !== true }
          }),
        }
      })
    }

    /** Fold or unfold every subtree in the to-do block in one press. */
    var setAllCollapsed = function (collapsed) {
      commit(function (current) {
        return { ...current, tasks: setAllNodesCollapsed(current.tasks, collapsed) }
      })
    }

    /** Reveal a task's subtasks without scheduling a save when already open. */
    var expandTask = function (id) {
      var tasks = setNodeCollapsed(latest.current.tasks, id, false)
      if (tasks === latest.current.tasks) return
      commit(function (current) {
        return { ...current, tasks: setNodeCollapsed(current.tasks, id, false) }
      })
    }

    /**
     * Flip one task between "waiting" and "in progress".
     *
     * Only a task without subtasks can be flipped: a task with subtasks mirrors
     * its children, so its mark belongs to them. The button is rendered as a
     * readout for those rows; this guard keeps the keyboard and any direct call
     * from pretending otherwise.
     */
    var toggleDoing = function (id) {
      var found = findNode(latest.current.tasks, id)
      if (found === null || found.node.children.length > 0) return
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) {
            return { ...node, doing: node.doing !== true }
          }),
        }
      })
    }


    // AI breakdown: state machine lives in panel-ai.js; wiring passes this
    // render's refs/setters/snapshots in, exactly as the inline code read them.
    var aiBreakdown = createAiBreakdown({
      aiSeqRef: aiSeqRef, aiRequestRef: aiRequestRef, aiSettingsRef: aiSettingsRef,
      aiSettingsCommand: aiSettingsCommand, setAi: setAi, setAiSettings: setAiSettings, ai: ai, lang: lang, t: t,
      latest: latest, setEditingId: setEditingId, setAddingUnder: setAddingUnder,
      setAiSettingsOpen: setAiSettingsOpen, statsOpen: statsOpen, setStatsOpen: setStatsOpen,
      expandTask: expandTask, commit: commit, setRemoved: setRemoved, restoreFocus: restoreFocus,
    })
    var closeAiBreakdown = aiBreakdown.closeAiBreakdown
    var openAiBreakdown = aiBreakdown.openAiBreakdown
    var openAiSettings = aiBreakdown.openAiSettings
    var saveAiSettings = aiBreakdown.saveAiSettings
    var listAiModels = aiBreakdown.listAiModels
    var setAiAnswer = aiBreakdown.setAiAnswer
    var toggleAiStep = aiBreakdown.toggleAiStep
    var editAiStep = aiBreakdown.editAiStep
    var removeAiStep = aiBreakdown.removeAiStep
    var submitAiAnswers = aiBreakdown.submitAiAnswers
    var skipAiQuestions = aiBreakdown.skipAiQuestions
    var rerunAiBreakdown = aiBreakdown.rerunAiBreakdown
    var applyAiSteps = aiBreakdown.applyAiSteps

    var saveNow = function () {
      if (phase !== 'ready') return
      dirty.current = false
      bridge.save(documentOf(latest.current))
      setSaveError(false)
    }

    // Drag-to-nest: gesture machinery lives in panel-drag.js.
    var startTaskDrag = createTaskDrag({
      latest: latest, setDropTarget: setDropTarget, cardRef: cardRef,
      taskDragRef: taskDragRef, setDragSource: setDragSource, phase: phase,
      editingId: editingId, t: t, scrollRef: scrollRef, commit: commit,
      setRemoved: setRemoved, restoreFocus: restoreFocus,
    }).startTaskDrag

    // Dragging moves the real window, so the gesture reports screen points and
    // the native side keeps the top-left corner under the cursor.
    //
    // The listeners live on the window rather than on the header: a pointer
    // capture left behind by a drag would otherwise swallow every later click
    // in the panel (the header keeps the capture, so only its own buttons work).
    var endDrag = React.useCallback(function () {
      if (dragRef.current === null) return
      dragRef.current = null
      setDragging(false)
      window.removeEventListener('pointermove', dragMoveRef.current)
      window.removeEventListener('pointerup', endDragRef.current)
      window.removeEventListener('pointercancel', endDragRef.current)
      bridge.dragEnd()
    }, [])

    var dragMove = React.useCallback(function (event) {
      var current = dragRef.current
      if (current === null || current.pointerId !== event.pointerId) return
      if (!current.moved) {
        current.moved = true
        setDragging(true)
      }
      bridge.dragMove(event.screenX, event.screenY)
    }, [])

    var dragMoveRef = React.useRef(dragMove)
    var endDragRef = React.useRef(endDrag)
    dragMoveRef.current = dragMove
    endDragRef.current = endDrag

    var onPointerDown = React.useCallback(function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (isInteractive(event.target)) return
      if (dragRef.current !== null) return
      dragRef.current = { pointerId: event.pointerId, moved: false }
      window.addEventListener('pointermove', dragMove)
      window.addEventListener('pointerup', endDrag)
      window.addEventListener('pointercancel', endDrag)
      bridge.dragBegin(event.screenX, event.screenY)
      event.preventDefault()
    }, [dragMove, endDrag])

    // A window that loses focus mid-drag must not stay stuck in drag state.
    React.useEffect(function () {
      var cancel = function () { endDrag() }
      window.addEventListener('blur', cancel)
      document.addEventListener('pointerleave', cancel)
      return function () {
        window.removeEventListener('blur', cancel)
        document.removeEventListener('pointerleave', cancel)
      }
    }, [endDrag])

    var togglePin = function () {
      bridge.togglePin()
    }

    var shared = {
      addingUnder: addingUnder,
      editingId: editingId,
      onComplete: complete,
      onDelete: removeTask,
      onOpenAdd: function (id) {
        expandTask(id)
        setAddingUnder(id)
      },
      onCancelAdd: function () { setAddingUnder(null) },
      onSubmitSubtask: submitSubtask,
      onStartEdit: function (id) { setEditingId(id) },
      onCancelEdit: function () { setEditingId(null) },
      onRename: rename,
      onToggleCollapsed: toggleNodeCollapsed,
      onToggleDoing: toggleDoing,
      onAiBreakdown: openAiBreakdown,
      onTaskDragStart: startTaskDrag,
      dragSourceId: dragSource === null ? null : dragSource.id,
      dropTarget: dropTarget,
    }

    /**
     * Break the focused task down. This used to open its subtask input so
     * the user typed the first small step by hand; it now opens the same AI
     * breakdown sheet every row carries, and the manual input stays one
     * tap away on the row's "+ 子任务" button.
     */
    var splitFocused = function (id) {
      openAiBreakdown(id)
    }

    // The "now" strip: at most one task gets to be the one thing. It names
    // the first task marked in progress — path included, so a subtask still
    // says which piece of work it belongs to — and puts its completion one
    // tap away instead of a hunt through the list. With nothing in progress
    // it goes quiet and only reports the day so far, if there is anything
    // to report; an empty strip would just be more chrome.
    var focused = findFirstDoing(data.tasks)
    // The focused task's path, shared by the "now" strip and the folded
    // chip's doing line: ancestors first, the task itself last.
    var focusedPath = focused === null
      ? null
      : focused.trail
        .map(function (node) { return node.title })
        .concat(focused.node.title)
        .join(' › ')
    // The folded chip's doing lines: at most FOLDED_DOING_LIMIT in-progress
    // tasks, tree order, each with its ancestor path like the strip's.
    var foldedDoings = collectDoings(data.tasks, FOLDED_DOING_LIMIT)
    var foldedPaths = foldedDoings.map(function (entry) {
      return entry.trail
        .map(function (node) { return node.title })
        .concat(entry.node.title)
        .join(' › ')
    })
    // The flat shortlist, recomputed with the tree it points into: the
    // block-head toggle wears its size, so picking the next thing starts
    // from knowing how many things can actually be picked.
    var readyLeaves = collectLeaves(data.tasks)
    var anySubtasks = data.tasks.some(function (node) { return node.children.length > 0 })
    var todayDone = historyValue(data.history)[dayKeyOf(new Date())] || 0
    var nowStrip = null
    if (focused !== null) {
      nowStrip = h(
        'div',
        { key: 'now', className: 'dtl-now' },
        h(
          'div',
          { className: 'dtl-nowText' },
          h('span', { className: 'dtl-nowLabel' }, t('nowLabel')),
          // The strip is one line now (dense.css), so a long path ellipsizes;
          // the tooltip carries the whole of it.
          h('span', { className: 'dtl-nowTitle', title: focusedPath }, focusedPath),
          doingCount > 1
            ? h('span', { className: 'dtl-nowMore' }, t('nowMore', { n: doingCount - 1 }))
            : null,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-nowSplit',
            title: t('aiBreakdown'),
            onClick: function () { splitFocused(focused.node.id) },
          },
          t('nowSplit'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-nowComplete',
            title: t('complete'),
            'aria-label': t('complete') + ': ' + focused.node.title,
            onClick: function () { complete(focused.node.id) },
          },
          h('span', { className: 'dtl-nowCheck', 'aria-hidden': true }, '✓'),
          t('nowComplete'),
        ),
      )
    } else if (todayDone > 0) {
      // One row short of the next named milestone is the only distance worth
      // saying out loud; further from it, the line stays exactly as quiet as
      // it was — encouragement, not a quest tracker.
      var nearGoal = todayDone % TODAY_MILESTONE_EVERY === TODAY_MILESTONE_EVERY - 1
        ? ' ' + t('todayNearGoal', { n: todayDone + 1 })
        : ''
      nowStrip = h(
        'div',
        { key: 'now', className: 'dtl-now dtl-nowCalm' },
        h('span', { className: 'dtl-nowCalmText' }, t('todayDoneCalm', { n: todayDone }) + nearGoal),
      )
    }

    var summaryText = doingCount > 0
      ? t('summaryDoing', { pending: pendingCount, doing: doingCount, done: completedCount })
      : t('summary', { pending: pendingCount, done: completedCount })

    var className = [
      'dtl-card',
      collapsed ? 'dtl-collapsed' : '',
      // Folded with work in flight, the chip widens to a known measure so
      // the doing line below can ellipsize instead of stretching the card
      // to whatever its longest title wants (fold.css).
      collapsed && foldedDoings.length > 0 ? 'dtl-foldCard' : '',
      dragging ? 'dtl-dragging' : '',
      dragSource !== null ? 'dtl-taskDragging' : '',
    ].filter(Boolean).join(' ')

    return h(
      'section',
      {
        ref: cardRef,
        className: className,
        role: 'region',
        tabIndex: -1,
        'aria-label': t('title'),
        'aria-describedby': 'dtl-drag-hint',
        'data-theme': mode,
        // The level is exposed as data so the strip and the level-up plate can
        // style themselves by tier, and so tests can read it without parsing.
        'data-level': progress.level,
        'data-xp': progress.xp,
        'data-view': statsOpen ? 'stats' : viewMode === 'flat' ? 'flat' : 'list',
      },
      h('span', {
        className: 'dtl-probe',
        'aria-hidden': true,
        style: { color: 'var(--dsw-alias-label-primary)' },
      }),
      h(
        'header',
        {
          className: 'dtl-head',
          onPointerDown: onPointerDown,
        },
        h('span', { className: 'dtl-headIcon' }, h(MarkGlyph, { size: 20 })),
        collapsed
          ? [
              // Folded, the badge still says where you stand: the level plate
              // holds the total, the number next to it counts the open tasks.
              h(
                'span',
                {
                  key: 'level',
                  className: 'dtl-headLevel',
                  title: t('xpTitle', { xp: progress.xp }),
                },
                t('xpLevel', { level: progress.level }),
              ),
              h(
                'span',
                { key: 'count', className: 'dtl-headCount', title: summaryText },
                phase === 'ready' ? String(pendingCount) : '…',
              ),
              // Folded, a quiet pulse is the only sign that work is in flight.
              doingCount > 0
                ? h('span', {
                    key: 'doing',
                    className: 'dtl-doingDot',
                    title: t('doingTag'),
                    'aria-hidden': true,
                  })
                : null,
            ]
          : h(
              'span',
              { className: 'dtl-headText' },
              h('span', { className: 'dtl-headTitle' }, t('title')),
              h(
                'span',
                { className: 'dtl-headMeta' },
                phase === 'ready' ? summaryText : phase === 'error' ? t('loadError') : '…',
              ),
            ),
        h('span', { id: 'dtl-drag-hint', className: 'dtl-sr' }, t('dragHint')),
        h(
          'span',
          { className: 'dtl-headActions' },
          h(
            'button',
            {
              type: 'button',
              ref: statsToggleRef,
              className: statsOpen ? 'dtl-iconButton dtl-statsToggle dtl-iconOn' : 'dtl-iconButton dtl-statsToggle',
              // The name stays put so "pressed" means something; the tooltip
              // carries what pressing it will do next.
              title: statsOpen ? t('statsClose') : t('statsOpen'),
              'aria-label': t('statsOpen'),
              'aria-pressed': statsOpen,
              onClick: toggleStats,
            },
            h(ChartGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: aiSettingsOpen ? 'dtl-iconButton dtl-aiSettingsToggle dtl-iconOn' : 'dtl-iconButton dtl-aiSettingsToggle',
              title: t('aiSettings'),
              'aria-label': t('aiSettings'),
              'aria-pressed': aiSettingsOpen,
              onClick: function () {
                if (aiSettingsOpen) setAiSettingsOpen(false)
                else openAiSettings()
              },
            },
            h(SparkleGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: pinned ? 'dtl-iconButton dtl-iconOn' : 'dtl-iconButton',
              title: pinned ? t('pinOn') : t('pinOff'),
              'aria-label': pinned ? t('pinOn') : t('pinOff'),
              'aria-pressed': pinned,
              onClick: togglePin,
            },
            h(PinGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dtl-iconButton',
              'aria-expanded': !collapsed,
              'aria-label': collapsed ? t('expand') : t('collapse'),
              title: collapsed ? t('expand') : t('collapse'),
              onClick: toggleCollapsed,
            },
            h('span', { className: 'dtl-chevron' }, h(ChevronGlyph, { size: 12 })),
          ),
          h(
            'span',
            { className: 'dtl-grip', 'aria-hidden': true, title: t('dragHint') },
            h(GripGlyph, { size: 14 }),
          ),
        ),
      ),
      // Folded, the chip still names the work in hand — up to
      // FOLDED_DOING_LIMIT tasks marked in progress, paths included, the
      // same "now" the expanded panel's strip names. One line each: a long
      // path ellipsizes (the tooltip carries it whole) and any in-progress
      // tasks beyond the limit ride on the last line as a quiet "+N more",
      // not more rows. Pressing a line unfolds the panel, like the
      // header's chevron does; with nothing in progress the chip stays
      // exactly as small as it was.
      collapsed && foldedDoings.length > 0
        ? foldedDoings.map(function (foldedDoing, index) {
            var foldedPath = foldedPaths[index]
            var isLastFolded = index === foldedDoings.length - 1
            return h(
              'button',
              {
                key: foldedDoing.node.id,
                type: 'button',
                className: 'dtl-foldDoing',
                title: foldedPath,
                'aria-label': t('expand') + ': ' + foldedPath,
                'aria-expanded': false,
                onClick: function () { setPanelCollapsed(false) },
              },
              h('span', { className: 'dtl-foldDoingTag' }, t('doingNow')),
              h('span', { className: 'dtl-foldDoingTitle' }, foldedPath),
              isLastFolded && doingCount > foldedDoings.length
                ? h(
                    'span',
                    { className: 'dtl-foldDoingMore' },
                    t('foldMore', { n: doingCount - foldedDoings.length }),
                  )
                : null,
            )
          })
        : null,
      // The experience strip sits right under the header, outside the scrolling
      // list, so the answer to finishing something is always on screen.
      collapsed || phase !== 'ready'
        ? null
        : h(
            'div',
            {
              // While a gain pop is up the fill pulses once (adhd.css); the
              // combo rides along as data so the run is readable without
              // parsing the pop's text.
              className: gain === null ? 'dtl-xp' : 'dtl-xp dtl-xpHot',
              'data-level': progress.level,
              'data-combo': gain === null ? comboRef.current.count : gain.combo,
            },
            h(
              'span',
              { className: 'dtl-xpPlate', title: t('xpTitle', { xp: progress.xp }) },
              t('xpLevel', { level: progress.level }),
            ),
            h('span', { className: 'dtl-xpRank' }, t(rankKey(progress.level))),
            h(
              'span',
              {
                className: 'dtl-xpTrack',
                role: 'progressbar',
                'aria-valuemin': 0,
                'aria-valuemax': progress.need,
                'aria-valuenow': progress.into,
                'aria-valuetext': t('xpAria', {
                  level: progress.level,
                  into: progress.into,
                  need: progress.need,
                }),
                'aria-label': t('xpAria', {
                  level: progress.level,
                  into: progress.into,
                  need: progress.need,
                }),
              },
              h('span', {
                className: 'dtl-xpFill',
                style: { width: (progress.ratio * 100).toFixed(1) + '%' },
              }),
            ),
            // One slot, two contents: the running numbers, or the amount just
            // earned. They hand the space over instead of stacking on top of
            // each other, so the readout is never hidden by its own reward.
            h(
              'span',
              { className: 'dtl-xpSlot' },
              gain === null
                ? h(
                    'span',
                    { className: 'dtl-xpValue' },
                    String(progress.into) + ' / ' + String(progress.need),
                  )
                : h(
                    // Keyed per completion, so the pop replays mid-streak.
                    'span',
                    { key: gain.seq, className: 'dtl-xpGain', 'aria-hidden': true },
                    t('xpGain', { n: gain.amount })
                      + (gain.combo >= 2 ? ' ' + t('comboSuffix', { n: gain.combo }) : ''),
                  ),
            ),
          ),
      collapsed
        ? null
        : h(
            'div',
            { className: 'dtl-body' },
            saveError
              ? h(
                  'div',
                  { className: 'dtl-warn', role: 'status' },
                  h('span', null, t('saveError')),
                  h('button', { type: 'button', className: 'dtl-link', onClick: saveNow }, t('retry')),
                )
              : null,
            phase === 'loading'
              ? h('p', { className: 'dtl-loading' }, t('loading'))
              : phase === 'error'
                ? h(
                    'div',
                    { className: 'dtl-loadError', role: 'status' },
                    h('span', null, t('loadError')),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dtl-link',
                        onClick: function () { setRetry(function (value) { return value + 1 }) },
                      },
                      t('retry'),
                    ),
                  )
                : statsOpen
                  ? h(StatsPanel, {
                      t: t,
                      lang: lang,
                      history: data.history,
                      range: statsRange,
                      onRange: setStatsRange,
                      onClose: closeStats,
                      dailySummaries: data.dailySummaries,
                      dailySummaryState: dailySummaryStatus,
                      dailySummaryEnabled: aiSettings.dailySummaryEnabled !== false,
                      onRegenerateDailySummary: regenerateDailySummary,
                    })
                  : [
                    h(
                      'form',
                      { key: 'composer', className: 'dtl-form', onSubmit: addRoot },
                      h('input', {
                        className: 'dtl-input',
                        value: draft,
                        placeholder: t('addPlaceholder'),
                        'aria-label': t('addPlaceholder'),
                        onChange: function (event) { setDraft(event.target.value) },
                      }),
                      h(
                        'button',
                        { type: 'submit', className: 'dtl-primary', disabled: draft.trim() === '' },
                        h('span', null, t('add')),
                      ),
                    ),
                    nowStrip,
                    aiSettingsOpen
                      ? h(AiSettingsPanel, {
                          key: 'ai-settings',
                          t: t,
                          settings: aiSettings,
                          onSave: saveAiSettings,
                          onClose: function () { setAiSettingsOpen(false) },
                          onListModels: listAiModels,
                        })
                      : ai !== null
                        ? h(AiBreakdownPanel, {
                            key: 'ai-' + ai.phase + '-' + ai.taskId,
                            t: t,
                            ai: ai,
                            onClose: closeAiBreakdown,
                            onAnswer: setAiAnswer,
                            onSubmitAnswers: submitAiAnswers,
                            onSkipQuestions: skipAiQuestions,
                            onToggleStep: toggleAiStep,
                            onEditStep: editAiStep,
                            onRemoveStep: removeAiStep,
                            onApply: applyAiSteps,
                            onRetry: rerunAiBreakdown,
                            onRegenerate: rerunAiBreakdown,
                          })
                        : null,
                    h(
                      'div',
                      { key: 'scroll', className: 'dtl-scroll', ref: scrollRef },
                      h(
                        'section',
                        { className: 'dtl-block' },
                        h(
                          'div',
                          {
                            className: [
                              'dtl-blockHead',
                              dragSource !== null ? 'dtl-blockHeadZone' : '',
                              dropTarget !== null && dropTarget.kind === 'root' && dropTarget.valid
                                ? 'dtl-blockHeadDrop'
                                : '',
                            ].filter(Boolean).join(' '),
                            'data-drop-root': '',
                          },
                          h(
                            'h2',
                            { className: 'dtl-blockTitle' },
                            h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
                            h('span', null, t('todoHeading')),
                            h('span', { className: 'dtl-count' }, pendingCount),
                          ),
                          h('span', { className: 'dtl-rule', 'aria-hidden': true }),
                          dragSource !== null
                            ? h(
                                'span',
                                { className: 'dtl-dropHint', 'aria-hidden': true },
                                t('moveToRootHint'),
                              )
                            : null,
                          // View switch for the whole block: the tree, or the
                          // flat shortlist of leaves that can be started now.
                          // Fold/unfold-everything only means something in the
                          // tree, so it comes and goes with that view.
                          h(
                            'button',
                            {
                              type: 'button',
                              className: viewMode === 'tree' ? 'dtl-viewToggle dtl-viewToggleOn' : 'dtl-viewToggle',
                              'data-view-mode': 'tree',
                              'aria-pressed': viewMode === 'tree',
                              onClick: function () { setViewMode('tree') },
                            },
                            t('viewTree'),
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: viewMode === 'flat' ? 'dtl-viewToggle dtl-viewToggleOn' : 'dtl-viewToggle',
                              'data-view-mode': 'flat',
                              'aria-pressed': viewMode === 'flat',
                              title: t('viewFlatHint'),
                              onClick: function () { setViewMode('flat') },
                            },
                            t('viewFlat', { n: readyLeaves.length }),
                          ),
                          viewMode === 'tree' && anySubtasks
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dtl-expandToggle',
                                  'data-expand-all': '',
                                  onClick: function () { setAllCollapsed(false) },
                                },
                                t('expandAll'),
                              )
                            : null,
                          viewMode === 'tree' && anySubtasks
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dtl-expandToggle',
                                  'data-collapse-all': '',
                                  onClick: function () { setAllCollapsed(true) },
                                },
                                t('collapseAll'),
                              )
                            : null,
                        ),
                        data.tasks.length === 0
                          ? h('p', { className: 'dtl-empty' }, t('emptyTodo'))
                          : viewMode === 'flat'
                            ? h(FlatTaskList, { leaves: readyLeaves, t: t, shared: shared })
                            : h(TaskTree, { nodes: data.tasks, depth: 0, t: t, shared: shared }),
                      ),
                      h(
                        'section',
                        { className: showCompleted ? 'dtl-block' : 'dtl-block dtl-doneCollapsed' },
                        h(
                          'div',
                          { className: 'dtl-blockHead' },
                          h(
                            'h2',
                            { className: 'dtl-blockTitle' },
                            h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
                            h('span', null, t('completedHeading')),
                            h('span', { className: 'dtl-count' }, completedCount),
                          ),
                          h('span', { className: 'dtl-rule', 'aria-hidden': true }),
                          data.completed.length > 0
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dtl-doneToggle',
                                  'aria-expanded': showCompleted,
                                  onClick: function () { setShowCompleted(!showCompleted) },
                                },
                                showCompleted ? t('hideCompleted') : t('showCompleted'),
                              )
                            : null,
                          data.completed.length > 0
                            ? h(
                                'button',
                                { type: 'button', className: 'dtl-clear', onClick: clearCompleted },
                                t('clearCompleted'),
                              )
                            : null,
                        ),
                        data.completed.length === 0
                          ? h('p', { className: 'dtl-empty dtl-emptyQuiet' }, t('emptyCompleted'))
                          : h(
                              'ul',
                              { role: 'list', className: 'dtl-list dtl-doneList' },
                              data.completed.map(function (entry) {
                                var meta = []
                                if (entry.path.length > 0) meta.push(entry.path.join(' / '))
                                var children = countNodes(entry.task.children)
                                if (children > 0) meta.push(childCountLabel(t, children))
                                return h(
                                  'li',
                                  // The archive rows carry their id too, so a
                                  // restore or a delete can name the exact entry.
                                  { key: entry.task.id, className: 'dtl-item', 'data-task-id': entry.task.id },
                                  h(
                                    'div',
                                    { className: 'dtl-row dtl-doneRow' },
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'dtl-check dtl-checkOn',
                                        role: 'checkbox',
                                        'aria-checked': true,
                                        'aria-label': t('restore') + ': ' + entry.task.title,
                                        title: t('restore'),
                                        onClick: function () { restore(entry.task.id) },
                                      },
                                      h('span', { className: 'dtl-checkGlyph' }, h(CheckGlyph, { size: 14 })),
                                    ),
                                    h(
                                      'div',
                                      { className: 'dtl-bodyCol' },
                                      h('span', { className: 'dtl-title dtl-doneTitle' }, entry.task.title),
                                      meta.length > 0 ? h('span', { className: 'dtl-sub' }, meta.join(' · ')) : null,
                                      h(
                                        'div',
                                        { className: 'dtl-actions' },
                                        h(
                                          'button',
                                          {
                                            type: 'button',
                                            className: 'dtl-action dtl-actionDanger',
                                            title: t('delete'),
                                            'aria-label': t('delete'),
                                            onClick: function () { removeCompleted(entry.task.id) },
                                          },
                                          h('span', { className: 'dtl-actionLabel' }, t('delete')),
                                        ),
                                      ),
                                    ),
                                  ),
                                )
                              }),
                            ),
                      ),
                    ),
                    removed === null
                      ? null
                      : h(
                          'div',
                          { key: 'undo', className: 'dtl-undo', role: 'status' },
                          h(
                            'span',
                            { className: 'dtl-undoText' },
                            removed.kind === 'bulk'
                              ? t('cleared', { n: removed.count })
                              : removed.kind === 'aiSteps'
                                ? t('aiAdded', { n: removed.count, title: removed.title })
                              : removed.kind === 'restore'
                                ? t('completedToast', { title: removed.title })
                                  + (typeof removed.note === 'string' && removed.note !== ''
                                    ? ' · ' + removed.note
                                    : '')
                              : removed.kind === 'move'
                                ? removed.targetTitle === null
                                  ? t('movedRoot', { title: removed.title })
                                  : t('moved', { title: removed.title, target: removed.targetTitle })
                                : t('deleted', { title: removed.title }),
                          ),
                          h(
                            'button',
                            { ref: undoRef, type: 'button', className: 'dtl-undoButton', onClick: undoRemove },
                            t('undo'),
                          ),
                        ),
                  ],
          ),
      // Stamped over the card for a couple of seconds when a level is reached.
      // It never takes the pointer: the list underneath stays usable.
      levelUp === null
        ? null
        : h(
            'div',
            { className: 'dtl-levelUp', 'aria-live': 'polite' },
            h('span', { className: 'dtl-sr' }, t('levelUpAria', {
              level: levelUp.level,
              rank: t(rankKey(levelUp.level)),
            })),
            h('span', { className: 'dtl-levelUpBurst', 'aria-hidden': true }),
            h('span', { className: 'dtl-levelUpText', 'aria-hidden': true }, t('levelUp')),
            h(
              'span',
              { className: 'dtl-levelUpMeta', 'aria-hidden': true },
              t('xpLevel', { level: levelUp.level }) + ' · ' + t(rankKey(levelUp.level)),
            ),
          ),
    )
  }

  TodoApp.panel = {
    Panel: Panel,
  }
})()
