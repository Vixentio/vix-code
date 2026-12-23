// The real microphone and macOS's own recogniser (SpeechAnalyzer, macOS 26). Both work in memory and on this Mac.

import AVFoundation
import Speech

@MainActor final class SystemMicrophone: Microphone {
    private var engine: AVAudioEngine?
    private var sound: AsyncStream<AnalyzerInput>.Continuation?
    private var change: NSObjectProtocol?

    var access: Access {
        guard AVCaptureDevice.default(for: .audio) != nil else { return .noMicrophone }
        return switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: .granted
        case .notDetermined: .notAsked
        case .restricted: .restricted
        default: .denied
        }
    }

    func ask() async -> Bool { await AVCaptureDevice.requestAccess(for: .audio) }

    func open(_ format: AVAudioFormat, lost: @escaping @MainActor () -> Void) throws -> AsyncStream<AnalyzerInput> {
        let engine = AVAudioEngine()
        let natural = engine.inputNode.outputFormat(forBus: 0)
        guard natural.sampleRate > 0, natural.channelCount > 0, let converter = Converter(from: natural, to: format) else {
            throw CocoaError(.featureUnsupported)
        }
        let (stream, sound) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(256))
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: natural, block: Self.tap(converter, sound))
        engine.prepare()
        change = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in
            MainActor.assumeIsolated { lost() }
        }
        self.engine = engine
        self.sound = sound
        do { try engine.start() } catch { close(); throw error }
        return stream
    }

    /// Runs on the audio thread, so it belongs to no actor.
    private nonisolated static func tap(_ converter: Converter, _ sound: AsyncStream<AnalyzerInput>.Continuation) -> AVAudioNodeTapBlock {
        { buffer, _ in
            if let converted = converter.convert(buffer) { sound.yield(AnalyzerInput(buffer: converted)) }
        }
    }

    func close() {
        if let change { NotificationCenter.default.removeObserver(change) }
        change = nil
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        sound?.finish()
        sound = nil
    }
}

/// The device's sound in the recogniser's format. Used from one thread at a time: the tap's.
final class Converter: @unchecked Sendable {
    private let converter: AVAudioConverter

    init?(from: AVAudioFormat, to: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: from, to: to) else { return nil }
        converter.primeMethod = .none
        self.converter = converter
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let to = converter.outputFormat
        let room = AVAudioFrameCount((Double(buffer.frameLength) * to.sampleRate / buffer.format.sampleRate).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: room) else { return nil }
        var given = false
        var problem: NSError?
        converter.convert(to: out, error: &problem) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        return problem == nil && out.frameLength > 0 ? out : nil
    }
}

struct SystemRecogniser: Recogniser {
    private enum Module { case speech(SpeechTranscriber), dictation(DictationTranscriber) }
    private let module: Module
    let format: AVAudioFormat

    /// Nil when this Mac has no model for the language. It never asks macOS to fetch one.
    init?(_ language: String) async {
        if SpeechTranscriber.isAvailable, let locale = Languages.match(language, in: await SpeechTranscriber.installedLocales) {
            let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            if let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) {
                (module, self.format) = (.speech(transcriber), format)
                return
            }
        }
        guard let locale = Languages.match(language, in: await DictationTranscriber.installedLocales) else { return nil }
        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return nil }
        (module, self.format) = (.dictation(transcriber), format)
    }

    func listen(to sound: AsyncStream<AnalyzerInput>, heard: @escaping @MainActor (String, Bool) -> Void) async throws {
        let analyzer: SpeechAnalyzer
        let results: Task<Void, Error>
        switch module {
        case .speech(let transcriber):
            analyzer = SpeechAnalyzer(modules: [transcriber])
            results = Task { for try await result in transcriber.results { heard(String(result.text.characters), result.isFinal) } }
        case .dictation(let transcriber):
            analyzer = SpeechAnalyzer(modules: [transcriber])
            results = Task { for try await result in transcriber.results { heard(String(result.text.characters), result.isFinal) } }
        }
        do {
            if let last = try await analyzer.analyzeSequence(sound) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            try await results.value
        } catch {
            results.cancel()
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }
}
