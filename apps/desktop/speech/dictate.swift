// Turns speech into words, on this Mac only: no sound is kept, and none leaves the computer.
//
//   dictate can                     whether this Mac can do it
//   dictate languages               which ones it knows
//   dictate listen <language>       from the microphone
//   dictate read <language> <file>  from a sound file, for tests
//
// The first line it reads is {"words":["useEffect", …]}: names it could not know. Then "stop" ends it and
// "cancel" drops it, as does the end of the input. It writes one JSON object to a line:
//   {"is":"loading"} {"is":"listening"} {"is":"level","level":0.4}
//   {"is":"text","done":"What stands.","now":"what may still chan"} {"is":"end","why":"stopped"}
//   {"is":"names","done":"…"}: the same, by the listener that knows the names (src/words.ts joins them)
import AVFoundation
import Foundation
import Speech
import os

let SILENT_S = 60.0
let LONGEST_S = 600.0

let out = NSLock()
func say(_ o: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
  line.append(10)
  out.lock()
  FileHandle.standardOutput.write(line)
  out.unlock()
}
func end(_ why: String) -> Never {
  say(["is": "end", "why": why])
  exit(0)
}

@available(macOS 26, *)
func bestLocale(_ wanted: String) async -> Locale {
  let locale = Locale(identifier: wanted)
  if let same = await DictationTranscriber.supportedLocale(equivalentTo: locale) { return same }
  say(["is": "language", "language": "en-US"])
  return Locale(identifier: "en-US")
}

/// What the microphone gives, in the form that is asked for. Another microphone may come at any time.
@available(macOS 26, *)
final class Microphone: @unchecked Sendable {
  private var engine = AVAudioEngine()
  private let to: AVAudioFormat
  private let give: (AVAudioPCMBuffer) -> Void
  private var watch: NSObjectProtocol?
  private var told = 0.0

  init(to: AVAudioFormat, give: @escaping (AVAudioPCMBuffer) -> Void) {
    self.to = to
    self.give = give
  }

  func start() throws {
    let input = engine.inputNode
    let from = input.outputFormat(forBus: 0)
    guard from.sampleRate > 0, from.channelCount > 0, let turn = AVAudioConverter(from: from, to: to)
    else { throw NSError(domain: "microphone", code: 1) }
    turn.primeMethod = .none
    input.installTap(onBus: 0, bufferSize: 2048, format: from) { [weak self] heard, _ in
      self?.hear(heard, turn)
    }
    watch = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
    ) { [weak self] _ in self?.again() }
    engine.prepare()
    try engine.start()
  }

  func stop() {
    if let watch { NotificationCenter.default.removeObserver(watch) }
    watch = nil
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
  }

  private func again() {
    stop()
    engine = AVAudioEngine()
    do { try start() } catch { say(["is": "lost"]); finish() }
  }
  var finish: () -> Void = {}

  private func hear(_ heard: AVAudioPCMBuffer, _ turn: AVAudioConverter) {
    if let d = heard.floatChannelData?[0], heard.frameLength > 0 {
      var sum: Float = 0
      for i in 0..<Int(heard.frameLength) { sum += d[i] * d[i] }
      let db = 20 * log10(max(sqrt(sum / Float(heard.frameLength)), 1e-6))
      let now = ProcessInfo.processInfo.systemUptime
      if now - told > 0.08 {
        told = now
        say(["is": "level", "level": Double(Int(max(0, min(1, (db + 55) / 45)) * 100)) / 100])
      }
    }
    let room = AVAudioFrameCount(Double(heard.frameLength) * to.sampleRate / heard.format.sampleRate) + 64
    guard let made = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: room) else { return }
    var given = false
    turn.convert(to: made, error: nil) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : heard
    }
    if made.frameLength > 0 { give(made) }
  }
}

@available(macOS 26, *)
func dictate(_ language: String, file: String?) async throws {
  let first = readLine(strippingNewline: true) ?? "{}"
  let asked = (try? JSONSerialization.jsonObject(with: Data(first.utf8))) as? [String: Any]
  let words = Array(((asked?["words"] as? [String]) ?? []).prefix(100))
  let locale = await bestLocale(language)

  let names = DictationTranscriber(
    locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
    reportingOptions: [.frequentFinalization], attributeOptions: [])
  // It writes the better sentences, and knows fewer languages.
  var speech: SpeechTranscriber?
  if let same = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
    speech = SpeechTranscriber(
      locale: same, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults],
      attributeOptions: [])
  }
  let modules: [any SpeechModule] = speech.map { [$0, names] } ?? [names]
  if let load = try await AssetInventory.assetInstallationRequest(supporting: modules) {
    say(["is": "loading"])
    do { try await load.downloadAndInstall() } catch { end("no-language") }
  }
  let analyzer = SpeechAnalyzer(
    modules: modules,
    options: .init(priority: .userInitiated, modelRetention: .processLifetime))
  let context = AnalysisContext()
  context.contextualStrings[.general] = words
  try await analyzer.setContext(context)

  let begun = ProcessInfo.processInfo.systemUptime
  let state = OSAllocatedUnfairLock(initialState: (last: begun, why: "stopped"))
  let sentences = speech
  let reader = Task {
    guard let sentences else { return }
    var done = ""
    for try await r in sentences.results {
      let text = String(r.text.characters)
      state.withLock { $0.last = ProcessInfo.processInfo.systemUptime }
      if r.isFinal { done += text }
      say(["is": "text", "done": done, "now": r.isFinal ? "" : text])
    }
  }
  let second = Task {
    var done = ""
    for try await r in names.results where r.isFinal {
      state.withLock { $0.last = ProcessInfo.processInfo.systemUptime }
      done += String(r.text.characters)
      say(sentences == nil ? ["is": "text", "done": done, "now": ""] : ["is": "names", "done": done])
    }
  }

  if let file {
    say(["is": "listening"])
    let sound = try AVAudioFile(forReading: URL(fileURLWithPath: file))
    if let last = try await analyzer.analyzeSequence(from: sound) {
      try await analyzer.finalizeAndFinish(through: last)
    } else {
      await analyzer.cancelAndFinishNow()
    }
    try await reader.value
    try await second.value
    end("stopped")
  }

  guard await AVCaptureDevice.requestAccess(for: .audio) else { end("refused") }
  guard AVCaptureDevice.default(for: .audio) != nil else { end("no-microphone") }
  guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules)
  else { end("failed") }
  try await analyzer.prepareToAnalyze(in: format)
  let (sound, give) = AsyncStream<AnalyzerInput>.makeStream()
  let microphone = Microphone(to: format) { give.yield(AnalyzerInput(buffer: $0)) }
  let finish: @Sendable (String) -> Void = { why in
    state.withLock { $0.why = why }
    microphone.stop()
    give.finish()
  }
  microphone.finish = { finish("lost") }
  do { try microphone.start() } catch { end("no-microphone") }
  say(["is": "listening"])

  Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
      if line == "stop" { return finish("stopped") }
      if line == "cancel" { exit(0) }
    }
    exit(0) // Whoever started it is gone.
  }
  let clock = Task {
    while !Task.isCancelled {
      try await Task.sleep(for: .seconds(0.5))
      let now = ProcessInfo.processInfo.systemUptime
      if now - begun > LONGEST_S { return finish("long") }
      if now - state.withLock({ $0.last }) > SILENT_S { return finish("silent") }
    }
  }
  let last = try await analyzer.analyzeSequence(sound)
  clock.cancel()
  if let last { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
  try await reader.value
  try await second.value
  end(state.withLock { $0.why })
}

@main struct Dictate {
  static func main() async {
    let args = Array(CommandLine.arguments.dropFirst())
    guard #available(macOS 26, *) else { end("old") }
    do {
      switch args.first {
      case "can":
        let some = await !DictationTranscriber.supportedLocales.isEmpty
        say(["is": "can", "can": some])
      case "languages":
        let all = await DictationTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
        say(["is": "languages", "languages": all])
      case "listen" where args.count > 1:
        try await dictate(args[1], file: nil)
      case "read" where args.count > 2:
        try await dictate(args[1], file: args[2])
      default:
        end("failed")
      }
    } catch {
      FileHandle.standardError.write(Data("\(error)\n".utf8))
      end("failed")
    }
  }
}
