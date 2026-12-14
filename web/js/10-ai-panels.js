/* AI sheet components: the breakdown preview sheet and the settings form. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var React = TodoApp.core.React
  var h = TodoApp.core.h
  var AI_DEFAULT_BASE_URL = TodoApp.ai.AI_DEFAULT_BASE_URL
  var aiMinutes = TodoApp.ai.aiMinutes
  var normalizeAiSettings = TodoApp.ai.normalizeAiSettings
  // ----------------------------------------------------------------- panel --

  /** @param {number} size @returns {import('react').ReactElement} a four-point sparkle for the AI controls. */
  function SparkleGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'currentColor',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M12 2.5l2.1 7.4 7.4 2.1-7.4 2.1L12 21.5l-2.1-7.4L2.5 12l7.4-2.1z' }),
    )
  }

  /**
   * The AI breakdown sheet: one task at a time, in flow above the list so
   * the window grows to fit it. Four phases — thinking, questions (when the
   * model says splitting blind would waste a round), steps to preview, and
   * an error with a retry. Nothing lands in the tree until the user applies.
   */
  function AiBreakdownPanel(props) {
    var t = props.t
    var ai = props.ai
    var sheetRef = React.useRef(null)
    React.useEffect(function () {
      if (sheetRef.current === null) return
      var target = sheetRef.current.querySelector('[data-ai-autofocus]')
      if (target !== null && typeof target.focus === 'function') target.focus()
    }, [])
    var head = function (title) {
      return h(
        'div',
        { className: 'dtl-aiSheetHead' },
        h('span', { className: 'dtl-aiTitle' }, title),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-aiClose',
            title: t('aiClose'),
            'aria-label': t('aiClose'),
            onClick: props.onClose,
          },
          '×',
        ),
      )
    }
    var body = null
    if (ai.phase === 'loading') {
      body = [
        h(
          'div',
          { key: 'thinking', className: 'dtl-aiLoading', role: 'status' },
          h('span', { className: 'dtl-aiSpinner', 'aria-hidden': true }),
          h('span', null, t('aiThinking')),
        ),
        h('p', { key: 'hint', className: 'dtl-aiHint' }, t('aiThinkingHint')),
        h(
          'div',
          { key: 'foot', className: 'dtl-aiFooter' },
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onClose },
            t('cancel'),
          ),
        ),
      ]
    } else if (ai.phase === 'questions') {
      var questionNodes = ai.questions.map(function (entry, index) {
        var parts = [
          h('span', { key: 'q', className: 'dtl-aiQuestionText' }, entry.question),
        ]
        if (entry.options.length > 0) {
          parts.push(h(
            'span',
            { key: 'options', className: 'dtl-aiOptions' },
            entry.options.map(function (option) {
              var active = ai.answers[index] === option
              return h(
                'button',
                {
                  key: option,
                  type: 'button',
                  className: active ? 'dtl-aiChip dtl-aiChipOn' : 'dtl-aiChip',
                  'aria-pressed': active,
                  onClick: function () { props.onAnswer(index, active ? '' : option) },
                },
                option,
              )
            }),
          ))
        }
        parts.push(h('input', {
          key: 'answer',
          type: 'text',
          className: 'dtl-input dtl-aiInput',
          value: ai.answers[index] || '',
          placeholder: t('aiAnswerPlaceholder'),
          'aria-label': entry.question,
          'data-ai-autofocus': index === 0 ? '' : undefined,
          onChange: function (event) { props.onAnswer(index, event.target.value) },
        }))
        return h('div', { key: 'question-' + index, className: 'dtl-aiQuestion' }, parts)
      })
      body = [
        h('p', { key: 'hint', className: 'dtl-aiHint' }, t('aiQuestionsHint')),
        h('div', { key: 'questions', className: 'dtl-aiQuestions' }, questionNodes),
        h(
          'div',
          { key: 'foot', className: 'dtl-aiFooter' },
          h(
            'button',
            { type: 'button', className: 'dtl-primary dtl-aiFootButton', onClick: props.onSubmitAnswers },
            h('span', null, t('aiSubmitAnswers')),
          ),
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onSkipQuestions },
            t('aiSkipQuestions'),
          ),
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onClose },
            t('cancel'),
          ),
        ),
      ]
    } else if (ai.phase === 'steps') {
      var selectedCount = 0
      ai.steps.forEach(function (step) { if (step.selected && step.title.trim() !== '') selectedCount += 1 })
      var stepNodes = ai.steps.map(function (step, index) {
        return h(
          'li',
          { key: 'step-' + index, className: step.selected ? 'dtl-aiStep' : 'dtl-aiStep dtl-aiStepOff' },
          h('input', {
            type: 'checkbox',
            className: 'dtl-aiStepCheck',
            checked: step.selected,
            'aria-label': step.title,
            onChange: function (event) { props.onToggleStep(index, event.target.checked) },
          }),
          h('input', {
            type: 'text',
            className: 'dtl-aiStepInput',
            value: step.title,
            placeholder: t('aiStepPlaceholder'),
            'aria-label': step.title,
            'data-ai-autofocus': index === 0 ? '' : undefined,
            onChange: function (event) { props.onEditStep(index, event.target.value) },
          }),
          step.minutes !== null && step.minutes !== undefined
            ? h('span', { className: 'dtl-aiMinutes' }, t('aiMinutes', { n: step.minutes }))
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'dtl-aiRemoveStep',
              title: t('aiRemoveStep'),
              'aria-label': t('aiRemoveStep') + ': ' + step.title,
              onClick: function () { props.onRemoveStep(index) },
            },
            '×',
          ),
        )
      })
      body = [
        ai.existingChildren.length > 0
          ? h('p', { key: 'note', className: 'dtl-aiNote' }, t('aiExistingNote'))
          : null,
        h('ul', { key: 'steps', role: 'list', className: 'dtl-aiSteps' }, stepNodes),
        h(
          'div',
          { key: 'foot', className: 'dtl-aiFooter' },
          h(
            'button',
            {
              type: 'button',
              className: 'dtl-primary dtl-aiFootButton',
              disabled: selectedCount === 0,
              onClick: props.onApply,
            },
            h('span', null, t('aiAddSteps', { n: selectedCount })),
          ),
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onRegenerate },
            t('aiRegenerate'),
          ),
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onClose },
            t('cancel'),
          ),
        ),
      ]
    } else {
      body = [
        h(
          'div',
          { key: 'error', className: 'dtl-aiError', role: 'alert' },
          h('p', { className: 'dtl-aiErrorText' }, t('aiError', { error: ai.error })),
          h('p', { className: 'dtl-aiHint' }, t('aiErrorHint')),
        ),
        h(
          'div',
          { key: 'foot', className: 'dtl-aiFooter' },
          h(
            'button',
            { type: 'button', className: 'dtl-primary dtl-aiFootButton', 'data-ai-autofocus': '', onClick: props.onRetry },
            h('span', null, t('aiRetry')),
          ),
          h(
            'button',
            { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onClose },
            t('cancel'),
          ),
        ),
      ]
    }
    return h(
      'section',
      {
        ref: sheetRef,
        className: 'dtl-aiSheet',
        'data-phase': ai.phase,
        'data-task-id': ai.taskId,
        'aria-label': t('aiBreakdown'),
      },
      head(ai.phase === 'questions' ? t('aiQuestionsTitle') : ai.phase === 'steps' ? t('aiStepsTitle') : t('aiBreakdown')),
      h('p', { className: 'dtl-aiTask' }, ai.pathLabel),
      body,
    )
  }

  /**
   * Local-AI settings: endpoint, model, optional key. The connection test
   * lists the endpoint's models (and fills an empty model field with the
   * first one), which is the fastest way to learn an address works.
   */
  function AiSettingsPanel(props) {
    var t = props.t
    var baseState = React.useState(props.settings.baseURL)
    var baseURL = baseState[0]
    var setBaseURL = baseState[1]
    var modelState = React.useState(props.settings.model)
    var model = modelState[0]
    var setModel = modelState[1]
    var keyState = React.useState(props.settings.apiKey)
    var apiKey = keyState[0]
    var setApiKey = keyState[1]
    var statusState = React.useState(null)
    var status = statusState[0]
    var setStatus = statusState[1]
    var testingState = React.useState(false)
    var testing = testingState[0]
    var setTesting = testingState[1]
    var dailyState = React.useState(props.settings.dailySummaryEnabled !== false)
    var dailyEnabled = dailyState[0]
    var setDailyEnabled = dailyState[1]
    var collected = function () {
      return normalizeAiSettings({
        baseURL: baseURL,
        model: model,
        apiKey: apiKey,
        dailySummaryEnabled: dailyEnabled,
      })
    }
    var test = function () {
      if (testing) return
      setTesting(true)
      setStatus(null)
      props.onListModels(collected()).then(function (models) {
        setTesting(false)
        var shown = model.trim() !== '' ? model.trim() : (models.length > 0 ? models[0] : '—')
        if (model.trim() === '' && models.length > 0) setModel(models[0])
        setStatus({ kind: 'ok', text: t('aiTestOk', { model: shown }) })
      }, function (error) {
        setTesting(false)
        setStatus({ kind: 'err', text: String(error !== null && typeof error === 'object' && error.message ? error.message : error) })
      })
    }
    var field = function (id, label, inputProps) {
      return h(
        'div',
        { className: 'dtl-aiField' },
        h('label', { className: 'dtl-aiFieldLabel', htmlFor: id }, label),
        h('input', { id: id, className: 'dtl-input dtl-aiInput', ...inputProps }),
      )
    }
    return h(
      'section',
      { className: 'dtl-aiSheet dtl-aiSettings', 'aria-label': t('aiSettingsTitle') },
      h(
        'div',
        { className: 'dtl-aiSheetHead' },
        h('span', { className: 'dtl-aiTitle' }, t('aiSettingsTitle')),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-aiClose',
            title: t('aiClose'),
            'aria-label': t('aiClose'),
            onClick: props.onClose,
          },
          '×',
        ),
      ),
      field('dtl-ai-base', t('aiBaseURL'), {
        type: 'text',
        value: baseURL,
        placeholder: AI_DEFAULT_BASE_URL,
        'aria-describedby': 'dtl-ai-base-hint',
        'data-ai-autofocus': '',
        onChange: function (event) { setBaseURL(event.target.value) },
      }),
      h('p', { id: 'dtl-ai-base-hint', className: 'dtl-aiHint' }, t('aiBaseURLHint')),
      field('dtl-ai-model', t('aiModel'), {
        type: 'text',
        value: model,
        placeholder: t('aiModelPlaceholder'),
        onChange: function (event) { setModel(event.target.value) },
      }),
      field('dtl-ai-key', t('aiApiKey'), {
        type: 'password',
        value: apiKey,
        autocomplete: 'off',
        onChange: function (event) { setApiKey(event.target.value) },
      }),
      h(
        'label',
        { className: 'dtl-aiCheck' },
        h('input', {
          type: 'checkbox',
          className: 'dtl-aiCheckInput',
          checked: dailyEnabled,
          'aria-describedby': 'dtl-ai-daily-hint',
          onChange: function (event) { setDailyEnabled(event.target.checked) },
        }),
        h('span', { className: 'dtl-aiCheckLabel' }, t('dailySummarySetting')),
      ),
      h('p', { id: 'dtl-ai-daily-hint', className: 'dtl-aiHint' }, t('dailySummarySettingHint')),
      status !== null
        ? h(
            'p',
            {
              key: 'status',
              className: status.kind === 'ok' ? 'dtl-aiTestOk' : 'dtl-aiTestErr',
              role: 'status',
            },
            status.text,
          )
        : null,
      h(
        'div',
        { className: 'dtl-aiFooter' },
        h(
          'button',
          { type: 'button', className: 'dtl-primary dtl-aiFootButton', onClick: function () { props.onSave(collected()) } },
          h('span', null, t('aiSave')),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-ghostButton dtl-aiFootButton',
            disabled: testing,
            onClick: test,
          },
          testing ? t('aiThinking') : t('aiTest'),
        ),
        h(
          'button',
          { type: 'button', className: 'dtl-ghostButton dtl-aiFootButton', onClick: props.onClose },
          t('cancel'),
        ),
      ),
    )
  }

  TodoApp.aiPanels = {
    SparkleGlyph: SparkleGlyph,
    AiBreakdownPanel: AiBreakdownPanel,
    AiSettingsPanel: AiSettingsPanel,
  }
})()
