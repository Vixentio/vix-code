// Who may use this helper: the Vix Code that carries it, and nobody else. It has a microphone permission of its own, so
// a copy someone starts by hand, or an agent's command in Vix Code's terminal, must get nothing from it.
// It runs from a copy outside that app (src-tauri/src/voice/macos.rs says why), so it looks from the program that
// started it, not from where it is itself.

import Foundation
import Security

enum Caller {
    static let app = "ai.vixentio.code"

    /// Whether the program at `path` is a Vix Code's own (`Vix Code.app/Contents/MacOS/…`) and that app carries the
    /// very helper at `helper`.
    static func carries(_ path: String, _ helper: URL) -> Bool {
        let contents = URL(filePath: path).deletingLastPathComponent().deletingLastPathComponent()
        guard contents.lastPathComponent == "Contents", let data = try? Data(contentsOf: contents.appending(path: "Info.plist")),
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              info["CFBundleIdentifier"] as? String == app, let name = info["CFBundleExecutable"] as? String,
              !name.isEmpty, !name.contains("/"), same(path, contents.appending(path: "MacOS").appending(path: name)),
              let mine = try? Data(contentsOf: helper),
              let theirs = try? Data(contentsOf: contents.appending(path: "Helpers/Vix Code Voice.app/Contents/MacOS/vix-code-voice"))
        else { return false }
        return mine == theirs
    }

    static func path(of pid: pid_t) -> String? {
        var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
        return length > 0 ? String(decoding: buffer.prefix(Int(length)).map(UInt8.init(bitPattern:)), as: UTF8.self) : nil
    }

    static func same(_ path: String, _ expected: URL) -> Bool {
        guard let one = realpath(path, nil), let other = realpath(expected.path(percentEncoded: false), nil) else { return false }
        defer { free(one); free(other) }
        return strcmp(one, other) == 0
    }

    /// Started by Vix Code itself, signed by the same team where this helper has one (an ad hoc build has none), and
    /// answerable to macOS for itself, so the permission is this helper's and never Vix Code's (voice.rs).
    static func allowed() -> Bool {
        let parent = getppid()
        guard let path = path(of: parent), let mine = Bundle.main.executableURL, carries(path, mine) else { return false }
        if let team = team(), !signed(parent, by: team) { return false }
        return responsible(for: getpid()) == getpid()
    }

    static func responsible(for pid: pid_t) -> pid_t? {
        typealias Ask = @convention(c) (pid_t) -> pid_t
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
        return unsafeBitCast(symbol, to: Ask.self)(pid)
    }

    private static func team() -> String? {
        var code: SecCode?
        var still: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
              SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still,
              SecCodeCopySigningInformation(still, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
        else { return nil }
        return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
    }

    private static func signed(_ pid: pid_t, by team: String) -> Bool {
        var code: SecCode?
        var requirement: SecRequirement?
        let text = "anchor apple generic and identifier \"\(app)\" and certificate leaf[subject.OU] = \"\(team)\""
        return SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess
            && SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess
            && code.map { SecCodeCheckValidity($0, [], requirement) == errSecSuccess } == true
    }
}
