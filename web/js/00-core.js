/*
 * Core runtime bindings shared by every module: React (UMD globals loaded
 * by index.html before these scripts) and the handful of constants every
 * layer needs. Classic scripts register themselves on window.TodoApp so
 * the panel keeps working from file:// — ES modules are blocked there.
 */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var React = window.React
  var ReactDOM = window.ReactDOM
  var h = React.createElement

  /**
   * Room the card's soft shadow needs inside the window. The card sits
   * centred in the stage (14px on every side, see adhd.css), so the pad
   * is the shadow's allowance on all sides, not just right and bottom.
   */
  var SHADOW_PAD = 28
  /** Debounce before a document change is written. */
  var SAVE_DELAY = 300
  /** How many in-progress tasks the folded chip names (the rest are counted). */
  var FOLDED_DOING_LIMIT = 3

  TodoApp.core = {
    React: React,
    ReactDOM: ReactDOM,
    h: h,
    SHADOW_PAD: SHADOW_PAD,
    SAVE_DELAY: SAVE_DELAY,
    FOLDED_DOING_LIMIT: FOLDED_DOING_LIMIT,
  }
})()
