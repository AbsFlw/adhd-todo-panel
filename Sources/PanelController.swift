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
//  PanelController.swift — controller core: lifecycle, visibility, pin, appearance.
//  Concern-specific behaviour lives in extensions in sibling files (placement,
//  storage, page bridge, local-AI proxy, collapse-on-attention-loss).

import AppKit
import Carbon.HIToolbox
import WebKit

// MARK: - Controller

/// Owns the panel, the web view, persistence and the always-on-top state.
final class PanelController: NSObject, WKScriptMessageHandler, NSWindowDelegate {
    private(set) var panel: TodoPanel!
    var webView: WKWebView!
    var isReady = false
    var dragAnchor: NSPoint?
    var dragOrigin: NSPoint?
    /// Global monitor for clicks in other apps; both this and the
    /// resign-active notification fold the panel out of the way.
    var globalClickMonitor: Any?
    /// The scheduled second asking after a fold request WebKit may have
    /// dropped; any state report from the page retires it (see
    /// noteCollapsed), so a manual unfold in the meantime is never undone.
    var pendingCollapseRetry: DispatchWorkItem?
    /// In-flight local-AI requests by page-side id, and the ids the page has
    /// cancelled (checked between the model-list and chat stages, so a
    /// cancel during discovery still stops the chat call).
    var aiTasks: [String: URLSessionDataTask] = [:]
    var aiCancelled = Set<String>()
    /// Completions land on the main queue, which keeps the task table and
    /// the JavaScript delivery on one thread.
    lazy var aiSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 90
        configuration.timeoutIntervalForResource = 120
        return URLSession(configuration: configuration, delegate: nil, delegateQueue: .main)
    }()

    /// Whether the page currently shows the folded chip; mirrors the document.
    var isCollapsed = false

    /// Set while a quit is waiting for the page to hand over its document.
    var onQuitFlushed: (() -> Void)?

    // MARK: Lifecycle

    deinit {
        if let monitor = globalClickMonitor {
            NSEvent.removeMonitor(monitor)
        }
        pendingCollapseRetry?.cancel()
        NotificationCenter.default.removeObserver(self)
    }

    override init() {
        super.init()

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let controller = WKUserContentController()
        controller.add(self, name: "todo")
        configuration.userContentController = controller

        let frame = NSRect(origin: .zero, size: defaultPanelSize)
        panel = TodoPanel(
            contentRect: frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )

        webView = PanelWebView(frame: frame, configuration: configuration)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = self

        panel.contentView = webView
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovableByWindowBackground = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .utilityWindow
        panel.delegate = self
        panel.level = .floating
        panel.onActivationClick = { [weak self] in
            self?.claimFirstResponder()
        }

        // Attention leaving the panel folds it: a click in another app, or
        // any other way this app stops being the active one (⌘Tab, a
        // screen switch). The page decides whether folding is safe right
        // now — an edit or an open sheet holds it off (see collapseIfIdle
        // in web/js/13-panel.js) — so both triggers ask the same idempotent question.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(applicationDidResignActive),
            name: NSApplication.didResignActiveNotification,
            object: nil
        )
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown]
        ) { [weak self] _ in
            // A global-monitor event has no window to locate in; the
            // mouse's screen position at the click is the location.
            let point = NSEvent.mouseLocation
            DispatchQueue.main.async { [weak self] in
                self?.outsideClickLanded(at: point)
            }
        }

        seedDocumentIfNeeded()

        applyTheme(Prefs.store.string(forKey: Prefs.theme) ?? "auto")
        applyPin(Prefs.store.bool(forKey: Prefs.pinned))
        applyOpacity(Prefs.store.double(forKey: Prefs.opacity))

        restoreFrame()
        if let document = readDocument() as? [String: Any], let collapsed = document["collapsed"] as? Bool {
            noteCollapsed(collapsed)
        }

        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web") {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        } else {
            NSLog("[todo-list] web assets missing from the app bundle")
        }
    }

    // MARK: Visibility

    var isVisible: Bool { panel.isVisible }

    /// Show and focus the panel, bringing it above every other app.
    func show() {
        // ⌘H hides the whole accessory app, which would otherwise leave the
        // panel ordered out with no window to bring back.
        if NSApp.isHidden { NSApp.unhide(nil) }
        activateApp()
        panel.orderFrontRegardless()
        panel.makeKey()
        Prefs.store.set(true, forKey: Prefs.panelVisible)
    }

    /// Hide the panel without terminating; the menu bar item brings it back.
    func hide() {
        Prefs.store.set(false, forKey: Prefs.panelVisible)
        panel.orderOut(nil)
    }

    /// Make the panel key again after the app comes forward, and put the caret
    /// in the composer so a click on the panel is enough to start typing.
    func focusPanelIfVisible() {
        guard isVisible else { return }
        panel.makeKey()
        // Coming forward is the moment to reconcile the mirrored folded
        // state: a report posted while the app was inactive may have been
        // dropped with the suspended page, leaving the mirror stale —
        // asking from a stale "expanded" would re-ask the already-folded
        // page on every stray click. Ask the page where it stands.
        if isReady {
            evaluate("window.__todo && window.__todo.commands && window.__todo.commands.reportCollapsed && window.__todo.commands.reportCollapsed()")
        }
    }

    /// The web view must be the window's first responder, or key events stop at
    /// the window instead of reaching the focused field inside the page.
    func claimFirstResponder() {
        if panel.firstResponder !== webView {
            panel.makeFirstResponder(webView)
        }
    }

    func toggleVisibility() {
        if panel.isVisible {
            hide()
        } else {
            show()
        }
    }

    /// Show the panel once the page is ready. A launch is always an explicit
    /// request for the panel, so a previous session's hidden state is ignored:
    /// otherwise a menu-bar-only app could restart invisible with no way in.
    func presentAfterLoad() {
        guard !panel.isVisible else { return }
        Prefs.store.set(true, forKey: Prefs.panelVisible)
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.16
            panel.animator().alphaValue = currentOpacity
        }
    }

    // MARK: Always on top

    /// Float above every app, or behave like an ordinary window.
    func applyPin(_ pinned: Bool) {
        Prefs.store.set(pinned, forKey: Prefs.pinned)
        panel.isFloatingPanel = pinned
        panel.level = pinned ? .floating : .normal
        // join all spaces + full-screen auxiliary is what makes a panel follow
        // the user across desktops and sit above a full-screen app.
        panel.collectionBehavior = pinned
            ? [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            : [.fullScreenAuxiliary]
        if pinned && panel.isVisible {
            panel.orderFrontRegardless()
        }
        pushConfig()
    }

    var isPinned: Bool { Prefs.store.bool(forKey: Prefs.pinned) }

    func togglePin() {
        applyPin(!isPinned)
    }

    // MARK: Appearance

    func applyTheme(_ mode: String) {
        Prefs.store.set(mode, forKey: Prefs.theme)
        switch mode {
        case "light":
            NSApp.appearance = NSAppearance(named: .aqua)
        case "dark":
            NSApp.appearance = NSAppearance(named: .darkAqua)
        default:
            NSApp.appearance = nil
        }
        pushConfig()
    }

    var theme: String { Prefs.store.string(forKey: Prefs.theme) ?? "auto" }

    /// Switch the panel and the native menus between Chinese, English or the
    /// system-derived default.
    func applyLanguage(_ preference: String) {
        Prefs.store.set(preference, forKey: Prefs.language)
        uiLanguageIsChinese = resolveChinese(preference)
        pushConfig()
    }

    var languagePreference: String { Prefs.store.string(forKey: Prefs.language) ?? "auto" }

    func applyOpacity(_ value: Double) {
        let clamped = min(1.0, max(0.4, value))
        Prefs.store.set(clamped, forKey: Prefs.opacity)
        panel.alphaValue = clamped
    }

    var currentOpacity: Double {
        let value = Prefs.store.double(forKey: Prefs.opacity)
        return value <= 0 ? 1 : value
    }
}
