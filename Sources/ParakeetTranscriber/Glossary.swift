import Foundation

/// One glossary line: the correct spelling, and the wrong spellings it is known to come out as.
struct GlossaryEntry: Sendable, Equatable {
    let term: String
    let aliases: [String]
}

/// The user's list of names and terms the transcript should get right.
///
/// It is used twice. The terms are given to the recognizer's vocabulary boosting, which
/// listens again for each term and corrects words that sound like it. Then every listed
/// misspelling is replaced with its term, always, as a plain find-and-replace.
enum Glossary {

    static let template = """
        # One term per line, spelled the way it should appear in the transcript.
        # After a colon you can list ways it gets misheard, separated by commas.
        # Those are always replaced with the term, so only list unmistakable ones.
        #
        # Example:
        # Zcash: Ccash, C cash
        # Kris Nuttycombe: Chris Nodicum

        """

    /// ~/Library/Application Support/ParakeetTranscriber/glossary.txt
    static var fileURL: URL {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return
            support
            .appendingPathComponent("ParakeetTranscriber", isDirectory: true)
            .appendingPathComponent("glossary.txt", isDirectory: false)
    }

    /// The saved glossary. On the very first launch this is the starter glossary shipped
    /// inside the app, or the empty template when there is none.
    static func load() -> String {
        if let saved = try? String(contentsOf: fileURL, encoding: .utf8) {
            return saved
        }
        if let starter = Bundle.main.url(forResource: "default-glossary", withExtension: "txt"),
            let text = try? String(contentsOf: starter, encoding: .utf8)
        {
            return text
        }
        return template
    }

    static func save(_ text: String) {
        let url = fileURL
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? text.write(to: url, atomically: true, encoding: .utf8)
    }

    static func parse(_ text: String) -> [GlossaryEntry] {
        var entries: [GlossaryEntry] = []
        var seen = Set<String>()

        for rawLine in text.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }

            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            let term = tidy(String(parts[0]))
            guard !term.isEmpty, seen.insert(term.lowercased()).inserted else { continue }

            var aliases: [String] = []
            if parts.count > 1 {
                for piece in parts[1].split(separator: ",") {
                    let alias = tidy(String(piece))
                    let isNew = !aliases.contains { $0.lowercased() == alias.lowercased() }
                    if !alias.isEmpty && alias.lowercased() != term.lowercased() && isNew {
                        aliases.append(alias)
                    }
                }
            }
            entries.append(GlossaryEntry(term: term, aliases: aliases))
        }
        return entries
    }

    private static func tidy(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    // MARK: - Exact replacement

    private static let openers: Set<Character> = ["(", "[", "{", "\"", "'", "“", "‘", "«", "¿", "¡"]
    private static let closers: Set<Character> = [
        ".", ",", "!", "?", ";", ":", ")", "]", "}", "\"", "'", "”", "’", "»", "…",
    ]

    /// A word split into the punctuation before it, the word itself, and the punctuation after it.
    static func split(_ word: String) -> (opening: String, core: String, closing: String) {
        var core = Substring(word)
        var opening = ""
        var closing = ""
        while let first = core.first, openers.contains(first), core.count > 1 {
            opening.append(first)
            core = core.dropFirst()
        }
        while let last = core.last, closers.contains(last), core.count > 1 {
            closing.insert(last, at: closing.startIndex)
            core = core.dropLast()
        }
        return (opening, String(core), closing)
    }

    private struct Pattern {
        let keys: [String]
        let replacement: [String]
    }

    /// Replaces every listed misspelling with its term, and fixes the capitalization of
    /// terms that were heard correctly. Matching ignores case and surrounding punctuation;
    /// a possessive 's is carried over.
    static func applyAliases(
        _ words: [TimedWord],
        entries: [GlossaryEntry]
    ) -> (words: [TimedWord], fixes: Int) {
        var patterns: [String: [Pattern]] = [:]
        for entry in entries {
            let replacement = entry.term.split(separator: " ").map(String.init)
            for spelling in [entry.term] + entry.aliases {
                let keys = spelling.split(separator: " ")
                    .map { split(String($0)).core.lowercased() }
                    .filter { !$0.isEmpty }
                guard let first = keys.first else { continue }
                patterns[first, default: []].append(Pattern(keys: keys, replacement: replacement))
            }
        }
        guard !patterns.isEmpty, !words.isEmpty else { return (words, 0) }
        for key in Array(patterns.keys) {
            patterns[key]?.sort { $0.keys.count > $1.keys.count }
        }

        let parts = words.map { split($0.text) }
        let cores = parts.map { $0.core.lowercased() }

        func possessive(_ core: String) -> (stem: String, suffix: String)? {
            for ending in ["'s", "’s"] where core.hasSuffix(ending) && core.count > ending.count {
                return (String(core.dropLast(ending.count)), String(core.suffix(ending.count)))
            }
            return nil
        }

        var result: [TimedWord] = []
        result.reserveCapacity(words.count)
        var fixes = 0
        var index = 0

        while index < words.count {
            var candidates = patterns[cores[index]] ?? []
            if let stem = possessive(cores[index])?.stem, let more = patterns[stem] {
                candidates += more
            }

            var matched = false
            for pattern in candidates.sorted(by: { $0.keys.count > $1.keys.count }) {
                let count = pattern.keys.count
                guard index + count <= words.count else { continue }
                let last = index + count - 1

                var suffix = ""
                var fits = true
                for offset in 0..<count {
                    let core = cores[index + offset]
                    if core == pattern.keys[offset] { continue }
                    if offset == count - 1, let owner = possessive(core), owner.stem == pattern.keys[offset] {
                        suffix = String(parts[last].core.suffix(owner.suffix.count))
                        continue
                    }
                    fits = false
                    break
                }
                guard fits else { continue }

                let original = parts[index...last].map(\.core).joined(separator: " ")
                let corrected = pattern.replacement.joined(separator: " ") + suffix
                if original == corrected {
                    // Already spelled the way the glossary wants it.
                    result.append(contentsOf: words[index...last])
                } else {
                    var pieces = pattern.replacement
                    pieces[0] = parts[index].opening + pieces[0]
                    pieces[pieces.count - 1] += suffix + parts[last].closing
                    let start = words[index].start
                    let step = (words[last].end - start) / Double(pieces.count)
                    for (offset, piece) in pieces.enumerated() {
                        result.append(
                            TimedWord(
                                text: piece,
                                start: start + step * Double(offset),
                                end: start + step * Double(offset + 1)
                            )
                        )
                    }
                    fixes += 1
                }
                index = last + 1
                matched = true
                break
            }

            if !matched {
                result.append(words[index])
                index += 1
            }
        }
        return (result, fixes)
    }
}
