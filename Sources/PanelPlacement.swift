//
//  Todo List — a standalone floating todo panel for macOS.
//
//  The panel is a borderless, transparent NSPanel whose content is a WKWebView
//  running the Harness plugin's UI unchanged. The native side contributes what
//  the plugin used to get from the Harness shell: window placement, an
//  always-on-top level, durable storage, and a menu bar presence.
//
//  Build: see build.sh. Requires macOS 12+.
//
//  PanelPlacement.swift — frame restore/resize, screen clamping, window dragging.

import AppKit

extension PanelController {
    // MARK: Placement

    /// Restore the saved frame, or park the panel top-right like the plugin.
    func restoreFrame() {
        let store = Prefs.store
        let hasFrame = store.object(forKey: Prefs.frameX) != nil
        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        if hasFrame {
            // The card has a fixed 548px width (shell.css), so a frame saved
            // by an older, narrower build must not resurrect the old layout:
            // the page would measure itself against the restored window and
            // never grow. Enforce the new width as a floor — unless the
            // panel is folded, where the badge is content-sized and the
            // page's own resize report shrinks the window right back.
            let folded = (readDocument() as? [String: Any])?["collapsed"] as? Bool ?? false
            let minWidth = folded ? 140 : defaultPanelSize.width
            var frame = NSRect(
                x: store.double(forKey: Prefs.frameX),
                y: store.double(forKey: Prefs.frameY),
                width: max(minWidth, store.double(forKey: Prefs.frameW)),
                // The folded badge is ~60pt of card + shadow padding, so a
                // larger floor would grow the window on every launch and, because
                // growth keeps the top edge, walk the panel up the screen 6pt at a
                // time. Keep the floor at or below the folded height.
                height: max(70, store.double(forKey: Prefs.frameH))
            )
            // Only restore a frame that still lands on a connected display.
            if NSScreen.screens.contains(where: { $0.visibleFrame.intersects(frame) }) {
                // Widening to the floor can push the right edge off-screen;
                // pull the panel back so the whole card is reachable. The
                // page's resize report would clamp it on load anyway, but
                // the panel is only shown after that — no visible jump.
                if frame.maxX > visible.maxX { frame.origin.x = visible.maxX - frame.width }
                if frame.origin.x < visible.minX { frame.origin.x = visible.minX }
                panel.setFrame(frame, display: false)
                return
            }
        }
        let width = defaultPanelSize.width
        let height = defaultPanelSize.height
        panel.setFrame(
            NSRect(
                x: visible.maxX - width - 20,
                y: visible.maxY - height - 40,
                width: width,
                height: height
            ),
            display: false
        )
    }

    /// Center horizontally, a little below the top of the active screen.
    /// Internal only: this recovers a panel a display change stranded
    /// offscreen (see moveBackOnScreenIfOffscreen); there is no longer a
    /// user-facing recentre button or menu item.
    private func moveBackOnScreen() {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        let frame = NSRect(
            x: visible.midX - size.width / 2,
            y: visible.maxY - size.height - 60,
            width: size.width,
            height: size.height
        )
        panel.setFrame(frame, display: true, animate: true)
        saveFrame()
    }

    /// Resize for a measured card, keeping the top-left corner in place and the
    /// whole panel on screen.
    func applyContentSize(width: CGFloat, height: CGFloat) {
        guard isReady else { return }
        let target = NSSize(
            width: max(120, ceil(width)),
            height: max(70, ceil(height))
        )
        let current = panel.frame
        if abs(current.width - target.width) < 1 && abs(current.height - target.height) < 1 { return }

        let screen = panel.screen ?? NSScreen.main
        let visible = screen?.visibleFrame ?? current
        var size = target
        size.width = min(size.width, max(140, visible.width))
        size.height = min(size.height, max(90, visible.height))

        var origin = NSPoint(x: current.minX, y: current.maxY - size.height)
        // Growth pushes the panel up rather than off the bottom of the screen.
        if origin.y < visible.minY { origin.y = visible.minY }
        if origin.y + size.height > visible.maxY { origin.y = visible.maxY - size.height }
        if origin.x + size.width > visible.maxX { origin.x = visible.maxX - size.width }
        if origin.x < visible.minX { origin.x = visible.minX }

        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        saveFrame()
    }

    func saveFrame() {
        let frame = panel.frame
        let store = Prefs.store
        store.set(Double(frame.origin.x), forKey: Prefs.frameX)
        store.set(Double(frame.origin.y), forKey: Prefs.frameY)
        store.set(Double(frame.size.width), forKey: Prefs.frameW)
        store.set(Double(frame.size.height), forKey: Prefs.frameH)
    }

    /// Keep at least a corner of the panel reachable after a drag.
    private func clampIntoScreen() {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        var frame = panel.frame
        let minVisible: CGFloat = 90
        if frame.maxX < visible.minX + minVisible { frame.origin.x = visible.minX - frame.width + minVisible }
        if frame.minX > visible.maxX - minVisible { frame.origin.x = visible.maxX - minVisible }
        if frame.maxY < visible.minY + minVisible { frame.origin.y = visible.minY - frame.height + minVisible }
        if frame.minY > visible.maxY - minVisible { frame.origin.y = visible.maxY - minVisible }
        if frame.origin != panel.frame.origin {
            panel.setFrameOrigin(frame.origin)
        }
    }

    // MARK: Dragging

    /// Anchor the drag against the page's screen-space pointer coordinates.
    func beginDrag(x: CGFloat, y: CGFloat) {
        dragAnchor = NSPoint(x: x, y: y)
        dragOrigin = panel.frame.origin
    }

    func moveDrag(x: CGFloat, y: CGFloat) {
        guard let anchor = dragAnchor, let origin = dragOrigin else { return }
        // The page's y grows downward; AppKit's window origin grows upward.
        let dx = x - anchor.x
        let dy = y - anchor.y
        panel.setFrameOrigin(NSPoint(x: origin.x + dx, y: origin.y - dy))
    }

    func endDrag() {
        dragAnchor = nil
        dragOrigin = nil
        clampIntoScreen()
        saveFrame()
    }

    /// Pull the panel back on screen after a display is added or removed.
    func moveBackOnScreenIfOffscreen() {
        let screens = NSScreen.screens
        if screens.isEmpty { return }
        let frame = panel.frame
        if screens.contains(where: { $0.visibleFrame.intersects(frame) }) { return }
        moveBackOnScreen()
    }
}
