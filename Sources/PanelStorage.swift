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
//  PanelStorage.swift — the JSON document on disk: seed-once import, atomic read/write.

import AppKit
import Foundation

extension PanelController {
    // MARK: Storage

    private var supportDirectory: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("TodoList", isDirectory: true)
    }

    var documentURL: URL {
        supportDirectory.appendingPathComponent("state.json")
    }

    /// Import the Harness plugin's document once, so the panel opens with the
    /// tasks the user already had inside the harness.
    func seedDocumentIfNeeded() {
        let fileManager = FileManager.default
        guard !fileManager.fileExists(atPath: documentURL.path) else { return }
        let home = ProcessInfo.processInfo.environment["DSH_HOME"]
            ?? (NSHomeDirectory() + "/.dsh")
        let pluginState = URL(fileURLWithPath: home)
            .appendingPathComponent("plugins/todo-list/state.json")
        guard fileManager.fileExists(atPath: pluginState.path) else { return }
        do {
            try fileManager.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
            try fileManager.copyItem(at: pluginState, to: documentURL)
            NSLog("[todo-list] imported tasks from the Harness plugin state")
        } catch {
            NSLog("[todo-list] could not import plugin state: \(error)")
        }
    }

    /// The stored document, or NSNull when there is none yet.
    func readDocument() -> Any {
        guard let data = try? Data(contentsOf: documentURL),
              let object = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        else { return NSNull() }
        return object
    }

    /// Write the document if it has a usable shape. Returns whether it stuck.
    @discardableResult
    func writeDocument(_ value: Any) -> Bool {
        guard let dictionary = value as? [String: Any],
              dictionary["tasks"] is [Any],
              dictionary["completed"] is [Any]
        else { return false }
        do {
            try FileManager.default.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: dictionary, options: [.sortedKeys])
            try data.write(to: documentURL, options: [.atomic])
            if let collapsed = dictionary["collapsed"] as? Bool { noteCollapsed(collapsed) }
            return true
        } catch {
            NSLog("[todo-list] write failed: \(error)")
            return false
        }
    }

    /// Write a document handed over as JSON text during shutdown.
    func writeDocumentText(_ text: String) {
        guard let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data)
        else { return }
        writeDocument(object)
    }

    /// Reveal the JSON document in Finder.
    func openDataFolder() {
        try? FileManager.default.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
        NSWorkspace.shared.open(supportDirectory)
    }
}
