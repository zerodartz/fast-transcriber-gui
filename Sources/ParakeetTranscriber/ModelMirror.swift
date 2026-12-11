import CryptoKit
import Foundation

struct ModelSourceError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Other places the models can come from when the original host cannot be reached.
///
/// A source is a web folder that holds one zip per model, named after the model's folder
/// (`parakeet-ultra.zip`, `speaker-diarization.zip`,
/// `parakeet-ctc-110m-coreml.zip`). The project keeps such a folder as a GitHub release.
/// A link that ends in `.zip` is taken as the speech model alone.
enum ModelMirror {
    static let defaultBase = "https://github.com/zerodartz/fast-transcriber-gui/releases/download/models-v1"
    static let storageKey = "modelSource"
    private static let checksumFile = "SHA256SUMS-mac.txt"

    /// The link pasted under "Model Source…", or an empty string.
    static var customSource: String {
        (UserDefaults.standard.string(forKey: storageKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Gets one model folder onto disk. Tries the pasted link first if there is one, then
    /// the original host, then the project's mirror.
    /// - Parameter original: the library's own download.
    static func obtain(
        directory: URL,
        onPhase: @escaping @Sendable (ModelPhase) -> Void,
        original: () async throws -> Void
    ) async throws {
        var problems: [String] = []

        let custom = customSource
        if !custom.isEmpty {
            do {
                try await fetch(directory: directory, from: custom, onPhase: onPhase)
                print("Model \(directory.lastPathComponent): from your link")
                return
            } catch {
                problems.append("your link: \(error.localizedDescription)")
            }
        }
        do {
            try await original()
            print("Model \(directory.lastPathComponent): from the original host")
            return
        } catch {
            problems.append("original host: \(error.localizedDescription)")
        }
        do {
            try await fetch(directory: directory, from: defaultBase, onPhase: onPhase)
            print("Model \(directory.lastPathComponent): from the GitHub mirror")
            return
        } catch {
            problems.append("GitHub mirror: \(error.localizedDescription)")
        }
        throw ModelSourceError(
            message: "Tried every source (\(problems.joined(separator: "; "))). "
                + "Check the internet connection, or set another link under Model Source.")
    }

    /// Downloads the zip for one model folder and puts the folder in place.
    static func fetch(
        directory: URL,
        from link: String,
        onPhase: @escaping @Sendable (ModelPhase) -> Void
    ) async throws {
        let folder = directory.lastPathComponent
        var base = link
        while base.hasSuffix("/") { base.removeLast() }

        let isArchive = base.lowercased().hasSuffix(".zip")
        if isArchive && folder != Engine.modelDirectory.lastPathComponent {
            throw ModelSourceError(message: "that link holds the speech model only")
        }
        let address = isArchive ? base : "\(base)/\(folder).zip"
        guard let url = URL(string: address), let scheme = url.scheme?.lowercased(),
            scheme == "https" || scheme == "http"
        else {
            throw ModelSourceError(message: "the link is not a web address")
        }

        onPhase(.contacting)
        let files = FileManager.default
        let work = files.temporaryDirectory
            .appendingPathComponent("parakeet-model-\(UUID().uuidString)", isDirectory: true)
        try files.createDirectory(at: work, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: work) }

        let archive = work.appendingPathComponent("\(folder).zip")
        try await MirrorDownload(destination: archive) { fraction in
            onPhase(.downloading(fraction))
        }.run(url)

        if !isArchive, let expected = await expectedChecksum(for: "\(folder).zip", base: base) {
            guard try sha256(of: archive) == expected else {
                throw ModelSourceError(message: "the file did not match its checksum")
            }
        }

        onPhase(.preparing)
        let unpacked = work.appendingPathComponent("unpacked", isDirectory: true)
        try files.createDirectory(at: unpacked, withIntermediateDirectories: true)
        try unzip(archive, into: unpacked)

        // The archive holds the model folder itself, or just what goes inside it.
        let inner = unpacked.appendingPathComponent(folder, isDirectory: true)
        let contents = files.fileExists(atPath: inner.path) ? inner : unpacked
        try files.createDirectory(at: directory.deletingLastPathComponent(), withIntermediateDirectories: true)
        if files.fileExists(atPath: directory.path) {
            try files.removeItem(at: directory)
        }
        try files.moveItem(at: contents, to: directory)
    }

    /// The checksum a source lists for a file, when it lists any.
    private static func expectedChecksum(for name: String, base: String) async -> String? {
        guard let url = URL(string: "\(base)/\(checksumFile)"),
            let (data, response) = try? await URLSession.shared.data(from: url),
            (response as? HTTPURLResponse)?.statusCode == 200,
            let text = String(data: data, encoding: .utf8)
        else { return nil }

        for line in text.split(whereSeparator: \.isNewline) {
            let parts = line.split(whereSeparator: \.isWhitespace)
            if parts.count >= 2, parts[1].trimmingCharacters(in: CharacterSet(charactersIn: "*")) == name {
                return parts[0].lowercased()
            }
        }
        return nil
    }

    private static func sha256(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let chunk = try handle.read(upToCount: 1 << 20) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private static func unzip(_ archive: URL, into folder: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        process.arguments = ["-x", "-k", archive.path, folder.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw ModelSourceError(message: "the archive could not be unpacked")
        }
    }
}

/// One file download that reports how far along it is.
private final class MirrorDownload: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let destination: URL
    private let onProgress: @Sendable (Double) -> Void
    private let throttle = ProgressThrottle()
    private var continuation: CheckedContinuation<Void, Error>?
    private var status = 200
    private var moveError: Error?

    init(destination: URL, onProgress: @escaping @Sendable (Double) -> Void) {
        self.destination = destination
        self.onProgress = onProgress
    }

    func run(_ url: URL) async throws {
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let task = session.downloadTask(with: url)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                self.continuation = continuation
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        guard totalBytesExpectedToWrite > 0 else { return }
        let fraction = min(1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite))
        if throttle.shouldReport(fraction) {
            onProgress(fraction)
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        if let response = downloadTask.response as? HTTPURLResponse {
            status = response.statusCode
        }
        // The temporary file is deleted when this method returns, so move it now.
        do {
            try? FileManager.default.removeItem(at: destination)
            try FileManager.default.moveItem(at: location, to: destination)
        } catch {
            moveError = error
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let result: Result<Void, Error>
        if let error = error {
            result = .failure(error)
        } else if !(200..<300).contains(status) {
            result = .failure(ModelSourceError(message: "the server answered \(status)"))
        } else if let moveError = moveError {
            result = .failure(moveError)
        } else {
            result = .success(())
        }
        continuation?.resume(with: result)
        continuation = nil
    }
}
