import AppKit
import MetalKit

final class PlaybackClock {
    private var accumulated: Double = 0
    private var resumedAt: Double?
    var isRunning: Bool { resumedAt != nil }

    func elapsed(at now: Double) -> Double {
        accumulated + (resumedAt.map { max(0, now - $0) } ?? 0)
    }

    func setRunning(_ running: Bool, at now: Double) {
        guard running != isRunning else { return }
        accumulated = elapsed(at: now)
        resumedAt = running ? now : nil
    }
}

final class DesktopPlayback {
    private static weak var observing: DesktopPlayback?
    private let clock: PlaybackClock
    private weak var view: MTKView?
    private let sceneMoves: Bool
    private let visibilityChanged: ((Bool) -> Void)?
    private var runningChanged: ((Bool) -> Void)?

    init(clock: PlaybackClock, view: MTKView?, sceneMoves: Bool, visibilityChanged: ((Bool) -> Void)? = nil) {
        self.clock = clock
        self.view = view
        self.sceneMoves = sceneMoves
        self.visibilityChanged = visibilityChanged
    }

    func startObserving(in window: NSWindow) {
        Self.observing = self
        typescape_observe_wallpaper_motion { _ in
            DesktopPlayback.observing?.refresh()
        }
        typescape_observe_wallpaper_visibility(Unmanaged.passUnretained(window).toOpaque()) { _ in
            DesktopPlayback.observing?.refresh()
        }
        refresh()
    }

    private func refresh() {
        let visible = typescape_wallpaper_surface_visible()
        visibilityChanged?(visible)
        sync(allowed: typescape_wallpaper_motion_allowed() && visible)
    }

    func observeRunning(_ callback: @escaping (Bool) -> Void) {
        runningChanged = callback
        callback(clock.isRunning)
    }

    func sync(allowed: Bool, at now: Double = ProcessInfo.processInfo.systemUptime) {
        let running = allowed && sceneMoves
        let changed = clock.isRunning != running
        clock.setRunning(running, at: now)
        view?.enableSetNeedsDisplay = !running
        view?.isPaused = !running
        if changed { runningChanged?(running) }
    }
}

private final class PlaybackVerificationWindow: NSWindow {
    var surfaceVisible = true
    override var occlusionState: NSWindow.OcclusionState {
        surfaceVisible ? .visible : []
    }

    func setSurfaceVisible(_ visible: Bool) {
        surfaceVisible = visible
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: self)
    }
}

func verifyDesktopPlayback(device: MTLDevice) throws {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let rect = NSRect(x: 0, y: 0, width: 64, height: 64)
    let window = PlaybackVerificationWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
    let view = MTKView(frame: rect, device: device)
    window.contentView = view
    let clock = PlaybackClock()
    let playback = DesktopPlayback(clock: clock, view: view, sceneMoves: true)
    var runningEvents: [Bool] = []
    playback.observeRunning { runningEvents.append($0) }
    playback.sync(allowed: false, at: 10)
    let startsPaused = view.isPaused && view.enableSetNeedsDisplay && clock.elapsed(at: 20) == 0
    playback.sync(allowed: true, at: 20)
    let enablesPlayback = !view.isPaused && !view.enableSetNeedsDisplay && clock.elapsed(at: 25) == 5
    playback.sync(allowed: false, at: 25)
    let freezesPlayback = view.isPaused && clock.elapsed(at: 500) == 5
    playback.sync(allowed: true, at: 500)
    let resumesInPlace = !view.isPaused && clock.elapsed(at: 502) == 7
    let still = DesktopPlayback(clock: PlaybackClock(), view: view, sceneMoves: false)
    still.sync(allowed: true, at: 500)
    guard startsPaused, enablesPlayback, freezesPlayback, resumesInPlace, view.isPaused,
          runningEvents == [false, true, false, true] else {
        throw RenderSetupError("Wallpaper playback did not pause or resume at the correct phase.")
    }

    // Post process-local notifications. No Mac settings or displays are changed.
    let workspace = NSWorkspace.shared
    func post(_ name: Notification.Name) {
        workspace.notificationCenter.post(name: name, object: workspace)
    }
    playback.startObserving(in: window)
    post(NSWorkspace.sessionDidBecomeActiveNotification)
    post(NSWorkspace.screensDidWakeNotification)
    let allowedWhenAwake = typescape_wallpaper_motion_allowed()
    post(NSWorkspace.screensDidSleepNotification)
    let pausedForDisplay = view.isPaused && !typescape_wallpaper_motion_allowed()
    post(NSWorkspace.sessionDidResignActiveNotification)
    post(NSWorkspace.screensDidWakeNotification)
    let waitsForSession = view.isPaused && !typescape_wallpaper_motion_allowed()
    post(NSWorkspace.willSleepNotification)
    post(NSWorkspace.sessionDidBecomeActiveNotification)
    let waitsForSystem = view.isPaused && !typescape_wallpaper_motion_allowed()
    post(NSWorkspace.didWakeNotification)
    post(NSWorkspace.screensDidWakeNotification)
    let resumed = !view.isPaused && typescape_wallpaper_motion_allowed()
    guard pausedForDisplay, waitsForSession, waitsForSystem, !allowedWhenAwake || resumed else {
        throw RenderSetupError("Wallpaper playback did not honor the Mac sleep and session notifications.")
    }

    window.setSurfaceVisible(false)
    let phase = clock.elapsed(at: ProcessInfo.processInfo.systemUptime)
    let pausedWhenCovered = view.isPaused && !clock.isRunning && clock.elapsed(at: ProcessInfo.processInfo.systemUptime + 60) == phase
    post(NSWorkspace.screensDidSleepNotification)
    window.setSurfaceVisible(true)
    let waitsForDisplay = view.isPaused
    post(NSWorkspace.screensDidWakeNotification)
    let resumesWhenRevealed = !view.isPaused && clock.isRunning
    guard pausedWhenCovered, waitsForDisplay, !allowedWhenAwake || resumesWhenRevealed,
          runningEvents.last == resumesWhenRevealed else {
        throw RenderSetupError("Wallpaper playback did not hold its phase while covered and resume when revealed.")
    }
    print("Frame clock, Still, display sleep, overlapping session and system sleep, and occlusion notifications verified. Active draw after simulated reveal: \(resumesWhenRevealed).")
}
