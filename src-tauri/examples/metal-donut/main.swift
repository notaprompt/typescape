import AppKit
import CoreGraphics
import CoreText
import MetalKit
import QuartzCore

struct RenderSetupError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

func rasterGlyphAtlas(_ glyphs: [UInt16], rows: Int) throws -> [UInt8] {
    let tileWidth = 32, tileHeight = 48
    let width = tileWidth * 16, height = tileHeight * rows
    var pixels = [UInt8](repeating: 0, count: width * height)
    let font = CTFontCreateWithName("Menlo-Regular" as CFString, 40, nil)
    try pixels.withUnsafeMutableBytes { raw in
        guard let address = raw.baseAddress,
              let context = CGContext(data: address, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else {
            throw RenderSetupError("Could not rasterize the glyph atlas.")
        }
        context.setFillColor(gray: 1, alpha: 1)
        context.setShouldSmoothFonts(false)
        let ascent = CTFontGetAscent(font), descent = CTFontGetDescent(font)
        for (index, character) in glyphs.enumerated() {
            var code = character, glyph: CGGlyph = 0
            guard CTFontGetGlyphsForCharacters(font, &code, &glyph, 1) else { continue }
            var advance = CGSize.zero
            CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
            var position = CGPoint(
                x: CGFloat(index % 16 * tileWidth) + (CGFloat(tileWidth) - advance.width) / 2,
                y: CGFloat(height - (index / 16 + 1) * tileHeight) + (CGFloat(tileHeight) - ascent + descent) / 2
            )
            CTFontDrawGlyphs(font, &glyph, &position, 1, context)
        }
    }
    return pixels
}

func makeFieldGlyphAtlas(device: MTLDevice, combineContours: Bool = false) throws -> MTLTexture {
    let tileWidth = 32, tileHeight = 48
    let width = tileWidth * 16, height = tileHeight * 3
    var pixels = try rasterGlyphAtlas(Array(" .,:;-=+*xX#%@/\\|_".utf16), rows: 3)
    if combineContours {
        // Each field pixel blends two neighboring glyphs and a contour mark.
        // Interleave those coverages so one filtered texture read returns all three.
        var packed = [UInt8](repeating: 0, count: width * height * 4)
        for (band, direction) in [14, 15, 17].enumerated() {
            for level in 0...12 {
                for y in 0..<tileHeight {
                    let start = y * width + level * tileWidth
                    let next = y * width + min(level + 1, 12) * tileWidth
                    let contour = (direction / 16 * tileHeight + y) * width + direction % 16 * tileWidth
                    let target = (band * tileHeight * width + start) * 4
                    for x in 0..<tileWidth {
                        let i = target + x * 4
                        packed[i] = pixels[start + x]
                        packed[i + 1] = pixels[next + x]
                        packed[i + 2] = pixels[contour + x]
                    }
                }
            }
        }
        pixels = packed
    }
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: combineContours ? .rgba8Unorm : .r8Unorm, width: width, height: height, mipmapped: false
    )
    guard let atlas = device.makeTexture(descriptor: descriptor) else {
        throw RenderSetupError("Could not allocate the glyph atlas.")
    }
    pixels.withUnsafeBytes { raw in
        atlas.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0,
                      withBytes: raw.baseAddress!, bytesPerRow: width * (combineContours ? 4 : 1))
    }
    return atlas
}

protocol WallpaperRenderer: MTKViewDelegate {
    var shouldAnimate: Bool { get }
    var clock: PlaybackClock { get }
    var onFirstFrame: ((CAMetalDrawable) -> Void)? { get set }
    var tracksMusic: Bool { get }
    func receiveStudioMessage(_ line: String)
}

extension WallpaperRenderer {
    var tracksMusic: Bool { false }

    func submit(_ command: MTLCommandBuffer, to drawable: CAMetalDrawable) {
        if let onFirstFrame {
            self.onFirstFrame = nil
            command.addCompletedHandler { completed in
                if completed.status == .completed { onFirstFrame(drawable) }
            }
        } else {
            command.present(drawable)
        }
        command.commit()
    }
}

struct FieldSettings: Decodable {
    enum Palette: String, Decodable {
        case mono, original, amber, ice, mint, miami
        var colors: (SIMD4<Float>, SIMD4<Float>) {
            switch self {
            case .mono: return ([0.86, 0.9, 0.88, 1], [0.86, 0.9, 0.88, 1])
            case .original: return ([0.86, 0.9, 0.88, 1], [0.96, 0.44, 0.28, 1])
            case .amber: return ([0.92, 0.78, 0.56, 1], [1, 0.3, 0.12, 1])
            case .ice: return ([0.65, 0.82, 0.91, 1], [0.31, 0.51, 0.98, 1])
            case .mint: return ([0.66, 0.86, 0.69, 1], [0.19, 0.68, 0.57, 1])
            case .miami: return ([0.75, 0.66, 0.9, 1], [1, 0.33, 0.52, 1])
            }
        }
        var ditherColors: [SIMD4<Float>] {
            switch self {
            case .mono, .original: return [[5,7,9,255],[48,59,64,255],[125,148,153,255],[228,241,235,255]]
            case .ice: return [[5,12,21,255],[24,57,78,255],[72,126,161,255],[205,234,245,255]]
            case .amber: return [[17,10,8,255],[80,43,27,255],[170,104,53,255],[255,224,165,255]]
            case .mint: return [[5,16,14,255],[25,63,48,255],[91,148,102,255],[208,239,178,255]]
            case .miami: return [[9,8,24,255],[57,30,80,255],[157,79,150,255],[174,238,225,255]]
            }
        }
    }

    let kind: String
    let fieldStyle: String
    let renderMode: String
    let interaction: String
    let animation: String
    let palette: Palette
    let density: Float
    let speed: Float
    let glow: Float
    let seed: UInt32

    var dither: Bool { renderMode == "dither" }
    var moving: Bool { animation != "still" && speed > 0 }
    var tracksPointer: Bool { moving && interaction == "pointer" }
    var tracksMusic: Bool { moving && interaction == "music" }
    var flatFieldStyle: Int? {
        switch fieldStyle {
        case "ribbon": return 0
        case "vortex": return 1
        case "contour": return 2
        case "ripple": return 3
        case "wake": return 4
        default: return nil
        }
    }

    var usesWaves: Bool { fieldStyle == "ripple" || fieldStyle == "wake" }

    func sculptureGrid(aspect: Float) -> (cols: Int, rows: Int) {
        let cap = dither ? max(40, 180 * aspect) : 320
        let cols = Int(min(density.rounded(), cap))
        let cellAspect: Float = dither ? 1 : 1.58
        return (cols, max(12, min(180, Int((Float(cols) / aspect / cellAspect).rounded()))))
    }

    func sceneTime(_ seconds: Double) -> Double {
        guard moving else { return 0 }
        let phase = seconds * Double(speed)
        return flatFieldStyle == nil ? phase.truncatingRemainder(dividingBy: 16) : phase
    }

    static let preset = FieldSettings(kind: "field", fieldStyle: "donut", renderMode: "ascii",
        interaction: "ambient", animation: "drift", palette: .mono, density: 180, speed: 0.6,
        glow: 0.3, seed: 17)

    static func decode(_ bytes: Data) throws -> FieldSettings {
        let scene = try JSONDecoder().decode(FieldSettings.self, from: bytes)
        let sculpture = ["donut", "knot", "mobius"].contains(scene.fieldStyle)
        let modeSupported = sculpture ? ["ascii", "dither"].contains(scene.renderMode) :
            scene.flatFieldStyle != nil && scene.renderMode == "ascii"
        guard scene.kind == "field", modeSupported,
              ["ambient", "pointer", "music"].contains(scene.interaction), ["still", "drift", "breathe"].contains(scene.animation),
              (40...320).contains(scene.density), (0...2).contains(scene.speed),
              (0...1).contains(scene.glow), scene.seed <= 999_999 else {
            throw RenderSetupError("The Metal preview supports ASCII fields and ASCII or Dither sculptures with valid settings.")
        }
        return scene
    }
}

func desktopPointer(in view: MTKView) -> CGPoint? {
    // AppKit gives screen coordinates with a bottom-left origin.
    let mouse = NSEvent.mouseLocation
    guard let bounds = view.window?.frame, bounds.contains(mouse) else { return nil }
    return CGPoint(x: (mouse.x - bounds.minX) / bounds.width, y: (bounds.maxY - mouse.y) / bounds.height)
}

struct PointerMotion {
    private var position = SIMD2<Float>(repeating: 0.5)
    private var previous: SIMD2<Float>?
    private var lastSample: Double?
    private var energy: Float = 0

    mutating func sample(on view: MTKView, at now: Double) -> SIMD3<Float> {
        let point = desktopPointer(in: view).map { SIMD2<Float>(Float($0.x), Float($0.y)) }
        return sample(point, at: now)
    }

    mutating func sample(_ point: SIMD2<Float>?, at now: Double) -> SIMD3<Float> {
        let delta = Float(max(0.001, min(0.1, lastSample.map { now - $0 } ?? 1.0 / 30.0)))
        lastSample = now
        var target: Float = 0
        if let point {
            if let previous {
                let velocity = min(4, hypot(point.x - previous.x, point.y - previous.y) / delta)
                target = min(1, 0.32 + velocity * 0.62)
                position += (point - position) * (1 - exp(-12 * delta))
            } else {
                position = point
                target = 0.32
            }
        }
        self.previous = point
        energy = target + (energy - target) * exp(-8 * delta)
        return [position.x, position.y, energy]
    }
}

final class AudioLevels {
    struct Frame {
        var bands = SIMD4<Float>.zero
        var beat: Float = 0
    }

    private let lock = NSLock()
    private var frame = Frame()
    private var lastUpdate = -Double.infinity

    func receive(_ line: String) {
        guard line.utf8.count <= 256,
              let values = try? JSONDecoder().decode([Float].self, from: Data(line.utf8)),
              values.count == 5, values.allSatisfy({ $0.isFinite && (0...1).contains($0) }) else { return }
        lock.withLock {
            frame = Frame(bands: [values[0], values[1], values[2], values[3]], beat: values[4])
            lastUpdate = ProcessInfo.processInfo.systemUptime
        }
    }

    func sample(at now: Double) -> Frame {
        lock.withLock { now - lastUpdate < 0.25 ? frame : Frame() }
    }
}

// The Dither shader assigns one solid palette color to each sculpture cell.
// Present that exact grid through Core Animation, at the full window size.
private final class DitherSculptureView: MTKView {
    private let scene: FieldSettings

    init(frame: NSRect, device: MTLDevice, scene: FieldSettings) {
        self.scene = scene
        super.init(frame: frame, device: device)
        autoResizeDrawable = false
        layer?.magnificationFilter = .nearest
        layer?.minificationFilter = .nearest
        layer?.contentsGravity = .resize
        fitGrid()
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("Use init(frame:device:scene:) for a Dither display.") }

    var displayAspect: Float {
        let size = convertToBacking(bounds).size
        return Float(max(1, size.width) / max(1, size.height))
    }

    private func fitGrid() {
        let grid = scene.sculptureGrid(aspect: displayAspect)
        let size = CGSize(width: grid.cols, height: grid.rows)
        if drawableSize != size { drawableSize = size }
        if let metal = layer as? CAMetalLayer, metal.drawableSize != size {
            metal.drawableSize = size
        }
    }

    override func layout() {
        super.layout()
        fitGrid()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        fitGrid()
    }
}

final class DonutRenderer: NSObject, WallpaperRenderer {
    var onFirstFrame: ((CAMetalDrawable) -> Void)?
    fileprivate let settings: FieldSettings
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let cellPipeline: MTLRenderPipelineState
    private let glyphPipeline: MTLRenderPipelineState
    private let depthState: MTLDepthStencilState
    private let vertices: MTLBuffer
    private let indices: MTLBuffer
    private let atlas: MTLTexture
    private var cells: MTLTexture?
    private var depth: MTLTexture?
    private var pointerMotion = PointerMotion()
    private var pointer = SIMD3<Float>(0.5, 0.5, 0)
    private var smoothedAudio = SIMD3<Float>.zero
    fileprivate let audioLevels = AudioLevels()
    let clock = PlaybackClock()
    var shouldAnimate: Bool { settings.moving }
    var tracksMusic: Bool { settings.tracksMusic }

    func receiveStudioMessage(_ line: String) { audioLevels.receive(line) }

    init(device: MTLDevice, resources: URL, settings: FieldSettings) throws {
        self.settings = settings
        self.device = device
        guard let queue = device.makeCommandQueue() else {
            throw RenderSetupError("Could not create a Metal command queue.")
        }
        self.queue = queue
        let source = try String(contentsOf: resources.appendingPathComponent("donut.metal"), encoding: .utf8)
        let library = try device.makeLibrary(source: source, options: nil)
        func pipeline(_ vertex: String, _ fragment: String, _ color: MTLPixelFormat,
                      depth: MTLPixelFormat = .invalid) throws -> MTLRenderPipelineState {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: vertex)
            descriptor.fragmentFunction = library.makeFunction(name: fragment)
            descriptor.colorAttachments[0].pixelFormat = color
            descriptor.depthAttachmentPixelFormat = depth
            return try device.makeRenderPipelineState(descriptor: descriptor)
        }
        cellPipeline = try pipeline("donut_cells", "donut_light", .rgba16Float, depth: .depth32Float)
        glyphPipeline = try pipeline("donut_fullscreen", "donut_glyphs", .bgra8Unorm)
        let depthDescriptor = MTLDepthStencilDescriptor()
        depthDescriptor.depthCompareFunction = .less
        depthDescriptor.isDepthWriteEnabled = true
        guard let state = device.makeDepthStencilState(descriptor: depthDescriptor) else {
            throw RenderSetupError("Could not create the depth state.")
        }
        depthState = state
        func meshBuffer(_ name: String) throws -> MTLBuffer {
            let bytes = try Data(contentsOf: resources.appendingPathComponent(name))
            guard let buffer = bytes.withUnsafeBytes({ raw in
                raw.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: raw.count) }
            }) else { throw RenderSetupError("Could not load \(name).") }
            return buffer
        }
        vertices = try meshBuffer("\(settings.fieldStyle).vertices")
        indices = try meshBuffer("\(settings.fieldStyle).indices")
        atlas = try makeFieldGlyphAtlas(device: device)
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        cells = nil
        depth = nil
    }

    private func makeGrid(format: MTLPixelFormat, cols: Int, rows: Int, sampled: Bool) -> MTLTexture? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: format, width: cols, height: rows, mipmapped: false
        )
        descriptor.storageMode = .private
        descriptor.usage = sampled ? [.renderTarget, .shaderRead] : [.renderTarget]
        return device.makeTexture(descriptor: descriptor)
    }

    func encode(into output: MTLRenderPassDescriptor, on command: MTLCommandBuffer, time: Float,
                pointer: SIMD3<Float> = [0.5, 0.5, 0], audio: SIMD3<Float> = .zero,
                displayAspect: Float? = nil) -> Bool {
        guard let surface = output.colorAttachments[0].texture else { return false }
        let aspect = displayAspect ?? (Float(surface.width) / Float(surface.height))
        let (cols, rows) = settings.sculptureGrid(aspect: aspect)
        if cells?.width != cols || cells?.height != rows {
            cells = makeGrid(format: .rgba16Float, cols: cols, rows: rows, sampled: true)
            depth = makeGrid(format: .depth32Float, cols: cols, rows: rows, sampled: false)
        }
        guard let cells, let depth else { return false }

        let grid = MTLRenderPassDescriptor()
        grid.colorAttachments[0].texture = cells
        grid.colorAttachments[0].loadAction = .clear
        grid.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
        grid.colorAttachments[0].storeAction = .store
        grid.depthAttachment.texture = depth
        grid.depthAttachment.loadAction = .clear
        grid.depthAttachment.clearDepth = 1
        guard let mesh = command.makeRenderCommandEncoder(descriptor: grid) else { return false }
        mesh.setRenderPipelineState(cellPipeline)
        mesh.setDepthStencilState(depthState)
        mesh.setVertexBuffer(vertices, offset: 0, index: 0)
        let input = settings.tracksPointer ? pointer : SIMD3<Float>(0.5, 0.5, 0)
        let levels = settings.tracksMusic ? audio : .zero
        let pose = typescape_donut_pose(time, settings.seed, input.x, input.y, input.z, levels.x, levels.y)
        let cx = cos(pose.x), sx = sin(pose.x), cy = cos(pose.y), sy = sin(pose.y)
        let cz = cos(pose.z), sz = sin(pose.z)
        let uniforms: [SIMD4<Float>] = [
            [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, 0],
            [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, 0],
            [-sy, cy * sx, cy * cx, 0],
            [aspect, 2.9 * min(aspect, 1) * pose.scale, levels.z, settings.fieldStyle == "mobius" ? 1 : 0],
        ]
        uniforms.withUnsafeBytes { mesh.setVertexBytes($0.baseAddress!, length: $0.count, index: 1) }
        mesh.drawIndexedPrimitives(type: .triangle, indexCount: indices.length / 2, indexType: .uint16,
                                   indexBuffer: indices, indexBufferOffset: 0)
        mesh.endEncoding()

        guard let glyphs = command.makeRenderCommandEncoder(descriptor: output) else { return false }
        glyphs.setRenderPipelineState(glyphPipeline)
        glyphs.setFragmentTexture(cells, index: 0)
        glyphs.setFragmentTexture(atlas, index: 1)
        let (base, accent) = settings.palette.colors
        let ink: [SIMD4<Float>] = [base, accent, [settings.glow, settings.dither ? 1 : 0, 0, 0]]
            + settings.palette.ditherColors.map { $0 / 255 }
        ink.withUnsafeBytes { glyphs.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        glyphs.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        glyphs.endEncoding()
        return true
    }

    func writeSnapshot(_ request: SnapshotRequest) throws {
        let phase = settings.moving ? Float(request.phase.truncatingRemainder(dividingBy: 16)) : 0
        try writeSnapshotPNG(request, device: device, queue: queue) { pass, command in
            encode(into: pass, on: command, time: phase)
        }
    }

    func verify() throws {
        let width = 3456, height = 2234
        let description = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false
        )
        description.storageMode = .shared
        description.usage = .renderTarget
        guard let texture = device.makeTexture(descriptor: description) else {
            throw RenderSetupError("Could not allocate the verification surface.")
        }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        func frame(_ time: Float, pointer: SIMD3<Float> = [0.5, 0.5, 0],
                   audio: SIMD3<Float> = .zero, target: MTLTexture = texture) throws -> [UInt8] {
            pass.colorAttachments[0].texture = target
            let aspect = Float(width) / Float(height)
            guard let command = queue.makeCommandBuffer(),
                  encode(into: pass, on: command, time: time, pointer: pointer, audio: audio, displayAspect: aspect) else {
                throw RenderSetupError("Could not encode a verification frame.")
            }
            command.commit()
            command.waitUntilCompleted()
            if let error = command.error { throw error }
            var bytes = [UInt8](repeating: 0, count: target.width * target.height * 4)
            bytes.withUnsafeMutableBytes {
                target.getBytes($0.baseAddress!, bytesPerRow: target.width * 4,
                                from: MTLRegionMake2D(0, 0, target.width, target.height), mipmapLevel: 0)
            }
            return bytes
        }

        let first = try frame(0)
        let advanced = try frame(Float(settings.sceneTime(2)))
        let looped = try frame(settings.moving ? 16 : 0)
        let pointed = try frame(0, pointer: [0.95, 0.15, 1])
        audioLevels.receive("[1,0.6,0.8,0.4,0.5]")
        audioLevels.receive("[2,0,0,0,0]")
        let sample = audioLevels.sample(at: ProcessInfo.processInfo.systemUptime).bands
        let reacted = try frame(0, audio: [sample.x, sample.y, sample.z])
        let paper: [UInt8] = [6, 5, 4, 255]
        let center = (height / 2 * width + width / 2) * 4
        let lit = stride(from: 2, to: first.count, by: 4).filter { first[$0] > 64 }.count
        if settings.dither {
            let allowed = Set(settings.palette.ditherColors.map { color in
                UInt32(color.z) | UInt32(color.y) << 8 | UInt32(color.x) << 16 | 0xff00_0000
            }).union([0xff04_0506])
            let exactPalette = first.withUnsafeBytes { raw in
                raw.bindMemory(to: UInt32.self).allSatisfy { allowed.contains($0) }
            }
            guard exactPalette else {
                throw RenderSetupError("Dither output contained interpolated colors.")
            }
            let grid = settings.sculptureGrid(aspect: Float(width) / Float(height))
            let display = DitherSculptureView(frame: .zero, device: device, scene: settings)
            for size in [CGSize(width: width, height: height), CGSize(width: 797, height: 1203)] {
                display.setFrameSize(size)
                display.layoutSubtreeIfNeeded()
                let expected = settings.sculptureGrid(aspect: Float(size.width / size.height))
                guard let layer = display.layer as? CAMetalLayer, layer.magnificationFilter == .nearest,
                      let drawable = layer.nextDrawable(), drawable.texture.width == expected.cols,
                      drawable.texture.height == expected.rows, display.bounds.size == size else {
                    throw RenderSetupError("The Dither drawable did not fit its display after a resize.")
                }
            }
            description.width = grid.cols
            description.height = grid.rows
            guard let compact = device.makeTexture(descriptor: description) else {
                throw RenderSetupError("Could not allocate the compact Dither grid.")
            }
            let cells = try frame(0, target: compact)
            let equal = first.withUnsafeBytes { full in cells.withUnsafeBytes { small in
                let pixels = full.bindMemory(to: UInt32.self), colors = small.bindMemory(to: UInt32.self)
                for y in 0..<height {
                    let row = (2 * y + 1) * grid.rows
                    if row.isMultiple(of: 2 * height) { continue }
                    for x in 0..<width {
                        let col = (2 * x + 1) * grid.cols
                        // A center exactly between adjacent texels can legitimately select either.
                        if col.isMultiple(of: 2 * width) { continue }
                        if pixels[y * width + x] != colors[row / (2 * height) * grid.cols + col / (2 * width)] { return false }
                    }
                }
                return true
            } }
            guard equal else { throw RenderSetupError("The Dither display grid changed a cell color or projection.") }
        }
        guard first.prefix(4).elementsEqual(paper),
              settings.fieldStyle != "donut" || first[center..<center + 4].elementsEqual(paper),
              lit > 10_000, lit < width * height / (settings.dither ? 2 : 5),
              (first != advanced) == settings.moving, first == looped,
              (first != pointed) == settings.tracksPointer, (first != reacted) == settings.tracksMusic,
              sample.x == 1, audioLevels.sample(at: ProcessInfo.processInfo.systemUptime + 1).bands == .zero else {
            throw RenderSetupError("Native frame failed coverage, glyph density, loop, pointer, or music checks (\(lit) lit pixels).")
        }
        print("Native \(settings.fieldStyle) verified at \(width) × \(height) on \(device.name) with \(lit) lit pixels (\(settings.renderMode), \(settings.palette.rawValue), detail \(settings.density), seed \(settings.seed), \(settings.moving ? "moving" : "still")).")
    }

    func benchmark() throws {
        let width = 3456, height = 2234, frameCount = 120
        let description = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false
        )
        description.storageMode = .private
        description.usage = .renderTarget
        guard let texture = device.makeTexture(descriptor: description) else {
            throw RenderSetupError("Could not allocate the benchmark surface.")
        }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store

        func render(_ frame: Int) throws {
            try autoreleasepool {
                guard let command = queue.makeCommandBuffer(),
                      encode(into: pass, on: command, time: Float(settings.sceneTime(Double(frame) / 30))) else {
                    throw RenderSetupError("Could not encode a benchmark frame.")
                }
                command.commit()
                command.waitUntilCompleted()
                if let error = command.error { throw error }
            }
        }
        for frame in 0..<10 { try render(frame) }
        let clock = ProcessInfo.processInfo
        var timings: [Double] = []
        for frame in 0..<frameCount {
            let start = clock.systemUptime
            try render(frame)
            timings.append((clock.systemUptime - start) * 1000)
        }
        timings.sort()
        print(String(format: "%d frames at %d × %d, encode + GPU completion, median %.2f ms / p95 %.2f ms",
                     frameCount, width, height, timings[frameCount / 2], timings[frameCount * 95 / 100 - 1]))
    }

    func draw(in view: MTKView) {
        guard let output = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let command = queue.makeCommandBuffer() else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let time = Float(settings.sceneTime(clock.elapsed(at: now)))
        if settings.tracksPointer && clock.isRunning {
            pointer = pointerMotion.sample(on: view, at: now)
        }
        if settings.tracksMusic && clock.isRunning {
            let sample = audioLevels.sample(at: now).bands
            smoothedAudio += (SIMD3<Float>(sample.x, sample.y, sample.z) - smoothedAudio) * 0.25
        }
        guard encode(into: output, on: command, time: time, pointer: pointer, audio: smoothedAudio,
                     displayAspect: (view as? DitherSculptureView)?.displayAspect) else { return }
        submit(command, to: drawable)
    }
}

private func readScene(fromStudio: Bool, limit: Int) throws -> Data? {
    if let flag = CommandLine.arguments.firstIndex(of: "--scene") {
        guard flag + 1 < CommandLine.arguments.count else {
            throw RenderSetupError("Pass the exported scene path after --scene.")
        }
        let file = try FileHandle(forReadingFrom: URL(fileURLWithPath: CommandLine.arguments[flag + 1]))
        defer { try? file.close() }
        guard let bytes = try file.read(upToCount: limit + 1), bytes.count <= limit else {
            throw RenderSetupError("The scene file exceeds the Metal player's size limit.")
        }
        return bytes
    }
    if fromStudio {
        guard let line = readLine(), line.utf8.count <= limit else {
            throw RenderSetupError("Could not read the studio scene.")
        }
        return Data(line.utf8)
    }
    return nil
}

private func makeDesktopSurface(device: MTLDevice, sculpture: FieldSettings? = nil) throws -> (NSWindow, MTKView) {
    let initial = NSRect(x: 0, y: 0, width: 64, height: 64)
    let window = NSWindow(contentRect: initial, styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = "Typescape Metal Donut"
    let view: MTKView
    if let sculpture, sculpture.dither {
        view = DitherSculptureView(frame: initial, device: device, scene: sculpture)
    } else {
        view = MTKView(frame: initial, device: device)
    }
    view.colorPixelFormat = .bgra8Unorm
    view.autoresizingMask = [.width, .height]
    view.preferredFramesPerSecond = 30
    guard let layer = view.layer as? CAMetalLayer else {
        throw RenderSetupError("Could not configure the Metal wallpaper surface.")
    }
    // Avoid allocating a third full-resolution buffer for the 30 fps wallpaper.
    layer.maximumDrawableCount = 2
    window.contentView = view
    guard typescape_place_wallpaper_window(Unmanaged.passUnretained(window).toOpaque()) else {
        throw RenderSetupError("Could not fit the Metal wallpaper to the primary display.")
    }
    return (window, view)
}

private func verifyDesktopGeometry(device: MTLDevice) throws {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    guard let screen = NSScreen.screens.first(where: { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == typescape_wallpaper_display_id() }) else { throw RenderSetupError("No display is available.") }
    let (window, view) = try makeDesktopSurface(device: device)
    let expected = screen.convertRectToBacking(screen.frame).size
    let iconLevel = Int(CGWindowLevelForKey(.desktopIconWindow))
    let systemLevel = Int(CGWindowLevelForKey(.desktopWindow))
    func check() throws {
        view.layoutSubtreeIfNeeded()
        guard window.animationBehavior == .none else {
            throw RenderSetupError("The wallpaper must open at its full frame without a window animation.")
        }
        guard let layer = view.layer as? CAMetalLayer, layer.maximumDrawableCount == 2 else {
            throw RenderSetupError("The Metal wallpaper must use a two-drawable pool.")
        }
        guard window.frame == screen.frame, view.bounds.size == screen.frame.size,
              view.drawableSize == expected, window.isOpaque, window.ignoresMouseEvents,
              systemLevel < window.level.rawValue, window.level.rawValue < iconLevel, !window.isVisible else {
            throw RenderSetupError("Wallpaper geometry mismatch: \(window.frame), \(view.drawableSize), expected \(screen.frame) at \(expected).")
        }
    }
    try check()
    // Simulate a stale window frame, without changing the user's display settings.
    let inset = min(32, screen.frame.height / 8)
    window.setFrame(screen.frame.insetBy(dx: 0, dy: inset), display: false)
    NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: app)
    try check()
    print("Full primary frame and refit verified at \(Int(expected.width)) × \(Int(expected.height)) backing pixels with two drawables. Camera inset: \(screen.safeAreaInsets.top) pt. Hidden, opaque, click-through desktop window.")
}

private func playOnDesktop(device: MTLDevice, renderer: any WallpaperRenderer, fromStudio: Bool) throws {
    let app = NSApplication.shared
    app.setActivationPolicy(fromStudio ? .accessory : .regular)
    let (window, view) = try makeDesktopSurface(device: device, sculpture: (renderer as? DonutRenderer)?.settings)
    guard let layer = view.layer as? CAMetalLayer else {
        throw RenderSetupError("Could not access the wallpaper surface.")
    }
    view.isPaused = true
    view.enableSetNeedsDisplay = false
    view.delegate = renderer
    let visibilityChanged = (renderer as? PhotoRenderer).map { $0.setSurfaceVisible }
    let playback = DesktopPlayback(clock: renderer.clock, view: view, sceneMoves: renderer.shouldAnimate,
                                   visibilityChanged: visibilityChanged)
    let menu = NSMenu()
    let item = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Quit Typescape Metal Donut", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    menu.addItem(item)
    menu.setSubmenu(appMenu, for: item)
    app.mainMenu = menu
    if fromStudio {
        // The studio keeps the pipe open only for the lifetime of this scene.
        DispatchQueue.global(qos: .utility).async {
            while let line = readLine() { renderer.receiveStudioMessage(line) }
            DispatchQueue.main.async { NSApplication.shared.terminate(nil) }
        }
    }
    let tracksMusic = renderer.tracksMusic
    layer.presentsWithTransaction = true
    func drawFirstFrame() -> Bool {
        renderer.onFirstFrame = { drawable in
            DispatchQueue.main.async {
                view.layoutSubtreeIfNeeded()
                let size = CGSize(width: drawable.texture.width, height: drawable.texture.height)
                guard size == view.drawableSize else {
                    // Release the stale drawable before taking another from the two-buffer pool.
                    DispatchQueue.main.async {
                        if !drawFirstFrame() {
                            FileHandle.standardError.write(Data("Could not redraw the wallpaper at the new display size.\n".utf8))
                            app.terminate(nil)
                        }
                    }
                    return
                }
                // Present the completed frame with the window reveal.
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                window.orderFrontRegardless()
                drawable.present()
                CATransaction.commit()
                layer.presentsWithTransaction = false
                playback.startObserving(in: window)
                if fromStudio {
                    FileHandle.standardOutput.write(Data("ready\n".utf8))
                    if tracksMusic {
                        playback.observeRunning { running in
                            FileHandle.standardOutput.write(Data((running ? "music on\n" : "music off\n").utf8))
                        }
                    }
                }
            }
        }
        view.draw()
        let submitted = renderer.onFirstFrame == nil
        renderer.onFirstFrame = nil
        return submitted
    }
    guard drawFirstFrame() else {
        throw RenderSetupError("Could not draw the first wallpaper frame.")
    }
    withExtendedLifetime((renderer, window, playback)) { app.run() }
}

func run() throws {
    let args = CommandLine.arguments
    if args.contains("--film") { try playFilmOnDesktop(args); return }
    guard let device = MTLCreateSystemDefaultDevice(), let resources = Bundle.main.resourceURL else {
        throw RenderSetupError("Could not access Metal or the bundled resources.")
    }
    if args.contains("--verify-desktop-geometry") { try verifyDesktopGeometry(device: device); return }
    if args.contains("--verify-playback-power") { try verifyDesktopPlayback(device: device); return }
    let fromStudio = args.contains("--studio"), photo = args.contains("--photo")
    let snapshot = try SnapshotRequest.parse(args)
    let data = try readScene(fromStudio: fromStudio, limit: photo ? 4_016_384 : 16_384)
    if photo {
        guard let data else { throw RenderSetupError("Pass a photo scene.") }
        let renderer = try PhotoRenderer(device: device, resources: resources, data: data)
        if let snapshot { try renderer.writeSnapshot(snapshot); return }
        if args.contains("--verify") { try renderer.verify(); return }
        if args.contains("--benchmark") { try renderer.benchmark(); return }
        try playOnDesktop(device: device, renderer: renderer, fromStudio: fromStudio)
    } else {
        let settings = try data.map(FieldSettings.decode) ?? .preset
        if let style = settings.flatFieldStyle {
            let renderer = try FieldRenderer(device: device, resources: resources, settings: settings, style: style)
            if let snapshot { try renderer.writeSnapshot(snapshot); return }
            if args.contains("--verify") { try renderer.verify(); return }
            if args.contains("--benchmark") { try renderer.benchmark(); return }
            try playOnDesktop(device: device, renderer: renderer, fromStudio: fromStudio)
            return
        }
        let renderer = try DonutRenderer(device: device, resources: resources, settings: settings)
        if let snapshot { try renderer.writeSnapshot(snapshot); return }
        if args.contains("--verify") { try renderer.verify(); return }
        if args.contains("--benchmark") { try renderer.benchmark(); return }
        try playOnDesktop(device: device, renderer: renderer, fromStudio: fromStudio)
    }
}

do {
    try run()
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
