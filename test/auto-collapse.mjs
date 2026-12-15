#!/usr/bin/env node
/**
 * End-to-end test for folding on lost focus and the folded chip's doing line.
 *
 * Clicking away folds the panel (the native shell watches for outside
 * clicks and app resign-active; a plain browser's window blur stands in,
 * which is what these tests drive). Folding is refused while an edit or a
 * sheet is open, because the text those hold lives in components that
 * unmounting would discard.
 *
 * While folded, the chip carries up to three extra lines: the first three
 * tasks marked in progress — paths included for deep leaves, ellipsized
 * when long, a quiet count of any further in-progress tasks on the last
 * line — and pressing a line unfolds the panel again. With nothing in
 * progress there are no lines.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools protocol,
 * and checks the DOM and the persisted document.
 * Run: node test/auto-collapse.mjs
 *
 * No dependencies: Chrome + Node 22+ (global fetch/WebSocket).
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 8128
const CDP_PORT = 9338
const ORIGIN = `http://127.0.0.1:${PORT}`
const ARTIFACTS = path.join(ROOT, 'test', 'artifacts')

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

// ------------------------------------------------------------- documents ---

function node(id, title, extra = {}) {
  return { id, title, children: [], collapsed: false, doing: false, ...extra }
}

function documentWith(tasks, { collapsed = false } = {}) {
  return { version: 2, tasks, completed: [], collapsed, xp: 0, history: {} }
}

// ------------------------------------------------------------------- page --

const page = {
  async waitFor(expression, label, timeout = 4000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await this.client.evaluate(`return Boolean(${expression})`)) return
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error(`timed out waiting for ${label}`)
  },

  async load(doc) {
    // Let any debounced write from the previous document land first: it would
    // otherwise fire after we install the next one and overwrite it.
    await new Promise((resolve) => setTimeout(resolve, 420))
    const json = JSON.stringify(doc)
    await this.client.evaluate(`localStorage.setItem('todo-list.state', ${JSON.stringify(json)}); return true`)
    await this.reload()
  },

  async reload() {
    await this.client.send('Page.reload', { ignoreCache: true })
    // A folded document has no composer to wait for; the chip is the signal.
    await this.waitFor(
      "document.querySelector('.dtl-card') !== null && document.querySelector('.dtl-loading') === null"
      + " && (document.querySelector('.dtl-form') !== null || document.querySelector('.dtl-collapsed') !== null)",
      'panel ready')
  },

  async state() {
    return this.client.evaluate(`
      const raw = localStorage.getItem('todo-list.state')
      return raw === null ? null : JSON.parse(raw)
    `)
  },

  async waitState(predicate, label, timeout = 3000) {
    const started = Date.now()
    let last = null
    while (Date.now() - started < timeout) {
      last = await this.state()
      if (last !== null && predicate(last)) return last
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error(`state never matched ${label}: ${JSON.stringify(last)}`)
  },

  /** Everything the folded chip shows, read from the live DOM. */
  async foldView() {
    return this.client.evaluate(`
      const card = document.querySelector('.dtl-card')
      const row = document.querySelector('.dtl-foldDoing')
      const title = row === null ? null : row.querySelector('.dtl-foldDoingTitle')
      return {
        collapsed: card !== null && card.classList.contains('dtl-collapsed'),
        foldCard: card !== null && card.classList.contains('dtl-foldCard'),
        cardWidth: card === null ? null : Math.round(card.getBoundingClientRect().width),
        rows: document.querySelectorAll('.dtl-foldDoing').length,
        titles: [...document.querySelectorAll('.dtl-foldDoingTitle')].map((el) => el.textContent),
        tag: row === null ? null : (row.querySelector('.dtl-foldDoingTag')?.textContent ?? null),
        title: title === null ? null : title.textContent,
        ellipsized: title === null ? null : title.scrollWidth > title.clientWidth + 1,
        tooltip: row === null ? null : row.getAttribute('title'),
        more: document.querySelector('.dtl-foldDoingMore')?.textContent ?? null,
        count: document.querySelector('.dtl-headCount')?.textContent ?? null,
        level: document.querySelector('.dtl-headLevel')?.textContent ?? null,
        form: document.querySelector('.dtl-form') !== null,
        background: row === null ? null : getComputedStyle(row).backgroundColor,
      }
    `)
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

  /** The browser's stand-in for a click in another app: focus leaves. */
  async blur() {
    await this.client.evaluate(`window.dispatchEvent(new Event('blur')); return true`)
    await new Promise((resolve) => setTimeout(resolve, 90))
  },

  async screenshot(name) {
    const shot = await this.client.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(ARTIFACTS, { recursive: true })
    const file = path.join(ARTIFACTS, name)
    await writeFile(file, Buffer.from(shot.data, 'base64'))
    return file
  },
}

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
    // Folded from the start, one top-level task in progress.
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
      node('b', 'Beta'),
    ], { collapsed: true }))

    await test('the folded chip names the in-progress task', async () => {
      const view = await page.foldView()
      assertEqual(view.collapsed, true, 'the card is folded')
      assertEqual(view.rows, 1, 'exactly one doing line')
      assertEqual(view.tag, '正在做', 'the doing tag')
      assertEqual(view.title, 'Alpha', 'the doing title')
      assertEqual(view.tooltip, 'Alpha', 'the tooltip carries the path')
      assertEqual(view.more, null, 'no "+N more" for a single doing task')
      assertEqual(view.count, '2', 'the badge still counts the open tasks')
      assertEqual(view.level, 'Lv.1', 'the badge still carries the level')
      assertEqual(view.form, false, 'the body stays folded away')
      await page.screenshot('fold-doing.png')
    })

    await test('pressing the doing line unfolds the panel', async () => {
      await page.click('.dtl-foldDoing')
      const state = await page.waitState((s) => s.collapsed === false, 'unfolded')
      assertEqual(state.collapsed, false, 'the document unfolded')
      const view = await page.foldView()
      assertEqual(view.collapsed, false, 'the card unfolded')
      assertEqual(view.form, true, 'the composer is back')
      assertEqual(view.rows, 0, 'the doing line only shows while folded')
    })

    // Regression: a fold ask that lands right after the manual unfold
    // (the shell's delayed retry for a possibly dropped evaluation) must
    // not undo it under the user's next click; once the moment passes a
    // real click-away folds again.
    await test('a stale fold ask right after unfolding does not refold', async () => {
      await page.client.evaluate(`window.__todo.commands.collapseIfIdle(); return true`)
      await new Promise((resolve) => setTimeout(resolve, 300))
      assertEqual((await page.foldView()).collapsed, false, 'still expanded after the stale ask')
      await new Promise((resolve) => setTimeout(resolve, 1100))
      await page.blur()
      await page.waitState((s) => s.collapsed === true, 'folded by a real blur after the grace')
    })

    // Folded with doing tasks buried in a subtree and two loose at the
    // top level: three lines show the tasks in tree order with their paths,
    // the fourth is counted quietly instead of listed.
    await page.load(documentWith([
      node('box', 'Box', {
        children: [
          node('lid', 'Box lid', { doing: true }),
          node('tape', 'Box tape', { doing: true }),
        ],
      }),
      node('solo', 'Solo', { doing: true }),
      node('extra', 'Extra', { doing: true }),
    ], { collapsed: true }))

    await test('deep doing tasks show with their paths, a fourth as "+N more"', async () => {
      const view = await page.foldView()
      assertEqual(view.rows, 3, 'three doing lines, never more')
      assertEqual(view.titles, ['Box › Box lid', 'Box › Box tape', 'Solo'], 'the first three doing tasks, paths included')
      assertEqual(view.title, 'Box › Box lid', 'the first line is the first doing task')
      assertEqual(view.tooltip, 'Box › Box lid', 'the tooltip carries the whole path')
      assertEqual(view.more, '还有 1 件', 'the fourth in-progress task, counted')
      await page.screenshot('fold-doing-deep.png')
    })

    await test('the chevron still unfolds a folded chip', async () => {
      await page.click('[aria-label="展开"]')
      await page.waitState((s) => s.collapsed === false, 'unfolded by chevron')
      assertEqual((await page.foldView()).collapsed, false, 'the card unfolded')
    })

    // Exactly at the limit: three doing tasks, three lines, nothing counted.
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
      node('b', 'Beta', { doing: true }),
      node('c', 'Gamma', { doing: true }),
      node('d', 'Delta'),
    ], { collapsed: true }))

    await test('exactly three doing tasks fill all lines with no "+N more"', async () => {
      const view = await page.foldView()
      assertEqual(view.rows, 3, 'three doing lines')
      assertEqual(view.titles, ['Alpha', 'Beta', 'Gamma'], 'all three doing tasks named, tree order')
      assertEqual(view.more, null, 'nothing beyond the limit to count')
    })

    await test('pressing the third doing line unfolds too', async () => {
      await page.click('.dtl-foldDoing:nth-of-type(3), .dtl-foldDoing:last-of-type')
      await page.waitState((s) => s.collapsed === false, 'unfolded by the third line')
      assertEqual((await page.foldView()).collapsed, false, 'the card unfolded')
    })

    // Folded with nothing in progress: no line, no widened card — the chip
    // is exactly the compact badge it always was.
    await page.load(documentWith([
      node('a', 'Alpha'),
      node('b', 'Beta'),
    ], { collapsed: true }))

    await test('with nothing in progress the chip carries no doing line', async () => {
      const view = await page.foldView()
      assertEqual(view.collapsed, true, 'the card is folded')
      assertEqual(view.rows, 0, 'no doing line')
      assertEqual(view.foldCard, false, 'the card is not widened')
      assertEqual(view.count, '2', 'the badge count is untouched')
    })

    // Expanded and idle: losing focus folds it, and the fold then shows
    // the in-progress task like any other folded session.
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
      node('b', 'Beta'),
    ]))

    await test('losing focus folds an idle expanded panel', async () => {
      assertEqual((await page.foldView()).collapsed, false, 'starts expanded')
      await page.blur()
      const state = await page.waitState((s) => s.collapsed === true, 'folded on blur')
      assertEqual(state.collapsed, true, 'the fold reached the document')
      const view = await page.foldView()
      assertEqual(view.rows, 1, 'the doing line appears with the fold')
      assertEqual(view.title, 'Alpha', 'naming the in-progress task')
    })

    await test('losing focus again while folded is a harmless no-op', async () => {
      await page.blur()
      const state = await page.state()
      assertEqual(state.collapsed, true, 'still folded')
      assertEqual((await page.foldView()).rows, 1, 'the chip is unchanged')
    })

    // Mid-rename, focus leaving must not fold: the editor's text is
    // row-local and unmounting would take it with it (a real focus loss
    // blurs the input first, which commits the rename — the guard covers
    // the order where the window blur arrives first).
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
      node('b', 'Beta'),
    ]))

    await test('losing focus mid-rename leaves the panel and the edit alone', async () => {
      // Renaming is double-click-only now (no button): drive it the way
      // a user does, on the title itself.
      const started = await page.client.evaluate(`
        const title = document.querySelector('[data-task-id="a"] .dtl-title')
        if (title === null) return false
        title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
        return true
      `)
      assert(started, 'the task title was not found')
      await page.waitFor("document.querySelector('.dtl-inlineEdit input') !== null", 'rename editor')
      await page.client.evaluate(`
        const input = document.querySelector('.dtl-inlineEdit input')
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
        document.execCommand('insertText', false, ' edited')
        return true
      `)
      await page.blur()
      await new Promise((resolve) => setTimeout(resolve, 300))
      const view = await page.foldView()
      assertEqual(view.collapsed, false, 'the panel stayed expanded')
      const editor = await page.client.evaluate(`
        const input = document.querySelector('.dtl-inlineEdit input')
        return input === null ? null : input.value
      `)
      assertEqual(editor, 'Alpha edited', 'the uncommitted edit survived')
    })

    await test('once the rename commits, losing focus folds again', async () => {
      await page.client.evaluate(`
        const input = document.querySelector('.dtl-inlineEdit input')
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        return true
      `)
      const state = await page.waitState((s) => s.tasks[0].title === 'Alpha edited', 'rename committed')
      assertEqual(state.tasks[0].title, 'Alpha edited', 'the rename landed')
      await page.blur()
      await page.waitState((s) => s.collapsed === true, 'folded after committing')
      assertEqual((await page.foldView()).collapsed, true, 'the card folded')
    })

    // The composer draft is panel state, not row state: folding over it
    // and unfolding brings the words back.
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
    ]))

    await test('a composer draft survives the focus fold and the unfold', async () => {
      await page.client.evaluate(`
        const input = document.querySelector('.dtl-form .dtl-input')
        input.focus()
        document.execCommand('insertText', false, 'Draft survives')
        return true
      `)
      await page.blur()
      await page.waitState((s) => s.collapsed === true, 'folded over the draft')
      await page.click('.dtl-foldDoing')
      await page.waitState((s) => s.collapsed === false, 'unfolded again')
      const value = await page.client.evaluate(`
        return document.querySelector('.dtl-form .dtl-input')?.value ?? null
      `)
      assertEqual(value, 'Draft survives', 'the draft is still in the composer')
    })

    // A long in-progress path must ellipsize inside a bounded chip, with
    // the whole path still available in the tooltip.
    const longTitle = 'Write the quarterly retro notes and send them to the whole team before lunch'
    await page.load(documentWith([
      node('a', longTitle, { doing: true }),
      node('b', 'Beta'),
    ], { collapsed: true }))

    await test('a long doing title ellipsizes inside the folded chip', async () => {
      const view = await page.foldView()
      assertEqual(view.title, longTitle, 'the full title is in the DOM')
      assertEqual(view.tooltip, longTitle, 'the tooltip carries it whole')
      assertEqual(view.ellipsized, true, 'the line truncates instead of stretching the card')
      assert(view.foldCard, 'the folded card takes its bounded width')
      assert(view.cardWidth <= 440, `the folded card stayed bounded: ${view.cardWidth}px`)
      await page.screenshot('fold-doing-long.png')
    })

    // Light paper: the doing line follows the calm tokens.
    await page.client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    })
    await page.load(documentWith([
      node('a', 'Alpha', { doing: true }),
      node('b', 'Beta'),
    ], { collapsed: true }))

    await test('the doing line follows the light paper too', async () => {
      const view = await page.foldView()
      assertEqual(view.title, 'Alpha', 'the doing line is there in light mode')
      assertEqual(view.background, 'rgb(231, 238, 247)', 'the light accent-soft ground')
      await page.screenshot('fold-doing-light.png')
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
try {
  await mkdir(ARTIFACTS, { recursive: true })
  children.push(spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: WEB,
    stdio: 'ignore',
  }))
  await waitForHttp(`${ORIGIN}/index.html`)

  profile = await mkdtemp(path.join(tmpdir(), 'todo-autocollapse-'))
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

  console.log('\nAuto-collapse / folded doing line end-to-end tests\n')
  await flow.main()

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  console.error(`\nfatal: ${error.stack || error.message}`)
  process.exitCode = 1
} finally {
  cleanup()
  if (profile) await rm(profile, { recursive: true, force: true })
}
