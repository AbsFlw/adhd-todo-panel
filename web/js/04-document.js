/* Task document: normalization, tree queries, the derived DOING marks,
 * experience/levels, completion feel (combo + milestones) and the per-day
 * completion tally. These four sub-concerns read each other's helpers, so
 * they live in one module behind small named functions. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var FOLDED_DOING_LIMIT = TodoApp.core.FOLDED_DOING_LIMIT
  // ------------------------------------------------------------ task model --
  // Unchanged from the plugin: same id scheme, same normalization rules and
  // the same undo-friendly tree operations.

  var sequence = 0
  /** @returns {string} a fresh node id. */
  function makeId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    sequence += 1
    return 'task-' + Date.now().toString(36) + '-' + sequence
  }

  /**
   * @param {string} title
   * @returns {{id: string, title: string, children: any[], collapsed: boolean, doing: boolean}}
   */
  function makeNode(title) {
    return { id: makeId(), title: title, children: [], collapsed: false, doing: false }
  }

  /** @returns {{version: number, tasks: any[], completed: any[], collapsed: boolean, xp: number, history: Record<string, number>}} */
  function emptyDocument() {
    return { version: 2, tasks: [], completed: [], collapsed: false, xp: 0, history: {} }
  }

  /**
   * The document shape the shell persists.
   *
   * `xp` and `history` are later additions, like the per-task DOING marks:
   * extra fields the Harness plugin ignores. Every write path builds the
   * document through here, so neither the total nor the per-day tally can be
   * dropped on one path and silently reset on the next launch.
   * @param {{tasks: any[], completed: any[], collapsed: boolean, xp?: number, history?: Record<string, number>}} state
   * @returns {{version: number, tasks: any[], completed: any[], collapsed: boolean, xp: number, history: Record<string, number>}}
   */
  function documentOf(state) {
    return {
      version: 2,
      tasks: state.tasks,
      completed: state.completed,
      collapsed: state.collapsed,
      xp: xpValue(state.xp),
      history: historyValue(state.history),
    }
  }

  /** @param {unknown} value @returns {{id: string, title: string, children: any[], collapsed: boolean} | null} */
  function normalizeNode(value) {
    if (typeof value !== 'object' || value === null) return null
    var node = value
    if (typeof node.id !== 'string' || typeof node.title !== 'string') return null
    var children = Array.isArray(node.children) ? node.children.map(normalizeNode).filter(Boolean) : []
    // Older documents predate per-task collapse, so only an explicit `true` folds a task.
    // The same holds for the DOING mark, which is a later addition still.
    return {
      id: node.id,
      title: node.title,
      children: children,
      collapsed: node.collapsed === true,
      doing: node.doing === true,
    }
  }

  /** @param {unknown} value @returns {object | null} */
  function normalizeEntry(value) {
    if (typeof value !== 'object' || value === null) return null
    var entry = value
    var task = normalizeNode(entry.task)
    if (task === null) return null
    return {
      task: task,
      parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
      index: typeof entry.index === 'number' && Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : 0,
      path: Array.isArray(entry.path) ? entry.path.filter(function (part) { return typeof part === 'string' }) : [],
      at: typeof entry.at === 'number' ? entry.at : Date.now(),
    }
  }

  /**
   * Accept the pre-floating v1 document too, so importing an older file still
   * keeps its tasks.
   *
   * The second half of the result says whether the derived DOING rule had to
   * repair the document on the way in, so the caller can write the fix back
   * instead of repairing it again on every launch.
   * @param {unknown} value
   * @returns {{ state: {version: number, tasks: any[], completed: any[], collapsed: boolean}, repaired: boolean }}
   */
  function normalizeState(value) {
    var source = typeof value === 'object' && value !== null ? value : {}
    var tasks = Array.isArray(source.tasks) ? source.tasks.map(normalizeNode).filter(Boolean) : []
    // A document saved before the derived-parent rule (or by the plugin, which
    // knows nothing about it) may carry a parent mark that no subtask backs.
    var synced = syncDoing(tasks)
    var completed = Array.isArray(source.completed)
      ? source.completed.map(normalizeEntry).filter(Boolean)
      : []
    // Experience arrived after the first documents did. A file without a total
    // has never earned any, so it is backfilled from its own archive: work that
    // was already finished should not be worth nothing on the day the counter
    // appears. A file that carries the field — even a zero — is taken at its word.
    var hasXp = typeof source.xp === 'number' && isFinite(source.xp)
    var xp = hasXp ? xpValue(source.xp) : archiveXp(completed)
    // The per-day tally arrived later still, and the same rule applies: a file
    // without one gets its history rebuilt from the dates its archive already
    // carries. The tally is not derived from the archive on every launch, only
    // when it is absent, because clearing the archive must not wipe the past.
    var hasHistory = isTally(source.history)
    var history = hasHistory ? historyValue(source.history) : historyFromArchive(completed)
    return {
      state: {
        version: 2,
        tasks: synced,
        completed: completed,
        collapsed: source.collapsed === true,
        xp: xp,
        history: history,
      },
      repaired: synced !== tasks || (!hasXp && xp > 0) || (!hasHistory && historyDays(history) > 0),
    }
  }

  /** @param {EventTarget | null} target @returns {boolean} whether a pointer gesture belongs to a control. */
  function isInteractive(target) {
    if (target === null || typeof target !== 'object' || typeof target.closest !== 'function') return false
    return target.closest('button, input, textarea, select, a, label, [contenteditable="true"]') !== null
  }

  /** @param {any[]} nodes @returns {number} */
  function countNodes(nodes) {
    var total = 0
    for (var i = 0; i < nodes.length; i += 1) total += 1 + countNodes(nodes[i].children)
    return total
  }

  /**
   * Tasks the user actually marked as in progress.
   *
   * A task that has subtasks does not own its mark (see `syncDoing`), so
   * counting every in-progress row would count the same piece of work once per
   * level of nesting. Only the subtask-less rows carry a mark of their own.
   * @param {any[]} nodes @returns {number} manual in-progress marks, at any depth.
   */
  function countDoing(nodes) {
    var total = 0
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        if (node.doing === true) total += 1
      } else {
        total += countDoing(node.children)
      }
    }
    return total
  }

  /**
   * The first task actually in hand, with its ancestor trail.
   *
   * Only leaf marks count — a parent's mark is derived from its children, so
   * naming the first marked leaf is naming the one piece of work the user
   * said they are doing, wherever in the tree it sits. The "now" strip shows
   * it because a marked row buried three levels down is easy to lose track
   * of, and then the whole point of marking it is lost.
   * @param {any[]} nodes
   * @param {object[]} [trail]
   * @returns {{ node: object, trail: object[] } | null}
   */
  function findFirstDoing(nodes, trail) {
    var path = trail === undefined ? [] : trail
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        if (node.doing === true) return { node: node, trail: path }
      } else {
        var found = findFirstDoing(node.children, path.concat(node))
        if (found !== null) return found
      }
    }
    return null
  }

  /**
   * Up to `limit` tasks actually in hand, in tree order, with ancestor trails.
   *
   * Same leaf-only rule as findFirstDoing. The folded chip names at most
   * FOLDED_DOING_LIMIT of them — enough to see both pieces of work in hand
   * at a glance without the chip growing a list of its own; anything beyond
   * the limit is reported as a count by the caller.
   * @param {any[]} nodes
   * @param {number} limit
   * @param {object[]} [trail]
   * @param {object[]} [out]
   * @returns {{ node: object, trail: object[] }[]}
   */
  function collectDoings(nodes, limit, trail, out) {
    var path = trail === undefined ? [] : trail
    var found = out === undefined ? [] : out
    for (var i = 0; i < nodes.length && found.length < limit; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        if (node.doing === true) found.push({ node: node, trail: path })
      } else {
        collectDoings(node.children, limit, path.concat(node), found)
      }
    }
    return found
  }

  /**
   * Rebuild the DOING invariant over a task tree.
   *
   * A task with subtasks is in progress exactly when one of its subtasks is:
   * the flag is derived from the row below, never decided by the row itself.
   * That makes the state travel both ways — lightning up a deep subtask marks
   * every ancestor that contains it, and the moment the last subtask stops,
   * the parents stop with it. Subtask-less tasks are the only place the mark is
   * set by hand, so their flag is left exactly as it is.
   *
   * Returns the same array when nothing changed, so callers can skip a render.
   * @param {any[]} nodes
   * @returns {any[]}
   */
  function syncDoing(nodes) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.children.length === 0) return node
      var children = syncDoing(node.children)
      var doing = children.some(function (child) { return child.doing === true })
      if (children === node.children && doing === (node.doing === true)) return node
      changed = true
      return { ...node, children: children, doing: doing }
    })
    return changed ? next : nodes
  }

  /** @param {any[]} nodes @returns {Set<string>} the ids of the tasks that hold subtasks. */
  function parentIds(nodes) {
    var ids = new Set()
    var walk = function (list) {
      for (var i = 0; i < list.length; i += 1) {
        if (list[i].children.length === 0) continue
        ids.add(list[i].id)
        walk(list[i].children)
      }
    }
    walk(nodes)
    return ids
  }

  /**
   * Drop the marks that a task inherited only because it was a container.
   *
   * A task whose last subtask leaves (completed, deleted, or dragged elsewhere)
   * becomes a plain task. Its mark came from the subtask that left, so keeping
   * it would be a phantom: the user never pressed the DOING control on that row.
   * Run before `syncDoing`, so ancestors re-derive from the cleaned tree.
   * @param {any[]} nodes the tree after the edit
   * @param {Set<string>} wasParent ids of the tasks that held subtasks before it
   * @returns {any[]}
   */
  function dropInheritedMarks(nodes, wasParent) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.children.length > 0) {
        var children = dropInheritedMarks(node.children, wasParent)
        if (children === node.children) return node
        changed = true
        return { ...node, children: children }
      }
      if (node.doing !== true || !wasParent.has(node.id)) return node
      changed = true
      return { ...node, doing: false }
    })
    return changed ? next : nodes
  }

  // ------------------------------------------------------------ experience --
  // Finishing things is the whole point of a to-do list, and a bare count of
  // crossed-out rows does not say much about it. Every completed task and
  // subtask is worth one point of experience; the points accumulate into
  // levels, and the level earns a rank plate. Nothing here gates anything: it
  // is a scoreboard for work already done, not a lock on the next task.

  /** Experience the first level costs; every level after it costs five more. */
  var XP_PER_LEVEL = 5

  /** @param {unknown} value @returns {number} a non-negative whole experience total. */
  function xpValue(value) {
    return typeof value === 'number' && isFinite(value) && value > 0 ? Math.floor(value) : 0
  }

  /**
   * What leaving `level` costs: 5, 10, 15 … A growing step keeps the first
   * levels quick and the later ones worth something.
   * @param {number} level
   * @returns {number}
   */
  function levelCost(level) {
    return XP_PER_LEVEL * level
  }

  /**
   * Split a running total into a level and the progress made inside it.
   * @param {unknown} xp
   * @returns {{xp: number, level: number, into: number, need: number, ratio: number}}
   */
  function progressOf(xp) {
    var total = xpValue(xp)
    var level = 1
    var into = total
    while (into >= levelCost(level)) {
      into -= levelCost(level)
      level += 1
    }
    var need = levelCost(level)
    return { xp: total, level: level, into: into, need: need, ratio: into / need }
  }

  /**
   * The rank plate a level earns: Rookie, Adept, Ace, Veteran, Legend.
   * @param {number} level
   * @returns {string} a dictionary key
   */
  function rankKey(level) {
    if (level >= 12) return 'rankLegend'
    if (level >= 8) return 'rankVeteran'
    if (level >= 5) return 'rankAce'
    if (level >= 3) return 'rankAdept'
    return 'rankRookie'
  }

  /**
   * Experience one completion hands out: the task itself, plus every subtask it
   * carries with it. Completing a parent finishes the whole branch, so the
   * score says so — the gain pop spells the number out.
   * @param {any} node
   * @returns {number}
   */
  function awardOf(node) {
    return countNodes([node])
  }

  // ------------------------------------------------------ completion feel --
  // The persisted numbers stay exactly as they are — one point per row, the
  // same total the daily tally reads — so nothing here can be farmed and old
  // documents need no migration. What changes is only how a completion is
  // *announced*: a session combo while completions keep coming, a named
  // milestone on the day's first finish and every fifth after it, and a
  // different word for finishing a whole branch than for finishing a row.
  // All of it is view state in the panel: it resets on relaunch, a restore
  // breaks the combo, and slowing down past the window lets it lapse quietly
  // rather than punishing a pause.

  /** How close completions must land to count as one run. */
  var COMBO_WINDOW_MS = 20000
  /** The day's progress is named at its first finish and every fifth after. */
  var TODAY_MILESTONE_EVERY = 5

  /**
   * The combo after one more completion. Pure, so the window rule lives in
   * one place: inside the window the run grows, outside it a new run opens.
   * @param {{count: number, lastAt: number} | null} combo
   * @param {number} now
   * @returns {{count: number, lastAt: number}}
   */
  function comboNext(combo, now) {
    if (combo !== null && combo.count > 0 && now - combo.lastAt <= COMBO_WINDOW_MS) {
      return { count: combo.count + 1, lastAt: now }
    }
    return { count: 1, lastAt: now }
  }

  /**
   * The extra word a completion earns, if any. At most one: the day itself
   * outranks the shape of the task (first finish, then every-fifth crossing),
   * and finishing a whole branch only gets named when the day says nothing.
   * @param {number} todayBefore rows already finished today
   * @param {number} award rows this completion finishes
   * @returns {{key: string, n?: number} | null}
   */
  function completionNote(todayBefore, award) {
    var todayAfter = todayBefore + award
    if (todayBefore === 0 && award > 0) return { key: 'todayFirst' }
    // One branch can jump clean over a milestone (4 done, a box of 3 lands on
    // 7): name the milestone that was crossed, not where it landed.
    var crossed = Math.floor(todayAfter / TODAY_MILESTONE_EVERY) * TODAY_MILESTONE_EVERY
    if (crossed > todayBefore) return { key: 'todayMilestone', n: crossed }
    if (award > 1) return { key: 'wholeBranch' }
    return null
  }

  /**
   * Experience an archive is worth, for documents written before the counter
   * existed.
   * @param {any[]} entries
   * @returns {number}
   */
  function archiveXp(entries) {
    var total = 0
    for (var i = 0; i < entries.length; i += 1) total += awardOf(entries[i].task)
    return total
  }

  // ------------------------------------------------------- completion tally --
  // The archive answers "what is finished", not "when did I finish it": rows
  // leave it when they are restored, and "clear completed" takes the whole
  // season with it. So every completion also lands in a per-day tally, and the
  // statistics view reads nothing else. Like `xp`, the tally is a plain extra
  // document field the plugin ignores, and it is history rather than state:
  // deleting an archived row keeps the day it was earned, which is the same
  // rule the experience total already follows.

  /** @param {Date} date @returns {string} the local calendar day, as YYYY-MM-DD. */
  function dayKeyOf(date) {
    var month = date.getMonth() + 1
    var day = date.getDate()
    return String(date.getFullYear())
      + '-' + (month < 10 ? '0' : '') + month
      + '-' + (day < 10 ? '0' : '') + day
  }

  /** @param {number} at @returns {string} the local day a timestamp fell on. */
  function dayKeyAt(at) {
    return dayKeyOf(new Date(at))
  }

  /**
   * Whether a stored value is an actual tally rather than a missing field.
   *
   * An empty object still counts: the user may simply have never finished
   * anything, and re-deriving then would be harmless but pointless churn. An
   * object with keys but not one dated key is not a tally — that is a
   * corrupted field, and backfilling from the archive is the better answer.
   * @param {unknown} value
   * @returns {boolean}
   */
  function isTally(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    var keys = Object.keys(value)
    if (keys.length === 0) return true
    for (var i = 0; i < keys.length; i += 1) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(keys[i])) return true
    }
    return false
  }

  /**
   * Sanitize a stored tally into `{ 'YYYY-MM-DD': count }` with no junk in it.
   * @param {unknown} value
   * @returns {Record<string, number>}
   */
  function historyValue(value) {
    var tally = {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return tally
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
      var count = value[key]
      if (typeof count !== 'number' || !isFinite(count)) continue
      var whole = Math.floor(count)
      if (whole <= 0) continue
      tally[key] = whole
    }
    return tally
  }

  /**
   * Add to (or take from) one day of the tally, dropping a day that reaches
   * zero so the stored file does not fill up with empty dates.
   * @param {Record<string, number> | undefined} history
   * @param {string} key
   * @param {number} delta
   * @returns {Record<string, number>}
   */
  function historyBump(history, key, delta) {
    var tally = { ...historyValue(history) }
    var count = (tally[key] || 0) + delta
    if (count > 0) tally[key] = count
    else delete tally[key]
    return tally
  }

  /** @param {Record<string, number>} history @param {string} key @returns {number} */
  function historyOn(history, key) {
    var count = history[key]
    return typeof count === 'number' && isFinite(count) && count > 0 ? Math.floor(count) : 0
  }

  /** @param {Record<string, number>} history @returns {number} days with anything on them. */
  function historyDays(history) {
    var days = 0
    for (var key in history) {
      if (Object.prototype.hasOwnProperty.call(history, key)) days += 1
    }
    return days
  }

  /**
   * The tally a document implies, for files written before the tally existed.
   *
   * Every archived row already carries the moment it was completed, so the
   * past is recoverable from the archive itself: work finished last month is
   * not all credited to the day the feature arrives. Rows with no timestamp at
   * all land on today, which is the best available guess.
   * @param {any[]} entries
   * @returns {Record<string, number>}
   */
  function historyFromArchive(entries) {
    var tally = {}
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i]
      var at = typeof entry.at === 'number' && isFinite(entry.at) ? entry.at : Date.now()
      var key = dayKeyAt(at)
      tally[key] = (tally[key] || 0) + awardOf(entry.task)
    }
    return tally
  }

  TodoApp.document = {
    makeId: makeId,
    makeNode: makeNode,
    emptyDocument: emptyDocument,
    documentOf: documentOf,
    normalizeNode: normalizeNode,
    normalizeEntry: normalizeEntry,
    normalizeState: normalizeState,
    isInteractive: isInteractive,
    countNodes: countNodes,
    countDoing: countDoing,
    findFirstDoing: findFirstDoing,
    collectDoings: collectDoings,
    syncDoing: syncDoing,
    parentIds: parentIds,
    dropInheritedMarks: dropInheritedMarks,
    XP_PER_LEVEL: XP_PER_LEVEL,
    xpValue: xpValue,
    levelCost: levelCost,
    progressOf: progressOf,
    rankKey: rankKey,
    awardOf: awardOf,
    COMBO_WINDOW_MS: COMBO_WINDOW_MS,
    TODAY_MILESTONE_EVERY: TODAY_MILESTONE_EVERY,
    comboNext: comboNext,
    completionNote: completionNote,
    archiveXp: archiveXp,
    dayKeyOf: dayKeyOf,
    dayKeyAt: dayKeyAt,
    isTally: isTally,
    historyValue: historyValue,
    historyBump: historyBump,
    historyOn: historyOn,
    historyDays: historyDays,
    historyFromArchive: historyFromArchive,
  }
})()
