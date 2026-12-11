import AppKit
import SwiftUI

@main
enum Main {
    @MainActor
    static func main() {
        // "--self-test" runs the pipeline in the terminal instead of opening the window.
        if CommandLine.arguments.contains("--self-test") {
            SelfTest.runAndExit()
        }
        // "--fetch-models" downloads every model and exits. The model mirror is built from it.
        if CommandLine.arguments.contains("--fetch-models") {
            SelfTest.fetchModelsAndExit()
        }
        ParakeetTranscriberApp.main()
    }
}

struct ParakeetTranscriberApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        Window("Parakeet Transcriber", id: "main") {
            ContentView(model: model)
                .onAppear {
                    // Needed when the binary is started directly (swift run) rather than
                    // from the app bundle; harmless otherwise.
                    _ = NSApplication.shared.setActivationPolicy(.regular)
                    NSApplication.shared.activate()
                    model.prepareModel()
                }
        }
        .defaultSize(width: 780, height: 620)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Open…") {
                    model.chooseFile()
                }
                .keyboardShortcut("o", modifiers: .command)
            }
        }
    }
}
