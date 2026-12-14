/* Inline SVG glyphs (phantom check, chevron, grip, play, pin, ...). */

(function () {
  'use strict'

  var TodoApp = window.TodoApp || (window.TodoApp = {})
  var h = TodoApp.core.h
  /** @param {number} size @returns {import('react').ReactElement} bold phantom check. */
  function MarkGlyph(props) {
    var size = props.size === undefined ? 18 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 3.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm4 12.6 5.4 5.4L20 6.4' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} */
  function CheckGlyph(props) {
    var size = props.size === undefined ? 11 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 12 12',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.9,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm2.2 6.4 2.4 2.4 5-5.2' }),
    )
  }



  /** @param {{size?: number}} props @returns {import('react').ReactElement} */
  function ChevronGlyph(props) {
    var size = props.size === undefined ? 12 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 12 12',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm2.5 4.5 3.5 3.5 3.5-3.5' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} six-dot drag grip. */
  function GripGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    var dots = []
    var rows = [6, 12, 18]
    var columns = [9, 15]
    for (var r = 0; r < rows.length; r += 1) {
      for (var c = 0; c < columns.length; c += 1) {
        dots.push(h('circle', { key: columns[c] + '-' + rows[r], cx: columns[c], cy: rows[r], r: 1.5 }))
      }
    }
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
      dots,
    )
  }


  /** @param {{size?: number}} props @returns {import('react').ReactElement} play mark, for the DOING state. */
  function DoingGlyph(props) {
    var size = props.size === undefined ? 13 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'currentColor',
        stroke: 'none',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M5.2 3.1 12.6 8l-7.4 4.9z' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} pushpin, for always-on-top. */
  function PinGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M4.6 2.6h6.8' }),
      h('path', { d: 'M6.2 2.6v4.3L3.9 10h8.2L9.8 6.9V2.6' }),
      h('path', { d: 'M8 10v3.4' }),
    )
  }

  TodoApp.glyphs = {
    MarkGlyph: MarkGlyph,
    CheckGlyph: CheckGlyph,
    ChevronGlyph: ChevronGlyph,
    GripGlyph: GripGlyph,
    DoingGlyph: DoingGlyph,
    PinGlyph: PinGlyph,
  }
})()
