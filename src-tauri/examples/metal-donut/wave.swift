import CoreGraphics
import Dispatch
import Metal

final class WaveUpload {
    let buffer: MTLBuffer
    private let available = DispatchSemaphore(value: 1)

    init(buffer: MTLBuffer) { self.buffer = buffer }

    func reserve() -> Bool { available.wait(timeout: .now()) == .success }
    func release() { available.signal() }
}

final class WaveSurface {
    private let state: OpaquePointer
    let size: TypescapeWaveSize
    private let uploads: [WaveUpload]

    init?(device: MTLDevice, seed: UInt32, wake: Bool, aspect: Double) {
        var size = TypescapeWaveSize()
        guard let state = typescape_wave_new(seed, wake, aspect, &size) else { return nil }
        let length = Int(size.width) * Int(size.height) * MemoryLayout<SIMD4<Float>>.stride
        guard let first = device.makeBuffer(length: length, options: .storageModeShared),
              let second = device.makeBuffer(length: length, options: .storageModeShared) else {
            typescape_wave_free(state)
            return nil
        }
        self.state = state
        self.size = size
        uploads = [WaveUpload(buffer: first), WaveUpload(buffer: second)]
    }

    deinit { typescape_wave_free(state) }

    func pointer(_ point: CGPoint?, now: Double) {
        typescape_wave_pointer(state, Double(point?.x ?? -1), Double(point?.y ?? -1), now)
    }

    func music(_ frame: AudioLevels.Frame, now: Double) {
        typescape_wave_music(state, Double(frame.bands.x), Double(frame.bands.y), Double(frame.bands.z), Double(frame.beat), now)
    }

    func hold(at phase: Double) -> Bool { typescape_wave_hold(state, phase) }

    func prepare(at phase: Double) -> WaveUpload? {
        // The drawable pool has two entries. A command buffer releases its
        // upload slot after the GPU is done reading it.
        guard let upload = uploads.first(where: { $0.reserve() }) else { return nil }
        let cells = Int(size.width) * Int(size.height)
        let samples = upload.buffer.contents().assumingMemoryBound(to: Float.self)
        guard typescape_wave_frame(state, phase, samples, cells) else {
            upload.release()
            return nil
        }
        return upload
    }
}
