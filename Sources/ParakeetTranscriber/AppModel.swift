import AppKit
import Combine
import FluidAudio
import Foundation
import UniformTypeIdentifiers

/// The app's state: where the models are in their setup, which file is selected,
/// and how the current transcription is going.
@MainActor
final class AppModel: ObservableObject {

    enum ModelState: Equatable {
        case checking
        case contacting
        case downloading(Double)
        case preparing(firstTime: Bool)
        case ready
        case failed(String)
    }

    enum ExtraModelState: Equatable {
        case waiting
        case contacting
        case downloading(Double)
        case preparing
        case ready
        case failed(String)
    }

    enum Job: Equatable {
        case idle
        case waitingForModel
        case readingAudio(Double)
        case transcribing(Double)
        case applyingGlossary(Double)
        case detectingSpeakers(Double)
        case cancelling
        case failed(String)
    }

    @Published private(set) var modelState: ModelState = .checking
    @Published private(set) var speakerModelState: ExtraModelState = .waiting
    @Published private(set) var glossaryModelState: ExtraModelState = .waiting
    @Published private(set) var job: Job = .idle
    @Published private(set) var fileURL: URL?
    @Published private(set) var transcript: Transcript?
    /// Anything that could not be done for the transcript on screen, such as speaker labels.
    @Published private(set) var notice: String?

    /// The glossary as the user typed it. Saved when the glossary window closes.
    @Published var glossaryText: String = Glossary.load()
    @Published var showingGlossary = false

    /// The link in the "Model Source…" sheet: another place to download the models from.
    @Published var modelSourceText: String = ModelMirror.customSource
    @Published var showingModelSource = false
    /// True while speakers are being re-assigned for the transcript on screen.
    @Published private(set) var isRelabeling = false

    // View state kept here rather than in @State: on recent SDKs @State needs a compiler
    // plugin that ships only with full Xcode, not with the Command Line Tools.
    @Published var isDropTargeted = false
    @Published private(set) var justCopied = false

    private var manager: AsrManager?
    private var prepareTask: Task<Void, Never>?
    private var jobTask: Task<Void, Never>?

    private var speakerModels: OfflineDiarizerModels?
    private var glossaryModels: CtcModels?
    /// Loads the speaker and glossary models one after the other.
    private var extrasTask: Task<Void, Never>?
    /// The analyzed audio of the current transcript, kept so a different speaker count
    /// can be applied without listening to the file again.
    private var preparedSpeakers: PreparedDiarization?
    private var speakerSetting = SpeakerSetting.automatic

    var isWorking: Bool {
        switch job {
        case .waitingForModel, .readingAudio, .transcribing, .applyingGlossary, .detectingSpeakers,
            .cancelling:
            return true
        case .idle, .failed:
            return false
        }
    }

    // MARK: - Model

    /// Gets the model ready. Downloads it on the first launch; later launches load it from disk.
    func prepareModel(forceDownload: Bool = false) {
        guard prepareTask == nil else { return }
        if manager != nil && !forceDownload { return }

        let downloading = forceDownload || !Engine.modelIsOnDisk
        manager = nil
        modelState = downloading ? .contacting : .preparing(firstTime: false)

        prepareTask = Task {
            do {
                let loaded = try await Engine.prepare(forceDownload: forceDownload) { phase in
                    Task { @MainActor in
                        self.apply(phase, firstTime: downloading)
                    }
                }
                self.prepareTask = nil
                self.manager = loaded
                self.modelState = .ready
                self.prepareExtras()
                if self.job == .waitingForModel {
                    self.runTranscription()
                }
            } catch {
                self.prepareTask = nil
                self.modelState = .failed(Self.describeModelFailure(error, downloading: downloading))
                if self.job == .waitingForModel {
                    self.job = .idle
                }
            }
        }
    }

    private func apply(_ phase: ModelPhase, firstTime: Bool) {
        // Updates that arrive after setup finished are stale.
        guard prepareTask != nil else { return }
        switch phase {
        case .contacting:
            modelState = .contacting
        case .downloading(let fraction):
            if case .downloading(let shown) = modelState, fraction < shown { return }
            modelState = .downloading(fraction)
        case .preparing:
            modelState = .preparing(firstTime: firstTime)
        }
    }

    private static func describeModelFailure(_ error: Error, downloading: Bool) -> String {
        let detail = error.localizedDescription
        if downloading {
            return "The speech model could not be downloaded: \(detail) "
                + "The first launch needs an internet connection. After that the app works offline."
        }
        return "The speech model could not be loaded from disk: \(detail)"
    }

    private var glossaryEntries: [GlossaryEntry] {
        Glossary.parse(glossaryText)
    }

    /// Gets speaker detection and the glossary model ready. Each is downloaded once, then
    /// loaded from disk. The glossary model is only fetched when the glossary has terms.
    func prepareExtras() {
        guard manager != nil, prepareTask == nil, extrasTask == nil else { return }
        let wantsGlossary = !glossaryEntries.isEmpty
        guard speakerModels == nil || (wantsGlossary && glossaryModels == nil) else { return }

        extrasTask = Task {
            if self.speakerModels == nil {
                await self.loadSpeakerModels()
            }
            if wantsGlossary, self.glossaryModels == nil {
                await self.loadGlossaryModels()
            }
            self.extrasTask = nil
        }
    }

    private func loadSpeakerModels() async {
        speakerModelState = .preparing
        do {
            speakerModels = try await Engine.prepareSpeakerModels { phase in
                Task { @MainActor in
                    self.speakerModelState = Self.advance(self.speakerModelState, to: phase)
                }
            }
            speakerModelState = .ready
        } catch {
            speakerModelState = .failed(
                "Speaker detection is not available: \(error.localizedDescription) "
                    + "Its model needs an internet connection once. Transcription still works."
            )
        }
    }

    private func loadGlossaryModels() async {
        glossaryModelState = .preparing
        do {
            glossaryModels = try await Engine.prepareGlossaryModels { phase in
                Task { @MainActor in
                    self.glossaryModelState = Self.advance(self.glossaryModelState, to: phase)
                }
            }
            glossaryModelState = .ready
        } catch {
            glossaryModelState = .failed(
                "The glossary's listening model is not available: \(error.localizedDescription) "
                    + "It needs an internet connection once. Listed misspellings are still replaced."
            )
        }
    }

    /// The next state for a download phase. A finished or failed load is never moved back
    /// by a progress update that arrives late.
    private static func advance(_ state: ExtraModelState, to phase: ModelPhase) -> ExtraModelState {
        switch state {
        case .ready, .failed:
            return state
        default:
            break
        }
        switch phase {
        case .contacting:
            return .contacting
        case .downloading(let fraction):
            if case .downloading(let shown) = state, fraction < shown { return state }
            return .downloading(fraction)
        case .preparing:
            return .preparing
        }
    }

    /// Waits for the speaker model if it is still on its way.
    private func readySpeakerModels() async throws -> OfflineDiarizerModels {
        if speakerModels == nil {
            prepareExtras()
            await extrasTask?.value
        }
        guard let models = speakerModels else {
            if case .failed(let message) = speakerModelState {
                throw SpeakerSetupError(message: message)
            }
            throw SpeakerSetupError(message: "The speaker detection model is not ready yet.")
        }
        return models
    }

    /// Waits for the glossary model if it is still on its way. Nil when it is not available.
    private func readyGlossaryModels() async -> CtcModels? {
        if glossaryModels == nil {
            prepareExtras()
            await extrasTask?.value
            // A load that started before the glossary had terms skipped this model.
            if glossaryModels == nil {
                prepareExtras()
                await extrasTask?.value
            }
        }
        return glossaryModels
    }

    // MARK: - Glossary

    func openGlossary() {
        showingGlossary = true
    }

    /// Called when the glossary window closes: saves it and fetches its model if needed.
    func glossaryClosed() {
        Glossary.save(glossaryText)
        if case .failed = glossaryModelState {
            glossaryModelState = .waiting
        }
        prepareExtras()
    }

    func openModelSource() {
        showingModelSource = true
    }

    /// Saves the link and, if a download had failed, tries again with it.
    func modelSourceClosed() {
        let link = modelSourceText.trimmingCharacters(in: .whitespacesAndNewlines)
        modelSourceText = link
        UserDefaults.standard.set(link, forKey: ModelMirror.storageKey)
        if case .failed = modelState {
            prepareModel()
        } else {
            retryExtras()
        }
    }

    func retryExtras() {
        if case .failed = speakerModelState { speakerModelState = .waiting }
        if case .failed = glossaryModelState { glossaryModelState = .waiting }
        prepareExtras()
    }

    func revealModels() {
        let folders = [Engine.modelDirectory, Engine.speakerModelDirectory, Engine.glossaryModelDirectory].filter {
            FileManager.default.fileExists(atPath: $0.path)
        }
        NSWorkspace.shared.activateFileViewerSelecting(folders.isEmpty ? [Engine.modelDirectory] : folders)
    }

    // MARK: - Choosing a file

    func chooseFile() {
        guard !isWorking else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.audiovisualContent]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.message = "Choose a video or audio file to transcribe"
        if panel.runModal() == .OK, let url = panel.url {
            setFile(url)
        }
    }

    /// Returns true when the drop was accepted.
    @discardableResult
    func handleDrop(_ urls: [URL]) -> Bool {
        guard !isWorking, let url = urls.first(where: { $0.isFileURL }) else { return false }
        return setFile(url)
    }

    @discardableResult
    private func setFile(_ url: URL) -> Bool {
        var isDirectory: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory)
        guard exists, !isDirectory.boolValue else { return false }
        fileURL = url
        resetResult()
        job = .idle
        return true
    }

    /// Back to the empty drop zone.
    func clear() {
        guard !isWorking, !isRelabeling else { return }
        fileURL = nil
        resetResult()
        job = .idle
    }

    private func resetResult() {
        transcript = nil
        preparedSpeakers = nil
        notice = nil
    }

    // MARK: - Transcribing

    /// - Parameter speakers: a `SpeakerSetting` value: off, automatic, or an exact count.
    func startTranscription(speakers: Int) {
        guard fileURL != nil, !isWorking else { return }
        resetResult()
        speakerSetting = speakers
        if manager == nil {
            // The model is still downloading or loading: start as soon as it is ready.
            job = .waitingForModel
            if case .failed = modelState {
                prepareModel()
            }
            return
        }
        runTranscription()
    }

    private func runTranscription() {
        guard let url = fileURL, let loaded = manager else {
            job = .idle
            return
        }
        job = .readingAudio(0)
        let started = Date()
        let title = url.deletingPathExtension().lastPathComponent
        let setting = speakerSetting
        let entries = glossaryEntries

        jobTask = Task {
            do {
                let samples = try await AudioExtractor.loadSamples(from: url) { fraction in
                    Task { @MainActor in
                        self.updateReading(fraction)
                    }
                }
                try Task.checkCancellation()
                if self.job != .cancelling {
                    self.job = .transcribing(0)
                }

                let result = try await Engine.transcribe(samples, using: loaded) { fraction in
                    Task { @MainActor in
                        self.updateTranscribing(fraction)
                    }
                }
                try Task.checkCancellation()

                // Glossary: listen again for the listed terms, then replace listed misspellings.
                var words = Transcript.words(from: result)
                var fixes = 0
                var notice: String?
                if !entries.isEmpty, !words.isEmpty {
                    if self.job != .cancelling {
                        self.job = .applyingGlossary(0)
                    }
                    if let models = await self.readyGlossaryModels() {
                        do {
                            let boosted = try await Engine.boostGlossary(
                                result: result, samples: samples, entries: entries, models: models
                            ) { fraction in
                                Task { @MainActor in
                                    self.updateGlossary(fraction)
                                }
                            }
                            words = boosted.words
                            fixes += boosted.fixes
                        } catch {
                            if Task.isCancelled || error is CancellationError { throw error }
                            notice = "The glossary could only replace listed misspellings. "
                                + error.localizedDescription
                        }
                    } else {
                        notice = "The glossary could only replace listed misspellings: "
                            + "its listening model is not downloaded yet."
                    }
                    try Task.checkCancellation()
                    let replaced = Glossary.applyAliases(words, entries: entries)
                    words = replaced.words
                    fixes += replaced.fixes
                }

                var finished = Transcript(
                    words: words,
                    fallbackText: result.text,
                    audioDuration: result.duration,
                    title: title,
                    elapsed: Date().timeIntervalSince(started),
                    glossaryFixes: fixes
                )
                finished.frameRate = await AudioExtractor.videoFrameRate(of: url) ?? 25
                var prepared: PreparedDiarization?

                if setting != SpeakerSetting.off, finished.hasTimings {
                    do {
                        let outcome = try await self.detectSpeakers(in: samples, setting: setting)
                        prepared = outcome.prepared
                        finished = finished.labeled(with: outcome.turns)
                        if outcome.turns.isEmpty {
                            notice = Self.joined(notice, "No speakers could be told apart in this recording.")
                        }
                    } catch {
                        if Task.isCancelled || error is CancellationError { throw error }
                        notice = Self.joined(notice, "Speakers were not labeled. \(error.localizedDescription)")
                    }
                    finished.elapsed = Date().timeIntervalSince(started)
                }
                try Task.checkCancellation()

                self.preparedSpeakers = prepared
                self.notice = notice
                self.transcript = finished
                self.job = .idle
            } catch {
                if Task.isCancelled || error is CancellationError {
                    self.job = .idle
                } else {
                    self.job = .failed(error.localizedDescription)
                }
            }
            self.jobTask = nil
        }
    }

    /// Analyzes the audio and groups it into speakers.
    private func detectSpeakers(
        in samples: [Float],
        setting: Int
    ) async throws -> (prepared: PreparedDiarization, turns: [SpeakerTurn]) {
        if job != .cancelling {
            job = .detectingSpeakers(0)
        }
        let models = try await readySpeakerModels()
        try Task.checkCancellation()

        let prepared = try await Engine.analyzeSpeakers(samples, models: models) { fraction in
            Task { @MainActor in
                self.updateDetecting(fraction)
            }
        }
        try Task.checkCancellation()

        let turns = try await Self.groupSpeakers(prepared, models: models, setting: setting)
        return (prepared, turns)
    }

    /// Runs the grouping off the main thread. It takes a moment on long recordings.
    private static func groupSpeakers(
        _ prepared: PreparedDiarization,
        models: OfflineDiarizerModels,
        setting: Int
    ) async throws -> [SpeakerTurn] {
        let count = SpeakerSetting.exactCount(setting)
        return try await Task.detached(priority: .userInitiated) {
            try Engine.speakerTurns(from: prepared, models: models, count: count)
        }.value
    }

    /// Applies a different speaker setting to the transcript on screen.
    func updateSpeakers(_ setting: Int) {
        guard let current = transcript, !isWorking, !isRelabeling else { return }
        speakerSetting = setting
        notice = nil

        if setting == SpeakerSetting.off {
            transcript = current.withoutSpeakers()
            return
        }
        guard current.hasTimings else { return }

        isRelabeling = true
        Task {
            do {
                let turns: [SpeakerTurn]
                if let prepared = self.preparedSpeakers, let models = self.speakerModels {
                    turns = try await Self.groupSpeakers(prepared, models: models, setting: setting)
                } else {
                    // Transcribed without speakers: the audio has to be listened to first.
                    guard let url = self.fileURL else {
                        throw SpeakerSetupError(message: "The original file is no longer selected.")
                    }
                    self.job = .detectingSpeakers(0)
                    let samples = try await AudioExtractor.loadSamples(from: url) { _ in }
                    let outcome = try await self.detectSpeakers(in: samples, setting: setting)
                    self.preparedSpeakers = outcome.prepared
                    turns = outcome.turns
                }
                if let latest = self.transcript {
                    self.transcript = latest.labeled(with: turns)
                }
                if turns.isEmpty {
                    self.notice = "No speakers could be told apart in this recording."
                }
            } catch {
                self.notice = "Speakers were not labeled. \(error.localizedDescription)"
            }
            if case .detectingSpeakers = self.job {
                self.job = .idle
            }
            self.isRelabeling = false
        }
    }

    private static func joined(_ first: String?, _ second: String) -> String {
        guard let first = first else { return second }
        return first + " " + second
    }

    private func updateGlossary(_ fraction: Double) {
        if case .applyingGlossary(let shown) = job, fraction > shown {
            job = .applyingGlossary(fraction)
        }
    }

    private func updateDetecting(_ fraction: Double) {
        if case .detectingSpeakers(let shown) = job, fraction > shown {
            job = .detectingSpeakers(fraction)
        }
    }

    private func updateReading(_ fraction: Double) {
        if case .readingAudio(let shown) = job, fraction > shown {
            job = .readingAudio(fraction)
        }
    }

    private func updateTranscribing(_ fraction: Double) {
        if case .transcribing(let shown) = job, fraction > shown {
            job = .transcribing(fraction)
        }
    }

    func cancel() {
        switch job {
        case .waitingForModel:
            job = .idle
        case .readingAudio, .transcribing, .applyingGlossary, .detectingSpeakers:
            job = .cancelling
            jobTask?.cancel()
        case .idle, .cancelling, .failed:
            break
        }
    }

    // MARK: - Getting the text out

    func copyTranscript(timestamps: Bool) {
        guard let transcript = self.transcript else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(transcript.plainText(timestamps: timestamps), forType: .string)

        justCopied = true
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            self.justCopied = false
        }
    }

    func save(as requested: ExportFormat, timestamps: Bool) {
        guard let transcript = self.transcript else { return }
        // Without per-word times only the plain layouts can be written.
        let format = requested.needsTimings && !transcript.hasTimings ? ExportFormat.text : requested
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "\(transcript.title).\(format.fileExtension)"
        panel.canCreateDirectories = true
        panel.directoryURL = fileURL?.deletingLastPathComponent()
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        do {
            let contents = transcript.export(as: format, timestamps: timestamps)
            try contents.write(to: destination, atomically: true, encoding: .utf8)
        } catch {
            NSAlert(error: error).runModal()
        }
    }
}
