import AVFoundation
import Foundation

/// Decodes the audio of any file macOS can open (MP4, MOV, M4A, MP3, WAV, AIFF, FLAC ...)
/// into the 16 kHz mono Float32 samples the speech model expects.
///
/// Going through AVAssetReader means a video container is handled the same way as a plain
/// audio file: the audio tracks are decoded, mixed down to mono and resampled by the system.
enum AudioExtractor {
    static let sampleRate = 16_000

    enum Failure: LocalizedError {
        case noAudio
        case unreadable(String)

        var errorDescription: String? {
            switch self {
            case .noAudio:
                return "This file has no audio track to transcribe."
            case .unreadable(let detail):
                return "macOS could not read the audio in this file (\(detail)). "
                    + "Formats such as MKV, WebM and OGG need converting to MP4, M4A, MP3 or WAV first."
            }
        }
    }

    /// Frames per second of the file's video, or nil for audio-only files.
    static func videoFrameRate(of url: URL) async -> Double? {
        let asset = AVURLAsset(url: url)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
            let rate = try? await track.load(.nominalFrameRate),
            rate >= 1
        else { return nil }
        return Double(rate)
    }

    /// - Parameter onProgress: called with a fraction in 0...1, from a background thread.
    static func loadSamples(
        from url: URL,
        onProgress: @escaping @Sendable (Double) -> Void
    ) async throws -> [Float] {
        let asset = AVURLAsset(url: url)

        let tracks: [AVAssetTrack]
        let duration: CMTime
        do {
            tracks = try await asset.loadTracks(withMediaType: .audio)
            duration = try await asset.load(.duration)
        } catch {
            throw Failure.unreadable(error.localizedDescription)
        }
        guard !tracks.isEmpty else { throw Failure.noAudio }

        let reader: AVAssetReader
        do {
            reader = try AVAssetReader(asset: asset)
        } catch {
            throw Failure.unreadable(error.localizedDescription)
        }

        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        let output = AVAssetReaderAudioMixOutput(audioTracks: tracks, audioSettings: settings)
        output.alwaysCopiesSampleData = false

        guard reader.canAdd(output) else {
            throw Failure.unreadable("the audio track cannot be decoded")
        }
        reader.add(output)
        guard reader.startReading() else {
            throw Failure.unreadable(reader.error?.localizedDescription ?? "decoding could not start")
        }

        let seconds = duration.seconds.isFinite ? max(0, duration.seconds) : 0
        let expectedCount = max(1, Int(seconds * Double(sampleRate)))

        var samples: [Float] = []
        samples.reserveCapacity(expectedCount + sampleRate)

        let bytesPerSample = MemoryLayout<Float>.size
        var checkedFormat = false
        var lastReported = 0.0

        while let buffer = output.copyNextSampleBuffer() {
            if Task.isCancelled {
                reader.cancelReading()
                throw CancellationError()
            }

            // Make sure the system really handed back what was asked for. Treating stereo or
            // 48 kHz data as 16 kHz mono would produce a garbage transcript with no error.
            if !checkedFormat {
                checkedFormat = true
                if let description = CMSampleBufferGetFormatDescription(buffer),
                    let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee
                {
                    let isExpected =
                        format.mChannelsPerFrame == 1
                        && Int(format.mSampleRate.rounded()) == sampleRate
                        && format.mBitsPerChannel == 32
                    guard isExpected else {
                        reader.cancelReading()
                        throw Failure.unreadable("the decoder returned an unexpected audio format")
                    }
                }
            }

            guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
            let frameCount = CMBlockBufferGetDataLength(block) / bytesPerSample
            guard frameCount > 0 else { continue }

            let oldCount = samples.count
            samples.append(contentsOf: repeatElement(Float(0), count: frameCount))
            let status = samples.withUnsafeMutableBytes { raw -> OSStatus in
                guard let base = raw.baseAddress else { return OSStatus(-1) }
                return CMBlockBufferCopyDataBytes(
                    block,
                    atOffset: 0,
                    dataLength: frameCount * bytesPerSample,
                    destination: base + oldCount * bytesPerSample
                )
            }
            guard status == kCMBlockBufferNoErr else {
                reader.cancelReading()
                throw Failure.unreadable("decoded audio could not be copied, code \(status)")
            }

            let fraction = min(1, Double(samples.count) / Double(expectedCount))
            if fraction - lastReported >= 0.01 {
                lastReported = fraction
                onProgress(fraction)
            }
        }

        switch reader.status {
        case .completed:
            break
        case .cancelled:
            throw CancellationError()
        default:
            throw Failure.unreadable(reader.error?.localizedDescription ?? "the file may be damaged")
        }

        onProgress(1)
        return samples
    }
}
