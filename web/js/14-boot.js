/* Boot: context-menu suppression outside text fields, bridge ready, mount. */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var ReactDOM = TodoApp.core.ReactDOM
  var h = TodoApp.core.h
  var bridge = TodoApp.bridge.bridge
  var Panel = TodoApp.panel.Panel
  document.addEventListener('contextmenu', function (event) {
    var target = event.target
    if (target !== null && typeof target.closest === 'function'
        && target.closest('input, textarea, [contenteditable="true"]') !== null) return
    event.preventDefault()
    bridge.showMenu()
  })

  bridge.ready()
  ReactDOM.createRoot(document.getElementById('root')).render(h(Panel))
})()
