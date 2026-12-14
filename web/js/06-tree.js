/* Tree mutation operations: find/replace, complete/restore, nest/move. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var awardOf = TodoApp.document.awardOf
  var dayKeyAt = TodoApp.document.dayKeyAt
  var historyBump = TodoApp.document.historyBump
  var xpValue = TodoApp.document.xpValue
  var syncDoing = TodoApp.document.syncDoing
  var completionEntriesForNode = TodoApp.document.completionEntriesForNode
  var appendCompletions = TodoApp.document.appendCompletions
  var removeCompletions = TodoApp.document.removeCompletions
  /**
   * Find one node and its ancestor trail.
   * @param {any[]} nodes
   * @param {string} id
   */
  function findNode(nodes, id, trail) {
    var path = trail === undefined ? [] : trail
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.id === id) return { node: node, trail: path }
      if (node.children.length > 0) {
        var found = findNode(node.children, id, path.concat(node))
        if (found !== null) return found
      }
    }
    return null
  }

  /**
   * Replace one node through a functional updater, returning the same tree
   * reference when the node is absent.
   * @param {any[]} nodes
   * @param {string} id
   * @param {(node: any) => any} update
   * @returns {any[]}
   */
  function replaceNode(nodes, id, update) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.id === id) {
        changed = true
        return update(node)
      }
      if (node.children.length === 0) return node
      var children = replaceNode(node.children, id, update)
      if (children === node.children) return node
      changed = true
      return { ...node, children: children }
    })
    return changed ? next : nodes
  }

  /**
   * Set one node's disclosure state, keeping the tree reference when nothing
   * changes so no redundant save is scheduled.
   * @param {any[]} nodes
   * @param {string} id
   * @param {boolean} collapsed
   * @returns {any[]}
   */
  function setNodeCollapsed(nodes, id, collapsed) {
    var found = findNode(nodes, id)
    if (found === null || found.node.collapsed === collapsed) return nodes
    return replaceNode(nodes, id, function (node) { return { ...node, collapsed: collapsed } })
  }

  /**
   * Fold or unfold every subtree at once, returning the same tree reference
   * when every node already carries the requested state.
   * @param {any[]} nodes
   * @param {boolean} collapsed
   * @returns {any[]}
   */
  function setAllNodesCollapsed(nodes, collapsed) {
    var changed = false
    var next = nodes.map(function (node) {
      var children = node.children.length > 0 ? setAllNodesCollapsed(node.children, collapsed) : node.children
      if (node.children.length === 0 || (node.collapsed === collapsed && children === node.children)) return node
      changed = true
      return { ...node, collapsed: collapsed, children: children }
    })
    return changed ? next : nodes
  }

  /**
   * Every leaf (a task with no subtasks — the only kind that can be started
   * directly) in tree order, with the ancestor trail that says what piece
   * of work it belongs to. This is the flat "ready to do" view's data: the
   * tree answers "what is everything", this answers "what could I pick up
   * next", without making the user unfold every branch to find out.
   * @param {any[]} nodes
   * @param {any[]} trail
   * @returns {{node: any, trail: any[]}[]}
   */
  function collectLeaves(nodes, trail) {
    var path = trail === undefined ? [] : trail
    var leaves = []
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        leaves.push({ node: node, trail: path })
      } else {
        leaves = leaves.concat(collectLeaves(node.children, path.concat(node)))
      }
    }
    return leaves
  }

  /**
   * Unfold every ancestor of one node so the node itself is visible; a node
   * keeps its own disclosure state.
   * @param {any[]} nodes
   * @param {string} id
   * @returns {any[]}
   */
  function revealAncestors(nodes, id) {
    var found = findNode(nodes, id)
    if (found === null) return nodes
    var next = nodes
    for (var i = 0; i < found.trail.length; i += 1) next = setNodeCollapsed(next, found.trail[i].id, false)
    return next
  }

  /**
   * Detach one node from the tree.
   * @param {any[]} nodes
   * @param {string} id
   */
  function extractNode(nodes, id, parentId) {
    var owner = parentId === undefined ? null : parentId
    var index = -1
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].id === id) { index = i; break }
    }
    if (index >= 0) {
      return {
        nodes: nodes.slice(0, index).concat(nodes.slice(index + 1)),
        node: nodes[index],
        parentId: owner,
        index: index,
      }
    }
    for (var position = 0; position < nodes.length; position += 1) {
      var node = nodes[position]
      if (node.children.length === 0) continue
      var result = extractNode(node.children, id, node.id)
      if (result.node === null) continue
      var next = nodes.slice()
      next[position] = { ...node, children: result.nodes }
      return { nodes: next, node: result.node, parentId: result.parentId, index: result.index }
    }
    return { nodes: nodes, node: null, parentId: null, index: -1 }
  }

  /**
   * Insert a node under a parent, or at the root when the parent is gone.
   * @param {any[]} nodes
   * @param {string | null} parentId
   * @param {number} index
   * @param {any} node
   * @returns {any[]}
   */
  function insertNode(nodes, parentId, index, node) {
    if (parentId === null) {
      var next = nodes.slice()
      var at = Math.max(0, Math.min(index, next.length))
      next.splice(at, 0, node)
      return next
    }
    var inserted = false
    var updated = replaceNode(nodes, parentId, function (parent) {
      inserted = true
      var children = parent.children.slice()
      var position = Math.max(0, Math.min(index, children.length))
      children.splice(position, 0, node)
      return { ...parent, children: children }
    })
    return inserted ? updated : insertNode(nodes, null, nodes.length, node)
  }

  /**
   * Move a task into the completed area.
   * @param {{tasks: any[], completed: any[]}} state
   * @param {string} id
   */
  function completeTask(state, id) {
    var found = findNode(state.tasks, id)
    if (found === null) return state
    var extracted = extractNode(state.tasks, id)
    if (extracted.node === null) return state
    var parent = found.trail.length > 0 ? found.trail[found.trail.length - 1] : null
    // One reading of the clock, so the archive row and the tally always agree
    // about which day the work belongs to — even at midnight.
    var now = Date.now()
    var award = awardOf(extracted.node)
    return {
      tasks: extracted.nodes,
      completed: [
        {
          // Completing clears the in-progress mark: the archived copy is done.
          task: { ...extracted.node, doing: false },
          parentId: parent === null ? null : parent.id,
          index: extracted.index,
          path: found.trail.map(function (node) { return node.title }),
          at: now,
        },
      ].concat(state.completed),
      // The archive remembers nothing about points, so the total is the only
      // place the gain survives: the same subtree size restores on undo.
      xp: xpValue(state.xp) + award,
      // Finishing a box finishes every row inside it, so the day is credited
      // with all of them, exactly like the experience award.
      history: historyBump(state.history, dayKeyAt(now), award),
      // The same rows, titled, under the day they finished — the log the
      // 23:59 wrap-up reads. It is filed by day here, at completion time,
      // so nothing later (clearing the archive, deleting its rows) can
      // take the day's record away with the UI.
      completionLog: appendCompletions(
        state.completionLog,
        dayKeyAt(now),
        completionEntriesForNode(
          extracted.node,
          found.trail.map(function (node) { return node.title }),
          now,
        ),
      ),
    }
  }

  /**
   * Put a completed task back where it came from.
   *
   * Restoring takes the experience back: the task is open again, so the points
   * it earned are withdrawn. Without that, ticking and unticking the same row
   * would print experience out of nothing.
   * @param {{tasks: any[], completed: any[], xp?: number}} state
   * @param {string} id
   */
  function restoreTask(state, id) {
    var entry = null
    for (var i = 0; i < state.completed.length; i += 1) {
      if (state.completed[i].task.id === id) { entry = state.completed[i]; break }
    }
    if (entry === null) return state
    var parentExists = entry.parentId !== null && findNode(state.tasks, entry.parentId) !== null
    var parentId = parentExists ? entry.parentId : null
    var inserted = insertNode(state.tasks, parentId, entry.index, entry.task)
    if (inserted === state.tasks) return state
    // Reveal the restored task where it lands instead of hiding it under a folded ancestor.
    var tasks = parentId === null ? inserted : revealAncestors(inserted, entry.task.id)
    return {
      tasks: tasks,
      completed: state.completed.filter(function (item) { return item !== entry }),
      xp: Math.max(0, xpValue(state.xp) - awardOf(entry.task)),
      // The row is not finished any more, so the day it was credited to gives
      // the points back — the same day the archive row was stamped with, which
      // is also the day a backfilled tally counted it on.
      history: historyBump(state.history, dayKeyAt(entry.at), -awardOf(entry.task)),
      // ...and its titled rows leave that day's log with the same ids, so
      // the wrap-up never celebrates work that is open again.
      completionLog: removeCompletions(
        state.completionLog,
        completionEntriesForNode(entry.task, [], 0).map(function (row) { return row.id }),
      ),
    }
  }

  /**
   * Why `id` cannot become a child of `targetId`, or null when it can. The
   * distinction matters on screen: a cycle is a refusal, while a task that is
   * already the target's last child is only a no-op.
   * @param {any[]} tasks
   * @param {string} id
   * @param {string} targetId
   * @returns {'self' | 'descendant' | 'already' | 'missing' | null}
   */
  function nestBlockReason(tasks, id, targetId) {
    if (id === targetId) return 'self'
    var source = findNode(tasks, id)
    if (source === null) return 'missing'
    if (findNode(tasks, targetId) === null) return 'missing'
    if (findNode(source.node.children, targetId) !== null) return 'descendant'
    var parent = source.trail.length > 0 ? source.trail[source.trail.length - 1] : null
    if (parent !== null && parent.id === targetId
        && parent.children[parent.children.length - 1].id === id) return 'already'
    return null
  }

  /** @param {any[]} tasks @param {string} id @param {string} targetId @returns {boolean} */
  function canNest(tasks, id, targetId) {
    return nestBlockReason(tasks, id, targetId) === null
  }

  /**
   * Move one task under another, or back to the top level when `targetId` is
   * null. Returns where the task came from so the panel can offer an undo, and
   * null when the move is impossible or would change nothing.
   * @param {any[]} tasks
   * @param {string} id
   * @param {string | null} targetId
   * @returns {{tasks: any[], fromParentId: string | null, fromIndex: number, node: any} | null}
   */
  function moveNode(tasks, id, targetId) {
    if (targetId === null) {
      var source = findNode(tasks, id)
      // Only a subtask can move up; a top-level task is already where it belongs.
      if (source === null || source.trail.length === 0) return null
    } else if (!canNest(tasks, id, targetId)) {
      return null
    }
    var extracted = extractNode(tasks, id)
    if (extracted.node === null) return null
    if (targetId === null) {
      return {
        tasks: extracted.nodes.concat(extracted.node),
        fromParentId: extracted.parentId,
        fromIndex: extracted.index,
        node: extracted.node,
      }
    }
    var placed = false
    var next = replaceNode(extracted.nodes, targetId, function (parent) {
      placed = true
      // Dropping unfolds the new parent, the same way adding a subtask does.
      return { ...parent, collapsed: false, children: parent.children.concat(extracted.node) }
    })
    if (!placed) return null
    return { tasks: next, fromParentId: extracted.parentId, fromIndex: extracted.index, node: extracted.node }
  }

  TodoApp.tree = {
    findNode: findNode,
    replaceNode: replaceNode,
    setNodeCollapsed: setNodeCollapsed,
    setAllNodesCollapsed: setAllNodesCollapsed,
    collectLeaves: collectLeaves,
    revealAncestors: revealAncestors,
    extractNode: extractNode,
    insertNode: insertNode,
    completeTask: completeTask,
    restoreTask: restoreTask,
    nestBlockReason: nestBlockReason,
    canNest: canNest,
    moveNode: moveNode,
  }
})()
