import Foundation

/// One stretch of speech by one speaker, as the speaker detection reports it.
struct SpeakerTurn: Sendable, Equatable {
    let speaker: String
    let start: TimeInterval
    let end: TimeInterval
}

/// The "how many speakers" choice, stored as one number:
/// -1 = don't label speakers, 0 = detect automatically, 2...8 = exactly that many.
enum SpeakerSetting {
    static let off = -1
    static let automatic = 0
    static let exactCounts = Array(2...8)
    static let storageKey = "speakerSetting"

    /// The fixed speaker count for a setting, or nil when the count is detected.
    static func exactCount(_ setting: Int) -> Int? {
        setting >= 1 ? setting : nil
    }
}

struct SpeakerSetupError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Gives every transcribed word a speaker, using the speaker turns found in the audio.
enum SpeakerLabeler {

    static func label(_ words: [TimedWord], with turns: [SpeakerTurn]) -> [TimedWord] {
        guard !words.isEmpty, !turns.isEmpty else {
            return words.map { TimedWord(text: $0.text, start: $0.start, end: $0.end, speaker: nil) }
        }

        let sorted = turns.sorted { ($0.start, $0.end) < ($1.start, $1.end) }
        var labels = rawLabels(for: words, turns: sorted)

        var sentenceStarts = [Bool](repeating: false, count: words.count)
        for index in words.indices {
            sentenceStarts[index] = index == 0 || Transcript.endsSentence(words[index - 1].text)
        }

        snapToSentences(&labels, sentenceStarts: sentenceStarts)
        absorbFragments(&labels, sentenceStarts: sentenceStarts)

        // Number speakers in the order they first talk: Speaker 1 speaks first.
        var names: [String: String] = [:]
        for label in labels where names[label] == nil {
            names[label] = "Speaker \(names.count + 1)"
        }

        var result: [TimedWord] = []
        result.reserveCapacity(words.count)
        for (word, label) in zip(words, labels) {
            result.append(TimedWord(text: word.text, start: word.start, end: word.end, speaker: names[label]))
        }
        return result
    }

    /// The speaker whose turn covers most of each word, or the nearest turn when the
    /// word falls in a gap between turns.
    private static func rawLabels(for words: [TimedWord], turns: [SpeakerTurn]) -> [String] {
        var labels: [String] = []
        labels.reserveCapacity(words.count)
        var first = 0

        for word in words {
            while first < turns.count - 1 && turns[first].end <= word.start {
                first += 1
            }
            // Some words come back with almost no duration: give them a little width.
            let wordEnd = max(word.end, word.start + 0.02)

            var best: String?
            var bestOverlap = 0.0
            var index = first
            while index < turns.count && turns[index].start < wordEnd {
                let overlap = min(wordEnd, turns[index].end) - max(word.start, turns[index].start)
                if overlap > bestOverlap {
                    bestOverlap = overlap
                    best = turns[index].speaker
                }
                index += 1
            }

            if best == nil {
                let middle = (word.start + wordEnd) / 2
                var bestDistance = Double.greatestFiniteMagnitude
                for candidate in [first - 1, first, first + 1] where candidate >= 0 && candidate < turns.count {
                    let turn = turns[candidate]
                    var distance = 0.0
                    if middle < turn.start {
                        distance = turn.start - middle
                    } else if middle > turn.end {
                        distance = middle - turn.end
                    }
                    if distance < bestDistance {
                        bestDistance = distance
                        best = turn.speaker
                    }
                }
            }
            labels.append(best ?? turns[first].speaker)
        }
        return labels
    }

    /// Speaker detection is only accurate to a fraction of a second, so a speaker change
    /// often lands a word or two away from where the sentence really ends. When a sentence
    /// boundary is that close, move the change onto it.
    private static func snapToSentences(_ labels: inout [String], sentenceStarts: [Bool], reach: Int = 2) {
        let count = labels.count
        guard count > 1 else { return }

        for index in 1..<count {
            guard labels[index] != labels[index - 1], !sentenceStarts[index] else { continue }
            let previous = labels[index - 1]
            let next = labels[index]

            for distance in 1...reach {
                // A sentence started slightly earlier: the new speaker began there.
                let earlier = index - distance
                if earlier >= 0, sentenceStarts[earlier],
                    labels[earlier..<index].allSatisfy({ $0 == previous })
                {
                    for position in earlier..<index {
                        labels[position] = next
                    }
                    break
                }
                // The sentence ends slightly later: the previous speaker kept going until then.
                let later = index + distance
                if later < count, sentenceStarts[later],
                    labels[index..<later].allSatisfy({ $0 == next })
                {
                    for position in index..<later {
                        labels[position] = previous
                    }
                    break
                }
            }
        }
    }

    /// A stray word or two given to another speaker in the middle of someone's sentence is
    /// almost always a detection glitch. Short complete sentences ("Yeah." "Right.") are kept.
    private static func absorbFragments(_ labels: inout [String], sentenceStarts: [Bool], maxWords: Int = 2) {
        let count = labels.count
        var start = 0

        while start < count {
            var end = start + 1
            while end < count && labels[end] == labels[start] {
                end += 1
            }
            let length = end - start
            let isWholeSentence = sentenceStarts[start] && (end == count || sentenceStarts[end])

            if length <= maxWords && length < count && !isWholeSentence {
                let replacement: String
                if start == 0 {
                    replacement = labels[end]
                } else if end == count {
                    replacement = labels[start - 1]
                } else if sentenceStarts[start] {
                    replacement = labels[end]
                } else {
                    replacement = labels[start - 1]
                }
                for position in start..<end {
                    labels[position] = replacement
                }
            }
            start = end
        }
    }
}
