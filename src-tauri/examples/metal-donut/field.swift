import AppKit
import MetalKit
import simd

final class FieldRenderer: NSObject, WallpaperRenderer {
    private struct Uniforms {
        var geometry, pointer, audio, ink, accent, shading: SIMD4<Float>
        var musicInk: SIMD4<Float>
    }

    private struct WaveInput {
        var now: Double
        var pointer: CGPoint? = nil
        var audio = AudioLevels.Frame()
    }

    var onFirstFrame: ((CAMetalDrawable) -> Void)?
    let clock = PlaybackClock()
    var shouldAnimate: Bool { settings.moving }
    var tracksMusic: Bool { settings.tracksMusic }
    private let settings: FieldSettings
    private let style: Float
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let cellPipeline, inkPipeline: MTLRenderPipelineState
    private let atlas: MTLTexture
    private var cells: MTLTexture?
    private var wave: WaveSurface?
    private var waveAspect: Int?
    private var lastWaveSize = CGSize.zero
    private var lastWaveAudio = SIMD4<Float>.zero
    private let audioLevels = AudioLevels()
    private var pointerMotion = PointerMotion()
    private var pointer: SIMD3<Float> = [0.5, 0.5, 0]
    private var audio = SIMD4<Float>.zero

    init(device: MTLDevice, resources: URL, settings: FieldSettings, style: Int) throws {
        self.settings = settings
        self.style = Float(style)
        self.device = device
        guard let queue = device.makeCommandQueue() else {
            throw RenderSetupError("Could not create the field command queue.")
        }
        self.queue = queue
        let source = try String(contentsOf: resources.appendingPathComponent("fields.metal"), encoding: .utf8)
        let library = try device.makeLibrary(source: source, options: nil)
        func pipeline(fragment: String, format: MTLPixelFormat) throws -> MTLRenderPipelineState {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "field_fullscreen")
            descriptor.fragmentFunction = library.makeFunction(name: fragment)
            descriptor.colorAttachments[0].pixelFormat = format
            return try device.makeRenderPipelineState(descriptor: descriptor)
        }
        cellPipeline = try pipeline(fragment: settings.usesWaves ? "field_wave_cells" : "field_cells", format: .rgba16Float)
        inkPipeline = try pipeline(fragment: "field_ink", format: .bgra8Unorm)
        atlas = try makeFieldGlyphAtlas(device: device, combineContours: true)
    }

    func receiveStudioMessage(_ line: String) { audioLevels.receive(line) }

    func writeSnapshot(_ request: SnapshotRequest) throws {
        try writeSnapshotPNG(request, device: device, queue: queue) { pass, command in
            encode(into: pass, on: command, time: settings.moving ? request.phase : 0,
                   pointer: [0.5, 0.5, 0], audio: .zero, waveInput: nil)
        }
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        cells = nil
        lastWaveSize = .zero
    }

    private func receive(_ input: WaveInput, on wave: WaveSurface) {
        if settings.tracksPointer { wave.pointer(input.pointer, now: input.now) }
        if settings.tracksMusic { wave.music(input.audio, now: input.now) }
    }

    private func holdWave(at time: Double, size: CGSize, audio: SIMD4<Float>, input: WaveInput?) -> Bool {
        // A substep changes neither the glyph grid nor its colors. Keep collecting
        // input for the next physics tick without asking Metal for another drawable.
        guard let input, let wave, size == lastWaveSize, audio == lastWaveAudio,
              onFirstFrame == nil, wave.hold(at: time) else { return false }
        receive(input, on: wave)
        return true
    }

    private func encode(into output: MTLRenderPassDescriptor, on command: MTLCommandBuffer, time: Double,
                        pointer: SIMD3<Float>, audio: SIMD4<Float>, waveInput: WaveInput?) -> Bool {
        guard let surface = output.colorAttachments[0].texture else { return false }
        let aspect = Float(surface.width) / Float(surface.height)
        let columns = Int(settings.density.rounded())
        let rows = max(12, min(240, Int((Float(columns) / aspect / 1.58).rounded())))
        if cells?.width != columns || cells?.height != rows {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float,
                width: columns, height: rows, mipmapped: false)
            descriptor.storageMode = .private
            descriptor.usage = [.renderTarget, .shaderRead]
            cells = device.makeTexture(descriptor: descriptor)
        }
        guard let cells else { return false }

        var upload: WaveUpload?
        var waveSize = SIMD2<UInt32>.zero
        var encoded = false
        defer { if !encoded { upload?.release() } }
        if settings.usesWaves {
            let ratio = Double(surface.width) / Double(surface.height)
            let key = Int((ratio * 1_000).rounded())
            if wave == nil || key != waveAspect {
                wave = WaveSurface(device: device, seed: settings.seed, wake: settings.fieldStyle == "wake", aspect: ratio)
                waveAspect = key
            }
            guard let wave else { return false }
            if let waveInput { receive(waveInput, on: wave) }
            guard let slot = wave.prepare(at: time) else { return false }
            upload = slot
            waveSize = [wave.size.width, wave.size.height]
        }

        let input = settings.tracksPointer ? pointer : SIMD3<Float>(0.5, 0.5, 0)
        let (ink, accent) = settings.palette.colors
        var musicInk = SIMD4<Float>.zero
        if settings.fieldStyle == "ripple", settings.tracksMusic, settings.palette != .mono {
            let gain = simd_smoothstep(Float(0.055), Float(0.445), audio.w)
            let warm = simd_smoothstep(Float(-0.025), Float(0.245), audio.x - 0.58 * audio.y - 0.42 * audio.z)
            let violet = simd_smoothstep(Float(0.015), Float(0.215), audio.y - max(audio.x, audio.z))
            let cyan = simd_smoothstep(Float(-0.12), Float(0.11), audio.z - 0.65 * audio.x - 0.35 * audio.y)
            musicInk = [warm * gain, violet * gain, cyan * simd_smoothstep(Float(0.08), Float(0.38), audio.z) * gain, 0]
        }
        var uniforms = Uniforms(
            geometry: [aspect, Float(time), Float(settings.seed == 0 ? 17 : settings.seed), style],
            pointer: [input.x, input.y, input.z, 0], audio: settings.tracksMusic ? audio : .zero,
            ink: ink, accent: accent,
            shading: [settings.glow, Float(rows), settings.usesWaves && settings.palette == .original ? 1 : 0, 0],
            musicInk: musicInk
        )

        let grid = MTLRenderPassDescriptor()
        grid.colorAttachments[0].texture = cells
        grid.colorAttachments[0].loadAction = .dontCare
        grid.colorAttachments[0].storeAction = .store
        guard let shape = command.makeRenderCommandEncoder(descriptor: grid) else { return false }
        shape.setRenderPipelineState(cellPipeline)
        shape.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        if let upload {
            shape.setFragmentBuffer(upload.buffer, offset: 0, index: 1)
            shape.setFragmentBytes(&waveSize, length: MemoryLayout<SIMD2<UInt32>>.stride, index: 2)
        }
        shape.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        shape.endEncoding()

        guard let glyphs = command.makeRenderCommandEncoder(descriptor: output) else { return false }
        glyphs.setRenderPipelineState(inkPipeline)
        glyphs.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        glyphs.setFragmentTexture(cells, index: 0)
        glyphs.setFragmentTexture(atlas, index: 1)
        glyphs.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        glyphs.endEncoding()
        if let upload { command.addCompletedHandler { _ in upload.release() } }
        encoded = true
        return true
    }

    func draw(in view: MTKView) {
        let now = ProcessInfo.processInfo.systemUptime
        var waveInput: WaveInput?
        if clock.isRunning {
            let sample = settings.tracksMusic ? audioLevels.sample(at: now) : AudioLevels.Frame()
            if settings.tracksMusic { audio += (sample.bands - audio) * 0.25 }
            if settings.usesWaves {
                waveInput = WaveInput(now: now, pointer: settings.tracksPointer ? desktopPointer(in: view) : nil, audio: sample)
            } else if settings.tracksPointer {
                pointer = pointerMotion.sample(on: view, at: now)
            }
        }
        let time = settings.sceneTime(clock.elapsed(at: now))
        if holdWave(at: time, size: view.drawableSize, audio: audio, input: waveInput) { return }
        guard let output = view.currentRenderPassDescriptor, let drawable = view.currentDrawable,
              let command = queue.makeCommandBuffer() else { return }
        lastWaveSize = .zero
        guard encode(into: output, on: command, time: time, pointer: pointer, audio: audio, waveInput: waveInput) else { return }
        if settings.usesWaves {
            lastWaveSize = CGSize(width: drawable.texture.width, height: drawable.texture.height)
            lastWaveAudio = audio
        }
        submit(command, to: drawable)
    }
}

extension FieldRenderer {
    private func testSurface(width: Int, height: Int, storage: MTLStorageMode) throws -> MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        descriptor.storageMode = storage
        descriptor.usage = .renderTarget
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw RenderSetupError("Could not allocate the field test surface.")
        }
        return texture
    }

    private func testFrame(_ texture: MTLTexture, time: Double,
                           pointer: SIMD3<Float> = [0.5, 0.5, 0], audio: SIMD4<Float> = .zero,
                           waveInput: WaveInput? = nil) throws {
        try autoreleasepool {
            let pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = texture
            pass.colorAttachments[0].loadAction = .dontCare
            pass.colorAttachments[0].storeAction = .store
            guard let command = queue.makeCommandBuffer(),
                  encode(into: pass, on: command, time: time, pointer: pointer, audio: audio, waveInput: waveInput) else {
                throw RenderSetupError("Could not encode a test field.")
            }
            if texture.storageMode == .managed, let blit = command.makeBlitCommandEncoder() {
                blit.synchronize(resource: texture)
                blit.endEncoding()
            }
            command.commit()
            command.waitUntilCompleted()
            if let error = command.error { throw error }
        }
    }

    func verify() throws {
        let storage: MTLStorageMode = device.hasUnifiedMemory ? .shared : .managed
        let surface = try testSurface(width: 1024, height: 664, storage: storage)
        func sample(_ texture: MTLTexture, at seconds: Double, pointer: SIMD3<Float> = [0.5, 0.5, 0],
                    audio: SIMD4<Float> = .zero, waveInput: WaveInput? = nil) throws -> [UInt32] {
            try testFrame(texture, time: settings.sceneTime(seconds), pointer: pointer, audio: audio, waveInput: waveInput)
            var pixels = [UInt32](repeating: 0, count: texture.width * texture.height)
            pixels.withUnsafeMutableBytes {
                texture.getBytes($0.baseAddress!, bytesPerRow: texture.width * 4,
                    from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0)
            }
            return pixels
        }
        let first = try sample(surface, at: 0)
        let repeated = try sample(surface, at: 0)
        let advanced = try sample(surface, at: 3)
        receiveStudioMessage("[1,0.6,0.8,0.5,0.9]")
        receiveStudioMessage("[2,0,0,0,0]")
        let now = ProcessInfo.processInfo.systemUptime
        let sound = audioLevels.sample(at: now)
        let reference, pointed, reacted: [UInt32]
        if settings.usesWaves {
            func advance(with input: WaveInput?) throws -> [UInt32] {
                wave = nil
                try testFrame(surface, time: 0, waveInput: input)
                return try sample(surface, at: 0.16)
            }
            reference = try advance(with: nil)
            pointed = try advance(with: WaveInput(now: now, pointer: CGPoint(x: 0.8, y: 0.4)))
            reacted = try advance(with: WaveInput(now: now, audio: AudioLevels.Frame(beat: sound.beat)))
        } else {
            reference = first
            pointed = try sample(surface, at: 0, pointer: [0.8, 0.4, 1])
            reacted = try sample(surface, at: 0, audio: sound.bands)
        }
        if settings.fieldStyle == "ripple" {
            let bass = try sample(surface, at: 0, audio: [0.95, 0, 0, 0.85])
            let treble = try sample(surface, at: 0, audio: [0, 0, 0.6, 0.5])
            if settings.tracksMusic, settings.palette != .mono {
                func redMinusBlue(_ pixel: UInt32) -> Int {
                    Int((pixel >> 16) & 255) - Int(pixel & 255)
                }
                let copper = bass.lazy.filter { redMinusBlue($0) > 70 }.count
                let cyan = treble.lazy.filter { redMinusBlue($0) < -70 }.count
                guard copper > 100, cyan > 100, bass[0] == first[0], treble[0] == first[0] else {
                    throw RenderSetupError("Ripple music ink missing from the wave crests.")
                }
            } else if !settings.tracksMusic, (bass != first || treble != first) {
                throw RenderSetupError("Ripple responded to sound outside Music mode.")
            }
        }
        let portrait = try testSurface(width: 480, height: 800, storage: storage)
        let resized = try sample(portrait, at: 0)
        let restored = try sample(surface, at: 0)
        let opaque = first.allSatisfy { $0 >> 24 == 255 } && resized.allSatisfy { $0 >> 24 == 255 }
        let lit = first.lazy.filter { ($0 & 0x00ff_0000) > 0x0040_0000 }.count
        guard opaque, lit > 100, lit < first.count / 2, first == repeated, first == restored,
              (first != advanced) == settings.moving, (reference != pointed) == settings.tracksPointer,
              (reference != reacted) == settings.tracksMusic, sound.bands == SIMD4<Float>(1, 0.6, 0.8, 0.5),
              sound.beat == 0.9, audioLevels.sample(at: now + 1).bands == .zero else {
            throw RenderSetupError("Field coverage, resize, motion, pointer, or music verification failed (\(lit) lit pixels).")
        }
        let checksum = first.reduce(UInt64(0)) { ($0 &* 31) &+ UInt64($1) }
        print("Native \(settings.fieldStyle), \(settings.interaction), \(settings.moving ? "moving" : "still"): \(lit) lit pixels, checksum \(checksum).")
    }

    func benchmark() throws {
        let width = 3456, height = 2234, frames = 120
        let surface = try testSurface(width: width, height: height, storage: .private)
        for frame in 0..<10 { try testFrame(surface, time: settings.sceneTime(Double(frame) / 30)) }
        var times: [Double] = []
        let clock = ProcessInfo.processInfo
        for frame in 0..<frames {
            let start = clock.systemUptime
            try testFrame(surface, time: settings.sceneTime(Double(frame + 10) / 30))
            times.append((clock.systemUptime - start) * 1000)
        }
        times.sort()
        print(String(format: "%@, %d frames at %d × %d, encode + GPU completion, median %.2f ms / p95 %.2f ms",
            settings.fieldStyle, frames, width, height, times[frames / 2], times[frames * 95 / 100 - 1]))
    }
}
