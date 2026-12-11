import AppKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor
struct ContentView: View {
    @ObservedObject var model: AppModel
    @AppStorage("showTimestamps") private var showTimestamps = true
    @AppStorage(SpeakerSetting.storageKey) private var speakerSetting = SpeakerSetting.automatic

    var body: some View {
        VStack(spacing: 0) {
            mainPane
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            ModelStatusBar(model: model)
        }
        .frame(minWidth: 580, minHeight: 440)
        .sheet(isPresented: $model.showingGlossary, onDismiss: { model.glossaryClosed() }) {
            GlossarySheet(model: model)
        }
        .sheet(isPresented: $model.showingModelSource, onDismiss: { model.modelSourceClosed() }) {
            ModelSourceSheet(model: model)
        }
        .onDrop(of: [UTType.fileURL], isTargeted: $model.isDropTargeted) { providers in
            let model = self.model
            guard !model.isWorking, let provider = providers.first else { return false }
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                guard let url = url else { return }
                Task { @MainActor in
                    model.handleDrop([url])
                }
            }
            return true
        }
    }

    @ViewBuilder
    private var mainPane: some View {
        if let transcript = model.transcript {
            TranscriptPane(
                model: model,
                transcript: transcript,
                showTimestamps: $showTimestamps,
                speakerSetting: $speakerSetting
            )
        } else if model.isWorking {
            WorkingPane(model: model)
        } else {
            DropPane(model: model, isTargeted: model.isDropTargeted, speakerSetting: $speakerSetting)
        }
    }
}

// MARK: - Drop zone

@MainActor
struct DropPane: View {
    @ObservedObject var model: AppModel
    let isTargeted: Bool
    @Binding var speakerSetting: Int

    var body: some View {
        VStack(spacing: 18) {
            if let url = model.fileURL {
                selectedFile(url)
            } else {
                emptyPrompt
            }
            if case .failed(let message) = model.job {
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: 460)
                    .textSelection(.enabled)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(isTargeted ? Color.accentColor.opacity(0.10) : Color.clear)
        }
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                    isTargeted ? Color.accentColor : Color.secondary.opacity(0.4),
                    style: StrokeStyle(lineWidth: isTargeted ? 3 : 1.5, dash: [8, 6])
                )
                .allowsHitTesting(false)
        }
        .padding(20)
        .animation(.easeOut(duration: 0.15), value: isTargeted)
    }

    private var emptyPrompt: some View {
        VStack(spacing: 12) {
            Image(systemName: "waveform")
                .font(.system(size: 46, weight: .light))
                .foregroundStyle(.secondary)
            Text("Drop a video or audio file here")
                .font(.title2.weight(.semibold))
            Text("MP4, MOV, M4A, MP3, WAV and other formats macOS can play")
                .foregroundStyle(.secondary)
            Button("Choose File…") {
                model.chooseFile()
            }
            .controlSize(.large)
            .padding(.top, 6)
        }
        .multilineTextAlignment(.center)
    }

    private func selectedFile(_ url: URL) -> some View {
        VStack(spacing: 12) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: url.path))
                .resizable()
                .frame(width: 64, height: 64)
            Text(url.lastPathComponent)
                .font(.title3.weight(.semibold))
                .lineLimit(2)
                .truncationMode(.middle)
            Text((url.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath)
                .font(.callout)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.head)
            SpeakerPicker(selection: $speakerSetting)
                .padding(.top, 6)
            Button {
                model.startTranscription(speakers: speakerSetting)
            } label: {
                Text("Transcribe")
                    .frame(minWidth: 140)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .padding(.top, 6)
            Button("Choose Another File…") {
                model.chooseFile()
            }
            .buttonStyle(.link)
        }
        .multilineTextAlignment(.center)
    }
}

// MARK: - Progress

@MainActor
struct WorkingPane: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(spacing: 16) {
            Text(model.fileURL?.lastPathComponent ?? "")
                .font(.title3.weight(.semibold))
                .lineLimit(1)
                .truncationMode(.middle)
            progressBar
            Text(caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            Button("Cancel") {
                model.cancel()
            }
            .disabled(model.job == .cancelling)
        }
        .padding(40)
        .frame(maxWidth: 480)
    }

    @ViewBuilder
    private var progressBar: some View {
        switch model.job {
        case .readingAudio(let fraction):
            ProgressView(value: fraction)
        case .transcribing(let fraction):
            ProgressView(value: fraction)
        case .applyingGlossary(let fraction):
            ProgressView(value: fraction)
        case .detectingSpeakers(let fraction):
            ProgressView(value: fraction)
        default:
            ProgressView()
                .progressViewStyle(.linear)
        }
    }

    private var caption: String {
        switch model.job {
        case .waitingForModel:
            return "Will start as soon as the speech model is ready"
        case .readingAudio(let fraction):
            return "Reading audio… \(Self.percent(fraction))%"
        case .transcribing(let fraction):
            return "Transcribing… \(Self.percent(fraction))%"
        case .applyingGlossary(let fraction):
            return "Checking glossary terms… \(Self.percent(fraction))%"
        case .detectingSpeakers(let fraction):
            return "Detecting speakers… \(Self.percent(fraction))%"
        case .cancelling:
            return "Stopping…"
        case .idle, .failed:
            return ""
        }
    }

    private static func percent(_ fraction: Double) -> Int {
        Int((min(1, max(0, fraction)) * 100).rounded())
    }
}

// MARK: - Transcript

@MainActor
struct TranscriptPane: View {
    @ObservedObject var model: AppModel
    let transcript: Transcript
    @Binding var showTimestamps: Bool
    @Binding var speakerSetting: Int

    private static let speakerColors: [Color] = [
        .blue, .orange, .green, .purple, .pink, .teal, .brown, .indigo,
    ]

    var body: some View {
        VStack(spacing: 0) {
            header
            speakerRow
            Divider()
            if transcript.paragraphs.isEmpty {
                ContentUnavailableView(
                    "No speech found",
                    systemImage: "speaker.slash",
                    description: Text("Nothing in this file was recognized as speech.")
                )
            } else {
                paragraphList
            }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(transcript.title)
                    .font(.headline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(transcript.summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 12)
            Toggle("Timestamps", isOn: $showTimestamps)
                .toggleStyle(.checkbox)
                .disabled(!transcript.hasTimings)
            Button {
                model.copyTranscript(timestamps: showTimestamps)
            } label: {
                Label(
                    model.justCopied ? "Copied" : "Copy",
                    systemImage: model.justCopied ? "checkmark" : "doc.on.doc"
                )
            }
            .disabled(transcript.paragraphs.isEmpty)
            Menu {
                ForEach(ExportFormat.allCases) { format in
                    Button(format.menuTitle) {
                        model.save(as: format, timestamps: showTimestamps)
                    }
                    .disabled(format.needsTimings && !transcript.hasTimings)
                }
            } label: {
                Label("Save", systemImage: "square.and.arrow.down")
            } primaryAction: {
                // Clicking Save itself writes the DaVinci Resolve layout; the arrow lists the rest.
                model.save(as: .resolve, timestamps: showTimestamps)
            }
            .fixedSize()
            .disabled(transcript.paragraphs.isEmpty)
            Button {
                model.clear()
            } label: {
                Label("New", systemImage: "plus")
            }
            .disabled(model.isRelabeling)
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    /// Changing the picker here re-assigns speakers for the transcript on screen.
    private var speakerRow: some View {
        HStack(spacing: 10) {
            SpeakerPicker(
                selection: Binding(
                    get: { speakerSetting },
                    set: { newValue in
                        speakerSetting = newValue
                        model.updateSpeakers(newValue)
                    }
                )
            )
            .disabled(model.isRelabeling || !transcript.hasTimings)

            if model.isRelabeling {
                ProgressView()
                    .controlSize(.small)
                Text(verbatim: relabelingText)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            } else if let notice = model.notice {
                Label(notice, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .lineLimit(2)
                    .textSelection(.enabled)
            }
            Spacer(minLength: 0)
        }
        .font(.callout)
        .padding(.horizontal, 16)
        .padding(.bottom, 10)
    }

    private var relabelingText: String {
        if case .detectingSpeakers(let fraction) = model.job {
            let percent = Int((min(1, max(0, fraction)) * 100).rounded())
            return "Detecting speakers… \(percent)%"
        }
        return "Updating speakers…"
    }

    private func color(for speaker: String) -> Color {
        let index = transcript.speakers.firstIndex(of: speaker) ?? 0
        return Self.speakerColors[index % Self.speakerColors.count]
    }

    private var paragraphList: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(transcript.paragraphs) { paragraph in
                    HStack(alignment: .firstTextBaseline, spacing: 14) {
                        if showTimestamps && transcript.hasTimings {
                            Text(transcript.clock(paragraph.start))
                                .font(.system(.callout, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .frame(width: transcript.usesHours ? 66 : 48, alignment: .trailing)
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            if let speaker = paragraph.speaker {
                                Text(speaker)
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(color(for: speaker))
                            }
                            Text(paragraph.text)
                                .font(.body)
                                .lineSpacing(4)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
            .frame(maxWidth: 760, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
        }
    }
}

// MARK: - Speaker count

/// Chooses how many speakers to look for. Naming the exact number stops the detection
/// from splitting one person into two or merging two people into one.
@MainActor
struct SpeakerPicker: View {
    @Binding var selection: Int

    var body: some View {
        Picker("Speakers", selection: $selection) {
            Text("Detect automatically").tag(SpeakerSetting.automatic)
            Divider()
            ForEach(SpeakerSetting.exactCounts, id: \.self) { count in
                Text(verbatim: "\(count) speakers").tag(count)
            }
            Divider()
            Text("Don't label speakers").tag(SpeakerSetting.off)
        }
        .pickerStyle(.menu)
        .fixedSize()
    }
}

// MARK: - Glossary

@MainActor
struct GlossarySheet: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Glossary")
                .font(.title2.weight(.semibold))
            Text(
                "Names and terms the transcript should get right, one per line. "
                    + "The app listens again for each term and corrects words that sound like it. "
                    + "Misspellings listed after a colon are always replaced."
            )
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)

            TextEditor(text: $model.glossaryText)
                .font(.system(.body, design: .monospaced))
                .autocorrectionDisabled()
                .frame(minHeight: 260)
                .overlay {
                    RoundedRectangle(cornerRadius: 6)
                        .strokeBorder(Color.secondary.opacity(0.35))
                }

            HStack {
                Text(verbatim: termCountText)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Done") {
                    model.showingGlossary = false
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 540, height: 500)
    }

    private var termCountText: String {
        let count = Glossary.parse(model.glossaryText).count
        let terms = count == 1 ? "1 term" : "\(count) terms"
        return "\(terms). Used from the next transcription on."
    }
}

// MARK: - Model source

/// Lets the user point the app at another copy of the models, for the day the usual
/// download stops working.
@MainActor
struct ModelSourceSheet: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Model Source")
                .font(.title2.weight(.semibold))
            Text(
                "The models download by themselves the first time. If that ever stops working, "
                    + "paste a link to another copy here: a folder that holds the model zips, "
                    + "or a single .zip of the speech model."
            )
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)

            TextField("https://…", text: $model.modelSourceText)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()

            Text(
                verbatim: "With no link, the app uses the original host, then the project’s copy "
                    + "on GitHub: \(ModelMirror.defaultBase)"
            )
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)

            HStack {
                Button("Reset") {
                    model.modelSourceText = ""
                }
                Spacer()
                Button("Done") {
                    model.showingModelSource = false
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 540)
    }
}

// MARK: - Model status

@MainActor
struct ModelStatusBar: View {
    @ObservedObject var model: AppModel

    var body: some View {
        HStack(spacing: 10) {
            status
            Spacer(minLength: 8)
            actions
        }
        .font(.callout)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.bar)
    }

    @ViewBuilder
    private var status: some View {
        switch model.modelState {
        case .checking:
            ProgressView()
                .controlSize(.small)
            Text("Checking the speech model…")
        case .contacting:
            ProgressView()
                .controlSize(.small)
            Text(verbatim: "Connecting to download Parakeet Ultra (\(Engine.downloadSize), needed once)…")
        case .downloading(let fraction):
            ProgressView(value: fraction)
                .frame(width: 150)
            Text(verbatim: "Downloading Parakeet Ultra: \(Self.percent(fraction))% of \(Engine.downloadSize). Needed once.")
                .monospacedDigit()
        case .preparing(let firstTime):
            ProgressView()
                .controlSize(.small)
            Text(
                firstTime
                    ? "Optimizing the model for this Mac. This happens once and can take a few minutes."
                    : "Loading the speech model…"
            )
        case .ready:
            extrasStatus
        case .failed(let message):
            warning(message)
        }
    }

    /// Shown once the speech model is ready: transcription already works at this point.
    /// Reports on whichever of the two smaller models is still on its way.
    @ViewBuilder
    private var extrasStatus: some View {
        if let busy = Self.busy(model.speakerModelState) {
            extraProgress(busy, name: "speaker detection")
        } else if let busy = Self.busy(model.glossaryModelState) {
            extraProgress(busy, name: "glossary")
        } else if case .failed(let message) = model.speakerModelState {
            warning(message)
        } else if case .failed(let message) = model.glossaryModelState {
            warning(message)
        } else {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
            Text("All models are stored on this Mac and work offline")
        }
    }

    @ViewBuilder
    private func extraProgress(_ state: AppModel.ExtraModelState, name: String) -> some View {
        switch state {
        case .downloading(let fraction):
            ProgressView(value: fraction)
                .frame(width: 150)
            Text(verbatim: "Parakeet Ultra is ready. Downloading the \(name) model: \(Self.percent(fraction))%. Needed once.")
                .monospacedDigit()
        case .contacting:
            ProgressView()
                .controlSize(.small)
            Text(verbatim: "Parakeet Ultra is ready. Connecting to download the \(name) model (needed once)…")
        default:
            ProgressView()
                .controlSize(.small)
            Text(verbatim: "Parakeet Ultra is ready. Loading the \(name) model…")
        }
    }

    private func warning(_ message: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(message)
                .lineLimit(3)
                .textSelection(.enabled)
        }
    }

    /// The state itself while a model is loading or downloading, otherwise nil.
    private static func busy(_ state: AppModel.ExtraModelState) -> AppModel.ExtraModelState? {
        switch state {
        case .contacting, .downloading, .preparing:
            return state
        case .waiting, .ready, .failed:
            return nil
        }
    }

    private var extrasFailed: Bool {
        if case .failed = model.speakerModelState { return true }
        if case .failed = model.glossaryModelState { return true }
        return false
    }

    @ViewBuilder
    private var actions: some View {
        switch model.modelState {
        case .ready:
            if extrasFailed {
                Button("Try Again") {
                    model.retryExtras()
                }
            }
            Button("Glossary…") {
                model.openGlossary()
            }
            Button("Model Source…") {
                model.openModelSource()
            }
            Button("Show Models in Finder") {
                model.revealModels()
            }
            .buttonStyle(.link)
        case .failed:
            Button("Try Again") {
                model.prepareModel()
            }
            Button("Download Again") {
                model.prepareModel(forceDownload: true)
            }
            Button("Glossary…") {
                model.openGlossary()
            }
            Button("Model Source…") {
                model.openModelSource()
            }
        default:
            Button("Glossary…") {
                model.openGlossary()
            }
            Button("Model Source…") {
                model.openModelSource()
            }
        }
    }

    private static func percent(_ fraction: Double) -> Int {
        Int((min(1, max(0, fraction)) * 100).rounded())
    }
}
