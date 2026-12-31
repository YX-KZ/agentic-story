// speech-bridge — on-device push-to-talk dictation for Agentic Story.
//
// A line-oriented JSON daemon over stdin/stdout, spawned by the Rust side
// (src-tauri/src/commands/speech_commands.rs). It exists because macOS 26's
// SpeechAnalyzer / SpeechTranscriber is a Swift-only API (actors +
// AsyncSequence) with no Objective-C surface, so Rust cannot call it directly.
//
// Privacy contract:
//   * Transcription is on-device by architecture — SpeechAnalyzer has no cloud
//     code path. We never fall back to anything networked; if the local model
//     is unavailable we report `unavailable` and the mic stays disabled.
//   * The microphone tap is INSTALLED on `start` and REMOVED on `stop`, not
//     merely muted. `micOpen`/`micClosed` bracket every recording so the
//     Transparency Pane can show exactly when the mic was live.
//   * This process is spawned lazily and killed with the app, so the
//     mic-owning process does not exist unless dictation is armed.
//
// Protocol — commands in (one JSON object per line on stdin):
//   {"cmd":"probe"}                     capability + asset status, no mic
//   {"cmd":"prepare","locale":"en-US"}  reserve locale, install assets, warm model
//   {"cmd":"start"}                     open mic, begin streaming
//   {"cmd":"stop"}                      close mic, finalize, emit final
//   {"cmd":"quit"}
//
// Events out (one JSON object per line on stdout):
//   {"type":"ready","onDevice":true,"supported":true,"installed":true,
//    "locale":"en-US","assetStatus":"installed"}
//   {"type":"assetProgress","fraction":0.42}
//   {"type":"micOpen"}
//   {"type":"partial","text":"i tell him to back"}
//   {"type":"final","text":"I tell him to back off."}
//   {"type":"micClosed"}
//   {"type":"error","code":"unsupported_locale","message":"…"}
//
// Debug modes (no protocol, plain text — these are how you find out where the
// audio stopped when dictation hears nothing):
//   --selftest              capability probe, no microphone. Used by CI.
//   --diagnose [--no-vp]    open the mic for 3s and report per-stage peak
//                           levels (mic → mono → resampled). --no-vp skips
//                           voice processing, which also changes the channel
//                           layout on some devices.
//   --test-file <path>      run an audio FILE through the exact same chain and
//                           transcribe it. Separates "the plumbing is broken"
//                           from "the mic isn't picking you up".
//                           e.g. say -o /tmp/s.aiff "hello there"
//                                afconvert -f WAVE -d LEI16@48000 -c 2 \
//                                  /tmp/s.aiff /tmp/s.wav
//   AGENTIC_SPEECH_NO_VP=1  disable voice processing at runtime.
//
// Built by scripts/build-speech-bridge.sh with -target arm64-apple-macos26.0,
// so no @available annotations are needed here — the whole binary is 26+. The
// Rust side checks the OS version before spawning.

import AVFoundation
import Foundation
import Speech

// ── Output ───────────────────────────────────────────────────────────────────

/// stdout is written from both the main actor and the realtime audio thread's
/// completion paths, so serialise it. Line-buffered + explicit flush: the Rust
/// reader is line-oriented and must never wait on a partial line.
private let outputLock = NSLock()

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let json = String(data: data, encoding: .utf8)
    else { return }
    outputLock.lock()
    defer { outputLock.unlock() }
    FileHandle.standardError.write(Data())  // keep stderr hot for crash ordering
    print(json)
    fflush(stdout)
}

func emitError(_ code: String, _ message: String) {
    emit(["type": "error", "code": code, "message": message])
}

/// Diagnostic line. Goes to BOTH stderr (visible in the `pnpm tauri dev`
/// terminal, prefixed for grepping) and the protocol, so the Rust side can put
/// it in the Transparency Pane. macOS audio behaviour varies by device and
/// permission state in ways that are invisible from the UI — when dictation
/// hears nothing, these lines are how you find out where the audio stopped.
func note(_ message: String) {
    FileHandle.standardError.write("[speech-bridge] \(message)\n".data(using: .utf8)!)
    emit(["type": "log", "message": message])
}

/// `SpeechTranscriber.Result.text` is an AttributedString (it carries time
/// ranges and confidence when those attribute options are on). We only ship
/// the characters.
func plain(_ attributed: AttributedString) -> String {
    String(attributed.characters)
}

func describe(_ status: AssetInventory.Status) -> String {
    switch status {
    case .unsupported: return "unsupported"
    case .supported: return "supported"
    case .downloading: return "downloading"
    case .installed: return "installed"
    @unknown default: return "unknown"
    }
}

// ── Bridge ───────────────────────────────────────────────────────────────────

/// Mix a (possibly multi-channel) buffer down to mono at the same sample rate.
///
/// Channel count is NOT predictable and must not be assumed: a MacBook Pro's
/// internal mic array reports 1 or 3 channels, a capture card 2, and enabling
/// voice processing changes it again (it turned a 2-channel capture card into
/// 4). Averaging whatever arrives keeps one code path across all of them.
///
/// Done by hand rather than via AVAudioConverter's `channelMap`, whose default
/// on a multi-channel input is `[-1]` — "no source channel mapped". Doing the
/// arithmetic here means the behaviour is the same on every device.
func downmixToMono(_ buffer: AVAudioPCMBuffer, format monoFormat: AVAudioFormat)
    -> AVAudioPCMBuffer?
{
    let frames = Int(buffer.frameLength)
    guard frames > 0,
        let source = buffer.floatChannelData,
        let mono = AVAudioPCMBuffer(
            pcmFormat: monoFormat, frameCapacity: buffer.frameLength
        ),
        let destination = mono.floatChannelData
    else { return nil }

    mono.frameLength = buffer.frameLength
    let channels = Int(buffer.format.channelCount)

    if buffer.format.isInterleaved {
        // One block, samples adjacent per frame.
        let interleaved = source[0]
        for frame in 0..<frames {
            var sum: Float = 0
            for channel in 0..<channels {
                sum += interleaved[frame * channels + channel]
            }
            destination[0][frame] = sum / Float(channels)
        }
    } else if channels == 1 {
        destination[0].update(from: source[0], count: frames)
    } else {
        // Average the channels rather than taking only the first: on a
        // multi-mic array the speech may not be loudest on channel 0.
        for frame in 0..<frames {
            var sum: Float = 0
            for channel in 0..<channels {
                sum += source[channel][frame]
            }
            destination[0][frame] = sum / Float(channels)
        }
    }
    return mono
}

/// Resample mono float32 to the analyzer's format, writing Int16 or Float32 as
/// that format requires.
///
/// `SpeechAnalyzer.bestAvailableAudioFormat` asks for **16 kHz mono Int16,
/// interleaved** — not float. Producing the wrong sample type here is silent:
/// the analyzer receives buffers and simply never recognises anything. This
/// format mismatch between the engine tap and the analyzer is THE documented
/// reason SpeechAnalyzer integrations transcribe nothing while building and
/// running without error.
///
/// Averaging each output sample over its input window is the right shape for
/// DOWNsampling: it anti-aliases as it decimates, which sample-dropping would
/// not. Speech at 16 kHz needs nothing fancier.
func resampleMono(_ input: AVAudioPCMBuffer, to target: AVAudioFormat) -> AVAudioPCMBuffer? {
    let sourceRate = input.format.sampleRate
    let targetRate = target.sampleRate
    let inputFrames = Int(input.frameLength)
    guard inputFrames > 0, sourceRate > 0, targetRate > 0,
        let source = input.floatChannelData
    else { return nil }

    let ratio = sourceRate / targetRate
    let outputFrames =
        sourceRate == targetRate
        ? inputFrames
        : Int((Double(inputFrames) / ratio).rounded(.down))
    guard outputFrames > 0,
        let output = AVAudioPCMBuffer(
            pcmFormat: target, frameCapacity: AVAudioFrameCount(outputFrames)
        )
    else { return nil }

    output.frameLength = AVAudioFrameCount(outputFrames)
    let samples = source[0]

    /// Box-average the input window for this output frame. Averaging (rather
    /// than dropping samples) anti-aliases as it decimates.
    @inline(__always)
    func sample(at frame: Int) -> Float {
        if sourceRate == targetRate { return samples[frame] }
        let first = min(Int(Double(frame) * ratio), inputFrames - 1)
        let last = min(Int(Double(frame + 1) * ratio), inputFrames)
        var sum: Float = 0
        var count = 0
        var index = first
        while index < max(last, first + 1) && index < inputFrames {
            sum += samples[index]
            count += 1
            index += 1
        }
        return count > 0 ? sum / Float(count) : 0
    }

    if let destination = output.int16ChannelData {
        for frame in 0..<outputFrames {
            let value = max(-1, min(1, sample(at: frame)))
            destination[0][frame] = Int16(value * 32767)
        }
    } else if let destination = output.floatChannelData {
        for frame in 0..<outputFrames {
            destination[0][frame] = sample(at: frame)
        }
    } else {
        return nil
    }
    return output
}

/// Per-recording audio accounting, written from the realtime tap thread.
///
/// Exists so a silent transcript can be diagnosed without a debugger: it says
/// whether the mic delivered audio, whether the conversion preserved it, and
/// how much reached the analyzer. A silent *input* peak means a permission or
/// device problem; a healthy input peak with a silent *output* peak means the
/// format conversion is eating it (see the channelMap note in startAudio).
final class AudioStats: @unchecked Sendable {
    private let lock = NSLock()
    private var inputBuffers = 0
    private var yielded = 0
    private var inputPeak: Float = 0
    private var monoPeak: Float = 0
    private var outputPeak: Float = 0
    private var conversionFailures = 0
    private var lastError: String?

    func reset() {
        lock.lock()
        defer { lock.unlock() }
        inputBuffers = 0
        yielded = 0
        inputPeak = 0
        monoPeak = 0
        outputPeak = 0
        conversionFailures = 0
        lastError = nil
    }

    /// Peak amplitude, normalised to 0…1.
    ///
    /// MUST handle Int16: the analyzer's format is 16-bit interleaved, and an
    /// earlier version of this function only read `floatChannelData` — which is
    /// nil for Int16 buffers. That made every converted buffer measure as
    /// exactly 0.0000 and sent this investigation chasing a conversion bug that
    /// did not exist. Silence readings are only trustworthy if the meter can
    /// read the format it is handed.
    private static func peak(of buffer: AVAudioPCMBuffer) -> Float {
        let frames = Int(buffer.frameLength)
        guard frames > 0 else { return 0 }
        let channels = Int(buffer.format.channelCount)
        var maximum: Float = 0

        if let data = buffer.floatChannelData {
            if buffer.format.isInterleaved {
                for index in 0..<(frames * channels) {
                    maximum = max(maximum, abs(data[0][index]))
                }
            } else {
                for index in 0..<frames {
                    maximum = max(maximum, abs(data[0][index]))
                }
            }
        } else if let data = buffer.int16ChannelData {
            let count = buffer.format.isInterleaved ? frames * channels : frames
            for index in 0..<count {
                maximum = max(maximum, abs(Float(data[0][index]) / 32767.0))
            }
        } else if let data = buffer.int32ChannelData {
            let count = buffer.format.isInterleaved ? frames * channels : frames
            for index in 0..<count {
                maximum = max(maximum, abs(Float(data[0][index]) / 2147483647.0))
            }
        }
        return maximum
    }

    func recordInput(_ buffer: AVAudioPCMBuffer) {
        let value = Self.peak(of: buffer)
        lock.lock()
        inputBuffers += 1
        inputPeak = max(inputPeak, value)
        lock.unlock()
    }

    func recordMono(_ buffer: AVAudioPCMBuffer) {
        let value = Self.peak(of: buffer)
        lock.lock()
        monoPeak = max(monoPeak, value)
        lock.unlock()
    }

    func recordOutput(_ buffer: AVAudioPCMBuffer) {
        let value = Self.peak(of: buffer)
        lock.lock()
        outputPeak = max(outputPeak, value)
        lock.unlock()
    }

    func recordYield() {
        lock.lock()
        yielded += 1
        lock.unlock()
    }

    func recordConversionFailure(_ error: NSError?) {
        lock.lock()
        conversionFailures += 1
        if let error { lastError = error.localizedDescription }
        lock.unlock()
    }

    /// One human-readable line, plus a verdict when something is clearly wrong.
    func summary() -> String {
        lock.lock()
        defer { lock.unlock() }
        var line =
            "audio: \(inputBuffers) buffers in, \(yielded) sent to analyzer, "
            + "mic peak \(String(format: "%.4f", inputPeak)), "
            + "mono peak \(String(format: "%.4f", monoPeak)), "
            + "resampled peak \(String(format: "%.4f", outputPeak))"
        if conversionFailures > 0 {
            line += ", \(conversionFailures) conversion failures"
            if let lastError { line += " (\(lastError))" }
        }
        if inputBuffers == 0 {
            line += " — NO AUDIO REACHED THE TAP (check microphone permission)"
        } else if inputPeak < 0.0001 {
            line += " — MIC IS SILENT (muted, wrong input device, or denied)"
        } else if monoPeak < 0.0001 {
            line += " — DOWNMIX DROPPED THE AUDIO"
        } else if outputPeak < 0.0001 {
            line += " — RESAMPLER DROPPED THE AUDIO"
        }
        return line
    }
}

actor Bridge {
    private let engine = AVAudioEngine()
    private let audioStats = AudioStats()

    private var locale: Locale = .current
    private var analyzerFormat: AVAudioFormat?
    private var prepared = false

    // Per-recording session state. Recreated on every `start` — the model
    // itself stays warm across holds via .processLifetime retention below.
    private var analyzer: SpeechAnalyzer?
    private var transcriber: SpeechTranscriber?
    private var inputContinuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var finalizedText = ""
    private var volatileText = ""
    private var listening = false

    // MARK: probe

    /// Reports whether local dictation is possible, without touching the mic.
    ///
    /// `AssetInventory.status(forModules:)` is the authoritative locality
    /// signal: `.installed` means the model is on disk and no network is
    /// involved. `.unsupported` means we refuse rather than degrade.
    func probe(localeID: String?) async {
        if let id = localeID { locale = Locale(identifier: id) }

        guard SpeechTranscriber.isAvailable else {
            emit([
                "type": "ready", "onDevice": true, "supported": false,
                "installed": false, "locale": locale.identifier(.bcp47),
                "assetStatus": "unavailable",
                "reason": "SpeechTranscriber is not available on this device",
            ])
            return
        }

        // Fall back to an equivalent supported locale (e.g. en-GB → en_GB) so a
        // user whose exact region isn't modelled still gets local dictation.
        if let equivalent = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
            locale = equivalent
        }

        let supported = await SpeechTranscriber.supportedLocales
            .contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }
        let installed = await SpeechTranscriber.installedLocales
            .contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) }

        let probeModule = SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults],
            attributeOptions: []
        )
        let status = await AssetInventory.status(forModules: [probeModule])

        emit([
            "type": "ready",
            "onDevice": true,          // structural: no cloud path exists in this API
            "supported": supported,
            "installed": installed,
            "locale": locale.identifier(.bcp47),
            "assetStatus": describe(status),
        ])
    }

    // MARK: prepare

    /// Reserves a locale slot, installs the model if needed, and warms it.
    ///
    /// Done ahead of the first hold so that press→listening is instant. Apps
    /// get a limited number of reserved locales; we hold exactly one.
    func prepare(localeID: String?) async {
        if let id = localeID { locale = Locale(identifier: id) }

        guard SpeechTranscriber.isAvailable else {
            emitError("unavailable", "SpeechTranscriber is not available on this device")
            return
        }
        if let equivalent = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
            locale = equivalent
        }

        let module = SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults],
            attributeOptions: []
        )

        let status = await AssetInventory.status(forModules: [module])
        guard status != .unsupported else {
            // Refuse, never degrade — there is no non-local fallback to take.
            emitError(
                "unsupported_locale",
                "No on-device speech model exists for \(locale.identifier(.bcp47))"
            )
            return
        }

        do {
            try await AssetInventory.reserve(locale: locale)
        } catch {
            // Non-fatal: reservation only guards against the model being
            // evicted while other apps churn locales.
            emit(["type": "warning", "message": "locale reservation failed: \(error)"])
        }

        if status != .installed {
            do {
                if let request = try await AssetInventory.assetInstallationRequest(
                    supporting: [module]
                ) {
                    let progress = request.progress
                    // On a Mac that has ever used system Dictation the model is
                    // already on disk and this "install" is just a reservation
                    // that completes instantly. Only report progress once it's
                    // actually moving, so the UI doesn't flash a 0% download
                    // that never happens.
                    let watcher = Task {
                        while !Task.isCancelled, !progress.isFinished {
                            let fraction = progress.fractionCompleted
                            if fraction > 0 {
                                emit(["type": "assetProgress", "fraction": fraction])
                            }
                            try? await Task.sleep(for: .milliseconds(400))
                        }
                    }
                    try await request.downloadAndInstall()
                    watcher.cancel()
                }
            } catch {
                emitError("asset_install_failed", "\(error)")
                return
            }
        }

        analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
        guard analyzerFormat != nil else {
            emitError("no_audio_format", "No compatible audio format for the transcriber")
            return
        }

        prepared = true
        await probe(localeID: nil)
    }

    // MARK: start / stop

    func start() async {
        guard !listening else { return }
        guard prepared, let format = analyzerFormat else {
            emitError("not_prepared", "prepare must succeed before start")
            return
        }

        finalizedText = ""
        volatileText = ""

        let module = SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults],
            attributeOptions: []
        )
        // .processLifetime keeps the model resident in the system process
        // between holds, so the second and subsequent presses skip model load.
        // The weights live outside our address space either way (WWDC25 §277).
        let session = SpeechAnalyzer(
            modules: [module],
            options: SpeechAnalyzer.Options(
                priority: .userInitiated,
                modelRetention: .processLifetime
            )
        )
        transcriber = module
        analyzer = session

        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        inputContinuation = continuation

        // Consume results concurrently. Volatile results arrive almost as soon
        // as they're spoken; finalized ones replace them as the model gains
        // context. The sequence terminates when the analyzer finishes, which is
        // how `stop` knows finalization is complete.
        resultsTask = Task { [weak self] in
            var count = 0
            do {
                for try await result in module.results {
                    guard let self else { return }
                    count += 1
                    await self.ingest(result)
                }
                note("results stream finished after \(count) result(s)")
            } catch {
                note("results stream FAILED after \(count) result(s): \(error)")
                emitError("results_failed", "\(error)")
            }
        }

        do {
            try await session.start(inputSequence: stream)
            try startAudio(convertingTo: format, into: continuation)
        } catch {
            emitError("start_failed", "\(error)")
            await teardown()
            return
        }

        listening = true
        emit(["type": "micOpen"])
    }

    func stop() async {
        guard listening else { return }
        listening = false

        // Remove the tap FIRST — the mic must be closed before we spend time
        // finalizing, so the "mic is live" window is as short as it looks.
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        emit(["type": "micClosed"])
        note(audioStats.summary())

        inputContinuation?.finish()
        inputContinuation = nil

        // Force finalization of buffered audio rather than waiting for the
        // model to decide on its own; this bounds release→send latency.
        do {
            try await analyzer?.finalizeAndFinishThroughEndOfInput()
        } catch {
            note("finalize failed: \(error)")
            emitError("finalize_failed", "\(error)")
        }

        // Bound the wait for the results stream to drain. If the analyzer never
        // finishes the sequence we must still emit `final` — the frontend is
        // sitting in `finalizing` waiting for it, and a missing final is
        // indistinguishable from a hang.
        if let task = resultsTask {
            let drained = await withTaskGroup(of: Bool.self) { group in
                group.addTask { await task.value; return true }
                group.addTask {
                    try? await Task.sleep(for: .milliseconds(1200))
                    return false
                }
                let first = await group.next() ?? false
                group.cancelAll()
                return first
            }
            if !drained {
                note("WARNING: results stream did not drain in 1.2s — using what we have")
                task.cancel()
            }
        }
        resultsTask = nil

        let text = finalizedText.isEmpty ? volatileText : finalizedText
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        note(
            trimmed.isEmpty
                ? "final transcript: EMPTY (nothing was recognised)"
                : "final transcript: \(trimmed.count) chars"
        )
        emit(["type": "final", "text": trimmed])

        analyzer = nil
        transcriber = nil
    }

    private func ingest(_ result: SpeechTranscriber.Result) {
        let text = plain(result.text)
        if result.isFinal {
            finalizedText += text
            volatileText = ""
        } else {
            volatileText = text
        }
        emit([
            "type": "partial",
            "text": (finalizedText + volatileText)
                .trimmingCharacters(in: .whitespacesAndNewlines),
        ])
    }

    private func teardown() async {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        inputContinuation?.finish()
        inputContinuation = nil
        resultsTask?.cancel()
        resultsTask = nil
        analyzer = nil
        transcriber = nil
        listening = false
    }

    // MARK: audio

    /// Installs the mic tap and pumps converted buffers into the analyzer.
    ///
    /// Voice processing is enabled so the app's own music/SFX coming out of the
    /// speakers is echo-cancelled instead of being transcribed back as if the
    /// player had said it.
    private func startAudio(
        convertingTo target: AVAudioFormat,
        into continuation: AsyncStream<AnalyzerInput>.Continuation
    ) throws {
        let input = engine.inputNode

        let authorization = AVCaptureDevice.authorizationStatus(for: .audio)
        note("mic authorization: \(authorization.rawValue) (3 = authorized)")

        // Must be set before the engine starts, and it can change the node's
        // format — so read the format afterwards, not before.
        // Voice processing gives echo cancellation (so the app's own music and
        // SFX aren't transcribed back), plus noise suppression and AGC. It is
        // tuned for a built-in mic with a speaker echo path, and it can change
        // the node's channel layout — on a capture-card input it reports 4
        // channels where the device itself has 2. AGENTIC_SPEECH_NO_VP=1 turns
        // it off for hardware where it does more harm than good.
        let disableVoiceProcessing =
            ProcessInfo.processInfo.environment["AGENTIC_SPEECH_NO_VP"] == "1"
        if disableVoiceProcessing {
            note("voice processing: disabled via AGENTIC_SPEECH_NO_VP")
        } else {
            do {
                try input.setVoiceProcessingEnabled(true)
                note("voice processing: on (echo cancellation + noise suppression + AGC)")
            } catch {
                note("voice processing unavailable, continuing without it: \(error)")
            }
        }

        let sourceFormat = input.outputFormat(forBus: 0)
        note(
            "mic format: \(sourceFormat.sampleRate) Hz, \(sourceFormat.channelCount) ch"
                + " → analyzer wants \(target.sampleRate) Hz, \(target.channelCount) ch"
        )
        guard sourceFormat.sampleRate > 0 else {
            throw NSError(
                domain: "speech-bridge", code: 1,
                userInfo: [
                    NSLocalizedDescriptionKey:
                        "No microphone input available (sample rate 0 — usually a denied "
                        + "microphone permission or no input device)"
                ]
            )
        }

        // Channel reduction is done by hand (see downmixToMono); the converter
        // only ever sees mono→mono, i.e. a pure sample-rate change.
        guard
            let monoFormat = AVAudioFormat(
                commonFormat: .pcmFormatFloat32,
                sampleRate: sourceFormat.sampleRate,
                channels: 1,
                interleaved: false
            )
        else {
            throw NSError(
                domain: "speech-bridge", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Could not build a mono capture format"]
            )
        }

        note(
            "audio chain: \(Int(sourceFormat.channelCount))ch float32"
                + " @\(Int(sourceFormat.sampleRate))Hz → mono → \(Int(target.sampleRate))Hz"
                + " \(target.commonFormat == .pcmFormatInt16 ? "int16" : "float32")"
                + "\(target.isInterleaved ? " interleaved" : "")"
        )

        // The tap runs on a realtime audio thread. It captures only Sendable
        // locals (never `self`) and does no allocation beyond the output buffer.
        let stats = self.audioStats
        stats.reset()
        input.installTap(onBus: 0, bufferSize: 4096, format: sourceFormat) { buffer, _ in
            stats.recordInput(buffer)

            guard let mono = downmixToMono(buffer, format: monoFormat) else {
                stats.recordConversionFailure(nil)
                return
            }

            stats.recordMono(mono)
            guard let out = resampleMono(mono, to: target) else {
                stats.recordConversionFailure(nil)
                return
            }
            stats.recordOutput(out)
            continuation.yield(AnalyzerInput(buffer: out))
            stats.recordYield()
        }

        engine.prepare()
        try engine.start()
    }

    // MARK: dispatch

    func handle(_ line: String) async {
        guard let data = line.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cmd = object["cmd"] as? String
        else {
            emitError("bad_command", "Could not parse: \(line.prefix(120))")
            return
        }
        let localeID = object["locale"] as? String

        switch cmd {
        case "probe": await probe(localeID: localeID)
        case "prepare": await prepare(localeID: localeID)
        case "start": await start()
        case "stop": await stop()
        case "quit":
            await teardown()
            await SpeechModels.endRetention()
            exit(0)
        default:
            emitError("unknown_command", cmd)
        }
    }
}

// ── Entry point ──────────────────────────────────────────────────────────────

/// Microphone TCC. Speech itself needs no authorization here: the legacy
/// NSSpeechRecognition gate exists because SFSpeechRecognizer could ship audio
/// to Apple's servers, which this API cannot do.
func requestMicrophoneAccess() async -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return true
    case .notDetermined: return await AVCaptureDevice.requestAccess(for: .audio)
    default: return false
    }
}

/// `--selftest` proves the binary links, the model is present, and the locale
/// is supported — all without opening the microphone. Used by the build script
/// and by CI, where there is no mic and no TCC grant.
func selftest() async {
    let bridge = Bridge()
    await bridge.probe(localeID: nil)
}

/// `--diagnose` reports why dictation isn't hearing anything: TCC status, the
/// real input format, whether tap buffers actually flow, and whether the
/// analyzer finalizes. Prints plain text, not protocol JSON.
func diagnose() async {
    let status = AVCaptureDevice.authorizationStatus(for: .audio)
    let statusName: String
    switch status {
    case .authorized: statusName = "authorized"
    case .denied: statusName = "DENIED"
    case .restricted: statusName = "restricted"
    case .notDetermined: statusName = "notDetermined (should prompt)"
    @unknown default: statusName = "unknown"
    }
    print("mic authorization: \(statusName)")

    if status == .notDetermined {
        print("requesting access (a dialog should appear now)…")
        let granted = await AVCaptureDevice.requestAccess(for: .audio)
        print("granted: \(granted)")
    }

    let engine = AVAudioEngine()
    let input = engine.inputNode
    // `--no-vp` skips voice processing. Worth comparing: the processing unit
    // applies noise suppression and AGC (so a quiet room reads near-zero), and
    // it can also change the node's channel layout.
    let useVoiceProcessing = !CommandLine.arguments.contains("--no-vp")
    if useVoiceProcessing {
        do {
            try input.setVoiceProcessingEnabled(true)
            print("voice processing: enabled (noise suppression + AGC active)")
        } catch {
            print("voice processing: FAILED (\(error))")
        }
    } else {
        print("voice processing: SKIPPED (--no-vp)")
    }
    let format = input.outputFormat(forBus: 0)
    print("input format: \(format.sampleRate) Hz, \(format.channelCount) ch")
    if format.sampleRate == 0 {
        print("=> sample rate 0 means no usable microphone (usually TCC denial)")
        return
    }

    print(
        "format detail: interleaved=\(format.isInterleaved)"
            + " commonFormat=\(format.commonFormat.rawValue)"
    )

    // Build the real converter up front and run captured audio through it, so
    // this measures the ACTUAL path rather than a synthetic buffer that might
    // itself be silent.
    let module = SpeechTranscriber(
        locale: .current,
        transcriptionOptions: [],
        reportingOptions: [.volatileResults],
        attributeOptions: []
    )
    guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
    else {
        print("analyzer format: NONE")
        return
    }
    print("analyzer wants: \(target.sampleRate) Hz, \(target.channelCount) ch")

    guard
        let monoFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: format.sampleRate,
            channels: 1,
            interleaved: false
        )
    else {
        print("=> could not build a mono capture format")
        return
    }
    let needsResample = format.sampleRate != target.sampleRate
    let converter = needsResample ? AVAudioConverter(from: monoFormat, to: target) : nil
    print("chain: \(format.channelCount)ch → mono" + (needsResample ? " → resample" : ""))

    let stats = AudioStats()
    stats.reset()
    let counter = BufferCounter()
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
        counter.record(frames: Int(buffer.frameLength), buffer: buffer)
        stats.recordInput(buffer)

        guard let mono = downmixToMono(buffer, format: monoFormat) else {
            stats.recordConversionFailure(nil)
            return
        }
        stats.recordMono(mono)
        guard let out = resampleMono(mono, to: target) else {
            stats.recordConversionFailure(nil)
            return
        }
        stats.recordOutput(out)
        stats.recordYield()
    }
    engine.prepare()
    do {
        try engine.start()
    } catch {
        print("engine.start FAILED: \(error)")
        return
    }
    print("capturing 3s — speak now…")
    try? await Task.sleep(for: .seconds(3))
    input.removeTap(onBus: 0)
    engine.stop()
    let (count, frames, peak) = counter.snapshot()
    print("tap callbacks: \(count), frames: \(frames), peak amplitude: \(peak)")
    if count == 0 {
        print("=> no audio buffers arrived at all")
    } else if peak < 0.0001 {
        print("=> buffers arrived but are SILENT (mic is muted or TCC-denied)")
    } else {
        print("=> microphone is delivering real audio")
    }

    print(stats.summary())
}

/// Thread-safe counter for the realtime tap callback.
final class BufferCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    private var frames = 0
    private var peak: Float = 0

    func record(frames newFrames: Int, buffer: AVAudioPCMBuffer) {
        var localPeak: Float = 0
        if let data = buffer.floatChannelData {
            for i in 0..<Int(buffer.frameLength) {
                localPeak = max(localPeak, abs(data[0][i]))
            }
        }
        lock.lock()
        count += 1
        frames += newFrames
        peak = max(peak, localPeak)
        lock.unlock()
    }

    func snapshot() -> (Int, Int, Float) {
        lock.lock()
        defer { lock.unlock() }
        return (count, frames, peak)
    }
}

/// `--test-file <path>` runs a known audio file through the EXACT same
/// downmix/resample chain the microphone uses, then transcribes it. This
/// separates "my audio plumbing is wrong" from "the microphone isn't picking
/// you up" — if a file transcribes correctly, the pipeline is proven and only
/// the live input remains variable.
func testFile(_ path: String) async {
    guard let url = URL(string: "file://" + path) ?? URL(string: path) else {
        print("bad path"); return
    }
    let file: AVAudioFile
    do { file = try AVAudioFile(forReading: url) } catch {
        print("could not open \(path): \(error)"); return
    }
    let sourceFormat = file.processingFormat
    print("file: \(sourceFormat.sampleRate) Hz, \(sourceFormat.channelCount) ch, \(file.length) frames")

    let module = SpeechTranscriber(
        locale: .current, transcriptionOptions: [],
        reportingOptions: [.volatileResults], attributeOptions: []
    )
    guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
    else { print("no analyzer format"); return }
    guard
        let monoFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32, sampleRate: sourceFormat.sampleRate,
            channels: 1, interleaved: false)
    else { print("no mono format"); return }

    let analyzer = SpeechAnalyzer(
        modules: [module],
        options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime))
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()

    let results = Task {
        var finalText = ""
        do {
            for try await r in module.results {
                let t = String(r.text.characters)
                if r.isFinal { finalText += t; print("  [final] \(t)") }
                else { print("  [partial] \(t)") }
            }
        } catch { print("results error: \(error)") }
        return finalText
    }

    do { try await analyzer.start(inputSequence: stream) } catch {
        print("analyzer.start failed: \(error)"); return
    }

    let stats = AudioStats()
    stats.reset()
    let chunk: AVAudioFrameCount = 4096
    while file.framePosition < file.length {
        guard let buf = AVAudioPCMBuffer(pcmFormat: sourceFormat, frameCapacity: chunk) else { break }
        do { try file.read(into: buf, frameCount: chunk) } catch { break }
        if buf.frameLength == 0 { break }
        stats.recordInput(buf)
        guard let mono = downmixToMono(buf, format: monoFormat) else { continue }
        stats.recordMono(mono)
        guard let out = resampleMono(mono, to: target) else {
            stats.recordConversionFailure(nil); continue
        }
        stats.recordOutput(out)
        continuation.yield(AnalyzerInput(buffer: out))
        stats.recordYield()
    }
    continuation.finish()
    print(stats.summary())

    do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch {
        print("finalize failed: \(error)")
    }
    let text = await results.value
    print("TRANSCRIPT: \"\(text.trimmingCharacters(in: .whitespacesAndNewlines))\"")
}

if let i = CommandLine.arguments.firstIndex(of: "--test-file"),
   i + 1 < CommandLine.arguments.count {
    await testFile(CommandLine.arguments[i + 1])
    exit(0)
}

if CommandLine.arguments.contains("--diagnose") {
    await diagnose()
    exit(0)
}

if CommandLine.arguments.contains("--selftest") {
    await selftest()
    exit(0)
}

let bridge = Bridge()

if !(await requestMicrophoneAccess()) {
    emitError("mic_denied", "Microphone access was not granted")
}

// readLine() blocks, so pump stdin from a dedicated thread and hand lines to
// the actor as an async sequence. This keeps `stop` responsive while a
// recording session's results task is still running.
let lines = AsyncStream<String> { continuation in
    Thread.detachNewThread {
        while let line = readLine(strippingNewline: true) {
            continuation.yield(line)
        }
        continuation.finish()
    }
}

for await line in lines {
    await bridge.handle(line)
}
