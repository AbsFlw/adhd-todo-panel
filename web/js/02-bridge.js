/* Native bridge: outward intents to the WKWebView message handler, and
 * the page-side half (window.__todo) native pushes config/documents/AI
 * replies into. Falls back to localStorage in a plain browser. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  // ---------------------------------------------------------------- bridge --

  /** The WebKit message handler injected by the native shell, when present. */
  var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.todo

  /**
   * Native services the panel needs. Without a native shell (opening
   * index.html in a browser) storage falls back to localStorage and window
   * operations become no-ops, so the UI stays inspectable during design work.
   */
  function makeBridge() {
    if (handler) {
      var post = function (payload) { handler.postMessage(payload) }
      return {
        native: true,
        load: function () { post({ type: 'load' }) },
        save: function (state) { post({ type: 'save', state: state }) },
        resize: function (width, height) { post({ type: 'resize', width: width, height: height }) },
        dragBegin: function (x, y) { post({ type: 'dragBegin', x: x, y: y }) },
        dragMove: function (x, y) { post({ type: 'dragMove', x: x, y: y }) },
        dragEnd: function () { post({ type: 'dragEnd' }) },
        togglePin: function () { post({ type: 'togglePin' }) },
        collapsed: function (value) { post({ type: 'collapsed', value: value }) },
        showMenu: function () { post({ type: 'showMenu' }) },
        ready: function () { post({ type: 'ready' }) },
        // The native shell proxies local-AI requests (WKWebView pages cannot
        // reliably fetch http://127.0.0.1 from a file:// origin), and owns
        // the settings store so they survive relaunch either way.
        aiSettingsGet: function () { post({ type: 'aiSettingsGet' }) },
        aiSettingsSave: function (settings) { post({ type: 'aiSettingsSave', settings: settings }) },
        aiChat: function (payload) { post({ type: 'aiChat', id: payload.id, settings: payload.settings, messages: payload.messages }) },
        aiModels: function (payload) { post({ type: 'aiModels', id: payload.id, settings: payload.settings }) },
        aiCancel: function (id) { post({ type: 'aiCancel', id: id }) },
      }
    }
    var KEY = 'todo-list.state'
    return {
      native: false,
      load: function () {
        var text = window.localStorage.getItem(KEY)
        window.setTimeout(function () {
          window.__todo._deliverState(text === null ? null : JSON.parse(text))
        }, 0)
      },
      save: function (state) { window.localStorage.setItem(KEY, JSON.stringify(state)) },
      resize: function () {},
      dragBegin: function () {},
      dragMove: function () {},
      dragEnd: function () {},
      togglePin: function () {
        window.__todo.apply({ pinned: !window.__todo.config.pinned })
      },
      collapsed: function () {},
      showMenu: function () {},
      ready: function () {},
      // In a plain browser there is no proxy: settings live in localStorage
      // and the AI client below fetches the local endpoint itself.
      aiSettingsGet: function () {
        var text = null
        try { text = window.localStorage.getItem('todo-list.aiSettings') } catch (error) { text = null }
        window.setTimeout(function () {
          window.__todo._deliverAISettings(text === null ? null : JSON.parse(text))
        }, 0)
      },
      aiSettingsSave: function (settings) {
        try { window.localStorage.setItem('todo-list.aiSettings', JSON.stringify(settings)) } catch (error) { /* settings just will not stick */ }
      },
      aiChat: function () {},
      aiModels: function () {},
      aiCancel: function () {},
    }
  }

  /**
   * The page-side half of the native bridge: native pushes configuration and
   * documents in, the panel pushes intents out.
   */
  var native = {
    config: { theme: 'auto', pinned: true, lang: 'zh' },
    _config: new Set(),
    _state: new Set(),
    _saveError: new Set(),
    _aiSettings: new Set(),
    _aiPending: {},

    /** Merge a configuration patch sent by the native shell. */
    apply: function (patch) {
      if (patch === null || typeof patch !== 'object') return
      for (var key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) this.config[key] = patch[key]
      }
      var snapshot = this.config
      this._config.forEach(function (listener) { listener(snapshot) })
    },

    /** Subscribe to configuration changes; fires once immediately. */
    onConfig: function (listener) {
      this._config.add(listener)
      listener(this.config)
      var set = this._config
      return function () { set.delete(listener) }
    },

    /** Subscribe to documents pushed by the native shell. */
    onState: function (listener) {
      this._state.add(listener)
      var set = this._state
      return function () { set.delete(listener) }
    },

    /** Subscribe to failed writes, so the panel can offer a retry. */
    onSaveError: function (listener) {
      this._saveError.add(listener)
      var set = this._saveError
      return function () { set.delete(listener) }
    },

    /** @param {unknown} value document pushed by native, null when absent. */
    _deliverState: function (value) {
      this._state.forEach(function (listener) { listener(value) })
    },

    _deliverSaveError: function () {
      this._saveError.forEach(function (listener) { listener() })
    },

    /** Subscribe to AI settings pushed by the shell (or localStorage). */
    onAISettings: function (listener) {
      this._aiSettings.add(listener)
      var set = this._aiSettings
      return function () { set.delete(listener) }
    },

    _deliverAISettings: function (value) {
      this._aiSettings.forEach(function (listener) { listener(value) })
    },

    /**
     * Settle one native AI request by id. Payloads are
     * `{ok: true, content}` / `{ok: true, models}` / `{ok: false, error}`.
     */
    _deliverAIResult: function (id, payload) {
      var entry = this._aiPending[id]
      if (entry === undefined) return
      delete this._aiPending[id]
      if (payload !== null && typeof payload === 'object' && payload.ok === true) entry.resolve(payload)
      else entry.reject(new Error(payload !== null && typeof payload === 'object' && payload.error ? String(payload.error) : 'AI request failed'))
    },
  }
  window.__todo = native

  var bridge = makeBridge()

  TodoApp.bridge = {
    native: native,
    bridge: bridge,
  }
})()
