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
//  TodoPanel.swift — the borderless NSPanel subclass, its WKWebView, activation.

import AppKit
import WebKit

// MARK: - Panel

/// Bring the accessory app forward so the panel can accept keyboard input.
/// The click that reaches a floating panel arrives while another app is in
/// front, and without this the composer would focus but never receive keys.
func activateApp() {
    if NSApp.isActive { return }
    if #available(macOS 14.0, *) {
        NSApp.activate()
    } else {
        NSApp.activate(ignoringOtherApps: true)
    }
    // The cooperative API can decline; this one is explicit.
    NSRunningApplication.current.activate(options: [.activateIgnoringOtherApps])
}

/// A borderless panel that can still become key, so the task fields accept text.
final class TodoPanel: NSPanel {
    /// Called after an activation click, so the controller can finish focusing
    /// the page once the window is key.
    var onActivationClick: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    /// A floating todo list is clicked while another app is in front. Take
    /// activation (and key status) before dispatching, so the click both lands
    /// on the control under the pointer and the panel keeps accepting keys.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown || event.type == .rightMouseDown {
            activateApp()
            // Activation completes asynchronously, so the key window is claimed
            // again on the next turn of the run loop (and on didBecomeActive).
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isVisible else { return }
                self.makeKey()
                self.onActivationClick?()
            }
        }
        super.sendEvent(event)
    }

}

/// The page is the panel's whole surface, so its view must take the very first
/// click: clicking an inactive floating panel focuses the field under the
/// pointer instead of only bringing the app forward.
final class PanelWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
