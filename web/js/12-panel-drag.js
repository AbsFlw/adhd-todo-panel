/* Panel concern: drag-a-task-to-nest-it gesture (extracted from Panel). */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var findNode = TodoApp.tree.findNode
  var nestBlockReason = TodoApp.tree.nestBlockReason
  var moveNode = TodoApp.tree.moveNode
  /**
   * Drag-to-nest orchestration, as a factory over the panel's state
   * refs/setters (ctx). The ghost is plain DOM moved by transform, so the
   * panel never re-renders at pointer speed.
   */
  function createTaskDrag(ctx) {
    var latest = ctx.latest
    var setDropTarget = ctx.setDropTarget
    var cardRef = ctx.cardRef
    var taskDragRef = ctx.taskDragRef
    var setDragSource = ctx.setDragSource
    var phase = ctx.phase
    var editingId = ctx.editingId
    var t = ctx.t
    var scrollRef = ctx.scrollRef
    var commit = ctx.commit
    var setRemoved = ctx.setRemoved
    var restoreFocus = ctx.restoreFocus

  // ------------------------------------------------------- nesting drag --
  // Pressing a row and moving it turns the task into a child of whatever
  // task it is released on. The gesture is a plain pointer drag (no HTML5
  // drag events) so it behaves identically in WebKit and in a browser, and
  // the ghost is plain DOM moved with a transform, so the panel never
  // re-renders at pointer speed.

  /** The task under the pointer that could adopt the dragged one, if any. */
  var resolveDropTarget = function (drag, x, y) {
    var element = document.elementFromPoint(x, y)
    if (element === null || typeof element.closest !== 'function') return null
    var tasks = latest.current.tasks
    var row = element.closest('[data-task-id]')
    if (row !== null) {
      var id = row.getAttribute('data-task-id')
      if (id === drag.id) return null
      var found = findNode(tasks, id)
      if (found === null) return null
      var reason = nestBlockReason(tasks, drag.id, id)
      return { kind: 'task', id: id, title: found.node.title, valid: reason === null, reason: reason }
    }
    if (element.closest('[data-drop-root]') !== null) {
      var source = findNode(tasks, drag.id)
      return { kind: 'root', id: null, title: null, valid: source !== null && source.trail.length > 0 }
    }
    return null
  }

  /** Refresh the highlight and the ghost caption when the target changes. */
  var updateDropTarget = function (drag, x, y) {
    var next = resolveDropTarget(drag, x, y)
    var current = drag.target
    var same = next === null
      ? current === null
      : current !== null && next.kind === current.kind && next.id === current.id && next.valid === current.valid
    if (same) return
    drag.target = next
    setDropTarget(next)
    if (drag.ghost === null) return
    if (next === null) {
      drag.hint.textContent = drag.t('dragToNest')
      drag.ghost.setAttribute('data-state', 'idle')
    } else if (next.kind === 'root') {
      drag.hint.textContent = next.valid ? drag.t('moveToRoot') : drag.t('alreadyRoot')
      drag.ghost.setAttribute('data-state', next.valid ? 'valid' : 'blocked')
    } else {
      drag.hint.textContent = next.valid
        ? drag.t('nestInto', { target: next.title })
        : next.reason === 'already' ? drag.t('alreadyChild') : drag.t('nestBlocked')
      drag.ghost.setAttribute('data-state', next.valid ? 'valid' : 'blocked')
    }
  }

  /** Keep the ghost inside the window, flipping it when it would overflow. */
  var placeGhost = function (drag, x, y) {
    var ghost = drag.ghost
    if (ghost === null) return
    var width = ghost.offsetWidth
    var height = ghost.offsetHeight
    var left = x + 14
    var top = y + 12
    if (left + width > window.innerWidth - 4) left = x - width - 14
    if (top + height > window.innerHeight - 4) top = y - height - 12
    ghost.style.transform = 'translate3d(' + Math.max(4, left) + 'px,' + Math.max(4, top) + 'px,0)'
  }

  /** The paper plate that follows the pointer. */
  var createGhost = function (drag) {
    var ghost = document.createElement('div')
    ghost.className = 'dtl-ghost'
    ghost.setAttribute('aria-hidden', 'true')
    ghost.setAttribute('data-state', 'idle')
    // The ghost lives on <body>, outside the card, so copy the theme tokens
    // the panel is currently painting with; the light paper keeps its ink.
    var card = cardRef.current
    if (card !== null) {
      var computed = window.getComputedStyle(card)
      var tokens = [
        '--dtl-red', '--dtl-red-deep', '--dtl-on-red', '--dtl-ink', '--dtl-paper',
        '--dtl-panel', '--dtl-dim', '--dtl-hard-shadow', '--dtl-display',
      ]
      for (var i = 0; i < tokens.length; i += 1) {
        var value = computed.getPropertyValue(tokens[i]).trim()
        if (value !== '') ghost.style.setProperty(tokens[i], value)
      }
    }
    var plate = document.createElement('div')
    plate.className = 'dtl-ghostPlate'
    var title = document.createElement('span')
    title.className = 'dtl-ghostTitle'
    title.textContent = drag.title
    var hint = document.createElement('span')
    hint.className = 'dtl-ghostHint'
    hint.textContent = drag.t('dragToNest')
    plate.appendChild(title)
    plate.appendChild(hint)
    ghost.appendChild(plate)
    document.body.appendChild(ghost)
    drag.hint = hint
    return ghost
  }

  /** -1 while the pointer sits in the top scroll zone, 1 in the bottom one. */
  var scrollDirection = function (drag) {
    var scroll = drag.scroll
    if (scroll === null) return 0
    var max = scroll.scrollHeight - scroll.clientHeight
    if (max <= 0) return 0
    var rect = scroll.getBoundingClientRect()
    if (drag.lastY < rect.top + 24 && scroll.scrollTop > 0) return -1
    if (drag.lastY > rect.bottom - 24 && scroll.scrollTop < max) return 1
    return 0
  }

  /** A click follows a finished drag; it must not reach the row underneath. */
  var swallowNextClick = function () {
    var swallow = function (event) {
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', swallow, true)
    window.setTimeout(function () {
      window.removeEventListener('click', swallow, true)
    }, 0)
  }

  var activateTaskDrag = function (drag) {
    drag.active = true
    setDragSource({ id: drag.id, title: drag.title })
    drag.ghost = createGhost(drag)
    // A gesture that began on the title would otherwise leave a text selection.
    var selection = window.getSelection()
    if (selection !== null) selection.removeAllRanges()
    document.addEventListener('selectstart', drag.onSelectStart, true)
    placeGhost(drag, drag.lastX, drag.lastY)
    updateDropTarget(drag, drag.lastX, drag.lastY)
    drag.raf = window.requestAnimationFrame(function tick() {
      if (taskDragRef.current !== drag) return
      if (drag.direction !== 0 && drag.scroll !== null) {
        var before = drag.scroll.scrollTop
        drag.scroll.scrollTop = before + drag.direction * 8
        if (drag.scroll.scrollTop !== before) updateDropTarget(drag, drag.lastX, drag.lastY)
      }
      drag.raf = window.requestAnimationFrame(tick)
    })
  }

  var endTaskDrag = function (drag) {
    if (taskDragRef.current !== drag) return
    taskDragRef.current = null
    window.removeEventListener('pointermove', drag.onMove)
    window.removeEventListener('pointerup', drag.onUp)
    window.removeEventListener('pointercancel', drag.onCancel)
    window.removeEventListener('keydown', drag.onKey)
    window.removeEventListener('blur', drag.onBlur)
    document.removeEventListener('selectstart', drag.onSelectStart, true)
    if (drag.raf !== null) window.cancelAnimationFrame(drag.raf)
    drag.raf = null
    if (drag.ghost !== null && drag.ghost.parentNode !== null) drag.ghost.parentNode.removeChild(drag.ghost)
    drag.ghost = null
    drag.hint = null
    setDragSource(null)
    setDropTarget(null)
    if (drag.active) swallowNextClick()
  }

  /** Nest the task, or lift it back to the top level, with an undo offer. */
  var moveTask = function (id, target) {
    var targetId = target.kind === 'task' ? target.id : null
    var moved = moveNode(latest.current.tasks, id, targetId)
    if (moved === null) return
    commit(function (current) {
      var next = moveNode(current.tasks, id, targetId)
      return next === null ? current : { ...current, tasks: next.tasks }
    })
    setRemoved({
      kind: 'move',
      taskId: id,
      title: moved.node.title,
      targetTitle: target.kind === 'task' ? target.title : null,
      fromParentId: moved.fromParentId,
      fromIndex: moved.fromIndex,
    })
    restoreFocus('card')
  }

  /** Arm the gesture on pointerdown; it only becomes a drag after 6px. */
  var startTaskDrag = function (event, node) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    // Buttons deliberately do not block the gesture: a row should be
    // pickable by any part of it — its title, its meta line, even its own
    // action row — while a press that never moves stays a plain click on
    // whichever button it landed on. Text fields are the exception: a
    // selection drag inside an editor must keep meaning "select".
    var target = event.target
    if (target !== null && typeof target === 'object' && typeof target.closest === 'function'
        && target.closest('input, textarea, select, a, [contenteditable="true"]') !== null) return
    if (phase !== 'ready' || taskDragRef.current !== null) return
    if (editingId === node.id) return
    var drag = {
      pointerId: event.pointerId,
      id: node.id,
      title: node.title,
      t: t,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
      target: null,
      ghost: null,
      hint: null,
      scroll: scrollRef.current,
      direction: 0,
      raf: null,
    }
    drag.onMove = function (move) {
      if (move.pointerId !== drag.pointerId) return
      drag.lastX = move.clientX
      drag.lastY = move.clientY
      if (!drag.active) {
        var dx = move.clientX - drag.startX
        var dy = move.clientY - drag.startY
        if (dx * dx + dy * dy < 36) return
        activateTaskDrag(drag)
      }
      placeGhost(drag, drag.lastX, drag.lastY)
      updateDropTarget(drag, drag.lastX, drag.lastY)
      drag.direction = scrollDirection(drag)
    }
    drag.onUp = function (up) {
      if (up.pointerId !== drag.pointerId) return
      var id = drag.id
      var target = drag.target
      var dropped = drag.active && target !== null && target.valid
      endTaskDrag(drag)
      if (dropped) moveTask(id, target)
    }
    drag.onCancel = function () { endTaskDrag(drag) }
    drag.onKey = function (key) {
      if (key.key !== 'Escape') return
      key.preventDefault()
      endTaskDrag(drag)
    }
    drag.onBlur = function () { endTaskDrag(drag) }
    drag.onSelectStart = function (select) { select.preventDefault() }
    taskDragRef.current = drag
    window.addEventListener('pointermove', drag.onMove)
    window.addEventListener('pointerup', drag.onUp)
    window.addEventListener('pointercancel', drag.onCancel)
    window.addEventListener('keydown', drag.onKey)
    window.addEventListener('blur', drag.onBlur)
  }
    return { startTaskDrag: startTaskDrag }
  }

  TodoApp.panelDrag = {
    createTaskDrag: createTaskDrag,
  }
})()
