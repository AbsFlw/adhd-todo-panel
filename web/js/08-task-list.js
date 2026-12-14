/* Task row components: inline composer/editor, the recursive tree list
 * and the flat ready-to-do list. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var React = TodoApp.core.React
  var h = TodoApp.core.h
  var CheckGlyph = TodoApp.glyphs.CheckGlyph
  var ChevronGlyph = TodoApp.glyphs.ChevronGlyph
  var DoingGlyph = TodoApp.glyphs.DoingGlyph
  var childCountLabel = TodoApp.stats.childCountLabel
  var countNodes = TodoApp.document.countNodes
  // ----------------------------------------------------------- inline parts --

  /** Inline composer used both for a new subtask and for renaming a task. */
  function InlineAdd(props) {
    var valueState = React.useState('')
    var value = valueState[0]
    var setValue = valueState[1]
    var inputRef = React.useRef(null)
    React.useEffect(function () {
      if (inputRef.current !== null) inputRef.current.focus()
    }, [])
    var submit = function () {
      var title = value.trim()
      if (title === '') return
      props.onSubmit(title)
      setValue('')
    }
    return h(
      'div',
      { className: props.nested ? 'dtl-inlineAdd dtl-inlineAddNested' : 'dtl-inlineAdd' },
      h('input', {
        ref: inputRef,
        className: 'dtl-input dtl-inputSmall',
        value: value,
        placeholder: props.placeholder,
        'aria-label': props.placeholder,
        onChange: function (event) { setValue(event.target.value) },
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            props.onCancel()
          }
        },
      }),
      h(
        'button',
        { type: 'button', className: 'dtl-smallButton', disabled: value.trim() === '', onClick: submit },
        h('span', null, props.submitLabel),
      ),
      h('button', { type: 'button', className: 'dtl-ghostButton', onClick: props.onCancel }, props.cancelLabel),
    )
  }

  /** Inline title editor: Enter or blur saves, Escape restores the old title. */
  function TitleEditor(props) {
    var valueState = React.useState(props.initial)
    var value = valueState[0]
    var setValue = valueState[1]
    var inputRef = React.useRef(null)
    var settled = React.useRef(false)
    React.useEffect(function () {
      var input = inputRef.current
      if (input !== null) {
        input.focus()
        input.select()
      }
    }, [])
    var finish = function (save) {
      if (settled.current) return
      settled.current = true
      var title = value.trim()
      if (save && title !== '' && title !== props.initial) props.onCommit(title)
      else props.onCancel()
    }
    return h(
      'div',
      { className: 'dtl-inlineAdd dtl-inlineEdit' },
      h('input', {
        ref: inputRef,
        className: 'dtl-input dtl-inputSmall',
        value: value,
        'aria-label': props.label,
        onChange: function (event) { setValue(event.target.value) },
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            finish(true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(false)
          }
        },
        onBlur: function () { finish(true) },
      }),
    )
  }

  /** One pending task and, recursively, its children. */
  function TaskTree(props) {
    var nodes = props.nodes
    var depth = props.depth
    var t = props.t
    var shared = props.shared
    // A nested level always keeps the disclosure column so every level steps
    // in by the same amount; only a flat top level may drop it and use the
    // full row width.
    var reserve = depth > 0 || nodes.some(function (node) { return node.children.length > 0 })
    return h(
      'ul',
      { id: props.id, role: 'list', className: depth === 0 ? 'dtl-list' : 'dtl-children' },
      nodes.map(function (node) {
        var hasChildren = node.children.length > 0
        var folded = hasChildren && node.collapsed === true
        var doing = node.doing === true
        var childrenId = 'dtl-children-' + node.id
        var carrying = shared.dragSourceId === node.id
        var dropHere = shared.dropTarget !== null
          && shared.dropTarget.kind === 'task'
          && shared.dropTarget.id === node.id
        var rowClass = [
          'dtl-item',
          folded ? 'dtl-itemCollapsed' : '',
          doing ? 'dtl-itemDoing' : '',
          carrying ? 'dtl-itemDragSource' : '',
          dropHere ? (shared.dropTarget.valid ? 'dtl-itemDrop' : 'dtl-itemDropInvalid') : '',
        ]
          .filter(Boolean).join(' ')
        var childMeta = hasChildren
          ? folded
            ? t('childCountCollapsed', {
                count: childCountLabel(t, countNodes(node.children)),
                state: t('collapsedSubtasks'),
              })
            : childCountLabel(t, countNodes(node.children))
          : null
        return h(
          'li',
          { key: node.id, className: rowClass, 'data-task-id': node.id },
          h(
            'div',
            {
              className: 'dtl-row',
              // Pressing anywhere on the row arms a nesting drag; a press that
              // never moves stays a plain click, so double-click renaming and
              // the action buttons keep working.
              onPointerDown: function (event) { shared.onTaskDragStart(event, node) },
              // Double-click anywhere on the row (not just the title text)
              // renames: the row grew an action line under the title, and a
              // second click landing in the gaps between title, meta and
              // buttons should still mean "rename this", not nothing. The
              // title span keeps its own handler; this one is the safety net
              // for presses the editor's own blur would otherwise cancel.
              onDoubleClick: function (event) {
                if (shared.editingId === node.id) return
                var hit = event.target
                if (hit !== null && typeof hit === 'object' && typeof hit.closest === 'function'
                    && hit.closest('button, input, textarea, select, a, [contenteditable="true"]') !== null) return
                shared.onStartEdit(node.id)
              },
            },
            reserve
              ? hasChildren
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dtl-disclosure',
                      'aria-expanded': !folded,
                      // Only reference the subtree while it is rendered.
                      'aria-controls': folded ? undefined : childrenId,
                      'aria-label': folded ? t('expandSubtasks') : t('collapseSubtasks'),
                      title: folded ? t('expandSubtasks') : t('collapseSubtasks'),
                      onClick: function () { shared.onToggleCollapsed(node.id) },
                    },
                    h('span', { className: 'dtl-disclosureGlyph' }, h(ChevronGlyph, { size: 11 })),
                  )
                : h('span', { className: 'dtl-disclosureSlot', 'aria-hidden': true })
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'dtl-check',
                role: 'checkbox',
                'aria-checked': false,
                'aria-label': t('complete') + ': ' + node.title,
                title: t('complete'),
                onClick: function () { shared.onComplete(node.id) },
              },
              h('span', { className: 'dtl-checkGlyph' }, h(CheckGlyph, { size: 14 })),
            ),
            h(
              'div',
              { className: 'dtl-bodyCol' },
              shared.editingId === node.id
                ? h(TitleEditor, {
                    initial: node.title,
                    label: t('renameHint'),
                    onCommit: function (title) { shared.onRename(node.id, title) },
                    onCancel: shared.onCancelEdit,
                  })
                : h(
                    'span',
                    {
                      className: 'dtl-title',
                      title: t('renameHint'),
                      onDoubleClick: function () { shared.onStartEdit(node.id) },
                    },
                    node.title,
                  ),
              doing || childMeta !== null
                ? h(
                    'span',
                    { className: doing ? 'dtl-sub dtl-subCombo' : 'dtl-sub' },
                    doing
                      ? h('span', { className: 'dtl-doingTag' }, h('span', null, t('doingTag')))
                      : null,
                    doing && childMeta !== null ? h('span', { 'aria-hidden': true }, '·') : null,
                    childMeta !== null ? h('span', null, childMeta) : null,
                  )
                : null,
              // Always visible, with words on them: an icon-only bar that
              // appears on hover asks to be decoded and remembered, which is
              // exactly the working memory a task list should not spend.
              // Renaming deliberately has no button here: double-clicking
              // the title (or anywhere on the row) is the one way in.
              h(
              'div',
              { className: 'dtl-actions' },
              // A task with subtasks mirrors them, so its mark is a readout, not
              // a switch: it lights up on its own and pressing it does nothing.
              hasChildren
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: [
                        'dtl-action',
                        'dtl-actionDoing',
                        'dtl-actionDoingDerived',
                        doing ? 'dtl-actionDoingDerivedOn' : '',
                      ].filter(Boolean).join(' '),
                      title: t('doingDerived'),
                      'aria-label': t('doingDerived'),
                      'aria-pressed': doing,
                      'aria-disabled': true,
                      // Out of the tab order: a control that cannot act must not
                      // pretend it can be operated from the keyboard.
                      tabIndex: -1,
                      'data-doing-derived': 'true',
                    },
                    h(DoingGlyph, { size: 13 }),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: doing
                        ? 'dtl-action dtl-actionDoing dtl-actionDoingOn'
                        : 'dtl-action dtl-actionDoing',
                      title: doing ? t('clearDoing') : t('markDoing'),
                      'aria-label': doing ? t('clearDoing') : t('markDoing'),
                      'aria-pressed': doing,
                      onClick: function () { shared.onToggleDoing(node.id) },
                    },
                    h(DoingGlyph, { size: 13 }),
                    h('span', { className: 'dtl-actionLabel' }, doing ? t('doingNow') : t('startDoing')),
                  ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action',
                  title: t('addSubtask'),
                  'aria-label': t('addSubtask'),
                  onClick: function () { shared.onOpenAdd(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('addSubtaskShort')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action dtl-aiBreakdown',
                  title: t('aiBreakdown'),
                  'aria-label': t('aiBreakdown') + ': ' + node.title,
                  onClick: function () { shared.onAiBreakdown(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('aiBreakdown')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action dtl-actionDanger',
                  title: t('delete'),
                  'aria-label': t('delete'),
                  onClick: function () { shared.onDelete(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('delete')),
              ),
              ),
            ),
          ),
          shared.addingUnder === node.id
            ? h(InlineAdd, {
                placeholder: t('subtaskPlaceholder'),
                submitLabel: t('add'),
                cancelLabel: t('cancel'),
                onSubmit: function (title) { shared.onSubmitSubtask(node.id, title) },
                onCancel: shared.onCancelAdd,
                nested: reserve,
              })
            : null,
          folded
            ? null
            : hasChildren
              ? h(TaskTree, { id: childrenId, nodes: node.children, depth: depth + 1, t: t, shared: shared })
              : null,
        )
      }),
    )
  }

  /**
   * The flat "ready to do" list: every leaf task in tree order, with its
   * ancestor path as the meta line. Leaves are the only tasks that can be
   * marked in progress (a parent's mark is derived from its subtasks), so
   * this is the shortlist to pick the next thing from. Completing a leaf
   * here takes it off the list and the next one slides up — the same
   * complete/undo/doing/rename/delete verbs as the tree rows, minus the
   * disclosure column and the drag-to-nest affordance, which belong to
   * the tree view.
   */
  function FlatTaskList(props) {
    var leaves = props.leaves
    var t = props.t
    var shared = props.shared
    return h(
      'ul',
      { role: 'list', className: 'dtl-list dtl-flatList', 'data-flat-list': '' },
      leaves.map(function (leaf) {
        var node = leaf.node
        var doing = node.doing === true
        var pathText = leaf.trail.map(function (ancestor) { return ancestor.title }).join(' › ')
        return h(
          'li',
          {
            key: node.id,
            className: doing ? 'dtl-item dtl-itemDoing' : 'dtl-item',
            'data-task-id': node.id,
            'data-leaf': '',
          },
          h(
            'div',
            { className: 'dtl-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'dtl-check',
                role: 'checkbox',
                'aria-checked': false,
                'aria-label': t('complete') + ': ' + node.title,
                title: t('complete'),
                onClick: function () { shared.onComplete(node.id) },
              },
              h('span', { className: 'dtl-checkGlyph' }, h(CheckGlyph, { size: 14 })),
            ),
            h(
              'div',
              { className: 'dtl-bodyCol' },
              shared.editingId === node.id
                ? h(TitleEditor, {
                    initial: node.title,
                    label: t('renameHint'),
                    onCommit: function (title) { shared.onRename(node.id, title) },
                    onCancel: shared.onCancelEdit,
                  })
                : h(
                    'span',
                    {
                      className: 'dtl-title',
                      title: t('renameHint'),
                      onDoubleClick: function () { shared.onStartEdit(node.id) },
                    },
                    node.title,
                  ),
              doing || pathText !== ''
                ? h(
                    'span',
                    { className: doing ? 'dtl-sub dtl-subCombo' : 'dtl-sub' },
                    doing
                      ? h('span', { className: 'dtl-doingTag' }, h('span', null, t('doingTag')))
                      : null,
                    doing && pathText !== '' ? h('span', { 'aria-hidden': true }, '·') : null,
                    pathText !== '' ? h('span', { className: 'dtl-flatPath' }, pathText) : null,
                  )
                : null,
              h(
                'div',
                { className: 'dtl-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: doing
                      ? 'dtl-action dtl-actionDoing dtl-actionDoingOn'
                      : 'dtl-action dtl-actionDoing',
                    title: doing ? t('clearDoing') : t('markDoing'),
                    'aria-label': doing ? t('clearDoing') : t('markDoing') + ': ' + node.title,
                    'aria-pressed': doing,
                    onClick: function () { shared.onToggleDoing(node.id) },
                  },
                  h(DoingGlyph, { size: 13 }),
                  h('span', { className: 'dtl-actionLabel' }, doing ? t('doingNow') : t('startDoing')),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dtl-action dtl-actionDanger',
                    title: t('delete'),
                    'aria-label': t('delete'),
                    onClick: function () { shared.onDelete(node.id) },
                  },
                  h('span', { className: 'dtl-actionLabel' }, t('delete')),
                ),
              ),
            ),
          ),
        )
      }),
    )
  }

  TodoApp.taskList = {
    InlineAdd: InlineAdd,
    TitleEditor: TitleEditor,
    TaskTree: TaskTree,
    FlatTaskList: FlatTaskList,
  }
})()
