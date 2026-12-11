import FluidAudio
import Foundation

/// A headless check of the app's pipeline, run from the terminal instead of the window:
///
///     ParakeetTranscriber --self-test [--glossary file.txt] [audio files...]
///
/// Without audio it only checks the text logic. With audio files it joins them into one
/// recording and runs the real thing: transcription, glossary, speaker detection.
enum SelfTest {

    static func runAndExit() -> Never {
        let arguments = Array(CommandLine.arguments.dropFirst())
        Task.detached {
            let passed = await run(arguments)
            exit(passed ? 0 : 1)
        }
        dispatchMain()
    }

    /// Downloads every model the app uses, prints where each one is, and exits.
    static func fetchModelsAndExit() -> Never {
        Task.detached {
            do {
                _ = try await Engine.prepare(forceDownload: false) { _ in }
                _ = try await Engine.prepareSpeakerModels { _ in }
                _ = try await Engine.prepareGlossaryModels { _ in }
                for directory in [Engine.modelDirectory, Engine.speakerModelDirectory, Engine.glossaryModelDirectory] {
                    print(directory.path)
                }
                exit(0)
            } catch {
                print("FAILED: \(error.localizedDescription)")
                exit(1)
            }
        }
        dispatchMain()
    }

    private final class Tally: @unchecked Sendable {
        var failures = 0
        func check(_ name: String, _ passed: Bool, _ detail: String = "") {
            print((passed ? "PASS  " : "FAIL  ") + name + (passed || detail.isEmpty ? "" : "\n      " + detail))
            if !passed { failures += 1 }
        }
    }

    private static func words(_ text: String, start: Double = 0, each: Double = 0.3) -> [TimedWord] {
        var time = start
        return text.split(separator: " ").map { piece in
            defer { time += each }
            return TimedWord(text: String(piece), start: time, end: time + each * 0.9)
        }
    }

    private static func seconds(since start: Date) -> String {
        String(format: "%.1f s", Date().timeIntervalSince(start))
    }

    private static func peakMemoryMB() -> Int {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        return Int(usage.ru_maxrss) / 1_048_576
    }

    static func run(_ arguments: [String]) async -> Bool {
        let tally = Tally()

        // MARK: Text logic

        let parsed = Glossary.parse("# note\nZcash: Ccash, C cash\nZodl\n\nzcash: again\nKris Nuttycombe: Chris Nodicum")
        tally.check(
            "glossary parsing",
            parsed.map(\.term) == ["Zcash", "Zodl", "Kris Nuttycombe"] && parsed[0].aliases == ["Ccash", "C cash"],
            "\(parsed)")

        let entries = Glossary.parse(
            "Zcash: Ccash, C cash\nZashi\nKris Nuttycombe: Chris Nodicum\nshielded pool: Sheila Putin")
        let fixed = Glossary.applyAliases(
            words("we use C cash, and Ccash's pool. Chris Nodicum said zashi works (Sheila Putin). Zcash wins."),
            entries: entries)
        let fixedText = fixed.words.map(\.text).joined(separator: " ")
        tally.check(
            "glossary replaces listed misspellings",
            fixedText == "we use Zcash, and Zcash's pool. Kris Nuttycombe said Zashi works (shielded pool). Zcash wins."
                && fixed.fixes == 5,
            "\(fixed.fixes) fixes: \(fixedText)")
        let ordered = zip(fixed.words, fixed.words.dropFirst()).allSatisfy { $0.start <= $1.start && $0.end <= $1.start + 0.0001 }
        tally.check("glossary keeps word times in order", ordered)

        // "That" is heard just before the detected speaker change and should move with its sentence.
        let talk = [
            TimedWord(text: "I", start: 0.0, end: 0.4), TimedWord(text: "agree.", start: 0.4, end: 0.9),
            TimedWord(text: "That", start: 1.0, end: 1.2), TimedWord(text: "is", start: 1.2, end: 1.4),
            TimedWord(text: "right.", start: 1.4, end: 1.8), TimedWord(text: "Yeah.", start: 2.0, end: 2.3),
            TimedWord(text: "So", start: 2.6, end: 2.8), TimedWord(text: "we", start: 2.8, end: 3.0),
            TimedWord(text: "ship.", start: 3.0, end: 3.4),
        ]
        let turns = [
            SpeakerTurn(speaker: "S2", start: 0.0, end: 1.25), SpeakerTurn(speaker: "S1", start: 1.25, end: 1.9),
            SpeakerTurn(speaker: "S2", start: 1.9, end: 2.4), SpeakerTurn(speaker: "S1", start: 2.4, end: 3.5),
        ]
        let labels = SpeakerLabeler.label(talk, with: turns).map { $0.speaker ?? "-" }
        tally.check(
            "speaker changes snap to sentences",
            labels == [
                "Speaker 1", "Speaker 1", "Speaker 2", "Speaker 2", "Speaker 2", "Speaker 1",
                "Speaker 2", "Speaker 2", "Speaker 2",
            ],
            "\(labels)")

        let sample = Transcript(words: talk, fallbackText: "", audioDuration: 3.5, title: "t", elapsed: 1)
            .labeled(with: turns)
        let text = sample.plainText(timestamps: true)
        tally.check(
            "transcript export with speakers",
            text.contains("[00:00] Speaker 1: I agree.") && text.contains("[00:01] Speaker 2: That is right.")
                && sample.speakers.count == 2 && sample.withoutSpeakers().speakers.isEmpty,
            text)
        tally.check("subtitles break at speaker changes", sample.srt().contains("I agree.\n\n2\n"), sample.srt())

        let resolve = sample.resolveText()
        tally.check(
            "DaVinci Resolve layout",
            resolve.hasPrefix(
                "[01:00:00:00 - 01:00:00:22]\n*Speaker 1*\n I agree.\n\n"
                    + "[01:00:01:00 - 01:00:01:20]\n*Speaker 2*\n That is right.\n\n"),
            resolve)
        tally.check(
            "DaVinci Resolve layout without speakers has no speaker line",
            sample.withoutSpeakers().resolveText().hasPrefix("[01:00:00:00 - 01:00:03:10]\n I agree.")
                && !sample.withoutSpeakers().resolveText().contains("*"),
            sample.withoutSpeakers().resolveText())
        tally.check(
            "timecodes follow the frame rate",
            Transcript.timecode(frame: Transcript.frameNumber(3661.5, frameRate: 25), frameRate: 25) == "02:01:01:12"
                && Transcript.timecode(frame: Transcript.frameNumber(1.0, frameRate: 29.97), frameRate: 29.97) == "01:00:00:29",
            Transcript.timecode(frame: Transcript.frameNumber(3661.5, frameRate: 25), frameRate: 25))

        // MARK: Real audio

        var glossaryPath: String?
        var audioPaths: [String] = []
        var index = 0
        while index < arguments.count {
            if arguments[index] == "--glossary", index + 1 < arguments.count {
                glossaryPath = arguments[index + 1]
                index += 2
            } else {
                if !arguments[index].hasPrefix("--") { audioPaths.append(arguments[index]) }
                index += 1
            }
        }
        guard !audioPaths.isEmpty else {
            print(tally.failures == 0 ? "\nAll checks passed." : "\n\(tally.failures) check(s) failed.")
            return tally.failures == 0
        }

        do {
            var samples: [Float] = []
            for path in audioPaths {
                samples += try await AudioExtractor.loadSamples(from: URL(fileURLWithPath: path)) { _ in }
                samples += [Float](repeating: 0, count: AudioExtractor.sampleRate / 2)
            }
            let duration = Double(samples.count) / Double(AudioExtractor.sampleRate)
            print(String(format: "\nAudio: %d file(s), %.1f s", audioPaths.count, duration))

            var clock = Date()
            let manager = try await Engine.prepare(forceDownload: false) { _ in }
            print("Speech model loaded in \(seconds(since: clock))")

            clock = Date()
            let result = try await Engine.transcribe(samples, using: manager) { _ in }
            let asrTime = Date().timeIntervalSince(clock)
            print(String(format: "Transcribed in %.1f s (%.0fx realtime)", asrTime, duration / max(asrTime, 0.001)))
            print("RAW:      \(result.text)")
            tally.check("transcription produced timed words", !Transcript.words(from: result).isEmpty)

            // Glossary
            let glossaryText = glossaryPath.flatMap { try? String(contentsOfFile: $0, encoding: .utf8) } ?? ""
            let glossary = Glossary.parse(glossaryText)
            var finalWords = Transcript.words(from: result)
            var fixes = 0
            if !glossary.isEmpty {
                clock = Date()
                let ctc = try await Engine.prepareGlossaryModels { _ in }
                print("Glossary model ready in \(seconds(since: clock)) (\(glossary.count) terms)")

                clock = Date()
                let boosted = try await Engine.boostGlossary(
                    result: result, samples: samples, entries: glossary, models: ctc
                ) { _ in }
                let boostTime = Date().timeIntervalSince(clock)
                print(String(format: "Glossary listening pass: %.1f s (%.0fx realtime), %d fix(es)",
                             boostTime, duration / max(boostTime, 0.001), boosted.fixes))
                print("BOOSTED:  \(boosted.words.map(\.text).joined(separator: " "))")

                // The same pass cut into short pieces must still give a sane result.
                let pieces = try await Engine.boostGlossary(
                    result: result, samples: samples, entries: glossary, models: ctc, pieceSeconds: 12
                ) { _ in }
                let piecesText = pieces.words.map(\.text).joined(separator: " ")
                print("IN PIECES (\(pieces.fixes) fix(es)): \(piecesText)")
                tally.check(
                    "glossary pass in pieces gives the same text",
                    piecesText == boosted.words.map(\.text).joined(separator: " "),
                    "\(pieces.words.count) words vs \(boosted.words.count) in one pass")
                let rising = zip(pieces.words, pieces.words.dropFirst()).allSatisfy { $0.start <= $1.start + 0.0001 }
                tally.check("glossary pass in pieces keeps times in order", rising)

                let replaced = Glossary.applyAliases(boosted.words, entries: glossary)
                finalWords = replaced.words
                fixes = boosted.fixes + replaced.fixes
                print("Listed misspellings replaced: \(replaced.fixes)")
            }

            // Speakers
            clock = Date()
            let speakerModels = try await Engine.prepareSpeakerModels { _ in }
            print("Speaker model ready in \(seconds(since: clock))")

            clock = Date()
            let prepared = try await Engine.analyzeSpeakers(samples, models: speakerModels) { _ in }
            let analysisTime = Date().timeIntervalSince(clock)
            print(String(format: "Speaker analysis: %.1f s (%.0fx realtime)", analysisTime, duration / max(analysisTime, 0.001)))

            var automatic: [SpeakerTurn] = []
            for count in [nil, 2, 3] as [Int?] {
                clock = Date()
                let found = try Engine.speakerTurns(from: prepared, models: speakerModels, count: count)
                let distinct = Set(found.map(\.speaker)).count
                let label = count.map { "asked for \($0)" } ?? "automatic"
                print("Speakers (\(label)): \(distinct) found in \(found.count) turns, grouped in \(seconds(since: clock))")
                if count == nil { automatic = found }
                if let count = count {
                    tally.check("exact speaker count \(count) is respected", distinct == count, "got \(distinct)")
                }
            }
            for turn in automatic {
                print(String(format: "   %@  %.2f - %.2f", turn.speaker, turn.start, turn.end))
            }

            let transcript = Transcript(
                words: finalWords, fallbackText: result.text, audioDuration: duration,
                title: "self-test", elapsed: asrTime, glossaryFixes: fixes
            ).labeled(with: automatic)
            print("\n--- FINAL (\(transcript.summary)) ---")
            print(transcript.plainText(timestamps: true))
            print("--- DAVINCI RESOLVE LAYOUT ---")
            print(transcript.resolveText())
            print("Peak memory: \(peakMemoryMB()) MB")
        } catch {
            tally.check("pipeline ran without errors", false, "\(error)")
        }

        print(tally.failures == 0 ? "All checks passed." : "\(tally.failures) check(s) failed.")
        return tally.failures == 0
    }
}
