// The voice helper's own checks, run by scripts/test-voice-helper.sh. The microphone is always a stand-in: this never
// opens one and never asks macOS for it. The last check gives macOS's recogniser a recording made with `say`.

import AVFoundation
import Speech

@MainActor final class StandInMicrophone: Microphone {
    var access: Access
    var answer = true
    var fails = false
    var asked = 0, opened = 0
    var isOpen: Bool { sound != nil }
    var waiting: CheckedContinuation<Bool, Never>?
    var holds = false
    var lost: (@MainActor () -> Void)?
    private var sound: AsyncStream<AnalyzerInput>.Continuation?

    init(_ access: Access) { self.access = access }

    func ask() async -> Bool {
        asked += 1
        return holds ? await withCheckedContinuation { waiting = $0 } : answer
    }

    func open(_ format: AVAudioFormat, lost: @escaping @MainActor () -> Void) throws -> AsyncStream<AnalyzerInput> {
        if fails { throw CocoaError(.featureUnsupported) }
        opened += 1
        self.lost = lost
        let (stream, sound) = AsyncStream<AnalyzerInput>.makeStream()
        self.sound = sound
        return stream
    }

    func hear(_ buffer: AVAudioPCMBuffer) { sound?.yield(AnalyzerInput(buffer: buffer)) }

    func close() {
        sound?.finish()
        sound = nil
    }
}

/// Says a word as it starts and the settled ones once the sound ends.
@MainActor struct StandInRecogniser: Recogniser {
    let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
    var stuck = false

    func listen(to sound: AsyncStream<AnalyzerInput>, heard: @escaping @MainActor (String, Bool) -> Void) async throws {
        heard("fix the", false)
        for await _ in sound {}
        if stuck { try? await Task.sleep(for: .seconds(60)) }
        heard("Fix the login page.", true)
    }
}

@MainActor final class Told { var events: [Event] = [] }

@main @MainActor struct Checks {
    static var failures = 0

    static func check(_ name: String, _ ok: Bool, _ detail: Any = "") {
        print(ok ? "ok    \(name)" : "FAIL  \(name) \(detail)")
        if !ok { failures += 1 }
    }

    static func until(_ limit: Double = 3, _ met: () -> Bool) async {
        let end = Date().addingTimeInterval(limit)
        while !met(), Date() < end { try? await Task.sleep(for: .milliseconds(5)) }
    }

    static func session(
        _ microphone: StandInMicrophone, longest: Duration = .seconds(60), settling: Duration = .seconds(2), stuck: Bool = false, known: Bool = true
    ) -> (Session, Told) {
        let told = Told()
        let session = Session(microphone: microphone, recogniser: { _ in known ? StandInRecogniser(stuck: stuck) : nil },
                              longest: longest, settling: settling) { told.events.append($0) }
        return (session, told)
    }

    static func main() async {
        await order()
        languages()
        callers()
        await recording()
        print(failures == 0 ? "All checks passed." : "\(failures) failed.")
        exit(failures == 0 ? 0 : 1)
    }

    static func order() async {
        var microphone = StandInMicrophone(.granted)
        var (session, told) = Checks.session(microphone)
        check("nothing opens before start", microphone.opened == 0)
        session.start("en-US")
        await until { told.events.count == 2 }
        check("listening once the microphone is open", told.events == [.listening, .heard("fix the")] && microphone.isOpen, told.events)
        check("a permission given before isn't asked for again", microphone.asked == 0)
        session.stop()
        check("stop closes the microphone at once", !microphone.isOpen)
        await until { told.events.count == 4 }
        check("the last words settle, then one end", told.events.suffix(2) == [.words("Fix the login page."), .ended(.stopped)], told.events)
        session.stop(); session.cancel()
        try? await Task.sleep(for: .milliseconds(20))
        check("nothing follows the end", told.events.count == 4)

        microphone = StandInMicrophone(.granted)
        (session, told) = Checks.session(microphone)
        session.start("en-US")
        await until { microphone.isOpen }
        session.cancel()
        check("cancel closes and ends at once", !microphone.isOpen && told.events.last == .ended(.stopped))
        try? await Task.sleep(for: .milliseconds(20))
        check("cancelled words never arrive", !told.events.contains(.words("Fix the login page.")), told.events)

        microphone = StandInMicrophone(.granted)
        (session, told) = Checks.session(microphone, longest: .milliseconds(40))
        session.start("en-US")
        await until { told.events.last == .ended(.time) }
        check("the longest time closes it", told.events.last == .ended(.time) && !microphone.isOpen, told.events)
        check("the longest time is five minutes", Session.longest == .seconds(300))

        microphone = StandInMicrophone(.granted)
        (session, told) = Checks.session(microphone, settling: .milliseconds(40), stuck: true)
        session.start("en-US")
        await until { microphone.isOpen }
        session.stop(.sleep)
        await until { told.events.last == .ended(.sleep) }
        check("settling is bounded", told.events.last == .ended(.sleep), told.events)

        microphone = StandInMicrophone(.granted)
        (session, told) = Checks.session(microphone)
        session.start("en-US")
        await until { microphone.isOpen }
        microphone.lost?()
        await until { told.events.last == .ended(.device) }
        check("a device that goes away ends it, keeping the words", told.events.suffix(2) == [.words("Fix the login page."), .ended(.device)], told.events)

        for (access, why) in [(Access.denied, Event.End.denied), (.restricted, .restricted), (.noMicrophone, .noMicrophone)] {
            microphone = StandInMicrophone(access)
            (session, told) = Checks.session(microphone)
            session.start("en-US")
            await until { !told.events.isEmpty }
            check("\(access): says so, asks nothing, opens nothing", told.events == [.ended(why)] && microphone.asked == 0 && microphone.opened == 0, told.events)
        }

        microphone = StandInMicrophone(.notAsked)
        microphone.answer = false
        (session, told) = Checks.session(microphone)
        session.start("en-US")
        await until { told.events.count == 2 }
        check("refused at macOS's question", told.events == [.asking, .ended(.denied)] && microphone.asked == 1 && microphone.opened == 0, told.events)

        microphone = StandInMicrophone(.notAsked)
        microphone.holds = true
        (session, told) = Checks.session(microphone)
        session.start("en-US")
        await until { microphone.waiting != nil }
        session.cancel()
        microphone.waiting?.resume(returning: true)
        try? await Task.sleep(for: .milliseconds(20))
        check("allowed after it was cancelled opens nothing", microphone.opened == 0 && told.events == [.asking, .ended(.stopped)], told.events)

        microphone = StandInMicrophone(.notAsked)
        (session, told) = Checks.session(microphone, known: false)
        session.start("tr-TR")
        await until { !told.events.isEmpty }
        check("a language that isn't here never asks for the microphone", told.events == [.ended(.language)] && microphone.asked == 0, told.events)

        microphone = StandInMicrophone(.granted)
        microphone.fails = true
        (session, told) = Checks.session(microphone)
        session.start("en-US")
        await until { !told.events.isEmpty }
        check("a microphone that won't open says it failed", told.events == [.ended(.failed)], told.events)
    }

    static func languages() {
        let supported = ["en-US", "en-GB", "tr-TR", "zh-CN", "zh-TW", "pt-BR"].map(Locale.init(identifier:))
        let installed = ["en-US", "en-GB"].map(Locale.init(identifier:))
        func match(_ id: String) -> String? { Languages.match(id, in: supported)?.identifier(.bcp47) }
        check("the same region comes first", match("en-GB") == "en-GB")
        check("English in Türkiye is served by the usual English", match("en-TR") == "en-US", match("en-TR") ?? "nil")
        check("scripts aren't mixed", match("zh-Hant-HK") == "zh-TW" && match("zh-Hans-SG") == "zh-CN", [match("zh-Hant-HK"), match("zh-Hans-SG")])
        check("a language macOS doesn't have", match("tlh") == nil)
        let list = Languages.list(preferred: ["tr-TR", "en-TR", "en-US", "cy-GB"], supported: supported, installed: installed)
        check("each language once, with its state", list.map(\.id) == ["tr-TR", "en-US", "cy-GB"] && list.map(\.state) == [.missing, .ready, .unsupported], list)
        check("names people know", list.first?.name == "Turkish (Türkiye)" || list.first?.name == "Turkish (Turkey)", list.first?.name ?? "")
    }

    static func callers() {
        let root = FileManager.default.temporaryDirectory.appending(path: "vix-voice-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        func file(_ path: String, _ words: String) -> URL {
            let url = root.appending(path: path)
            try! FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try! Data(words.utf8).write(to: url)
            return url
        }
        /// The path of the app's own program.
        func app(_ name: String, _ id: String, carrying words: String?) -> String {
            let contents = root.appending(path: "\(name).app/Contents")
            if let words { _ = file("\(name).app/Contents/Helpers/Vix Code Voice.app/Contents/MacOS/vix-code-voice", words) }
            _ = file("\(name).app/Contents/MacOS/other", "")
            let program = file("\(name).app/Contents/MacOS/vix-code", "")
            let info = try! PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier": id, "CFBundleExecutable": "vix-code"], format: .xml, options: 0)
            try! info.write(to: contents.appending(path: "Info.plist"))
            return program.path(percentEncoded: false)
        }
        let copy = file("Voice/Vix Code Voice.app/Contents/MacOS/vix-code-voice", "helper")
        let own = app("Vix Code", "ai.vixentio.code", carrying: "helper")
        check("the Vix Code that carries it is its caller", Caller.carries(own, copy))
        check("another program of that app is refused", !Caller.carries(own.replacing("MacOS/vix-code", with: "MacOS/other"), copy))
        check("another app is refused", !Caller.carries(app("Other", "com.example.other", carrying: "helper"), copy))
        check("a Vix Code with another helper is refused", !Caller.carries(app("Older", "ai.vixentio.code", carrying: "older"), copy))
        check("a Vix Code without one is refused", !Caller.carries(app("None", "ai.vixentio.code", carrying: nil), copy))
        check("a program in no app is refused", !Caller.carries("/bin/zsh", copy))
        check("these checks aren't Vix Code", !Caller.allowed())
        check("a running program's path is read", Caller.path(of: getpid()).map { Caller.same($0, URL(filePath: CommandLine.arguments[0])) } == true)
    }

    /// macOS's own recogniser, on a recording, through the same session, format and conversion the microphone uses.
    static func recording() async {
        guard CommandLine.arguments.count > 1, let file = try? AVAudioFile(forReading: URL(filePath: CommandLine.arguments[1])) else {
            return print("skip  no recording given")
        }
        guard let recogniser = await SystemRecogniser("en-US") else { return print("skip  English isn't on this Mac") }
        check("a language macOS has no model for here", await SystemRecogniser("tlh") == nil)
        let microphone = StandInMicrophone(.granted)
        let told = Told()
        let session = Session(microphone: microphone, recogniser: { _ in recogniser }) { told.events.append($0) }
        session.start("en-US")
        await until { microphone.isOpen }
        let converter = Converter(from: file.processingFormat, to: recogniser.format)!
        while let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096), (try? file.read(into: buffer)) != nil, buffer.frameLength > 0 {
            if let converted = converter.convert(buffer) { microphone.hear(converted) }
        }
        await until(15) { told.events.contains { if case .heard = $0 { true } else { false } } }
        session.stop()
        await until(15) { if case .ended = told.events.last { true } else { false } }
        let words = told.events.compactMap { if case .words(let text) = $0 { text } else { nil } }.joined()
        check("words appear while listening", told.events.contains { if case .heard = $0 { true } else { false } })
        check("and settle into what was said", words.lowercased().contains("login page") && words.lowercased().contains("password is empty"), words)
        check("asking for Speech Recognition was never needed", SFSpeechRecognizer.authorizationStatus() == .notDetermined)
        check("nothing was reserved or fetched", await AssetInventory.reservedLocales.isEmpty)
    }
}
