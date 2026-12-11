import FluidAudio
import Foundation

/// What the model setup is doing right now, for the status line.
enum ModelPhase: Sendable, Equatable {
    case contacting
    case downloading(Double)
    case preparing
}

/// Everything that touches FluidAudio lives here: getting the models onto disk,
/// loading them, transcribing, and detecting speakers.
enum Engine {
    static let version: AsrModelVersion = .ultra
    static let downloadSize = "about 630 MB"

    /// Where the model is kept: ~/Library/Application Support/FluidAudio/Models/parakeet-ultra-coreml
    static var modelDirectory: URL {
        AsrModels.defaultCacheDirectory(for: version)
    }

    /// True once every model file is complete on disk.
    static var modelIsOnDisk: Bool {
        AsrModels.modelsExist(at: modelDirectory, version: version)
    }

    /// Loads the model, downloading it first if it is not on disk yet.
    ///
    /// When the model is already on disk the library is put in offline mode before anything
    /// is loaded, so no network request can be made. After a download finishes, offline
    /// mode is switched on for the rest of the session as well.
    static func prepare(
        forceDownload: Bool,
        onPhase: @escaping @Sendable (ModelPhase) -> Void
    ) async throws -> AsrManager {
        let directory = modelDirectory

        if forceDownload || !modelIsOnDisk {
            onPhase(.contacting)
            try await ModelMirror.obtain(directory: directory, onPhase: onPhase) {
                ModelHub.offlineMode = false
                try await AsrModels.download(
                    force: forceDownload,
                    version: version,
                    progressHandler: downloadHandler(onPhase)
                )
            }
        }

        // From here on the model is on disk: nothing below may use the network.
        ModelHub.offlineMode = true
        onPhase(.preparing)

        let models = try await AsrModels.load(from: directory, version: version)
        let manager = AsrManager(config: .default)
        try await manager.loadModels(models)
        return manager
    }

    /// Turns the library's download progress into the phases the status line shows.
    /// - Parameter downloadShare: how much of the library's 0...1 fraction is the download itself.
    private static func downloadHandler(
        _ onPhase: @escaping @Sendable (ModelPhase) -> Void,
        downloadShare: Double = 0.5
    ) -> ProgressHandler {
        let throttle = ProgressThrottle()
        return { progress in
            switch progress.phase {
            case .listing:
                onPhase(.contacting)
            case .downloading(completedFiles: _, totalFiles: let totalFiles):
                // totalFiles is 0 when the library is only confirming files it already has.
                guard totalFiles > 0 else { return }
                let fraction = min(1, max(0, progress.fractionCompleted / downloadShare))
                if throttle.shouldReport(fraction) {
                    onPhase(.downloading(fraction))
                }
            case .compiling:
                onPhase(.preparing)
            }
        }
    }

    /// Transcribes 16 kHz mono samples.
    /// - Parameter onProgress: called with a fraction in 0...1, from a background task.
    static func transcribe(
        _ samples: [Float],
        using manager: AsrManager,
        onProgress: @escaping @Sendable (Double) -> Void
    ) async throws -> ASRResult {
        // The library only reports progress for audio longer than one model window (15 s).
        // Subscribing for a shorter clip would leave a progress session open that never ends.
        var progressTask: Task<Void, Never>?
        if samples.count > ASRConstants.maxModelSamples {
            let stream = await manager.transcriptionProgressStream
            progressTask = Task {
                do {
                    for try await fraction in stream {
                        onProgress(fraction)
                    }
                } catch {
                    // The transcription call below reports the same failure.
                }
            }
        }
        defer { progressTask?.cancel() }

        let layers = await manager.decoderLayerCount
        var decoderState = TdtDecoderState.make(decoderLayers: layers)
        return try await manager.transcribe(samples, decoderState: &decoderState)
    }

    // MARK: - Speaker detection

    /// Where the speaker detection model is kept, next to the speech model.
    static var speakerModelDirectory: URL {
        OfflineDiarizerModels.defaultModelsDirectory()
            .appendingPathComponent("speaker-diarization-coreml", isDirectory: true)
    }

    /// Loads the speaker detection model, downloading it once if it is not on disk.
    ///
    /// The load is first tried in offline mode, so when the model is already on disk no
    /// network request is made. Only if that fails is the network allowed, for the download.
    static func prepareSpeakerModels(
        onPhase: @escaping @Sendable (ModelPhase) -> Void
    ) async throws -> OfflineDiarizerModels {
        let directory = OfflineDiarizerModels.defaultModelsDirectory()
        onPhase(.preparing)

        ModelHub.offlineMode = true
        do {
            return try await OfflineDiarizerModels.load(from: directory)
        } catch {
            // Not on disk yet, or incomplete: download below.
        }

        onPhase(.contacting)
        var downloaded: OfflineDiarizerModels?
        try await ModelMirror.obtain(directory: speakerModelDirectory, onPhase: onPhase) {
            ModelHub.offlineMode = false
            defer { ModelHub.offlineMode = true }
            downloaded = try await OfflineDiarizerModels.load(
                from: directory,
                progressHandler: downloadHandler(onPhase)
            )
        }
        if let downloaded = downloaded {
            return downloaded
        }
        // The folder came from a mirror: load it like any model already on disk.
        ModelHub.offlineMode = true
        onPhase(.preparing)
        return try await OfflineDiarizerModels.load(from: directory)
    }

    /// The slow part of speaker detection: listens through the audio and builds a voice
    /// print for every stretch of speech. The result can be grouped into speakers any
    /// number of times without listening again.
    static func analyzeSpeakers(
        _ samples: [Float],
        models: OfflineDiarizerModels,
        onProgress: @escaping @Sendable (Double) -> Void
    ) async throws -> PreparedDiarization {
        let manager = OfflineDiarizerManager(config: speakerConfig(count: nil))
        manager.initialize(models: models)
        return try await manager.prepare(audio: samples) { done, total in
            onProgress(Double(done) / Double(max(total, 1)))
        }
    }

    /// The fast part: groups the voice prints into speakers.
    /// - Parameter count: the exact number of speakers, or nil to let it decide.
    static func speakerTurns(
        from prepared: PreparedDiarization,
        models: OfflineDiarizerModels,
        count: Int?
    ) throws -> [SpeakerTurn] {
        let manager = OfflineDiarizerManager(config: speakerConfig(count: count))
        manager.initialize(models: models)
        do {
            let result = try manager.cluster(prepared)
            return result.segments.map {
                SpeakerTurn(
                    speaker: $0.speakerId,
                    start: TimeInterval($0.startTimeSeconds),
                    end: TimeInterval($0.endTimeSeconds)
                )
            }
        } catch OfflineDiarizationError.noSpeechDetected {
            return []
        }
    }

    private static func speakerConfig(count: Int?) -> OfflineDiarizerConfig {
        var config = OfflineDiarizerConfig.default
        // One speaker at a time, so every word can be given to exactly one speaker.
        config.exclusiveSegments = true
        if let count = count {
            return config.withSpeakers(exactly: count)
        }
        return config
    }

    // MARK: - Glossary

    /// Where the small second listening model used for glossary terms is kept.
    static var glossaryModelDirectory: URL {
        CtcModels.defaultCacheDirectory(for: .ctc110m)
    }

    /// Loads the glossary model, downloading it once if it is not on disk.
    /// Tried in offline mode first, like the speaker model.
    static func prepareGlossaryModels(
        onPhase: @escaping @Sendable (ModelPhase) -> Void
    ) async throws -> CtcModels {
        let directory = glossaryModelDirectory
        onPhase(.preparing)

        ModelHub.offlineMode = true
        do {
            return try await CtcModels.load(from: directory, variant: .ctc110m)
        } catch {
            // Not on disk yet, or incomplete: download below.
        }

        onPhase(.contacting)
        var downloaded: CtcModels?
        try await ModelMirror.obtain(directory: directory, onPhase: onPhase) {
            ModelHub.offlineMode = false
            defer { ModelHub.offlineMode = true }
            downloaded = try await CtcModels.load(
                from: directory,
                variant: .ctc110m,
                // The model is loaded in two steps and the download happens in the first one.
                progressHandler: downloadHandler(onPhase, downloadShare: 0.25)
            )
        }
        if let downloaded = downloaded {
            return downloaded
        }
        // The folder came from a mirror: load it like any model already on disk.
        ModelHub.offlineMode = true
        onPhase(.preparing)
        return try await CtcModels.load(from: directory, variant: .ctc110m)
    }

    /// Listens to the audio a second time for the glossary terms and corrects words that
    /// were heard as something else. A term only replaces words when it fits the sound
    /// better than what was transcribed.
    ///
    /// Works through the recording in pieces of about five minutes, cut at pauses, to keep
    /// memory low and to report progress.
    static func boostGlossary(
        result: ASRResult,
        samples: [Float],
        entries: [GlossaryEntry],
        models: CtcModels,
        pieceSeconds: Double = 300,
        onProgress: @escaping @Sendable (Double) -> Void
    ) async throws -> (words: [TimedWord], fixes: Int) {
        let tokens = result.tokenTimings ?? []
        let terms = entries.filter { $0.term.count >= 3 }.map {
            CustomVocabularyTerm(text: $0.term, aliases: $0.aliases.isEmpty ? nil : $0.aliases)
        }
        guard !terms.isEmpty, !tokens.isEmpty, !samples.isEmpty else {
            return (Transcript.words(from: result), 0)
        }

        let session = try await VocabularyBoostingSession(
            vocabulary: CustomVocabularyContext(terms: terms),
            ctcModels: models
        )

        let sampleRate = Double(AudioExtractor.sampleRate)
        let pieces = segments(
            of: tokens,
            audioDuration: Double(samples.count) / sampleRate,
            target: pieceSeconds,
            window: min(45, pieceSeconds * 0.3)
        )
        var words: [TimedWord] = []
        var fixes = 0

        for (index, piece) in pieces.enumerated() {
            try Task.checkCancellation()

            let firstSample = min(samples.count, max(0, Int(piece.startTime * sampleRate)))
            let lastSample = min(samples.count, max(firstSample, Int(piece.endTime * sampleRate)))
            let offset = Double(firstSample) / sampleRate

            // The rescoring expects times that start at zero with the audio it is given.
            let local = tokens[piece.range].map {
                TokenTiming(
                    token: $0.token,
                    tokenId: $0.tokenId,
                    startTime: $0.startTime - offset,
                    endTime: $0.endTime - offset,
                    confidence: $0.confidence
                )
            }
            let localWords = buildWordTimings(from: local).map {
                TimedWord(text: $0.word, start: $0.startTime, end: $0.endTime)
            }

            var output: VocabularyRescorer.RescoreOutput?
            if lastSample > firstSample {
                output = await session.rescore(
                    text: localWords.map(\.text).joined(separator: " "),
                    tokenTimings: local,
                    audioSamples: Array(samples[firstSample..<lastSample])
                )
            }

            let merged = merge(output, into: localWords)
            fixes += merged.fixes
            for word in merged.words {
                words.append(TimedWord(text: word.text, start: word.start + offset, end: word.end + offset))
            }
            onProgress(Double(index + 1) / Double(pieces.count))
        }
        return (words, fixes)
    }

    private struct TokenSegment {
        let range: Range<Int>
        let startTime: Double
        let endTime: Double
    }

    /// Cuts the token list into pieces of roughly `target` seconds. Each cut is placed before
    /// the word that follows the longest pause in the last `window` seconds before the limit,
    /// and never inside a word.
    private static func segments(
        of tokens: [TokenTiming],
        audioDuration: Double,
        target: Double = 300,
        window: Double = 45
    ) -> [TokenSegment] {
        var result: [TokenSegment] = []
        var first = 0
        var startTime = 0.0

        while first < tokens.count {
            let limit = tokens[first].startTime + target
            var cut = -1
            if tokens[tokens.count - 1].endTime > limit + window {
                var bestGap = -Double.greatestFiniteMagnitude
                var index = first + 1
                while index < tokens.count && tokens[index].startTime <= limit {
                    if tokens[index].startTime >= limit - window, isWordBoundary(tokens[index].token) {
                        let gap = tokens[index].startTime - tokens[index - 1].endTime
                        if gap > bestGap {
                            bestGap = gap
                            cut = index
                        }
                    }
                    index += 1
                }
                if cut < 0 {
                    // No word starts in the window: take the next one after the limit.
                    while index < tokens.count && !isWordBoundary(tokens[index].token) {
                        index += 1
                    }
                    if index < tokens.count {
                        cut = index
                    }
                }
            }

            guard cut > first, cut < tokens.count else {
                result.append(TokenSegment(range: first..<tokens.count, startTime: startTime, endTime: audioDuration))
                break
            }
            let cutTime = max(startTime, (tokens[cut - 1].endTime + tokens[cut].startTime) / 2)
            result.append(TokenSegment(range: first..<cut, startTime: startTime, endTime: cutTime))
            first = cut
            startTime = cutTime
        }
        return result
    }

    /// Applies the corrections the rescoring made to a list of timed words.
    private static func merge(
        _ output: VocabularyRescorer.RescoreOutput?,
        into words: [TimedWord]
    ) -> (words: [TimedWord], fixes: Int) {
        guard let output = output, output.wasModified else { return (words, 0) }

        // The corrections that were applied, in order and without overlaps.
        var applied: [(range: Range<Int>, text: String)] = []
        let candidates = output.replacements
            .filter { $0.shouldReplace }
            .compactMap { item -> (range: Range<Int>, text: String)? in
                guard let range = item.wordRange, let text = item.replacementWord,
                    !range.isEmpty, !text.isEmpty,
                    range.lowerBound >= 0, range.upperBound <= words.count
                else { return nil }
                return (range: range, text: text)
            }
            .sorted { $0.range.lowerBound < $1.range.lowerBound }
        for candidate in candidates where candidate.range.lowerBound >= (applied.last?.range.upperBound ?? 0) {
            applied.append(candidate)
        }
        guard !applied.isEmpty else { return (words, 0) }

        // Prefer the library's own corrected text, which keeps punctuation and possessives
        // exactly as it decided. If it cannot be lined up with the words, rebuild by hand.
        let rescored = output.text.split(separator: " ").map(String.init)
        if let exact = rebuild(words, applied: applied, rescored: rescored) {
            return (exact, applied.count)
        }
        return (rebuild(words, applied: applied, rescored: nil) ?? words, applied.count)
    }

    private static func rebuild(
        _ words: [TimedWord],
        applied: [(range: Range<Int>, text: String)],
        rescored: [String]?
    ) -> [TimedWord]? {
        var result: [TimedWord] = []
        result.reserveCapacity(words.count)
        var wordIndex = 0
        var tokenIndex = 0
        var next = 0

        while wordIndex < words.count {
            if next < applied.count, applied[next].range.lowerBound == wordIndex {
                let range = applied[next].range
                let lastWord = words[range.upperBound - 1]
                var pieces = applied[next].text.split(separator: " ").map(String.init)
                guard !pieces.isEmpty else { return nil }

                if let rescored = rescored {
                    guard tokenIndex + pieces.count <= rescored.count else { return nil }
                    pieces = Array(rescored[tokenIndex..<(tokenIndex + pieces.count)])
                } else {
                    pieces[0] = Glossary.split(words[wordIndex].text).opening + pieces[0]
                    pieces[pieces.count - 1] += Glossary.split(lastWord.text).closing
                }

                let start = words[wordIndex].start
                let step = (lastWord.end - start) / Double(pieces.count)
                for (offset, piece) in pieces.enumerated() {
                    result.append(
                        TimedWord(
                            text: piece,
                            start: start + step * Double(offset),
                            end: start + step * Double(offset + 1)
                        )
                    )
                }
                tokenIndex += pieces.count
                wordIndex = range.upperBound
                next += 1
            } else {
                if let rescored = rescored {
                    guard tokenIndex < rescored.count, rescored[tokenIndex] == words[wordIndex].text else {
                        return nil
                    }
                }
                result.append(words[wordIndex])
                tokenIndex += 1
                wordIndex += 1
            }
        }
        if let rescored = rescored, tokenIndex != rescored.count {
            return nil
        }
        return result
    }
}

/// Lets a progress callback that fires thousands of times forward only meaningful steps.
final class ProgressThrottle: @unchecked Sendable {
    private let lock = NSLock()
    private var last = -1.0

    func shouldReport(_ value: Double, step: Double = 0.005) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if value >= 1 || value < last || value - last >= step {
            last = value
            return true
        }
        return false
    }
}
