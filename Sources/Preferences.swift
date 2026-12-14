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
//  Preferences.swift — UserDefaults keys/defaults, shared constants, language resolution.

import AppKit
import Carbon.HIToolbox

// MARK: - Constants

/// Pixels the page reserves around the card for its hard offset shadows.
let shadowPad: CGFloat = 28
/// Fallback panel size until the page reports its measured card size.
/// The width mirrors the card's fixed 548px in shell.css (plus shadow
/// padding); the height only has to be a sane first frame, the page's
/// measured height replaces it as soon as it loads.
let defaultPanelSize = NSSize(width: 548 + shadowPad, height: 900)
/// Carbon signature identifying this app's global hot key ('TDLS').
let hotKeySignature: OSType = 0x54444C53
let hotKeyIdentifier: UInt32 = 1

// MARK: - Preferences

/// Small, non-document state kept in UserDefaults.
enum Prefs {
    static let pinned = "pinned"
    static let theme = "theme"
    static let language = "language"
    static let opacity = "opacity"
    static let frameX = "frameX"
    static let frameY = "frameY"
    static let frameW = "frameW"
    static let frameH = "frameH"
    static let panelVisible = "panelVisible"
    static let aiBaseURL = "aiBaseURL"
    static let aiModel = "aiModel"
    static let aiApiKey = "aiApiKey"
    static let dailySummaryEnabled = "dailySummaryEnabled"

    static var store: UserDefaults { UserDefaults.standard }

    /// Register the defaults a fresh install should start from.
    static func registerDefaults() {
        store.register(defaults: [
            pinned: true,
            theme: "auto",
            language: "auto",
            opacity: 1.0,
            panelVisible: true,
            // The local model this Mac already runs (Splash). An empty model
            // means "ask the endpoint and take the first one it lists".
            aiBaseURL: "http://127.0.0.1:8000/v1",
            aiModel: "",
            aiApiKey: "",
            // The 23:59 daily wrap-up in the stats view, on unless the
            // user turned it off in AI settings.
            dailySummaryEnabled: true,
        ])
    }
}

// MARK: - Language

/// Resolve whether the UI should speak Chinese. An explicit preference wins;
/// otherwise a Chinese preferred language plus a Chinese-region locale decides,
/// which covers systems whose first language is an English variant.
func resolveChinese(_ preference: String) -> Bool {
    switch preference {
    case "zh": return true
    case "en": return false
    default:
        let languages = Locale.preferredLanguages
        if let first = languages.first, first.hasPrefix("zh") { return true }
        let region = (Locale.current as NSLocale).object(forKey: NSLocale.Key.countryCode) as? String ?? ""
        let chineseRegions: Set<String> = ["CN", "HK", "TW", "MO", "SG"]
        return chineseRegions.contains(region) && languages.contains { $0.hasPrefix("zh") }
    }
}

/// Whether native menus currently render in Chinese; refreshed on every change.
var uiLanguageIsChinese = true
