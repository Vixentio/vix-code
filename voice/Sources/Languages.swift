// The person's own languages (System Settings › General › Language & Region), and which of them this Mac can turn into
// words by itself. Only the models already here count: nothing in this helper asks macOS to fetch one, so
// `AssetInventory` is never used.

import Foundation
import Speech

struct Language: Equatable {
    /// `ready`: its model is on this Mac. `missing`: macOS has one it could add. `unsupported`: it has none.
    enum State: String { case ready, missing, unsupported }
    let id: String
    let name: String
    let state: State
}

enum Languages {
    /// As many as a list still reads well with.
    static let most = 12

    /// The one of `locales` that serves `wanted`: the same region, else the language's usual one, else any of the same
    /// language and script ("en-TR", as macOS writes English in Türkiye, is served by "en-US").
    static func match(_ wanted: String, in locales: [Locale]) -> Locale? {
        let want = parts(wanted)
        guard let language = want.language else { return nil }
        let same = locales.filter { parts($0.identifier(.bcp47)).language == language && parts($0.identifier(.bcp47)).script == want.script }
        let usual = parts(language).region
        return same.first { parts($0.identifier(.bcp47)).region == want.region }
            ?? same.first { parts($0.identifier(.bcp47)).region == usual }
            ?? same.min { $0.identifier < $1.identifier }
    }

    private static func parts(_ id: String) -> (language: String?, script: String?, region: String?) {
        let full = Locale.Language(identifier: Locale.Language(identifier: id).maximalIdentifier)
        return (full.languageCode?.identifier, full.script?.identifier, full.region?.identifier)
    }

    static func list(preferred: [String], supported: [Locale], installed: [Locale]) -> [Language] {
        var seen = Set<String>()
        return preferred.prefix(most).compactMap { wanted in
            let found = match(wanted, in: installed) ?? match(wanted, in: supported)
            let id = found?.identifier(.bcp47) ?? wanted
            guard seen.insert(id).inserted else { return nil }
            let state: Language.State = found == nil ? .unsupported : match(wanted, in: installed) == nil ? .missing : .ready
            return Language(id: id, name: Locale(identifier: "en_US").localizedString(forIdentifier: id) ?? id, state: state)
        }
    }

    /// Both of macOS's transcribers: the general one, and dictation's, which knows more languages.
    static func here() async -> [Language] {
        let supported = await SpeechTranscriber.supportedLocales + DictationTranscriber.supportedLocales
        let installed = await SpeechTranscriber.installedLocales + DictationTranscriber.installedLocales
        return list(preferred: Locale.preferredLanguages, supported: supported, installed: installed)
    }
}
