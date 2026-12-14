#!/usr/bin/env node
/**
 * End-to-end test for the 23:59 daily wrap-up.
 *
 * The claims under test:
 *
 *   - Catch-up: a document whose due day (yesterday before 23:59, today
 *     after it) has finishes but no stored wrap-up gets exactly one AI
 *     summary on load — the request carries the day's completed titles in
 *     completion order, the count, and the reward-tone rules; the stored
 *     entry snapshots count/streak/level with source 'ai'.
 *   - Idempotent: reloading does not call the model again.
 *   - Display: the summary appears only in the statistics view, with its
 *     做完了 count and experience chips.
 *   - Empty day: a due day with no finishes stores a local rest note and
 *     makes no AI call at all.
 *   - Switch off: with dailySummaryEnabled false in AI settings, nothing
 *     is generated and no request is made; the stats view says so.
 *   - Failure: a 500 lands in the stats view's failed state (no entry is
 *     stored), and its regenerate button retries the same day.
 *   - Timing: dueSummaryDay / msUntilSummaryTime pin the 23:59 rule with
 *     fixed clocks.
 *
 * The "model" is a mock HTTP server like ai-breakdown.mjs, serving the
 * same shapes but answering the wrap-up prompt with plain prose.
 * Run: node test/daily-summary.mjs
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 8151
const CDP_PORT = 9361
const AI_PORT = 8207
const ORIGIN = `http://127.0.0.1:${PORT}`
const AI_BASE = `http://127.0.0.1:${AI_PORT}/v1`
const ARTIFACTS = path.join(ROOT, 'test', 'artifacts')

// --------------------------------------------------------------- local days --

function dayKeyOf(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Mirrors TodoApp.stats.dueSummaryDay: today from 23:59 on, else yesterday. */
function dueDayKey(now = new Date()) {
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0, 0)
  if (now.getTime() >= cutoff.getTime()) return dayKeyOf(now)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  return dayKeyOf(yesterday)
}

function atOn(dayKey, hour = 12) {
  const [year, month, day] = dayKey.split('-').map(Number)
  return new Date(year, month - 1, day, hour).getTime()
}

const DUE = dueDayKey()
const DUE_NOON = atOn(DUE)

// ------------------------------------------------------------- mock model --

const requestLog = []
let summaryFaults = 0

const mockAi = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization')
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
  const url = new URL(req.url, 'http://127.0.0.1')
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    let parsed = null
    try { parsed = body === '' ? null : JSON.parse(body) } catch { parsed = null }
    requestLog.push({ method: req.method, path: url.pathname, body: parsed })
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model-1' }] }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions' && parsed !== null) {
      const text = (parsed.messages || []).map((m) => m.content || '').join('\n')
      let content
      if (text.includes('故障小结任务') && summaryFaults < 1) {
        summaryFaults += 1
        res.statusCode = 500
        res.end(JSON.stringify({ error: { message: 'mock summary boom' } }))
        return
      } else if (text.includes('故障小结任务')) {
        content = '故障小结任务已经完成，这一行为什么算数会写在这里。奖励小结：今天辛苦了。'
      } else if (text.includes('奖励小结') || text.includes('reward wrap-up')) {
        content = '今日小结：你完成了「写周报」和「整理桌面」，一行一行都算数。奖励结算：今天辛苦了。'
      } else {
        content = JSON.stringify({ type: 'steps', steps: [{ title: '打开需要的东西', minutes: 5 }] })
      }
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })
})

function summaryChats() {
  return requestLog.filter((r) => {
    if (r.path !== '/v1/chat/completions' || r.method !== 'POST' || r.body === null) return false
    const text = (r.body.messages || []).map((m) => m.content || '').join('\n')
    return text.includes('每日结尾奖励小结') || text.includes('reward wrap-up')
  })
}

// ------------------------------------------------------------------ setup --

const children = []
function cleanup() {
  for (const child of children) {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

async function waitForHttp(url, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

class Client {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.exceptions = []
    this.consoleErrors = []
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id)
        if (entry === undefined) return
        this.pending.delete(message.id)
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
        else entry.resolve(message.result)
        return
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails?.exception?.description
          || message.params.exceptionDetails?.text || 'unknown exception')
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression: `(() => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result.exceptionDetails) {
      throw new Error(`page error: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`)
    }
    return result.result.value
  }
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
  const pageTarget = list.find((target) => target.type === 'page')
  if (!pageTarget) throw new Error('no page target')
  const socket = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  return new Client(socket)
}

// ------------------------------------------------------------------- page --

const page = {
  async waitFor(expression, label, timeout = 8000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await this.client.evaluate(`return Boolean(${expression})`)) return
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error(`timed out waiting for ${label}`)
  },

  async load(doc) {
    await new Promise((resolve) => setTimeout(resolve, 420))
    const json = JSON.stringify(doc)
    await this.client.evaluate(`localStorage.setItem('todo-list.state', ${JSON.stringify(json)}); return true`)
    await this.reload()
  },

  async reload() {
    await this.client.send('Page.reload', { ignoreCache: true })
    await this.waitFor("document.querySelector('.dtl-form') !== null && document.querySelector('.dtl-loading') === null",
      'panel ready')
  },

  async setAiSettings(settings) {
    const json = JSON.stringify(settings)
    await this.client.evaluate(`localStorage.setItem('todo-list.aiSettings', ${JSON.stringify(json)}); return true`)
  },

  async state() {
    return this.client.evaluate(`
      const raw = localStorage.getItem('todo-list.state')
      return raw === null ? null : JSON.parse(raw)
    `)
  },

  async waitState(predicate, label, timeout = 8000) {
    const started = Date.now()
    let last = null
    while (Date.now() - started < timeout) {
      last = await this.state()
      if (last !== null && predicate(last)) return last
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error(`state never matched ${label}: ${JSON.stringify(last?.dailySummaries)}`)
  },

  async click(selector) {
    const ok = await this.client.evaluate(`
      const element = document.querySelector(${JSON.stringify(selector)})
      if (element === null) return false
      element.click()
      return true
    `)
    if (!ok) throw new Error(`nothing to click: ${selector}`)
    await new Promise((resolve) => setTimeout(resolve, 90))
  },

  async clickByText(scope, text) {
    const ok = await this.client.evaluate(`
      const box = document.querySelector(${JSON.stringify(scope)})
      if (box === null) return false
      const button = [...box.querySelectorAll('button')].find((b) => b.textContent.trim().includes(${JSON.stringify(text)}))
      if (button === undefined) return false
      button.click()
      return true
    `)
    if (!ok) throw new Error(`nothing labelled ${text} under ${scope}`)
    await new Promise((resolve) => setTimeout(resolve, 90))
  },

  async textOf(selector) {
    return this.client.evaluate(`return document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`)
  },

  async screenshot(name) {
    const shot = await this.client.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(ARTIFACTS, { recursive: true })
    const file = path.join(ARTIFACTS, name)
    await writeFile(file, Buffer.from(shot.data, 'base64'))
    return file
  },
}

// ------------------------------------------------------------------- docs --

function node(id, title, children = []) {
  return { id, title, children, collapsed: false, doing: false }
}

function entry(id, title, at, children = [], path = []) {
  return { task: node(id, title, children), parentId: null, index: 0, path, at }
}

/** Three finished rows on the due day: a branch of two, then a leaf. */
function docWithFinishes() {
  return {
    version: 2,
    tasks: [node('open1', '明天要做的事')],
    completed: [
      entry('desk', '整理桌面', DUE_NOON + 3600000),
      entry('report', '写周报', DUE_NOON, [node('report-data', '填数据')]),
    ],
    collapsed: false,
    xp: 3,
    history: { [DUE]: 3 },
  }
}

const enabledSettings = { baseURL: AI_BASE, model: 'mock-model-1', apiKey: '', dailySummaryEnabled: true }

// ------------------------------------------------------------------ tests --

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    process.stdout.write(`  ✓ ${name}\n`)
  } catch (error) {
    results.push({ name, ok: false, error })
    process.stdout.write(`  ✗ ${name}\n    ${error.message}\n`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`)
}

const flow = {
  async main() {
    await test('timing: due day and the 23:59 countdown pin the day rule', async () => {
      const view = await page.client.evaluate(`
        const s = TodoApp.stats
        const noon = new Date(2026, 11, 9, 12, 0, 0)
        const justBefore = new Date(2026, 11, 9, 23, 58, 0)
        const justAt = new Date(2026, 11, 9, 23, 59, 0)
        const justAfter = new Date(2026, 11, 9, 23, 59, 30)
        return {
          dueNoon: s.dueSummaryDay(noon),
          dueBefore: s.dueSummaryDay(justBefore),
          dueAt: s.dueSummaryDay(justAt),
          dueAfter: s.dueSummaryDay(justAfter),
          msNoon: s.msUntilSummaryTime(noon),
          msAfter: s.msUntilSummaryTime(justAfter),
          xpThrough: s.xpThroughDay({ '2026-12-08': 2, '2026-12-09': 3, '2026-12-10': 5 }, '2026-12-09'),
          normDefault: TodoApp.ai.normalizeAiSettings({}).dailySummaryEnabled,
          normOff: TodoApp.ai.normalizeAiSettings({ dailySummaryEnabled: false }).dailySummaryEnabled,
          parsed: TodoApp.ai.parseDailySummary('\`\`\`\\n今日小结： 今天完成了三行，算数。\\n\`\`\`'),
        }
      `)
      assertEqual(view.dueNoon, '2026-12-08', 'at noon the due day is yesterday (catch-up)')
      assertEqual(view.dueBefore, '2026-12-08', 'before 23:59 the due day is still yesterday')
      assertEqual(view.dueAt, '2026-12-09', 'at 23:59 the due day becomes today')
      assertEqual(view.dueAfter, '2026-12-09', 'after 23:59 the due day is today')
      assertEqual(view.msNoon, ((11 * 60 + 59) * 60) * 1000, 'noon waits until 23:59')
      assertEqual(view.msAfter, (24 * 3600 - 30) * 1000, 'past 23:59 the wait is a full day minus elapsed')
      assertEqual(view.xpThrough, 5, 'experience through the day sums only days up to it')
      assertEqual(view.normDefault, true, 'a settings file without the switch means on')
      assertEqual(view.normOff, false, 'an explicit false means off')
      assertEqual(view.parsed, '今天完成了三行，算数。', 'fence and label are stripped from prose replies')
    })

    await test('catch-up: a missing due-day summary is generated once, from the day’s titles', async () => {
      await page.setAiSettings(enabledSettings)
      await page.load(docWithFinishes())
      const state = await page.waitState(
        (s) => s.dailySummaries?.[DUE]?.source === 'ai', 'AI wrap-up stored')
      const stored = state.dailySummaries[DUE]
      assertEqual(stored.count, 3, 'the snapshot count is the day’s tally')
      assertEqual(stored.streak, 1, 'the snapshot streak ends on the due day')
      assertEqual(stored.level, 1, 'the snapshot level is the level at that day’s end')
      assert(stored.text.includes('写周报') && stored.text.includes('奖励结算'),
        `unexpected stored text: ${stored.text}`)
      // The seeded document had no log: it was backfilled from the archive.
      assertEqual(state.completionLog?.[DUE]?.map((row) => row.label),
        ['写周报', '写周报 › 填数据', '整理桌面'],
        'the completion log was not backfilled from the archive in completion order')
      assertEqual(summaryChats().length, 1, 'exactly one wrap-up request was made')
      const sent = JSON.stringify(summaryChats()[0].body || '')
      assert(sent.includes('写周报') && sent.includes('填数据') && sent.includes('整理桌面'),
        'the prompt did not carry every finished title')
      assert(sent.indexOf('写周报') < sent.indexOf('整理桌面'),
        'titles were not in completion order')
      assert(sent.includes('不要把进行中说成已完成'), 'the prompt lost its no-invention rule')
      assert(sent.includes('不羞辱、不比较、不说教'), 'the prompt lost its reward-tone rules')
      // Display lives in the stats view only.
      assertEqual(await page.textOf('.dtl-dailySummary'), null, 'no wrap-up outside the stats view')
      await page.click('.dtl-statsToggle')
      await page.waitFor(`document.querySelector('.dtl-dailySummaryEntry[data-day="${DUE}"]') !== null`,
        'wrap-up entry in stats')
      const entryText = await page.textOf(`.dtl-dailySummaryEntry[data-day="${DUE}"]`)
      assert(entryText.includes('完成 3 项') && entryText.includes('+3 经验'),
        `the snapshot chips are wrong: ${entryText}`)
      assert(entryText.includes('写周报'), 'the stats entry does not show the summary text')
      await page.screenshot('daily-summary.png')
    })

    await test('idempotent: reloading does not ask the model again', async () => {
      const before = summaryChats().length
      await page.reload()
      await page.waitState((s) => s.dailySummaries?.[DUE]?.source === 'ai', 'wrap-up still stored')
      await new Promise((resolve) => setTimeout(resolve, 700))
      assertEqual(summaryChats().length, before, 'a reload generated a second summary')
    })

    await test('completion log: checking a task files its titled rows under today; restore withdraws, clear completed keeps', async () => {
      const today = dayKeyOf(new Date())
      await page.setAiSettings({ ...enabledSettings, dailySummaryEnabled: false })
      await page.load({
        version: 2,
        tasks: [node('today-branch', '今天完成的分支', [node('today-branch-a', '分支里的一行')])],
        completed: [],
        collapsed: false,
        xp: 0,
        history: {},
      })
      const before = Date.now()
      await page.click('[data-task-id="today-branch"] .dtl-check')
      let state = await page.waitState(
        (s) => Array.isArray(s.completionLog?.[today]) && s.completionLog[today].length === 2,
        'branch rows filed under today')
      assertEqual(state.completionLog[today].map((row) => row.label),
        ['今天完成的分支', '今天完成的分支 › 分支里的一行'],
        'the filed rows are not the branch in tree order')
      assert(state.completionLog[today].every((row) => row.at >= before - 1000 && row.at <= Date.now() + 1000),
        'the filed rows do not carry the completion time')
      assertEqual(state.history[today], 2, 'the tally was not credited with the branch')
      // Restoring the branch takes its rows back out of the day.
      await page.click('.dtl-doneToggle')
      await page.click('[data-task-id="today-branch"] .dtl-checkOn')
      state = await page.waitState(
        (s) => s.completionLog?.[today] === undefined && s.history?.[today] === undefined,
        'restore withdrew the day’s rows')
      assertEqual(state.tasks.some((task) => task.id === 'today-branch'), true, 'the branch did not come back')
      // Complete it again, then clear the archive: the UI rows go away,
      // the day's log and tally stay.
      await page.click('[data-task-id="today-branch"] .dtl-check')
      await page.waitState(
        (s) => Array.isArray(s.completionLog?.[today]) && s.completionLog[today].length === 2,
        're-completion filed the rows again')
      await page.click('.dtl-clear')
      state = await page.waitState(
        (s) => s.completed.length === 0
          && Array.isArray(s.completionLog?.[today]) && s.completionLog[today].length === 2,
        'clear completed kept the log')
      assertEqual(state.history[today], 2, 'clear completed wiped the tally')
      assertEqual(state.completionLog[today].map((row) => row.label),
        ['今天完成的分支', '今天完成的分支 › 分支里的一行'],
        'clear completed wiped the titled rows')
    })

    await test('cleared archive: the wrap-up still names the due day from the completion log', async () => {
      const before = summaryChats().length
      await page.setAiSettings(enabledSettings)
      await page.load({
        version: 2,
        tasks: [],
        // The archive is already empty (cleared earlier); only the log and
        // the tally remember the due day.
        completed: [],
        collapsed: false,
        xp: 3,
        history: { [DUE]: 3 },
        completionLog: {
          [DUE]: [
            { at: DUE_NOON, id: 'r1', label: '写周报' },
            { at: DUE_NOON, id: 'r1a', label: '写周报 › 填数据' },
            { at: DUE_NOON + 3600000, id: 'desk', label: '整理桌面' },
          ],
        },
      })
      const state = await page.waitState(
        (s) => s.dailySummaries?.[DUE]?.source === 'ai', 'wrap-up generated from the log')
      assertEqual(summaryChats().length, before + 1, 'the wrap-up was not requested exactly once')
      const sent = JSON.stringify(summaryChats()[summaryChats().length - 1]?.body || '')
      assert(sent.includes('填数据') && sent.includes('整理桌面'),
        'the wrap-up prompt lost the cleared day’s titles')
      assertEqual(state.completed.length, 0, 'the archive came back from nowhere')
      assertEqual(state.completionLog[DUE].length, 3, 'the log did not survive the load')
    })

    await test('empty day: a local rest note is stored and the model is never called', async () => {
      const before = summaryChats().length
      const doc = {
        version: 2,
        tasks: [node('open1', '明天要做的事', [node('open1a', '先起步的一小步')])],
        completed: [],
        collapsed: false,
        xp: 0,
        history: {},
      }
      // Give the open leaf a doing mark so the rest note can name it.
      doc.tasks[0].children[0].doing = true
      await page.setAiSettings(enabledSettings)
      await page.load(doc)
      const state = await page.waitState(
        (s) => s.dailySummaries?.[DUE]?.source === 'local', 'local rest note stored')
      assert(state.dailySummaries[DUE].text.includes('休息也算数'),
        `unexpected rest note: ${state.dailySummaries[DUE].text}`)
      assert(state.dailySummaries[DUE].text.includes('先起步的一小步'),
        'the rest note did not name the already-started task')
      assertEqual(summaryChats().length, before, 'an empty day called the AI')
    })

    await test('switch off: nothing is generated, no request is made, stats says why', async () => {
      const before = summaryChats().length
      await page.setAiSettings({ ...enabledSettings, dailySummaryEnabled: false })
      await page.load(docWithFinishes())
      await new Promise((resolve) => setTimeout(resolve, 900))
      const state = await page.state()
      assertEqual(state.dailySummaries?.[DUE], undefined, 'a summary was generated while disabled')
      assertEqual(summaryChats().length, before, 'the AI was called while disabled')
      await page.click('.dtl-aiSettingsToggle')
      await page.waitFor("document.querySelector('.dtl-aiCheckInput') !== null", 'daily-summary switch')
      const checked = await page.client.evaluate(
        `return document.querySelector('.dtl-aiCheckInput').checked`)
      assertEqual(checked, false, 'the switch did not reflect the stored off state')
      await page.clickByText('.dtl-aiSettings', '取消')
      await page.click('.dtl-statsToggle')
      await page.waitFor("document.querySelector('.dtl-dailySummaryHint') !== null", 'disabled hint')
      const hint = await page.textOf('.dtl-dailySummaryHint')
      assert(hint.includes('已关闭'), `unexpected disabled hint: ${hint}`)
    })

    await test('failure: the error waits in Stats and regenerate retries the same day', async () => {
      await page.setAiSettings(enabledSettings)
      const doc = {
        version: 2,
        tasks: [],
        completed: [entry('fault', '故障小结任务', DUE_NOON)],
        collapsed: false,
        xp: 1,
        history: { [DUE]: 1 },
      }
      await page.load(doc)
      await page.click('.dtl-statsToggle')
      await page.waitFor("document.querySelector('.dtl-dailySummaryFailed') !== null", 'failed state')
      const failedText = await page.textOf('.dtl-dailySummaryFailed')
      assert(failedText.includes('mock summary boom'), `unexpected failure text: ${failedText}`)
      let state = await page.state()
      assertEqual(state.dailySummaries?.[DUE], undefined, 'a failed generation stored an entry')
      await page.clickByText('.dtl-dailySummaryFailed', '重新生成')
      state = await page.waitState(
        (s) => s.dailySummaries?.[DUE]?.source === 'ai', 'regenerated wrap-up stored')
      assert(state.dailySummaries[DUE].text.includes('故障小结任务'),
        `unexpected regenerated text: ${state.dailySummaries[DUE].text}`)
      assertEqual(summaryFaults, 1, 'the mock should have failed exactly once')
    })

    if (page.client.exceptions.length > 0) {
      throw new Error(`page exceptions: ${page.client.exceptions.join(' | ')}`)
    }
    if (page.client.consoleErrors.length > 0) {
      throw new Error(`console errors: ${page.client.consoleErrors.join(' | ')}`)
    }
  },
}

// -------------------------------------------------------------------- run --

let profile
let server
try {
  await new Promise((resolve) => mockAi.listen(AI_PORT, '127.0.0.1', resolve))
  server = mockAi
  await mkdir(ARTIFACTS, { recursive: true })
  children.push(spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: WEB,
    stdio: 'ignore',
  }))
  await waitForHttp(`${ORIGIN}/index.html`)

  profile = await mkdtemp(path.join(tmpdir(), 'todo-daily-summary-'))
  children.push(spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=900,900',
    'about:blank',
  ], { stdio: 'ignore' }))
  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`)

  page.client = await connect()
  await page.client.send('Runtime.enable')
  await page.client.send('Page.enable')
  await page.client.send('Emulation.setDeviceMetricsOverride', {
    width: 600, height: 1040, deviceScaleFactor: 2, mobile: false,
  })
  await page.client.send('Page.navigate', { url: `${ORIGIN}/index.html` })
  await page.waitFor("document.readyState === 'complete'", 'page load')

  console.log('\nDaily 23:59 wrap-up end-to-end tests (mock local model)\n')
  await flow.main()

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  console.error(`\nfatal: ${error.stack || error.message}`)
  process.exitCode = 1
} finally {
  cleanup()
  if (server) server.close()
  if (profile) await rm(profile, { recursive: true, force: true })
}
