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
//  LocalAIProxy.swift — URLSession proxy for the page's local-AI requests.

import AppKit
import Foundation

extension PanelController {
    // MARK: Local AI proxy

    /// Trim a service URL the way the page does: scheme added, trailing
    /// slashes off, `/v1` appended to a bare origin.
    private func normalizedAIBaseURL(_ raw: String) -> String {
        var base = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if base.isEmpty { return "http://127.0.0.1:8000/v1" }
        if !base.hasPrefix("http://") && !base.hasPrefix("https://") { base = "http://" + base }
        while base.hasSuffix("/") { base.removeLast() }
        // "scheme://host" splits into exactly three slash-separated parts.
        if base.components(separatedBy: "/").count <= 3 { base += "/v1" }
        return base
    }

    /// The daily wrap-up switch. A store that has never seen the key (an
    /// install from before the switch existed) means "on", matching the
    /// registered default the page assumes for a missing field.
    private func dailySummaryEnabledSnapshot() -> Bool {
        Prefs.store.object(forKey: Prefs.dailySummaryEnabled) == nil
            ? true
            : Prefs.store.bool(forKey: Prefs.dailySummaryEnabled)
    }

    private func aiSettingsSnapshot() -> [String: Any] {
        let store = Prefs.store
        return [
            "baseURL": normalizedAIBaseURL(store.string(forKey: Prefs.aiBaseURL) ?? ""),
            "model": (store.string(forKey: Prefs.aiModel) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            "apiKey": (store.string(forKey: Prefs.aiApiKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            "dailySummaryEnabled": dailySummaryEnabledSnapshot(),
        ]
    }

    func saveAISettings(_ value: Any) {
        guard let dictionary = value as? [String: Any] else { return }
        let store = Prefs.store
        if let baseURL = dictionary["baseURL"] as? String {
            store.set(normalizedAIBaseURL(baseURL), forKey: Prefs.aiBaseURL)
        }
        if let model = dictionary["model"] as? String {
            store.set(model.trimmingCharacters(in: .whitespacesAndNewlines), forKey: Prefs.aiModel)
        }
        if let apiKey = dictionary["apiKey"] as? String {
            store.set(apiKey.trimmingCharacters(in: .whitespacesAndNewlines), forKey: Prefs.aiApiKey)
        }
        if let dailySummaryEnabled = dictionary["dailySummaryEnabled"] as? Bool {
            store.set(dailySummaryEnabled, forKey: Prefs.dailySummaryEnabled)
        }
    }

    /// Settings for one request: the page's snapshot when it sent one (it
    /// owns the form), the stored settings otherwise.
    private func aiSettings(from body: [String: Any]) -> [String: String] {
        let fallback = aiSettingsSnapshot()
        guard let sent = body["settings"] as? [String: Any] else {
            return [
                "baseURL": fallback["baseURL"] as? String ?? "",
                "model": fallback["model"] as? String ?? "",
                "apiKey": fallback["apiKey"] as? String ?? "",
            ]
        }
        return [
            "baseURL": normalizedAIBaseURL(sent["baseURL"] as? String ?? ""),
            "model": (sent["model"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            "apiKey": (sent["apiKey"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
        ]
    }

    /// Serialize a value for embedding in a JavaScript call, or nil.
    private func javascriptJSON(_ value: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
              let text = String(data: data, encoding: .utf8)
        else { return nil }
        return text
    }

    func deliverAISettings() {
        guard let json = javascriptJSON(aiSettingsSnapshot()) else { return }
        evaluate("window.__todo && window.__todo._deliverAISettings(\(json))")
    }

    private func deliverAIResult(id: String, payload: [String: Any]) {
        guard let idJSON = javascriptJSON(id), let payloadJSON = javascriptJSON(payload) else { return }
        evaluate("window.__todo && window.__todo._deliverAIResult(\(idJSON), \(payloadJSON))")
    }

    private func deliverAIError(id: String, message: String) {
        aiCancelled.remove(id)
        deliverAIResult(id: id, payload: ["ok": false, "error": message])
    }

    private func aiHTTPError(status: Int, data: Data?) -> String {
        let text = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let snippet = String(text.prefix(300))
        return "AI service returned HTTP \(status)" + (snippet.isEmpty ? "" : ": \(snippet)")
    }

    /// Run one data task under an AI request id so the page can cancel it.
    private func startAITask(
        id: String,
        request: URLRequest,
        completion: @escaping (Data?, URLResponse?, Error?) -> Void
    ) {
        let task = aiSession.dataTask(with: request) { [weak self] data, response, error in
            self?.aiTasks[id] = nil
            completion(data, response, error)
        }
        aiTasks[id] = task
        task.resume()
    }

    private func aiAuthorize(_ request: inout URLRequest, settings: [String: String]) {
        let apiKey = settings["apiKey"] ?? ""
        if !apiKey.isEmpty {
            request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        }
    }

    /// The model ids an endpoint lists; the error string rides along because
    /// the page shows it verbatim inside its own localized sentence.
    private func fetchAIModels(
        id: String,
        settings: [String: String],
        completion: @escaping ([String]?, String?) -> Void
    ) {
        guard let url = URL(string: (settings["baseURL"] ?? "") + "/models") else {
            completion(nil, "invalid service URL")
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        aiAuthorize(&request, settings: settings)
        startAITask(id: id, request: request) { [weak self] data, response, error in
            guard let self = self else { return }
            if self.aiCancelled.contains(id) { completion(nil, "cancelled"); return }
            if let error = error { completion(nil, error.localizedDescription); return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(status), let data = data else {
                completion(nil, self.aiHTTPError(status: status, data: data))
                return
            }
            var ids: [String] = []
            if let object = try? JSONSerialization.jsonObject(with: data),
               let dictionary = object as? [String: Any] {
                let list = (dictionary["data"] as? [[String: Any]])
                    ?? (dictionary["models"] as? [[String: Any]]) ?? []
                for item in list {
                    if let mid = item["id"] as? String, !mid.isEmpty, !ids.contains(mid) { ids.append(mid) }
                    else if let name = item["name"] as? String, !name.isEmpty, !ids.contains(name) { ids.append(name) }
                }
            }
            completion(ids, nil)
        }
    }

    func handleAIModels(body: [String: Any]) {
        guard let id = body["id"] as? String, !id.isEmpty else { return }
        let settings = aiSettings(from: body)
        fetchAIModels(id: id, settings: settings) { [weak self] models, error in
            guard let self = self else { return }
            if self.aiCancelled.contains(id) { self.aiCancelled.remove(id); return }
            if let error = error {
                self.deliverAIError(id: id, message: error)
            } else {
                self.aiCancelled.remove(id)
                self.deliverAIResult(id: id, payload: ["ok": true, "models": models ?? []])
            }
        }
    }

    func handleAIChat(body: [String: Any]) {
        guard let id = body["id"] as? String, !id.isEmpty else { return }
        let settings = aiSettings(from: body)
        let messages = body["messages"] as? [[String: Any]] ?? []
        guard !messages.isEmpty else {
            deliverAIError(id: id, message: "no messages")
            return
        }
        let model = settings["model"] ?? ""
        if !model.isEmpty {
            performAIChat(id: id, settings: settings, model: model, messages: messages, includeReasoning: true)
            return
        }
        // No model chosen: ask the endpoint, take the first it lists, and
        // only then spend a chat call.
        fetchAIModels(id: id, settings: settings) { [weak self] models, error in
            guard let self = self else { return }
            if self.aiCancelled.contains(id) { self.aiCancelled.remove(id); return }
            if let error = error {
                self.deliverAIError(id: id, message: error)
                return
            }
            guard let first = models?.first else {
                self.deliverAIError(id: id, message: "endpoint listed no models")
                return
            }
            self.performAIChat(id: id, settings: settings, model: first, messages: messages, includeReasoning: true)
        }
    }

    private func performAIChat(
        id: String,
        settings: [String: String],
        model: String,
        messages: [[String: Any]],
        includeReasoning: Bool
    ) {
        guard let url = URL(string: (settings["baseURL"] ?? "") + "/chat/completions") else {
            deliverAIError(id: id, message: "invalid service URL")
            return
        }
        var payload: [String: Any] = [
            "model": model,
            "messages": messages,
            "temperature": 0.3,
            "max_tokens": 2000,
            "stream": false,
        ]
        // Splash's reasoning models can spend a small token budget entirely
        // thinking; `low` keeps the JSON reply. Unknown-field servers say
        // 400, and one retry without it costs nothing.
        if includeReasoning { payload["reasoning_effort"] = "low" }
        guard let httpBody = try? JSONSerialization.data(withJSONObject: payload) else {
            deliverAIError(id: id, message: "could not encode chat request")
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        aiAuthorize(&request, settings: settings)
        request.httpBody = httpBody
        startAITask(id: id, request: request) { [weak self] data, response, error in
            guard let self = self else { return }
            if self.aiCancelled.contains(id) { self.aiCancelled.remove(id); return }
            if let error = error {
                self.deliverAIError(id: id, message: error.localizedDescription)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(status) else {
                if status == 400 && includeReasoning {
                    self.performAIChat(id: id, settings: settings, model: model, messages: messages, includeReasoning: false)
                    return
                }
                self.deliverAIError(id: id, message: self.aiHTTPError(status: status, data: data))
                return
            }
            var content: String?
            if let data = data,
               let object = try? JSONSerialization.jsonObject(with: data),
               let dictionary = object as? [String: Any],
               let choices = dictionary["choices"] as? [[String: Any]],
               let first = choices.first,
               let message = first["message"] as? [String: Any] {
                content = message["content"] as? String
            }
            guard let text = content, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                self.deliverAIError(id: id, message: "AI returned empty content")
                return
            }
            self.aiCancelled.remove(id)
            self.deliverAIResult(id: id, payload: ["ok": true, "content": text, "model": model])
        }
    }

    func cancelAIRequest(id: String) {
        aiCancelled.insert(id)
        aiTasks[id]?.cancel()
        aiTasks[id] = nil
    }

    /// Show the panel and open its AI settings sheet (menu-bar entry point).
    func openAISettings() {
        show()
        evaluate("window.__todo && window.__todo.commands && window.__todo.commands.openAISettings()")
    }
}
