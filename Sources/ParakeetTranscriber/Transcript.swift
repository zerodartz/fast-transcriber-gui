import FluidAudio
import Foundation

struct TimedWord: Sendable, Equatable {
    let text: String
    let start: TimeInterval
    let end: TimeInterval
    var speaker: String? = nil
}

struct TranscriptParagraph: Identifiable, Sendable, Equatable {
    let id: Int
    let start: TimeInterval
    let end: TimeInterval
    let speaker: String?
    let text: String
}

struct SubtitleCue: Sendable, Equatable {
    let start: TimeInterval
    var end: TimeInterval
    let speaker: String?
    let text: String
}

enum ExportFormat: String, CaseIterable, Identifiable {
    /// The layout DaVinci Resolve exports: frame timecodes, speaker, text. The default.
    case resolve
    case text
    case markdown
    case subtitles

    var id: String { rawValue }

    var fileExtension: String {
        switch self {
        case .resolve, .text: return "txt"
        case .markdown: return "md"
        case .subtitles: return "srt"
        }
    }

    /// Formats that cannot be written without per-word times.
    var needsTimings: Bool {
        self == .resolve || self == .subtitles
    }

    var menuTitle: String {
        switch self {
        case .resolve: return "DaVinci Resolve Timecodes (.txt)"
        case .text: return "Plain Text (.txt)"
        case .markdown: return "Markdown (.md)"
        case .subtitles: return "Subtitles (.srt)"
        }
    }
}

/// A finished transcription: the words with their times, grouped into readable paragraphs,
/// optionally with a speaker for each paragraph.
struct Transcript: Sendable {
    let title: String
    let audioDuration: TimeInterval
    /// Wall-clock time the whole job took, including reading the file.
    var elapsed: TimeInterval

    /// The recognized words without speaker labels, kept so speakers can be re-assigned.
    private let baseWords: [TimedWord]
    private let fallbackText: String

    private(set) var words: [TimedWord] = []
    private(set) var paragraphs: [TranscriptParagraph] = []
    /// Speaker names in the order they first talk. Empty when speakers are not labeled.
    private(set) var speakers: [String] = []

    /// How many words or phrases the glossary corrected.
    let glossaryFixes: Int

    /// Frames per second of the video, used for frame timecodes. 25 when the file has no video.
    var frameRate: Double = 25

    /// - Parameter words: the recognized words, after any glossary corrections.
    init(
        words: [TimedWord],
        fallbackText: String,
        audioDuration: TimeInterval,
        title: String,
        elapsed: TimeInterval,
        glossaryFixes: Int = 0
    ) {
        self.title = title
        self.audioDuration = audioDuration
        self.elapsed = elapsed
        self.glossaryFixes = glossaryFixes
        self.baseWords = words
        self.fallbackText = fallbackText.trimmingCharacters(in: .whitespacesAndNewlines)
        rebuild(with: baseWords)
    }

    /// The recognizer's words with their times, before any corrections.
    static func words(from result: ASRResult) -> [TimedWord] {
        buildWordTimings(from: result.tokenTimings ?? []).map {
            TimedWord(text: $0.word, start: $0.startTime, end: $0.endTime)
        }
    }

    private mutating func rebuild(with newWords: [TimedWord]) {
        words = newWords

        var seen: [String] = []
        for word in newWords {
            if let speaker = word.speaker, !seen.contains(speaker) {
                seen.append(speaker)
            }
        }
        speakers = seen

        if !newWords.isEmpty {
            paragraphs = Transcript.makeParagraphs(from: newWords)
        } else if !fallbackText.isEmpty {
            // No per-word times came back: keep the text as one block.
            paragraphs = [
                TranscriptParagraph(id: 0, start: 0, end: audioDuration, speaker: nil, text: fallbackText)
            ]
        } else {
            paragraphs = []
        }
    }

    /// The same transcript with each word given to a speaker.
    func labeled(with turns: [SpeakerTurn]) -> Transcript {
        var copy = self
        copy.rebuild(with: SpeakerLabeler.label(baseWords, with: turns))
        return copy
    }

    func withoutSpeakers() -> Transcript {
        var copy = self
        copy.rebuild(with: baseWords)
        return copy
    }

    var hasTimings: Bool { !words.isEmpty }
    var hasSpeakers: Bool { !speakers.isEmpty }

    /// Show hours in timestamps only when the recording is an hour or longer.
    var usesHours: Bool { audioDuration >= 3600 }

    var summary: String {
        var parts = ["\(Transcript.spoken(audioDuration)) of audio"]
        parts.append("done in \(Transcript.spoken(elapsed))")
        if elapsed >= 0.5 {
            let speed = audioDuration / elapsed
            if speed >= 1 {
                parts.append("\(Int(speed.rounded()))× realtime")
            }
        }
        if speakers.count == 1 {
            parts.append("1 speaker")
        } else if speakers.count > 1 {
            parts.append("\(speakers.count) speakers")
        }
        if glossaryFixes == 1 {
            parts.append("1 glossary fix")
        } else if glossaryFixes > 1 {
            parts.append("\(glossaryFixes) glossary fixes")
        }
        return parts.joined(separator: " · ")
    }

    func clock(_ time: TimeInterval) -> String {
        Transcript.clock(time, withHours: usesHours)
    }

    // MARK: - Exports

    func plainText(timestamps: Bool) -> String {
        let showTimes = timestamps && hasTimings
        let blocks = paragraphs.map { paragraph -> String in
            var prefix = ""
            if showTimes {
                prefix += "[\(clock(paragraph.start))] "
            }
            if let speaker = paragraph.speaker {
                prefix += "\(speaker): "
            }
            return prefix + paragraph.text
        }
        return blocks.joined(separator: "\n\n") + "\n"
    }

    func markdown(timestamps: Bool) -> String {
        let showTimes = timestamps && hasTimings
        let blocks = paragraphs.map { paragraph -> String in
            let time = clock(paragraph.start)
            switch (showTimes, paragraph.speaker) {
            case (true, .some(let speaker)):
                return "**\(time) \(speaker):** \(paragraph.text)"
            case (true, .none):
                return "**\(time)** \(paragraph.text)"
            case (false, .some(let speaker)):
                return "**\(speaker):** \(paragraph.text)"
            case (false, .none):
                return paragraph.text
            }
        }
        return "# \(title)\n\n" + blocks.joined(separator: "\n\n") + "\n"
    }

    /// The layout of DaVinci Resolve's transcript export, so tools built for it can read
    /// this file too:
    ///
    ///     [01:00:00:09 - 01:00:04:01]
    ///     *Speaker 1*
    ///      Well, we've got our coffee.
    ///
    /// Timecodes are hours:minutes:seconds:frames and start at 01:00:00:00, like a new
    /// Resolve timeline. The speaker line is left out when speakers are not labeled.
    func resolveText() -> String {
        let blocks = Transcript.makeCues(
            from: words,
            maxCharacters: 120,
            maxDuration: 10,
            pause: 0.6,
            minimumDuration: 0,
            sentenceBreakLength: 60
        )
        var output = ""
        for block in blocks {
            let start = Transcript.frameNumber(block.start, frameRate: frameRate)
            let end = max(start + 1, Transcript.frameNumber(block.end, frameRate: frameRate))
            output += "[\(Transcript.timecode(frame: start, frameRate: frameRate))"
            output += " - \(Transcript.timecode(frame: end, frameRate: frameRate))]\n"
            if let speaker = block.speaker {
                output += "*\(speaker)*\n"
            }
            output += " \(block.text)\n\n"
        }
        return output
    }

    func srt() -> String {
        var output = ""
        for (index, cue) in Transcript.makeCues(from: words).enumerated() {
            let lines = Transcript.splitLines(cue.text)
            output += "\(index + 1)\n"
            output += "\(Transcript.srtTime(cue.start)) --> \(Transcript.srtTime(cue.end))\n"
            output += lines.joined(separator: "\n") + "\n\n"
        }
        return output
    }

    func export(as format: ExportFormat, timestamps: Bool) -> String {
        switch format {
        case .resolve: return resolveText()
        case .text: return plainText(timestamps: timestamps)
        case .markdown: return markdown(timestamps: timestamps)
        case .subtitles: return srt()
        }
    }

    // MARK: - Grouping words

    private static let sentenceEnders: Set<Character> = [".", "?", "!", "…"]
    private static let trailingClosers: Set<Character> = ["\"", "'", "”", "’", ")", "]", "»"]

    static func endsSentence(_ word: String) -> Bool {
        var remaining = Substring(word)
        while let last = remaining.last, trailingClosers.contains(last) {
            remaining = remaining.dropLast()
        }
        guard let last = remaining.last else { return false }
        return sentenceEnders.contains(last)
    }

    /// Starts a new paragraph whenever the speaker changes. Within one speaker, starts one at
    /// the end of a sentence when they pause or the paragraph has grown long, and always
    /// after a very long silence.
    static func makeParagraphs(
        from words: [TimedWord],
        pause: TimeInterval = 1.5,
        longPause: TimeInterval = 4.0,
        softLimit: Int = 500,
        hardLimit: Int = 1200
    ) -> [TranscriptParagraph] {
        var paragraphs: [TranscriptParagraph] = []
        var current: [TimedWord] = []
        var length = 0

        func flush() {
            guard let first = current.first, let last = current.last else { return }
            paragraphs.append(
                TranscriptParagraph(
                    id: paragraphs.count,
                    start: first.start,
                    end: last.end,
                    speaker: first.speaker,
                    text: current.map(\.text).joined(separator: " ")
                )
            )
            current.removeAll(keepingCapacity: true)
            length = 0
        }

        for word in words {
            if let previous = current.last {
                let gap = word.start - previous.end
                let afterSentence = endsSentence(previous.text)
                let shouldBreak =
                    word.speaker != previous.speaker
                    || (afterSentence && (gap >= pause || length >= softLimit))
                    || gap >= longPause
                    || length >= hardLimit
                if shouldBreak { flush() }
            }
            current.append(word)
            length += word.text.count + 1
        }
        flush()
        return paragraphs
    }

    /// Builds subtitle cues of at most two lines that follow sentences, pauses and
    /// speaker changes.
    static func makeCues(
        from words: [TimedWord],
        maxCharacters: Int = 84,
        maxDuration: TimeInterval = 6.0,
        pause: TimeInterval = 0.7,
        minimumDuration: TimeInterval = 1.0,
        sentenceBreakLength: Int = 24
    ) -> [SubtitleCue] {
        var cues: [SubtitleCue] = []
        var current: [TimedWord] = []
        var length = 0

        func flush() {
            guard let first = current.first, let last = current.last else { return }
            cues.append(
                SubtitleCue(
                    start: first.start,
                    end: last.end,
                    speaker: first.speaker,
                    text: current.map(\.text).joined(separator: " ")
                )
            )
            current.removeAll(keepingCapacity: true)
            length = 0
        }

        for word in words {
            if let first = current.first, let previous = current.last {
                let tooLong = length + 1 + word.text.count > maxCharacters
                let tooSlow = word.end - first.start > maxDuration
                let paused = word.start - previous.end >= pause
                let sentenceDone = endsSentence(previous.text) && length >= sentenceBreakLength
                let speakerChanged = word.speaker != previous.speaker
                if tooLong || tooSlow || paused || sentenceDone || speakerChanged { flush() }
            }
            length = current.isEmpty ? word.text.count : length + 1 + word.text.count
            current.append(word)
        }
        flush()

        // Keep short cues on screen long enough to read, without running into the next one.
        for index in cues.indices {
            let start = cues[index].start
            var end = max(cues[index].end, start + minimumDuration)
            if index + 1 < cues.count {
                end = min(end, cues[index + 1].start)
            }
            cues[index].end = max(end, start + 0.05)
        }
        return cues
    }

    /// Splits a cue into two balanced lines when it is too long for one.
    static func splitLines(_ text: String, maxLine: Int = 42) -> [String] {
        guard text.count > maxLine else { return [text] }
        let parts = text.split(separator: " ")
        guard parts.count > 1 else { return [text] }

        let total = text.count
        var bestIndex = 1
        var bestDifference = Int.max
        var left = 0
        for index in 1..<parts.count {
            left += parts[index - 1].count + (index > 1 ? 1 : 0)
            let right = total - left - 1
            let difference = abs(left - right)
            if difference < bestDifference {
                bestDifference = difference
                bestIndex = index
            }
        }
        return [
            parts[..<bestIndex].joined(separator: " "),
            parts[bestIndex...].joined(separator: " "),
        ]
    }

    // MARK: - Time formatting

    static func clock(_ time: TimeInterval, withHours: Bool) -> String {
        let total = max(0, Int(time.rounded(.down)))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if withHours || hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, seconds)
        }
        return String(format: "%02d:%02d", minutes, seconds)
    }

    /// Hour the frame timecodes start at, as on a new DaVinci Resolve timeline.
    static let timecodeStartHour = 1

    /// The video frame a moment falls in, counted from the start of the file.
    static func frameNumber(_ time: TimeInterval, frameRate: Double) -> Int {
        max(0, Int((time * frameRate + 0.000001).rounded(.down)))
    }

    /// hours:minutes:seconds:frames for a frame counted from the start of the file.
    static func timecode(frame: Int, frameRate: Double) -> String {
        let base = max(1, Int(frameRate.rounded()))
        let total = frame + timecodeStartHour * 3600 * base
        let seconds = total / base
        return String(
            format: "%02d:%02d:%02d:%02d",
            seconds / 3600, (seconds % 3600) / 60, seconds % 60, total % base
        )
    }

    static func srtTime(_ time: TimeInterval) -> String {
        let milliseconds = max(0, Int((time * 1000).rounded()))
        return String(
            format: "%02d:%02d:%02d,%03d",
            milliseconds / 3_600_000,
            (milliseconds / 60_000) % 60,
            (milliseconds / 1000) % 60,
            milliseconds % 1000
        )
    }

    static func spoken(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        if total < 60 { return "\(total) s" }
        if total < 3600 { return "\(total / 60) min \(total % 60) s" }
        return "\(total / 3600) h \((total % 3600) / 60) min"
    }
}
