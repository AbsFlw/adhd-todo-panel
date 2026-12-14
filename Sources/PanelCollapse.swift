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
//  PanelCollapse.swift — folded-chip state, fold-on-attention-loss, context menu.

import AppKit

extension PanelController {
    // MARK: Collapsed state

    func noteCollapsed(_ value: Bool) {
        // The page answered — folded, refused, or unfolded by hand. Any of
        // these retires a pending retry: re-asking after a manual unfold
        // would fold the panel under the user's next click.
        if let retry = pendingCollapseRetry {
            retry.cancel()
            pendingCollapseRetry = nil
        }
        if isCollapsed != value { isCollapsed = value }
    }

    /// Fold or unfold the panel. The page owns this state; this only asks it.
    func toggleCollapse() {
        evaluate("window.__todo && window.__todo.commands && window.__todo.commands.toggleCollapse()")
    }

    /// Fold the panel because attention went elsewhere, unless the page is
    /// holding something that folding would lose (an edit, an open sheet —
    /// the page's call). The page-side command is idempotent, so the click
    /// monitor and the resign-active notification may both ask.
    func collapseIfPanelIdle(retried: Bool = false) {
        guard panel.isVisible, !isCollapsed, dragAnchor == nil, !NSApp.isHidden else { return }
        evaluate("window.__todo && window.__todo.commands && window.__todo.commands.collapseIfIdle && window.__todo.commands.collapseIfIdle()")
        // Resign-active asks land while WebKit may be suspending the page,
        // which can drop the evaluation outright, so ask once more if the
        // page never answered. The retry is cancelled by the first state
        // report that does arrive (see noteCollapsed) — a fold the page
        // refused, one it performed, and crucially one the user undid by
        // unfolding in the meantime all count as answers, so the retry
        // can never fold a panel the user just opened by hand.
        if !retried {
            pendingCollapseRetry?.cancel()
            let retry = DispatchWorkItem { [weak self] in
                guard let self = self, !self.isCollapsed else { return }
                self.collapseIfPanelIdle(retried: true)
            }
            pendingCollapseRetry = retry
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: retry)
        }
    }

    @objc func applicationDidResignActive() {
        collapseIfPanelIdle()
    }

    /// A mouse-down in some other app: the literal "clicked somewhere else".
    /// It reaches clicks the resign notification cannot — another window of
    /// an app that is already active, the desktop while Finder already owns
    /// the screen — so the panel folds on the first stray click, not only
    /// on app switches.
    func outsideClickLanded(at location: NSPoint) {
        // A click that lands on the panel itself is not "elsewhere", even
        // when it arrives while the app is still inactive (the click that
        // comes back to unfold the chip, for instance). The panel window
        // is the card plus its shadow pad, so anything inside its frame
        // reached us, not another app.
        if panel.frame.contains(location) { return }
        // Clicks in the menu bar belong to the menu bar, not to another
        // app: our own status item opens its menu from there, and folding
        // the panel under it would collapse the thing the user just went
        // to adjust (pin, language, visibility) out from under the menu.
        for screen in NSScreen.screens {
            let frame = screen.frame
            let barBottom = screen.visibleFrame.maxY
            if barBottom > frame.minY, barBottom < frame.maxY,
               location.x >= frame.minX, location.x < frame.maxX,
               location.y >= barBottom {
                return
            }
        }
        collapseIfPanelIdle()
    }

    // MARK: Context menu

    /// A right-click menu for the panel itself, so the floating card carries the
    /// window controls without a title bar.
    func showContextMenu() {
        guard let delegate = AppDelegate.shared else { return }
        delegate.makePanelMenu().popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    }
}
