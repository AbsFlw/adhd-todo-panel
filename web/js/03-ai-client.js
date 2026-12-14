/* Local-AI client: settings normalization, browser-direct fetch fallback,
 * native-proxy dispatch, prompt building and reply parsing. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var bridge = TodoApp.bridge.bridge
  var native = TodoApp.bridge.native
  // -------------------------------------------------------------- local AI --
  // Optional task breakdown against a local OpenAI-compatible endpoint
  // (Splash on :8000 by default; Ollama/LM Studio/llama.cpp work too). The
  // native shell proxies the HTTP calls; in a plain browser the client
  // fetches directly. Either way the model is asked for one JSON object:
  // either small steps, or a few clarifying questions when splitting the
  // task as written would likely waste a round.

  var AI_DEFAULT_BASE_URL = 'http://127.0.0.1:8000/v1'
  var AI_TIMEOUT_MS = 90000
  var aiSeq = 0
  var aiModelCache = { baseURL: null, model: null }

  /** @returns {{baseURL: string, model: string, apiKey: string}} */
  function defaultAiSettings() {
    return { baseURL: AI_DEFAULT_BASE_URL, model: '', apiKey: '' }
  }

  /**
   * Normalize whatever settings arrived (storage, form fields): a bare host
   * gets `/v1` appended, trailing slashes go, empty means the default.
   * @param {unknown} value
   * @returns {{baseURL: string, model: string, apiKey: string}}
   */
  function normalizeAiSettings(value) {
    var settings = value !== null && typeof value === 'object' ? value : {}
    var baseURL = typeof settings.baseURL === 'string' ? settings.baseURL.trim() : ''
    if (baseURL === '') baseURL = AI_DEFAULT_BASE_URL
    if (!/^https?:\/\//i.test(baseURL)) baseURL = 'http://' + baseURL
    baseURL = baseURL.replace(/\/+$/, '')
    // A bare origin (Splash serves its API under /v1 only) is the common
    // paste; a path that is already there is left alone.
    if (/^https?:\/\/[^/]+$/i.test(baseURL)) baseURL += '/v1'
    return {
      baseURL: baseURL,
      model: typeof settings.model === 'string' ? settings.model.trim() : '',
      apiKey: typeof settings.apiKey === 'string' ? settings.apiKey.trim() : '',
    }
  }

  /** @returns {Record<string, string>} headers for the local endpoint. */
  function aiHeaders(settings) {
    var headers = { 'Content-Type': 'application/json' }
    if (settings.apiKey !== '') headers.Authorization = 'Bearer ' + settings.apiKey
    return headers
  }

  /** The model ids an endpoint advertises; `[]` when it lists none. */
  async function aiBrowserModels(settings) {
    var response = await fetch(settings.baseURL + '/models', { headers: aiHeaders(settings) })
    var text = await response.text()
    if (!response.ok) throw new Error('HTTP ' + response.status + (text ? ': ' + text.slice(0, 200) : ''))
    var parsed = JSON.parse(text)
    var list = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.models) ? parsed.models : []
    var ids = []
    list.forEach(function (item) {
      var id = item !== null && typeof item === 'object' ? item.id || item.name : null
      if (typeof id === 'string' && id !== '' && ids.indexOf(id) === -1) ids.push(id)
    })
    return ids
  }

  /** Browser-side chat completion; reasoning models get one retry without it. */
  async function aiBrowserChat(settings, messages, signal) {
    var model = settings.model
    if (model === '') {
      if (aiModelCache.baseURL === settings.baseURL && aiModelCache.model !== null) {
        model = aiModelCache.model
      } else {
        var ids = await aiBrowserModels(settings)
        if (ids.length === 0) throw new Error('no models listed by ' + settings.baseURL + '/models')
        model = ids[0]
        aiModelCache = { baseURL: settings.baseURL, model: model }
      }
    }
    var attempt = async function (withReasoning) {
      var body = { model: model, messages: messages, temperature: 0.3, max_tokens: 2000, stream: false }
      // Local reasoning models (Splash) burn the token budget thinking about
      // a JSON-only answer; `low` keeps the reply itself. Servers that do
      // not know the field reject it — the caller retries once without.
      if (withReasoning) body.reasoning_effort = 'low'
      var response = await fetch(settings.baseURL + '/chat/completions', {
        method: 'POST',
        headers: aiHeaders(settings),
        body: JSON.stringify(body),
        signal: signal,
      })
      var text = await response.text()
      if (!response.ok) {
        var error = new Error('HTTP ' + response.status + (text ? ': ' + text.slice(0, 200) : ''))
        error.status = response.status
        throw error
      }
      var parsed = JSON.parse(text)
      var choice = parsed.choices && parsed.choices[0]
      var content = choice && choice.message ? choice.message.content : null
      if (typeof content !== 'string' || content.trim() === '') {
        throw new Error('AI returned empty content')
      }
      return content
    }
    try {
      return await attempt(true)
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.status === 400) return attempt(false)
      throw error
    }
  }

  /**
   * One cancellable AI request. Native mode posts to the shell proxy;
   * browser mode fetches with an AbortController (and a hard timeout).
   * @returns {{promise: Promise<any>, cancel: function}}
   */
  function aiRequest(kind, settings, messages) {
    var normalized = normalizeAiSettings(settings)
    aiSeq += 1
    var id = 'ai-' + aiSeq + '-' + Date.now().toString(36)
    if (bridge.native) {
      var promise = new Promise(function (resolve, reject) {
        native._aiPending[id] = { resolve: resolve, reject: reject }
      })
      if (kind === 'chat') bridge.aiChat({ id: id, settings: normalized, messages: messages })
      else bridge.aiModels({ id: id, settings: normalized })
      return {
        promise: promise.then(function (payload) {
          return kind === 'chat' ? payload.content : payload.models || []
        }),
        cancel: function () {
          var entry = native._aiPending[id]
          if (entry === undefined) return
          delete native._aiPending[id]
          bridge.aiCancel(id)
          var error = new Error('cancelled')
          error.name = 'AbortError'
          entry.reject(error)
        },
      }
    }
    var controller = typeof AbortController === 'function' ? new AbortController() : null
    var timedOut = false
    var timer = window.setTimeout(function () {
      timedOut = true
      if (controller !== null) controller.abort()
    }, AI_TIMEOUT_MS)
    var request = kind === 'chat'
      ? aiBrowserChat(normalized, messages, controller === null ? undefined : controller.signal)
      : aiBrowserModels(normalized)
    return {
      promise: request.then(
        function (value) { window.clearTimeout(timer); return value },
        function (error) {
          window.clearTimeout(timer)
          if (timedOut) throw new Error('timed out after ' + Math.round(AI_TIMEOUT_MS / 1000) + 's')
          throw error
        },
      ),
      cancel: function () { if (controller !== null) controller.abort() },
    }
  }

  /** Ask the local model to split `context` (see buildAiMessages). */
  function aiChat(settings, messages) {
    return aiRequest('chat', settings, messages)
  }

  /** List the models the configured endpoint offers. */
  function aiModels(settings) {
    return aiRequest('models', settings, null)
  }

  /**
   * Messages for one breakdown round. `context` carries the task path, its
   * existing subtasks, and — on a second round — the user's answers. With
   * `force` the model must return steps even if information is still thin.
   */
  function buildAiMessages(lang, context, answers, force) {
    var system = lang === 'en'
      ? [
          'You help a user with ADHD break a task into small, doable steps.',
          'Reply with ONE JSON object only — no Markdown, no explanation. Two shapes:',
          '1) Enough information: {"type":"steps","steps":[{"title":"...","minutes":10}]}',
          '2) A key detail is missing and guessing wrong would waste a round: {"type":"needs_info","questions":[{"question":"...","options":["..."]}]}',
          'options are short tappable suggested answers (2-3, omit when open-ended). At most 3 questions. If the task is clear, split it directly — do not ask for the sake of asking.',
          'Step rules: 3-7 steps (usually 4-6); one concrete, observable action per step, verb first, title short (under 12 words); each step 5-15 minutes (minutes as a number); the first step takes 2-5 minutes and needs almost no decision (open the thing, write the first line, get the item out); no vague steps like "prepare" or "think about it"; never pack two actions into one step; real order (each step builds on the last); end with a check that shows it is done.',
          'Write everything in the same language as the task title.',
        ].join('\n')
      : [
          '你是帮 ADHD 用户拆解任务的助手。只输出一个 JSON 对象，不要 Markdown，不要任何解释文字。两种输出二选一：',
          '1) 信息足够时：{"type":"steps","steps":[{"title":"...","minutes":10}]}',
          '2) 缺关键信息、猜错会白做一轮时：{"type":"needs_info","questions":[{"question":"...","options":["..."]}]}',
          'options 是可点选的简短建议答案（2-3 个，没有合适的选项就省略），最多 3 个问题。任务本身明确时不要为了提问而提问，直接拆。',
          '拆步骤的原则：3-7 步（通常 4-6 步）；每步只有一个具体可观察的动作，动词开头，标题短（30 字内）；每步预计 5-15 分钟，minutes 给数字；第一步只要 2-5 分钟、几乎不用决策（例如打开某个东西、写下第一行、拿出需要的东西）；不写「准备一下」「想一想」这类空话；一步不要塞多个动作；按真实顺序排；最后一步是能看出「做完了」的检查或收尾。',
          '所有输出用任务标题相同的语言。',
        ].join('\n')
    var lines = [(lang === 'en' ? 'Task: ' : '任务：') + context.pathLabel]
    if (context.existingChildren.length > 0) {
      lines.push(lang === 'en'
        ? 'Existing subtasks (do not repeat these):'
        : '已有的子任务（不要重复这些）：')
      context.existingChildren.forEach(function (title) { lines.push('- ' + title) })
    }
    if (answers !== null && answers.length > 0) {
      lines.push(lang === 'en'
        ? 'The user answered your questions; split the task with these in mind:'
        : '用户回答了你上次的提问，请据此拆解：')
      answers.forEach(function (pair) {
        lines.push('Q: ' + pair.question)
        lines.push('A: ' + (pair.answer !== '' ? pair.answer : (lang === 'en' ? '(skipped)' : '（略过）')))
      })
    }
    lines.push(force
      ? (lang === 'en'
          ? 'This is the second round: the user answered or chose to skip. Do not return needs_info — you must return steps. If information is still thin, give the smallest steps that can start right now.'
          : '这是第二轮：用户已经回答或选择跳过提问。不要再返回 needs_info，必须输出 steps；信息仍不全就先给出能马上开始的最小步骤。')
      : (lang === 'en'
          ? 'Split it directly if you can; only ask when a missing detail would change the steps.'
          : '能直接拆就拆；确实缺关键信息才提问。'))
    return [
      { role: 'system', content: system },
      { role: 'user', content: lines.join('\n') },
    ]
  }

  /** Trim and bound one model-supplied string; '' when nothing usable. */
  function aiText(value, maxLength) {
    if (typeof value !== 'string') return ''
    var text = value.replace(/\s+/g, ' ').trim()
    return text.length > maxLength ? text.slice(0, maxLength) : text
  }

  /** A minutes estimate out of whatever shape the model sent, or null. */
  function aiMinutes(value) {
    if (typeof value === 'number' && isFinite(value)) {
      var minutes = Math.round(value)
      return minutes >= 1 && minutes <= 240 ? minutes : null
    }
    if (typeof value === 'string') {
      var match = value.match(/\d+/)
      if (match !== null) return aiMinutes(parseInt(match[0], 10))
    }
    return null
  }

  /**
   * Parse the model's JSON reply tolerantly: code fences and surrounding
   * prose are stripped, steps/questions are normalized and capped.
   * @returns {{type: 'steps', steps: Array} | {type: 'needs_info', questions: Array}}
   */
  function parseAiBreakdown(content) {
    if (typeof content !== 'string' || content.trim() === '') throw new Error('empty AI reply')
    var text = content.replace(/```(?:json)?/gi, '')
    var start = text.indexOf('{')
    var end = text.lastIndexOf('}')
    var parsed = null
    if (start !== -1 && end > start) {
      try { parsed = JSON.parse(text.slice(start, end + 1)) } catch (error) { parsed = null }
    }
    if (parsed === null && text.trim().charAt(0) === '[') {
      try { parsed = JSON.parse(text.trim()) } catch (error) { parsed = null }
    }
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error('AI reply was not JSON: ' + content.replace(/\s+/g, ' ').slice(0, 120))
    }
    var rawSteps = Array.isArray(parsed) ? parsed
      : Array.isArray(parsed.steps) ? parsed.steps
      : Array.isArray(parsed.items) ? parsed.items : []
    var steps = []
    var seen = {}
    rawSteps.forEach(function (item) {
      var title = ''
      var minutes = null
      if (typeof item === 'string') {
        title = aiText(item, 120)
      } else if (item !== null && typeof item === 'object') {
        title = aiText(item.title || item.text || item.step || item.name || '', 120)
        minutes = aiMinutes(item.minutes !== undefined ? item.minutes : item.estimate !== undefined ? item.estimate : item.time)
      }
      if (title === '') return
      var key = title.toLowerCase()
      if (seen[key] === true) return
      seen[key] = true
      steps.push({ title: title, minutes: minutes })
    })
    var rawQuestions = !Array.isArray(parsed) && Array.isArray(parsed.questions) ? parsed.questions : []
    var questions = []
    rawQuestions.forEach(function (item) {
      var question = ''
      var options = []
      if (typeof item === 'string') {
        question = aiText(item, 160)
      } else if (item !== null && typeof item === 'object') {
        question = aiText(item.question || item.text || item.prompt || '', 160)
        var rawOptions = Array.isArray(item.options) ? item.options
          : Array.isArray(item.suggestions) ? item.suggestions : []
        rawOptions.forEach(function (option) {
          var text2 = aiText(option, 60)
          if (text2 !== '' && options.indexOf(text2) === -1) options.push(text2)
        })
      }
      if (question !== '') questions.push({ question: question, options: options.slice(0, 3) })
    })
    // Steps win only when there are steps; a needs_info reply (or questions
    // with no usable steps) goes to the questions phase.
    if (steps.length > 0 && (parsed.type !== 'needs_info' || questions.length === 0)) {
      return { type: 'steps', steps: steps.slice(0, 8) }
    }
    if (questions.length > 0) return { type: 'needs_info', questions: questions.slice(0, 3) }
    if (steps.length > 0) return { type: 'steps', steps: steps.slice(0, 8) }
    throw new Error('AI reply had neither steps nor questions')
  }

  TodoApp.ai = {
    AI_DEFAULT_BASE_URL: AI_DEFAULT_BASE_URL,
    AI_TIMEOUT_MS: AI_TIMEOUT_MS,
    defaultAiSettings: defaultAiSettings,
    normalizeAiSettings: normalizeAiSettings,
    aiHeaders: aiHeaders,
    aiRequest: aiRequest,
    aiChat: aiChat,
    aiModels: aiModels,
    buildAiMessages: buildAiMessages,
    aiText: aiText,
    aiMinutes: aiMinutes,
    parseAiBreakdown: parseAiBreakdown,
  }
})()
