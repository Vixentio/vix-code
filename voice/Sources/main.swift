// Vix Code Voice: turns speech into words for Vix Code's message box, on this Mac. Vix Code starts one for each
// recording (src-tauri/src/voice.rs) and it ends with it. It writes no file, keeps no log and opens no connection.
//
//   vix-code-voice languages          the person's languages and whether each is ready, then ends
//   vix-code-voice listen <language>  one recording; "stop" on its input settles the last words, anything else or the
//                                     input closing (Vix Code quit or crashed) ends it at once

import AppKit

setvbuf(stdout, nil, _IONBF, 0)
signal(SIGPIPE, SIG_IGN)

/// One JSON object and a line end. Vix Code gone: nothing left to do here.
func tell(_ object: Any) {
    guard var line = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]) else { return }
    line.append(0x0A)
    do { try FileHandle.standardOutput.write(contentsOf: line) } catch { exit(1) }
}

guard Caller.allowed() else {
    tell(["event": "refused"])
    exit(2)
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "languages" where arguments.count == 1:
    Task {
        tell(["languages": await Languages.here().map { ["id": $0.id, "name": $0.name, "state": $0.state.rawValue] }])
        exit(0)
    }
case "listen" where arguments.count == 2:
    let session = Session(microphone: SystemMicrophone(), recogniser: { await SystemRecogniser($0) }) { event in
        tell(event.line)
        if case .ended = event { exit(0) }
    }
    // The Mac going to sleep, the screens off or another person's session in front: listening is over.
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
        NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { session.stop(.sleep) }
        }
    }
    Thread.detachNewThread {
        while let word = readLine(), word == "stop" { DispatchQueue.main.async { session.stop() } }
        DispatchQueue.main.async { session.cancel() }
    }
    session.start(arguments[1])
default:
    exit(64)
}
RunLoop.main.run()
