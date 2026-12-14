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
//  PanelPageBridge.swift — native<->page bridge: evaluate/push, message dispatch, navigation.

import AppKit
import WebKit

// MARK: - Native -> page / message handling

extension PanelController {
    // MARK: Native -> page

    func evaluate(_ script: String, completion: ((Any?) -> Void)? = nil) {
        webView.evaluateJavaScript(script) { result, error in
            if let error = error {
                NSLog("[todo-list] evaluate failed: \(error.localizedDescription)")
            }
            completion?(result)
        }
    }

    /// Push appearance, pin state and language to the page.
    func pushConfig() {
        guard isReady else { return }
        let language = uiLanguageIsChinese ? "zh" : "en"
        let config: [String: Any] = [
            "theme": theme,
            "pinned": isPinned,
            "lang": language,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: config),
              let json = String(data: data, encoding: .utf8)
        else { return }
        evaluate("window.__todo && window.__todo.apply(\(json))")
    }

    /// Push the stored document to the page.
    func pushDocument() {
        guard isReady else { return }
        let value = readDocument()
        let json: String
        if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
           let text = String(data: data, encoding: .utf8) {
            json = text
        } else {
            json = "null"
        }
        evaluate("window.__todo && window.__todo._deliverState(\(json))")
    }

    /// Ask the page to hand over its document synchronously, for shutdown.
    func flushForQuit() {
        let script = "window.__todo && window.__todo.commands ? window.__todo.commands.snapshot() : ''"
        var replied = false
        let reply = { [weak self] in
            guard !replied else { return }
            replied = true
            self?.saveFrame()
            self?.onQuitFlushed?()
        }
        evaluate(script) { [weak self] result in
            if let text = result as? String, !text.isEmpty {
                self?.writeDocumentText(text)
            }
            reply()
        }
        // Never let a stalled web view block quitting.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { reply() }
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else { return }

        switch type {
        case "ready":
            isReady = true
            pushConfig()
            pushDocument()
        case "load":
            pushDocument()
        case "save":
            guard let state = body["state"] else { return }
            if !writeDocument(state) {
                evaluate("window.__todo && window.__todo._deliverSaveError()")
            }
        case "resize":
            guard let width = body["width"] as? Double, let height = body["height"] as? Double else { return }
            applyContentSize(width: CGFloat(width), height: CGFloat(height))
        case "dragBegin":
            beginDrag(x: CGFloat(body["x"] as? Double ?? 0), y: CGFloat(body["y"] as? Double ?? 0))
        case "dragMove":
            moveDrag(x: CGFloat(body["x"] as? Double ?? 0), y: CGFloat(body["y"] as? Double ?? 0))
        case "dragEnd":
            endDrag()
        case "togglePin":
            togglePin()
        case "collapsed":
            guard let value = body["value"] as? Bool else { return }
            noteCollapsed(value)
        case "showMenu":
            showContextMenu()
        case "focus":
            show()
        case "aiSettingsGet":
            deliverAISettings()
        case "aiSettingsSave":
            guard let settings = body["settings"] else { return }
            saveAISettings(settings)
        case "aiChat":
            handleAIChat(body: body)
        case "aiModels":
            handleAIModels(body: body)
        case "aiCancel":
            guard let id = body["id"] as? String, !id.isEmpty else { return }
            cancelAIRequest(id: id)
        default:
            break
        }
    }

    // MARK: NSWindowDelegate

    func windowDidMove(_ notification: Notification) {
        // Only persist settled positions; drags save on release.
        if dragAnchor == nil { saveFrame() }
    }
}

// MARK: - Navigation

extension PanelController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isReady = true
        pushConfig()
        presentAfterLoad()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        NSLog("[todo-list] page failed to load: \(error)")
    }
}
