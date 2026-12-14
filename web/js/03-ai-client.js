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

  /** @returns {{baseURL: string, model: string, apiKey: string, dailySummaryEnabled: boolean}} */
  function defaultAiSettings() {
    return { baseURL: AI_DEFAULT_BASE_URL, model: '', apiKey: '', dailySummaryEnabled: true }
  }

  /**
   * Normalize whatever settings arrived (storage, form fields): a bare host
   * gets `/v1` appended, trailing slashes go, empty means the default.
   * The daily 23:59 wrap-up defaults on: settings written before the
   * switch existed carry no field, and absence must not read as "off".
   * @param {unknown} value
   * @returns {{baseURL: string, model: string, apiKey: string, dailySummaryEnabled: boolean}}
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
      dailySummaryEnabled: settings.dailySummaryEnabled !== false,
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

  // ---------------------------------------------------------- daily wrap-up --
  // The 23:59 summary is deliberately *not* JSON: it is a short piece of
  // prose the user reads once in the statistics view, so the model returns
  // plain text and the parser only has to see through code fences or a
  // stray heading. The prompt is strict about facts — the model may only
  // celebrate what the tally and the day's completed titles actually say —
  // and about tone: reward-like and specific, never shaming, comparative
  // or homework-like. Anything unfinished may only be mentioned as
  // already started, never as a debt.

  /**
   * Messages for one daily reward wrap-up.
   * @param {string} lang 'zh' | 'en'
   * @param {{day: string, count: number, streak: number, level: number, titles: string[], titlesTruncated: boolean, doingTitles: string[]}} context
   * @returns {{role: string, content: string}[]}
   */
  function buildDailySummaryMessages(lang, context) {
    var system = lang === 'en'
      ? [
          'You write the end-of-day reward wrap-up for a user with ADHD. Reply with ONE short piece of plain text only — no JSON, no Markdown, no list, no heading.',
          'Your job: say clearly what this user actually finished today, and praise it specifically, the way a game results screen settles up — real, earned recognition, not flattery.',
          'Facts are strict: use only the completed items and numbers given below. Never invent tasks, never describe in-progress work as finished, and when titles are unavailable (say so in the data) talk only about the count — do not guess what was done.',
          'Tone rules: name one or two concrete small actions and what finishing them means; small steps count, and finishing one row of a bigger thing counts too. Never shame, compare, or lecture; no "should", "must", or "try harder next time". Unfinished work may only be mentioned as already started — or not at all. End with one clear sentence of earned praise.',
          'Length: 2-4 sentences, about 50-90 words, in the language of the interface.',
        ].join('\n')
      : [
          '你是为 ADHD 用户写每日结尾奖励小结的助手。只输出一段简短纯文本，不要 JSON，不要 Markdown，不要列表，不要标题。',
          '你的任务：把用户今天实际完成的事情说清楚，并给予具体、真实、奖励式的肯定——像游戏结算画面一样，让用户看见自己确实做完了什么；不要空泛奉承。',
          '事实规则：只能使用下面给出的完成项和数字，不要编造没完成的事，不要把进行中说成已完成；数据里说明标题不可用时只能按数量总结，不要猜具体做了什么。可以点名一两个最具体的小动作，说明它们难在何处、做成意味着什么。',
          '语气规则：不羞辱、不比较、不说教，不写「应该」「必须」「下次要努力」这类话；小步也算数，整件事没做完、完成其中一行同样值得肯定。未完成的事只能说成「已经开始了」，或者干脆不提。最后以一句明确的肯定收尾。',
          '篇幅：2-4 句，约 80-160 个汉字，用界面相同的语言。',
        ].join('\n')
    var lines = [(lang === 'en' ? 'Date: ' : '日期：') + context.day]
    lines.push(lang === 'en'
      ? 'Rows finished today (the tally is authoritative): ' + context.count
      : '今天完成的项数（以记录为准）：' + context.count)
    if (context.count > 0) {
      lines.push(lang === 'en'
        ? 'Experience earned today: +' + context.count + ' (one point per finished row)'
        : '今天获得的经验：+' + context.count + '（每完成一行 1 点）')
    }
    if (context.level > 0) {
      lines.push(lang === 'en'
        ? 'Level at the end of this day: Lv.' + context.level
        : '截至今天结束的等级：Lv.' + context.level)
    }
    if (context.streak > 0) {
      lines.push(lang === 'en'
        ? 'Consecutive days with a finish, ending this day: ' + context.streak
        : '截至今天的连续完成天数：' + context.streak)
    }
    if (context.titles.length > 0) {
      lines.push(lang === 'en'
        ? 'Finished today, in the order they happened (a path names the larger piece of work):'
        : '今天完成的事（按发生顺序，路径表示属于哪件大事）：')
      context.titles.forEach(function (title) { lines.push('- ' + title) })
      if (context.titlesTruncated) {
        lines.push(lang === 'en'
          ? '(Further finished items exist but are not listed; the count above already includes them.)'
          : '（还有更多完成项未逐一列出，上面的总数已包含它们。）')
      }
    } else if (context.count > 0) {
      lines.push(lang === 'en'
        ? 'Finished titles are unavailable (the archive entries are gone); summarise by count only and do not guess concrete items.'
        : '完成项的标题不可用（归档行已被清除）；只能按数量总结，不要猜具体做了什么。')
    }
    if (context.doingTitles.length > 0) {
      lines.push(lang === 'en'
        ? 'Currently in progress (already started — never describe these as finished):'
        : '当前进行中（已经开始的事——不要说成已完成）：')
      context.doingTitles.forEach(function (title) { lines.push('- ' + title) })
    }
    lines.push(lang === 'en'
      ? 'Write the reward wrap-up for this day now.'
      : '请写这一天的每日奖励小结。')
    return [
      { role: 'system', content: system },
      { role: 'user', content: lines.join('\n') },
    ]
  }

  /**
   * Tolerant cleanup of the model's prose reply: code fences and a leading
   * label are stripped, whitespace is collapsed to one paragraph, and the
   * result is capped at the stored length. Throws like the breakdown
   * parser, so the caller lands in the same failed/retry state;
   * @param {unknown} content
   * @returns {string}
   */
  function parseDailySummary(content) {
    if (typeof content !== 'string' || content.trim() === '') throw new Error('empty AI reply')
    var text = content.replace(/```(?:\w+)?/gi, '')
    text = text.replace(/^\s*(?:今日小结|每日小结|今日总结|每日奖励小结|今天的总结|奖励小结|today'?s wrap-up|daily summary|reward wrap-up)\s*[:：\-—]\s*/i, '')
    text = text.replace(/\s+/g, ' ').trim()
    if (text.length >= 2 && text.charAt(0) === '"' && text.charAt(text.length - 1) === '"') {
      text = text.slice(1, -1).trim()
    }
    if (text === '') throw new Error('empty AI reply')
    return text.length > 800 ? text.slice(0, 800).trim() : text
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
    buildDailySummaryMessages: buildDailySummaryMessages,
    parseDailySummary: parseDailySummary,
  }
})()
