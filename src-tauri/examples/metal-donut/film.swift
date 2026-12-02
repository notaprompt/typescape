import AppKit
import AVFoundation

// Serve the one embedded master already shipped with Studio. AVFoundation
// probes and seeks within this data while looping without creating a file.
private final class FilmBytes: NSObject, AVAssetResourceLoaderDelegate {
    private let bytes: Data
    init(_ bytes: Data) { self.bytes = bytes }

    func resourceLoader(_ loader: AVAssetResourceLoader,
                        shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        if let info = request.contentInformationRequest {
            info.contentType = AVFileType.mp4.rawValue
            info.contentLength = Int64(bytes.count)
            info.isByteRangeAccessSupported = true
        }
        if let range = request.dataRequest {
            let (last, overflow) = range.requestedOffset.addingReportingOverflow(Int64(range.requestedLength))
            let end = range.requestsAllDataToEndOfResource ? Int64(bytes.count) : min(last, Int64(bytes.count))
            guard !overflow, range.currentOffset >= 0, range.currentOffset <= end else {
                request.finishLoading(with: CocoaError(.fileReadCorruptFile))
                return true
            }
            if range.currentOffset < end { range.respond(with: bytes[Int(range.currentOffset)..<Int(end)]) }
        }
        request.finishLoading()
        return true
    }
}

final class FilmView: NSView {
    let player = AVQueuePlayer()
    let video: AVPlayerLayer
    let looper: AVPlayerLooper
    private let source: FilmBytes
    private let horizontal: CGFloat
    private let vertical: CGFloat
    private let zoom: CGFloat

    init(frame: NSRect, bytes: Data, horizontal: CGFloat, vertical: CGFloat, zoom: CGFloat) {
        self.horizontal = min(1, max(0, horizontal))
        self.vertical = min(1, max(0, vertical))
        self.zoom = min(2.5, max(1, zoom))
        source = FilmBytes(bytes)
        let asset = AVURLAsset(url: URL(string: "typescape-film://bundle/original.mp4")!)
        asset.resourceLoader.setDelegate(source, queue: DispatchQueue(label: "studio.typescape.film-bytes"))
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(asset: asset))
        video = AVPlayerLayer(player: player)
        super.init(frame: frame)
        wantsLayer = true
        autoresizingMask = [.width, .height]
        layer?.masksToBounds = true
        layer?.addSublayer(video)
        video.videoGravity = .resize
        video.frame = bounds
    }

    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        fitFilm()
    }

    func fitFilm() {
        guard let size = player.currentItem?.presentationSize, size.width > 0, size.height > 0 else { return }
        let scale = max(bounds.width / size.width, bounds.height / size.height) * zoom
        let width = size.width * scale, height = size.height * scale
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        video.frame = CGRect(x: bounds.minX + (bounds.width - width) * horizontal,
                             y: bounds.minY + (bounds.height - height) * (1 - vertical),
                             width: width, height: height)
        CATransaction.commit()
    }
}

func playFilmOnDesktop(_ arguments: [String]) throws {
    // AppKit reads the display selector directly from ProcessInfo.
    let args = arguments.filter { $0 != "--built-in-display" }
    guard args.count == 8, args[1] == "--studio", args[2] == "--film",
          let count = Int(args[3]), (8...42 * 1024 * 1024).contains(count),
          let speed = Float(args[4]), speed > 0, speed <= 2,
          let x = Double(args[5]), let y = Double(args[6]), let zoom = Double(args[7]),
          x.isFinite, y.isFinite, zoom.isFinite else { throw RenderSetupError("Invalid film settings.") }
    let input = FileHandle.standardInput
    var bytes = Data()
    bytes.reserveCapacity(count)
    while bytes.count < count {
        guard let chunk = try input.read(upToCount: min(count - bytes.count, 262_144)), !chunk.isEmpty else {
            throw RenderSetupError("The film transfer ended early.")
        }
        bytes.append(chunk)
    }
    guard bytes[4..<8].elementsEqual("ftyp".utf8) else { throw RenderSetupError("Invalid film data.") }

    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let rect = NSRect(x: 0, y: 0, width: 64, height: 64)
    let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = "Typescape Wallpaper"
    let view = FilmView(frame: rect, bytes: bytes, horizontal: x, vertical: y, zoom: zoom)
    window.contentView = view
    guard typescape_place_wallpaper_window(Unmanaged.passUnretained(window).toOpaque()) else {
        throw RenderSetupError("Could not fit the film to the selected display.")
    }
    let playback = DesktopPlayback(clock: PlaybackClock(), view: nil, sceneMoves: true)
    playback.observeRunning { running in
        if running { view.player.playImmediately(atRate: speed) } else { view.player.pause() }
    }
    var revealed = false
    let ready = view.video.observe(\.isReadyForDisplay, options: [.initial, .new]) { layer, _ in
        guard layer.isReadyForDisplay else { return }
        DispatchQueue.main.async {
            guard !revealed, let size = view.player.currentItem?.presentationSize,
                  size.width > 0, size.height > 0 else { return }
            revealed = true
            view.fitFilm()
            window.orderFrontRegardless()
            playback.startObserving(in: window)
            FileHandle.standardOutput.write(Data("ready\n".utf8))
        }
    }
    let failed = view.looper.observe(\.status, options: [.initial, .new]) { looper, _ in
        if looper.status == .failed { DispatchQueue.main.async { app.terminate(nil) } }
    }
    let failedItem = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime,
                                                           object: nil, queue: .main) { _ in app.terminate(nil) }
    DispatchQueue.global(qos: .utility).async {
        while let chunk = try? input.read(upToCount: 1024), !chunk.isEmpty { }
        DispatchQueue.main.async { app.terminate(nil) }
    }
    withExtendedLifetime((ready, failed, failedItem, window, playback)) { app.run() }
}
