// One recording, from the press to its one last event. The microphone and the recogniser are behind protocols, so the
// order of things (what's asked, when the microphone opens, when it closes) is tested with stand-ins
// (voice/Tests/main.swift). Nothing here keeps, writes or logs sound or words.

import AVFAudio
import Speech

/// What the helper tells Vix Code, one JSON object a line on its own output (src-tauri/src/voice.rs reads them).
enum Event: Equatable {
    /// macOS is asking the person about the microphone.
    case asking
    /// The microphone is open.
    case listening
    /// Words still being worked out; each replaces the last.
    case heard(String)
    /// Words that won't change any more.
    case words(String)
    /// The microphone is closed; nothing follows.
    case ended(End)

    enum End: String {
        /// The person stopped, or Vix Code did.
        case stopped
        case time, sleep, denied, restricted, noMicrophone, device, language, failed
    }

    var line: [String: String] {
        switch self {
        case .asking: ["event": "asking"]
        case .listening: ["event": "listening"]
        case .heard(let text): ["event": "heard", "text": text]
        case .words(let text): ["event": "words", "text": text]
        case .ended(let why): ["event": "ended", "why": why.rawValue]
        }
    }
}

enum Access { case granted, notAsked, denied, restricted, noMicrophone }

@MainActor protocol Microphone: AnyObject {
    /// What macOS says now, without asking anyone.
    var access: Access { get }
    /// macOS's own question; only when `access` is `notAsked`.
    func ask() async -> Bool
    /// Opens it, giving sound in `format` until `close`. `lost`: the device went away or changed.
    func open(_ format: AVAudioFormat, lost: @escaping @MainActor () -> Void) throws -> AsyncStream<AnalyzerInput>
    func close()
}

/// A language's recogniser, ready on this Mac.
@MainActor protocol Recogniser {
    var format: AVAudioFormat { get }
    /// Works through the sound until it ends, then settles the last words. `heard`: the words, and whether they're final.
    func listen(to sound: AsyncStream<AnalyzerInput>, heard: @escaping @MainActor (String, Bool) -> Void) async throws
}

@MainActor final class Session {
    /// The longest one recording lasts, whatever happens.
    static let longest: Duration = .seconds(300)
    /// How long the last words may take to settle once the microphone is closed.
    static let settling: Duration = .seconds(4)

    private let microphone: Microphone
    private let recogniser: (String) async -> Recogniser?
    private let longest: Duration
    private let settling: Duration
    private let tell: (Event) -> Void
    private var ending: Event.End?
    private var over = false
    private var timer: Task<Void, Never>?
    private var work: Task<Void, Never>?

    init(
        microphone: Microphone, recogniser: @escaping (String) async -> Recogniser?,
        longest: Duration = Session.longest, settling: Duration = Session.settling, tell: @escaping (Event) -> Void
    ) {
        self.microphone = microphone
        self.recogniser = recogniser
        self.longest = longest
        self.settling = settling
        self.tell = tell
    }

    func start(_ language: String) {
        work = Task { await run(language) }
    }

    private func run(_ language: String) async {
        // The language first: nobody is asked for a microphone that couldn't be used.
        guard let recogniser = await recogniser(language) else { return finish(.language) }
        guard !over, ending == nil else { return finish(ending ?? .stopped) }
        switch microphone.access {
        case .granted: break
        case .denied: return finish(.denied)
        case .restricted: return finish(.restricted)
        case .noMicrophone: return finish(.noMicrophone)
        case .notAsked:
            tell(.asking)
            guard await microphone.ask() else { return finish(.denied) }
        }
        // Stopped while macOS was asking: the answer is kept by macOS, the microphone stays closed.
        guard !over, ending == nil else { return finish(ending ?? .stopped) }
        do {
            let sound = try microphone.open(recogniser.format) { [weak self] in self?.stop(.device) }
            tell(.listening)
            timer = Task { [weak self, longest] in
                try? await Task.sleep(for: longest)
                if !Task.isCancelled { self?.stop(.time) }
            }
            try await recogniser.listen(to: sound) { [weak self] text, final in
                guard let self, !over, !text.isEmpty else { return }
                tell(final ? .words(text) : .heard(text))
            }
            finish(ending ?? .failed)
        } catch {
            finish(ending ?? .failed)
        }
    }

    /// Closes the microphone now and lets the last words settle, for a moment.
    func stop(_ why: Event.End = .stopped) {
        guard !over, ending == nil else { return }
        ending = why
        microphone.close()
        timer?.cancel()
        timer = Task { [weak self, settling] in
            try? await Task.sleep(for: settling)
            if !Task.isCancelled { self?.finish(why) }
        }
    }

    /// Closes the microphone and ends at once; words not settled yet are dropped.
    func cancel() { finish(ending ?? .stopped) }

    private func finish(_ why: Event.End) {
        guard !over else { return }
        over = true
        microphone.close()
        timer?.cancel()
        work?.cancel()
        tell(.ended(why))
    }
}
