/* Panel concern: AI breakdown orchestration (extracted from Panel). */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var findNode = TodoApp.tree.findNode
  var replaceNode = TodoApp.tree.replaceNode
  var makeNode = TodoApp.document.makeNode
  var aiChat = TodoApp.ai.aiChat
  var aiModels = TodoApp.ai.aiModels
  var buildAiMessages = TodoApp.ai.buildAiMessages
  var parseAiBreakdown = TodoApp.ai.parseAiBreakdown
  var normalizeAiSettings = TodoApp.ai.normalizeAiSettings
  var bridge = TodoApp.bridge.bridge
  /**
   * The AI-breakdown state machine, as a factory over the panel's state
   * refs/setters (ctx), recreated per render like the handler closures it
   * replaces. One request round at a time, keyed by aiSeqRef so late
   * replies after close/replace are dropped.
   */
  function createAiBreakdown(ctx) {
    var setAiSettings = ctx.setAiSettings
    var aiSeqRef = ctx.aiSeqRef
    var aiRequestRef = ctx.aiRequestRef
    var aiSettingsRef = ctx.aiSettingsRef
    var aiSettingsCommand = ctx.aiSettingsCommand
    var setAi = ctx.setAi
    var ai = ctx.ai
    var lang = ctx.lang
    var t = ctx.t
    var latest = ctx.latest
    var setEditingId = ctx.setEditingId
    var setAddingUnder = ctx.setAddingUnder
    var setAiSettingsOpen = ctx.setAiSettingsOpen
    var statsOpen = ctx.statsOpen
    var setStatsOpen = ctx.setStatsOpen
    var expandTask = ctx.expandTask
    var commit = ctx.commit
    var setRemoved = ctx.setRemoved
    var restoreFocus = ctx.restoreFocus

  // ------------------------------------------------------------ AI split --
  // The sheet is a small state machine over one request at a time: opening
  // it (or answering its questions) starts a round keyed by a sequence
  // number, so a late reply after the sheet closed — or after a newer
  // round replaced it — is dropped instead of reopening stale steps.

  var closeAiBreakdown = function () {
    aiSeqRef.current += 1
    if (aiRequestRef.current !== null) {
      try { aiRequestRef.current.cancel() } catch (error) { /* already settled */ }
      aiRequestRef.current = null
    }
    setAi(null)
  }

  var runAiBreakdown = function (snapshot, answers, force) {
    if (aiRequestRef.current !== null) {
      try { aiRequestRef.current.cancel() } catch (error) { /* already settled */ }
      aiRequestRef.current = null
    }
    aiSeqRef.current += 1
    var seq = aiSeqRef.current
    setAi({
      ...snapshot,
      phase: 'loading',
      error: '',
      lastAnswers: answers,
      lastForce: force,
    })
    var handle = aiChat(aiSettingsRef.current, buildAiMessages(lang, snapshot, answers, force))
    aiRequestRef.current = handle
    handle.promise.then(function (content) {
      if (aiSeqRef.current !== seq) return
      aiRequestRef.current = null
      var parsed = null
      try {
        parsed = parseAiBreakdown(content)
      } catch (error) {
        setAi(function (prev) {
          return prev === null ? prev : { ...prev, phase: 'error', error: String(error.message || error) }
        })
        return
      }
      if (parsed.type === 'needs_info' && !force) {
        setAi(function (prev) {
          return prev === null ? prev : {
            ...prev,
            phase: 'questions',
            questions: parsed.questions,
            answers: parsed.questions.map(function () { return '' }),
            error: '',
          }
        })
        return
      }
      var existingLower = snapshot.existingChildren.map(function (title) { return title.toLowerCase() })
      var steps = []
      parsed.steps.forEach(function (step) {
        if (existingLower.indexOf(step.title.toLowerCase()) === -1) {
          steps.push({ title: step.title, minutes: step.minutes, selected: true })
        }
      })
      if (steps.length === 0) {
        setAi(function (prev) {
          return prev === null ? prev : { ...prev, phase: 'error', error: t('aiErrorEmpty') }
        })
        return
      }
      setAi(function (prev) {
        return prev === null ? prev : { ...prev, phase: 'steps', steps: steps, error: '' }
      })
    }, function (error) {
      if (aiSeqRef.current !== seq) return
      aiRequestRef.current = null
      if (error !== null && typeof error === 'object' && error.name === 'AbortError') return
      setAi(function (prev) {
        return prev === null ? prev : {
          ...prev,
          phase: 'error',
          error: String(error !== null && typeof error === 'object' && error.message ? error.message : error),
        }
      })
    })
  }

  /** The sheet's task context as a fresh snapshot, for the next round. */
  var aiSnapshot = function () {
    if (ai === null) return null
    return {
      taskId: ai.taskId,
      taskTitle: ai.taskTitle,
      pathLabel: ai.pathLabel,
      existingChildren: ai.existingChildren,
      questions: ai.questions,
      answers: ai.answers,
      steps: ai.steps,
    }
  }

  var openAiBreakdown = function (id) {
    var found = findNode(latest.current.tasks, id)
    if (found === null) return
    setEditingId(null)
    setAddingUnder(null)
    setAiSettingsOpen(false)
    if (statsOpen) setStatsOpen(false)
    expandTask(id)
    var snapshot = {
      taskId: id,
      taskTitle: found.node.title,
      pathLabel: found.trail.map(function (node) { return node.title }).concat(found.node.title).join(' › '),
      existingChildren: found.node.children.map(function (child) { return child.title }),
      questions: [],
      answers: [],
      steps: [],
    }
    window.setTimeout(function () {
      var row = document.querySelector('[data-task-id="' + id + '"]')
      if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' })
    }, 0)
    runAiBreakdown(snapshot, null, false)
  }

  var openAiSettings = function () {
    closeAiBreakdown()
    setAiSettingsOpen(true)
  }
  aiSettingsCommand.current = openAiSettings

  var saveAiSettings = function (settings) {
    var normalized = normalizeAiSettings(settings)
    aiSettingsRef.current = normalized
    setAiSettings(normalized)
    bridge.aiSettingsSave(normalized)
    setAiSettingsOpen(false)
  }

  /** Model listing for the settings test button; a request of its own. */
  var listAiModels = function (settings) {
    return aiModels(settings).promise
  }

  var setAiAnswer = function (index, value) {
    setAi(function (prev) {
      if (prev === null) return prev
      var answers = prev.answers.slice()
      answers[index] = value
      return { ...prev, answers: answers }
    })
  }

  var toggleAiStep = function (index, selected) {
    setAi(function (prev) {
      if (prev === null) return prev
      var steps = prev.steps.slice()
      steps[index] = { ...steps[index], selected: selected }
      return { ...prev, steps: steps }
    })
  }

  var editAiStep = function (index, title) {
    setAi(function (prev) {
      if (prev === null) return prev
      var steps = prev.steps.slice()
      steps[index] = { ...steps[index], title: title }
      return { ...prev, steps: steps }
    })
  }

  var removeAiStep = function (index) {
    setAi(function (prev) {
      if (prev === null) return prev
      var steps = prev.steps.slice()
      steps.splice(index, 1)
      return { ...prev, steps: steps }
    })
  }

  /** Second round with the typed/picked answers; the model must split now. */
  var submitAiAnswers = function () {
    var snapshot = aiSnapshot()
    if (snapshot === null) return
    var pairs = snapshot.questions.map(function (entry, index) {
      return { question: entry.question, answer: String(snapshot.answers[index] || '').trim() }
    })
    runAiBreakdown(snapshot, pairs, true)
  }

  /** Second round without answers: the model must split as-is. */
  var skipAiQuestions = function () {
    var snapshot = aiSnapshot()
    if (snapshot === null) return
    var pairs = snapshot.questions.map(function (entry) {
      return { question: entry.question, answer: '' }
    })
    runAiBreakdown(snapshot, pairs, true)
  }

  /** Re-run the sheet's last round as it was (retry after an error, regenerate a split). */
  var rerunAiBreakdown = function () {
    var snapshot = aiSnapshot()
    if (snapshot === null) return
    runAiBreakdown(snapshot, ai.lastAnswers || null, ai.lastForce === true)
  }

  /**
   * Land the previewed steps as subtasks. Titles are re-checked against
   * the live children (the list stays usable under the sheet), deduped,
   * then appended in one commit with an undo offer — the same way a
   * hand-added subtask lands, just several at once.
   */
  var applyAiSteps = function () {
    if (ai === null) return
    var found = findNode(latest.current.tasks, ai.taskId)
    if (found === null) { closeAiBreakdown(); return }
    var existingLower = found.node.children.map(function (child) { return child.title.toLowerCase() })
    var seen = {}
    var nodes = []
    ai.steps.forEach(function (step) {
      var title = step.title.trim()
      var key = title.toLowerCase()
      if (title === '' || !step.selected || seen[key] === true || existingLower.indexOf(key) !== -1) return
      seen[key] = true
      nodes.push(makeNode(title))
    })
    if (nodes.length === 0) return
    var taskId = ai.taskId
    var taskTitle = ai.taskTitle
    commit(function (current) {
      return {
        ...current,
        tasks: replaceNode(current.tasks, taskId, function (node) {
          return { ...node, collapsed: false, children: node.children.concat(nodes) }
        }),
      }
    })
    closeAiBreakdown()
    setRemoved({ kind: 'aiSteps', ids: nodes.map(function (node) { return node.id }), title: taskTitle, count: nodes.length })
    restoreFocus('card')
    window.setTimeout(function () {
      var row = document.querySelector('[data-task-id="' + nodes[0].id + '"]')
      if (row === null) return
      if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
      row.classList.add('dtl-flash')
      window.setTimeout(function () { row.classList.remove('dtl-flash') }, 1500)
    }, 0)
  }
    return {
      closeAiBreakdown: closeAiBreakdown,
      openAiBreakdown: openAiBreakdown,
      openAiSettings: openAiSettings,
      saveAiSettings: saveAiSettings,
      listAiModels: listAiModels,
      setAiAnswer: setAiAnswer,
      toggleAiStep: toggleAiStep,
      editAiStep: editAiStep,
      removeAiStep: removeAiStep,
      submitAiAnswers: submitAiAnswers,
      skipAiQuestions: skipAiQuestions,
      rerunAiBreakdown: rerunAiBreakdown,
      applyAiSteps: applyAiSteps,
    }
  }

  TodoApp.panelAi = {
    createAiBreakdown: createAiBreakdown,
  }
})()
