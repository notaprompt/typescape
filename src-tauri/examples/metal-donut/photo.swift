import AppKit
import ImageIO
import MetalKit
import UniformTypeIdentifiers

private struct PhotoSettings: Decodable {
    enum Motion: String, Decodable { case still, drift, breathe, growl, wingbeat }
    enum Treatment: String, Decodable { case dither, painted, ascii, creature }
    enum Charset: String, Decodable { case mixed, braille }
    enum ArtworkMotion: String, Decodable {
        case courtyardCat = "courtyard-cat"
        case atlasSpiral = "atlas-spiral"
        case toriiFlurry = "torii-flurry"
        case reefPulse = "reef-pulse"
        case delayLine = "delay-line"
    }

    let image: String
    let frames: [String]?
    let animation: Motion
    let palette: FieldSettings.Palette
    let density: Double
    let speed: Double
    let preserveAccent: Bool
    let renderMode: Treatment?
    let grain: Float?
    let glow: Float?
    let eyePoints: [[Float]]?
    let charset: Charset?
    let seed: UInt32?
    let framing: [Double]?
    let atmosphere: PhotoAtmosphereEffect?
    let wingRig: String?
    let artMotion: ArtworkMotion?

    var moving: Bool { animation != .still && speed > 0 }

    func imageSources() throws -> [PhotoSource] {
        let expressions = animation == .growl ? frames ?? [] : []
        let images = [image] + expressions
        guard animation != .growl || expressions.count == 2,
              animation != .wingbeat || wingRig == "luna",
              artMotion == nil || [.still, .drift, .breathe].contains(animation),
              artMotion != .atlasSpiral || [.dither, .painted].contains(renderMode ?? .dither),
              artMotion != .delayLine || (renderMode == .painted && palette == .original && grain == 0 &&
                                          (atmosphere ?? PhotoAtmosphereEffect.none) == PhotoAtmosphereEffect.none &&
                                          (eyePoints ?? []).isEmpty),
              artMotion != .reefPulse || ((renderMode == .painted && palette == .original && grain == 0 ||
                                           renderMode == .dither && palette == .ice) &&
                                           (atmosphere ?? PhotoAtmosphereEffect.none) == PhotoAtmosphereEffect.none &&
                                           (eyePoints ?? []).isEmpty),
              (40...320).contains(density), (0...2).contains(speed),
              images.reduce(0, { $0 + $1.utf8.count }) <= 4_000_000 else {
            throw RenderSetupError("Could not load the bounded photo scene or its expression frames.")
        }
        return try (moving ? images : [image]).map(Self.imageSource)
    }

    private static func imageSource(_ image: String) throws -> PhotoSource {
        let prefix = image.prefix(while: { $0 != "," })
        let allowed = ["data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"]
        let types = [UTType.png.identifier, UTType.jpeg.identifier, UTType.webP.identifier]
        guard let format = allowed.firstIndex(of: String(prefix)),
              let bytes = Data(base64Encoded: String(image.dropFirst(prefix.count + 1))),
              let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              (CGImageSourceGetType(source) as String?) == types[format],
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...8192).contains(width), (1...8192).contains(height), width * height <= 25_000_000 else {
            throw RenderSetupError("Could not decode a bounded PNG, JPEG, or WebP photo.")
        }
        // Retain current imports at full size and bound larger scene files.
        let areaScale = min(1, sqrt(8_294_400 / Double(width * height)))
        let edge = max(width, height)
        let directPNGEdge = format == 0 && isPlainRGBPNG(bytes) ? edge : nil
        return PhotoSource(image: source, limit: min(4096, max(1, Int(Double(edge) * areaScale))),
                           directPNGEdge: directPNGEdge)
    }

    // Keep ImageIO's thumbnail conversion for profiles, gamma, orientation,
    // palette and grayscale inputs. Those paths can produce different colors.
    private static func isPlainRGBPNG(_ bytes: Data) -> Bool {
        guard bytes.count >= 45, bytes[24] == 8, bytes[25] == 2 || bytes[25] == 6 else { return false }
        var offset = 33  // The signature and the IHDR chunk validated by ImageIO.
        while offset <= bytes.count - 12 {
            let length = bytes[offset..<offset+4].reduce(0) { $0 * 256 + Int($1) }
            guard length <= bytes.count - offset - 12 else { return false }
            let type = bytes[offset+4..<offset+8]
            if type.elementsEqual("IEND".utf8) { return length == 0 && offset == bytes.count - 12 }
            guard type.elementsEqual("IDAT".utf8) || type.elementsEqual("sRGB".utf8)
                    || type.elementsEqual("pHYs".utf8) else { return false }
            offset += length + 12
        }
        return false
    }
}

private struct PhotoSource {
    let image: CGImageSource
    let limit: Int
    let directPNGEdge: Int?
}

private struct PhotoPlate {
    let texture: MTLTexture
    let crop: PhotoCrop
    var colors: [SIMD4<Float>] = []
    var eyes: [SIMD2<Float>] = []
    var wingGeometry: SIMD4<Float> = .zero
}

private enum WingbeatPose {
    static let restingSide: SIMD4<Float> = [0.175, 0.34, 0, 0]
    private static let beats: [(Double, Double, Double, Double)] = [
        (1.10, 0.24, 0.44, 1), (1.82, 0.19, 0.43, 0.80),
        (3.45, 0.22, 0.52, 0.58), (5.48, 0.18, 0.42, 0.31),
    ]

    // Match the renderer's damped strokes, with a small delay on the right.
    static func side(at time: Double) -> SIMD4<Float> {
        let remainder = time.truncatingRemainder(dividingBy: 7.2)
        let phase = remainder < 0 ? remainder + 7.2 : remainder
        func pulse(_ peak: Double, _ attack: Double, _ release: Double) -> Double {
            let distance = phase < peak ? (peak - phase) / attack : (phase - peak) / release
            let x = max(0, 1 - distance)
            return x * x * (3 - 2 * x)
        }
        var fold = 0.0, rebound = 0.0
        for (peak, attack, release, strength) in beats {
            fold = max(fold, pulse(peak, attack, release) * strength)
            rebound = max(rebound, pulse(peak + 0.36, 0.13, 0.21) * strength)
        }
        let lift = fold - 0.28 * rebound
        return SIMD4(Float(0.175 - 0.044 * fold), Float(0.34 - 0.153 * fold),
                     Float(-0.027 * lift), Float(-0.086 * lift))
    }
}

private enum PortraitMotion {
    // Mirrored by PORTRAIT_TRACKS in the standalone browser renderer.
    static let tracks: [[[[Double]]]] = [
[

],
[
  [[0.49,0.5,0.34,0.65],[2.82,1.37,2.08,0.036,-0.046],[7.55,1.1,1.65,-0.026,0.033]],
  [[0.49,0.8,0.145,0.31],[3.1,1.08,1.81,0.027,-0.024],[7.86,0.79,1.42,-0.014,0.034]],
  [[0.273,0.145,0.14,0.32],[1.03,0.43,0.95,-0.048,0.057],[2.61,0.81,1.46,0.024,-0.051],[7.13,0.38,0.9,0.025,0.038]],
  [[0.722,0.16,0.14,0.33],[1.58,0.53,1.08,0.049,0.047],[3.08,0.76,1.12,-0.032,-0.042],[8.03,0.45,1.02,-0.041,0.052]],
  [[0.235,0.72,0.23,0.37],[3.46,0.96,1.78,-0.021,0.046],[8.22,0.73,1.0,0.024,-0.026]],
  [[0.763,0.68,0.22,0.4],[3.66,1.11,1.63,0.035,0.037],[8.44,0.98,1.05,-0.022,-0.019]]
],
[
  [[0.5,0.49,0.35,0.66],[2.86,1.63,2.15,-0.042,0.065],[7.44,1.16,2.17,0.029,-0.04]],
  [[0.505,0.832,0.22,0.32],[3.26,1.05,1.9,-0.022,0.049],[7.88,0.88,1.65,0.017,-0.044]],
  [[0.392,0.4,0.116,0.22],[2.16,0.86,1.62,-0.014,0.042],[7.19,0.85,1.17,0.009,-0.024]],
  [[0.62,0.394,0.115,0.22],[2.56,0.95,1.48,0.016,0.038],[7.55,0.79,1.25,-0.011,-0.018]],
  [[0.172,0.405,0.23,0.42],[3.72,1.43,1.97,-0.036,-0.048],[8.03,1.09,1.56,0.024,0.026]],
  [[0.835,0.44,0.2,0.4],[4.18,1.49,1.74,-0.041,0.058],[8.7,1.02,1.42,0.029,-0.023]]
],
[
  [[0.498,0.49,0.35,0.68],[1.12,0.72,0.8,-0.01,0.071],[2.81,0.69,1.28,0.02,-0.078],[4.62,0.68,1.08,-0.009,0.024]],
  [[0.5,0.74,0.2,0.31],[1.31,0.67,0.65,0.005,0.035],[2.89,0.67,1.17,0.012,-0.035],[4.75,0.77,0.9,-0.007,0.02]],
  [[0.267,0.19,0.155,0.37],[1.38,0.77,1.85,-0.047,0.075],[4.1,0.65,0.91,0.026,-0.046],[6.34,0.32,0.54,-0.02,0.03]],
  [[0.737,0.178,0.155,0.36],[1.62,0.76,1.7,0.042,0.074],[4.37,0.65,0.91,-0.021,-0.043],[6.57,0.38,0.6,0.016,0.024]],
  [[0.235,0.68,0.236,0.5],[1.95,1.27,1.07,-0.029,-0.061],[3.66,0.78,1.44,-0.015,0.044]],
  [[0.76,0.69,0.245,0.51],[2.14,1.32,1.12,0.033,-0.06],[3.82,0.77,1.34,0.018,0.041]]
]
]
    static func joints(_ rig: Int, _ seconds: Double) -> [SIMD4<Float>] {
        let period: Double = rig == 3 ? 8 : 11
        let phase = (seconds.truncatingRemainder(dividingBy: period) + period).truncatingRemainder(dividingBy: period)
        var result = [SIMD4<Float>]()
        for joint in tracks[rig] {
            var dx=0.0, dy=0.0
            for event in joint.dropFirst() {
                let u=1-abs(phase-event[0])/(phase<event[0] ? event[1] : event[2])
                if u>0 { let k=u*u*(3-2*u); dx+=event[3]*k; dy+=event[4]*k }
            }
            if dx != 0 || dy != 0 {
                let g=joint[0]
                result.append([Float(g[0]),Float(g[1]),Float(1/g[2]),Float(1/g[3])])
                result.append([Float(dx),Float(dy),0,0])
            }
        }
        return result
    }
}

private struct GrowlPose {
    private static let keys: [(time: Double, frame: Int)] = [
        (0, 0), (1.25, 0), (1.45, 1), (2, 1), (2.18, 2), (3.15, 2),
        (3.38, 1), (3.85, 1), (4.1, 0), (8, 0),
    ]
    private static let wolfKeys: [(time: Double, frame: Int)] = [
        (0,0), (0.94,0), (1.72,1), (2.02,1), (2.62,2), (3.16,2), (3.73,1), (4.05,1), (5.02,0), (8,0),
    ]
    static func wolfPressure(_ seconds: Double) -> Float {
        let phase = (seconds.truncatingRemainder(dividingBy: 8) + 8).truncatingRemainder(dividingBy: 8)
        func pulse(_ center: Double, _ span: Double) -> Double {
            let x = max(0, 1 - abs(phase-center)/span)
            return x*x*(3-2*x)
        }
        return Float(0.86*pulse(0.97,0.57)-0.53*pulse(2.34,0.29)+0.56*pulse(2.92,0.46)-0.30*pulse(4.35,0.43)+0.32*pulse(6.3,0.42))
    }
    static func lids(_ rig: Int, _ seconds: Double, _ side: Double) -> Float {
        let phase = (seconds.truncatingRemainder(dividingBy: 11) + 11).truncatingRemainder(dividingBy: 11)
        func blink(_ at: Double, _ attack: Double, _ release: Double) -> Double {
            let x=max(0,1-abs(phase-at)/(phase<at ? attack : release))
            return x*x*(3-2*x)
        }
        if rig == 1 {
            return Float(max(blink(1.48+0.035*side,0.14,0.28),0.67*blink(2.04+0.047*side,0.11,0.22),blink(7.68+0.04*side,0.22,0.43)))
        }
        return Float(max((side==0 ? 0.79 : 0.45)*blink(2.45+0.22*side,1.08,1.72),0.91*blink(7.36+0.065*side,0.25,0.56)))
    }
    static let rest = GrowlPose(from: 0, to: 0, mix: 0)

    let from: Int
    let to: Int
    let mix: Float
    var intensity: Float { (Float(from) * (1 - mix) + Float(to) * mix) / 2 }

    static func at(_ seconds: Double, wolf: Bool = false) -> GrowlPose {
        let keys = wolf ? wolfKeys : Self.keys
        let remainder = seconds.truncatingRemainder(dividingBy: 8)
        let phase = remainder < 0 ? remainder + 8 : remainder
        for index in 1..<keys.count where phase <= keys[index].time {
            let (start, from) = keys[index - 1]
            let (end, to) = keys[index]
            let progress = Float((phase - start) / (end - start))
            return GrowlPose(from: from, to: to, mix: progress * progress * (3 - 2 * progress))
        }
        return .rest
    }
}

private struct PhotoCrop {
    let scale: Double
    let size: SIMD2<Double>
    let topLeft: SIMD2<Double>
}

private struct AtlasSpiral {
    var geometry: SIMD4<Float> = .zero // center in height units, radius, drawable aspect
    var rotation: SIMD4<Float> = .zero // inner and outer inverse rotations

    static func at(_ time: Double, crop: PhotoCrop, aspect: Double) -> Self {
        // Match the browser's 10-second cycle and image-relative shell mask.
        let remainder = time.truncatingRemainder(dividingBy: 10)
        let phase = remainder < 0 ? remainder + 10 : remainder
        let angle = 0.31 * sin(phase * .pi / 5)
        guard abs(angle) >= 0.0001 else { return Self() }
        let center = crop.topLeft + crop.size * SIMD2(0.5915, 0.445)
        let outer = 0.27 * sin(phase * .pi / 5) + 0.073 * sin(phase * .pi / 2.5)
        return Self(geometry: [Float(center.x * aspect), Float(center.y), Float(crop.size.y * 0.245), Float(aspect)],
                    rotation: [Float(cos(angle + outer)), Float(sin(angle + outer)), Float(cos(outer)), Float(sin(outer))])
    }
}

private enum PhotoGlyphMode: UInt8 {
    case ascii, mixed, braille

    var samples: (Int, Int) {
        switch self {
        case .ascii: (3, 3)
        case .mixed: (4, 6)
        case .braille: (2, 4)
        }
    }
}

final class PhotoRenderer: NSObject, WallpaperRenderer {
    private static let coveredReleaseDelay: TimeInterval = 2
    private static let minimumReleasableBytes = 8 * 1024 * 1024

    var onFirstFrame: ((CAMetalDrawable) -> Void)?
    let clock = PlaybackClock()
    var shouldAnimate: Bool { moving }
    private var treatmentName: String {
        if glyphMode == .braille { return "Braille" }
        if treatment == .ascii { return "ASCII" }
        return treatment.rawValue.capitalized
    }

    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLRenderPipelineState
    private let atmosphere: PhotoAtmosphere?
    private let toriiWater: ToriiWater?
    private let courtyardCat: CourtyardCat?
    private let reef: LanternReef?
    private let delayLine: DelayLine?
    private let sources: [PhotoSource]
    private let treatment: PhotoSettings.Treatment
    private let portraitRig: Int
    private let wolfRig: Bool
    private let animation: PhotoSettings.Motion
    private let artworkMotion: PhotoSettings.ArtworkMotion?
    private let palette: FieldSettings.Palette
    private let density: Double
    private let speed: Double
    private let preserveAccent: Bool
    private let moving: Bool
    private let grain: Float
    private let glow: Float
    private let eyePoints: [SIMD2<Float>]
    private let noise: MTLTexture?
    private let glyphMode: PhotoGlyphMode?
    private let glyphAtlas: MTLTexture?
    private let matchPixels: [UInt8]
    private let seed: UInt32
    private let framing: SIMD3<Double>
    private var plates: [PhotoPlate] = []
    private var plateSize = CGSize.zero
    private var lastHeldFrame: Int?
    private var surfaceVisible = true
    private var coveredRelease: DispatchWorkItem?

    private var plateBytes: Int {
        plates.reduce(0) { $0 + ($1.texture.buffer?.length ?? $1.texture.allocatedSize) }
    }

    init(device: MTLDevice, resources: URL, data: Data) throws {
        let settings = try JSONDecoder().decode(PhotoSettings.self, from: data)
        sources = try settings.imageSources()
        let wolfHeaders = ["UklGRozkAQBXRUJQVlA4IIDkAQAQPgad", "UklGRtLvAQBXRUJQVlA4IMbvAQAQRQad", "UklGRizsAQBXRUJQVlA4ICDsAQBQSAad"]
        let originals = [settings.image] + (settings.frames ?? [])
        wolfRig = originals.count == 3 && zip(originals,wolfHeaders).allSatisfy { $0.hasPrefix("data:image/webp;base64," + $1) }
        if wolfRig || (settings.frames?.isEmpty != false && settings.image.hasPrefix("data:image/webp;base64," + wolfHeaders[0])) { portraitRig = 3 }
        else if settings.frames?.isEmpty != false && settings.image.hasPrefix("data:image/webp;base64,UklGRkyuBQBXRUJQVlA4IECuBQBw7hGd") { portraitRig = 1 }
        else if settings.frames?.isEmpty != false && settings.image.hasPrefix("data:image/webp;base64,UklGRmZ4BgBXRUJQVlA4IFp4BgBwNBOd") { portraitRig = 2 }
        else { portraitRig = 0 }
        treatment = settings.renderMode ?? .dither
        animation = settings.animation
        artworkMotion = settings.artMotion
        palette = settings.palette
        density = settings.density
        speed = settings.speed
        preserveAccent = settings.preserveAccent
        moving = settings.moving
        grain = min(1, max(0, settings.grain ?? 0.25))
        glow = min(1, max(0, settings.glow ?? 0.35))
        seed = settings.seed ?? 17
        if let frame = settings.framing, frame.count == 3, frame.allSatisfy(\.isFinite) {
            framing = [min(1, max(0, frame[0])), min(1, max(0, frame[1])), min(2.5, max(1, frame[2]))]
        } else {
            framing = [0.5, 0.5, 1]
        }
        let fragment: String
        switch treatment {
        case .dither: (glyphMode, fragment) = (nil, "wallpaper_photo")
        case .painted: (glyphMode, fragment) = (nil, "wallpaper_painted")
        case .ascii: (glyphMode, fragment) = (.ascii, "wallpaper_photo_glyph")
        case .creature:
            if settings.charset == .braille {
                (glyphMode, fragment) = (.braille, "wallpaper_photo_braille")
            } else {
                (glyphMode, fragment) = (.mixed, "wallpaper_photo_glyph")
            }
        }
        eyePoints = (settings.animation == .growl ? [] : settings.eyePoints ?? []).prefix(12).compactMap { point in
            guard point.count == 2, point.allSatisfy({ (0...1).contains($0) }) else { return nil }
            return SIMD2(point[0], point[1])
        }
        self.device = device
        guard let queue = device.makeCommandQueue() else { throw RenderSetupError("Could not create a Metal command queue.") }
        self.queue = queue
        let shader = try String(contentsOf: resources.appendingPathComponent("donut.metal"), encoding: .utf8)
        let library = try device.makeLibrary(source: shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "donut_fullscreen")
        descriptor.fragmentFunction = library.makeFunction(name: fragment)
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        let effect = settings.atmosphere ?? .none
        atmosphere = effect == .none ? nil : try PhotoAtmosphere(effect: effect, seed: seed,
            painted: treatment == .painted, torii: settings.artMotion == .toriiFlurry, device: device, library: library)
        toriiWater = settings.artMotion == .toriiFlurry && moving ? try ToriiWater(device: device, library: library, palette: palette) : nil
        courtyardCat = settings.artMotion == .courtyardCat && moving ? try CourtyardCat(device: device, library: library, palette: palette) : nil
        reef = settings.artMotion == .reefPulse && moving
            ? try LanternReef(device: device, library: library, painted: treatment == .painted) : nil
        delayLine = settings.artMotion == .delayLine ? try DelayLine(device: device, library: library) : nil
        if treatment == .painted {
            let active = grain > 0
            var tiles = [UInt8](repeating: 0, count: active ? 128 * 512 : 1)
            if active { typescape_photo_grain(&tiles) }
            noise = try Self.upload(device, pixels: tiles, format: .r8Unorm,
                                    width: active ? 128 : 1, height: active ? 512 : 1, channels: 1)
        } else {
            noise = nil
        }
        if glyphMode == .mixed || glyphMode == .ascii {
            let pixels = try rasterGlyphAtlas(Array(UInt16(32)...UInt16(126)), rows: 6)
            glyphAtlas = try Self.upload(device, pixels: pixels, format: .r8Unorm, width: 512, height: 288, channels: 1)
            matchPixels = glyphMode == .mixed ? pixels : []
        } else {
            glyphAtlas = nil
            matchPixels = []
        }
    }

    func receiveStudioMessage(_ line: String) {}

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        lastHeldFrame = nil
    }

    func setSurfaceVisible(_ visible: Bool) {
        guard visible != surfaceVisible else { return }
        surfaceVisible = visible
        if visible {
            lastHeldFrame = nil
            coveredRelease?.cancel()
            coveredRelease = nil
        } else {
            scheduleCoveredRelease()
        }
    }

    private func scheduleCoveredRelease() {
        guard !surfaceVisible, coveredRelease == nil, plateBytes >= Self.minimumReleasableBytes else { return }
        let release = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.coveredRelease = nil
            guard !self.surfaceVisible else { return }
            // Leave the presented drawable intact. Metal keeps any in-flight
            // textures alive until its command buffers finish with them.
            self.plates.removeAll(keepingCapacity: true)
            self.plateSize = .zero
        }
        coveredRelease = release
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.coveredReleaseDelay, execute: release)
    }

    private func decode(_ source: PhotoSource, maxEdge: Int) throws -> CGImage {
        // A same-size thumbnail duplicates the full PNG bitmap before the
        // cropped Metal texture is drawn. Let Core Graphics decode it on draw.
        if let edge = source.directPNGEdge, edge <= maxEdge,
           let image = CGImageSourceCreateImageAtIndex(source.image, 0, [kCGImageSourceShouldCache: false] as CFDictionary) {
            return image
        }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
            kCGImageSourceShouldCacheImmediately: true,
        ] as CFDictionary
        guard let image = CGImageSourceCreateThumbnailAtIndex(source.image, 0, options) else {
            throw RenderSetupError("Could not decode the photo pixels.")
        }
        return image
    }

    private func crop(_ image: CGImage, width: Int, height: Int) -> PhotoCrop {
        let scale = max(Double(width) / Double(image.width), Double(height) / Double(image.height)) * framing.z
        let size = SIMD2(Double(image.width) / Double(width), Double(image.height) / Double(height)) * scale
        return PhotoCrop(scale: scale, size: size, topLeft: (1 - size) * SIMD2(framing.x, framing.y))
    }

    private func wingGeometry(_ crop: PhotoCrop) -> SIMD4<Float> {
        guard animation == .wingbeat else { return .zero }
        return SIMD4(Float(crop.topLeft.x + crop.size.x * 0.5), Float(crop.size.x), Float(crop.size.y), 1)
    }

    private func drawBitmap(_ image: CGImage, crop: PhotoCrop, cols: Int, rows: Int,
                            opaque: Bool, into pixels: UnsafeMutableRawPointer, bytesPerRow: Int) throws {
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { throw RenderSetupError("The sRGB color space is unavailable.") }
        guard let context = CGContext(data: pixels, width: cols, height: rows, bitsPerComponent: 8,
                                      bytesPerRow: bytesPerRow, space: colorSpace,
                                      bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw RenderSetupError("Could not prepare the photo bitmap.")
        }
        if opaque {
            let paper: (CGFloat, CGFloat) = glyphMode == nil ? (7, 9) : (6, 7)
            context.setFillColor(red: 5 / 255, green: paper.0 / 255, blue: paper.1 / 255, alpha: 1)
            context.fill(CGRect(x: 0, y: 0, width: cols, height: rows))
        } else {
            context.setBlendMode(.copy)
        }
        let drawWidth = crop.size.x * Double(cols), drawHeight = crop.size.y * Double(rows)
        // Scene coordinates start at the top left. Core Graphics draws from
        // the bottom left, so its y offset measures the bottom crop edge.
        let bottom = (1 - crop.size.y - crop.topLeft.y) * Double(rows)
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: crop.topLeft.x * Double(cols), y: bottom,
                                       width: drawWidth, height: drawHeight))
    }

    private func bitmap(_ image: CGImage, crop: PhotoCrop, cols: Int, rows: Int, opaque: Bool) throws -> [UInt8] {
        var rgba = [UInt8](repeating: 0, count: cols * rows * 4)
        try rgba.withUnsafeMutableBytes { bytes in
            try drawBitmap(image, crop: crop, cols: cols, rows: rows, opaque: opaque,
                           into: bytes.baseAddress!, bytesPerRow: cols * 4)
        }
        return rgba
    }

    private static func upload(_ device: MTLDevice, pixels: [UInt8], format: MTLPixelFormat,
                               width: Int, height: Int, channels: Int) throws -> MTLTexture {
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
        desc.storageMode = device.hasUnifiedMemory ? .shared : .managed
        desc.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: desc) else { throw RenderSetupError("Could not allocate the photo texture.") }
        pixels.withUnsafeBytes { bytes in
            texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0,
                            withBytes: bytes.baseAddress!, bytesPerRow: width * channels)
        }
        return texture
    }

    private var neutralPrint: Bool { palette == .mono && !preserveAccent }

    private func makeDitherPlate(_ source: PhotoSource, width: Int, height: Int) throws -> PhotoPlate {
        let aspect = Double(width) / Double(height)
        var cols = Int((density * 2).rounded())
        var rows = max(1, Int((Double(cols) / aspect).rounded()))
        if rows > 640 {
            cols = max(1, Int((Double(cols) * 640 / Double(rows)).rounded()))
            rows = 640
        }
        let image = try decode(source, maxEdge: 2048)
        let crop = crop(image, width: width, height: height)
        let rgba = try bitmap(image, crop: crop, cols: cols, rows: rows, opaque: true)

        var indices = [UInt8](repeating: 0, count: cols * rows)
        var rgb = [UInt8](repeating: 0, count: 15)
        let neutralInks: [SIMD4<Float>] = [[7,7,7,255], [56,56,56,255], [141,141,141,255], [237,237,237,255]]
        for (index, color) in (neutralPrint ? neutralInks : palette.ditherColors).enumerated() {
            rgb[index * 3] = UInt8(color.x)
            rgb[index * 3 + 1] = UInt8(color.y)
            rgb[index * 3 + 2] = UInt8(color.z)
        }
        guard typescape_photo_dither(rgba, &indices, cols, rows, &rgb, palette == .original, preserveAccent) else {
            throw RenderSetupError("Could not create the Dither palette indices.")
        }
        let texture = try Self.upload(device, pixels: indices, format: .r8Uint, width: cols, height: rows, channels: 1)
        let colors = stride(from: 0, to: rgb.count, by: 3).map { i -> SIMD4<Float> in
            let red = Float(rgb[i]), green = Float(rgb[i + 1]), blue = Float(rgb[i + 2])
            return SIMD4(red, green, blue, 255) / 255
        }
        return PhotoPlate(texture: texture, crop: crop, colors: colors, wingGeometry: wingGeometry(crop))
    }

    private func makeGlyphPlate(_ mode: PhotoGlyphMode, source: PhotoSource, width: Int, height: Int) throws -> PhotoPlate {
        var cols = Int(density.rounded())
        var rows = max(12, Int((Double(height) * Double(cols) / (Double(width) * 1.58)).rounded()))
        if rows > 512 {
            cols = max(1, Int((Double(cols) * 512 / Double(rows)).rounded()))
            rows = 512
        }
        let (sampleWidth, sampleHeight) = mode.samples
        let image = try decode(source, maxEdge: 2048)
        let crop = crop(image, width: width, height: height)
        let samples = try bitmap(image, crop: crop,
                                cols: cols * sampleWidth, rows: rows * sampleHeight, opaque: true)
        let high = paintedColors().1
        let tint = palette == .original ? [] : [high.x, high.y, high.z].map { UInt8(($0 * 255).rounded()) }
        var cells = [UInt8](repeating: 0, count: cols * rows * 4)
        guard typescape_photo_glyphs(samples, &cells, cols, rows, matchPixels.isEmpty ? nil : matchPixels,
                                    tint.isEmpty ? nil : tint, mode.rawValue, seed, preserveAccent, glow) else {
            throw RenderSetupError("Could not prepare the photo glyph cells.")
        }
        let texture = try Self.upload(device, pixels: cells, format: .rgba8Unorm, width: cols, height: rows, channels: 4)
        return PhotoPlate(texture: texture, crop: crop, wingGeometry: wingGeometry(crop))
    }

    private func makePaintedPlate(_ source: PhotoSource, width: Int, height: Int) throws -> PhotoPlate {
        let image = try decode(source, maxEdge: source.limit)
        let crop = crop(image, width: width, height: height)
        // Cache only the visible part of the photo at the smaller of source
        // and drawable resolution. Zooming inward never needs hidden pixels.
        let scale = min(1, 1 / crop.scale)
        let cols = max(1, Int((Double(width) * scale).rounded()))
        let rows = max(1, Int((Double(height) * scale).rounded()))
        let texture: MTLTexture
        if let shared = try sharedPaintedTexture(image, crop: crop, cols: cols, rows: rows) {
            texture = shared
        } else {
            let rgba = try bitmap(image, crop: crop, cols: cols, rows: rows, opaque: false)
            texture = try Self.upload(device, pixels: rgba, format: .rgba8Unorm, width: cols, height: rows, channels: 4)
        }
        let shape = SIMD2(Float(crop.size.x), Float(crop.size.y))
        let origin = SIMD2(Float(crop.topLeft.x), Float(crop.topLeft.y))
        return PhotoPlate(texture: texture, crop: crop, eyes: eyePoints.map { $0 * shape + origin }, wingGeometry: wingGeometry(crop))
    }

    private func makePlate(_ source: PhotoSource, width: Int, height: Int) throws -> PhotoPlate {
        try autoreleasepool {
            if let glyphMode { return try makeGlyphPlate(glyphMode, source: source, width: width, height: height) }
            if treatment == .painted { return try makePaintedPlate(source, width: width, height: height) }
            return try makeDitherPlate(source, width: width, height: height)
        }
    }

    private func preparePlates(width: Int, height: Int) throws {
        let size = CGSize(width: width, height: height)
        if plateSize == size { return }
        plates.removeAll(keepingCapacity: true)
        // Decode only one source at a time. Only the cropped texture or
        // compact glyph cells outlive each iteration.
        for source in sources {
            plates.append(try makePlate(source, width: width, height: height))
        }
        plateSize = size
    }

    private func sharedPaintedTexture(_ image: CGImage, crop: PhotoCrop, cols: Int, rows: Int) throws -> MTLTexture? {
        guard device.hasUnifiedMemory else { return nil }
        let alignment = device.minimumLinearTextureAlignment(for: .rgba8Unorm)
        guard alignment > 0 else { return nil }
        let rowBytes = (cols * 4 + alignment - 1) / alignment * alignment
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: cols, height: rows, mipmapped: false)
        desc.storageMode = .shared
        desc.usage = .shaderRead
        guard let buffer = device.makeBuffer(length: rowBytes * rows, options: .storageModeShared),
              let texture = buffer.makeTexture(descriptor: desc, offset: 0, bytesPerRow: rowBytes) else { return nil }
        // Core Graphics writes directly into the immutable Metal texture's
        // buffer before the first command reads it.
        try drawBitmap(image, crop: crop, cols: cols, rows: rows, opaque: false,
                       into: buffer.contents(), bytesPerRow: rowBytes)
        return texture
    }

    private func paintedColors() -> (SIMD4<Float>, SIMD4<Float>) {
        let low: SIMD4<Float>, high: SIMD4<Float>
        switch palette {
        case .miami, .original: (low, high) = ([7, 11, 25, 255], [116, 229, 228, 255])
        case .mint: (low, high) = ([6, 19, 17, 255], [200, 244, 181, 255])
        case .amber: (low, high) = ([22, 14, 11, 255], [255, 225, 165, 255])
        case .ice: (low, high) = ([7, 15, 28, 255], [211, 239, 255, 255])
        case .mono where neutralPrint: (low, high) = ([11, 11, 11, 255], [242, 242, 242, 255])
        case .mono: (low, high) = ([8, 11, 14, 255], [233, 244, 241, 255])
        }
        return (low / 255, high / 255)
    }

    private func encode(into pass: MTLRenderPassDescriptor, on command: MTLCommandBuffer, phase: Double,
                        animate: Bool, backingScale: Double, snapshot: SnapshotRequest? = nil) throws {
        guard let surface = pass.colorAttachments[0].texture else { throw RenderSetupError("The display surface is unavailable.") }
        // The studio's component frequencies share a 200π period. Reduce the
        // phase before converting to floats to keep long sessions stable.
        let time = Float(phase.truncatingRemainder(dividingBy: 200 * .pi))
        let growl = animate && animation == .growl
        let portrait = animate && animation == .breathe && artworkMotion == nil && portraitRig != 0
        let lids: SIMD2<Float> = portrait && portraitRig != 3 ? [GrowlPose.lids(portraitRig,phase,0),GrowlPose.lids(portraitRig,phase,1)] : .zero
        let wolf = growl && wolfRig
        let expressionPhase = phase + (snapshot?.growlOffset ?? 0)
        let pose = growl ? GrowlPose.at(expressionPhase, wolf: wolf) : .rest
        let blend: Float = pose.from == pose.to ? 0 : pose.mix
        let from, to: PhotoPlate
        if snapshot != nil {
            // A still only needs the frames that contribute to this pose.
            let first = blend == 1 ? pose.to : pose.from
            from = try makePlate(sources[first], width: surface.width, height: surface.height)
            to = blend > 0 && blend < 1
                ? try makePlate(sources[pose.to], width: surface.width, height: surface.height)
                : from
        } else {
            try preparePlates(width: surface.width, height: surface.height)
            from = plates[pose.from]
            to = plates[pose.to]
        }
        guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else {
            throw RenderSetupError("Could not encode the photo frame.")
        }
        let breathe = animate && artworkMotion == nil && !wolf && !portrait && (animation == .breathe || growl)
        let drift = animate && artworkMotion == nil && animation == .drift
        let wave = breathe ? sin(time * 1.4) : 0
        let tension = wolf ? 0 : pose.intensity * (0.00055 * sin(time * 7.2) + 0.00025 * sin(time * 11.3))
        let x = drift ? sin(time * 0.25) * 0.004 : tension
        let y = drift ? sin(time * 0.19) * 0.003 : wave * 0.0015
        let wingbeat = animate && animation == .wingbeat
        let zoom: Float = animate && !wolf && !portrait && !wingbeat && artworkMotion == nil ? 1.014 + wave * 0.004 + pose.intensity * 0.008 : 1
        let motion = SIMD4<Float>(x, y, zoom, time)
        let bend: Float = breathe ? 1 : 0
        let size = SIMD2(Float(Double(surface.width) / backingScale), Float(Double(surface.height) / backingScale))
        let uniforms: [SIMD4<Float>]
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(from.texture, index: 0)
        encoder.setFragmentTexture(to.texture, index: 2)
        var wolfUniforms = [SIMD4<Float>.zero, .zero]
        var rest = from
        if wolf {
            if snapshot == nil { rest = plates[0] }
            else if (blend == 1 ? pose.to : pose.from) != 0 {
                rest = pose.to == 0 && blend > 0 && blend < 1 ? to : try makePlate(sources[0], width: surface.width, height: surface.height)
            }
            let crop = rest.crop
            wolfUniforms = [
                [Float(crop.topLeft.x),Float(crop.topLeft.y),Float(crop.size.x),Float(crop.size.y)],
                [Float(pose.from),Float(pose.to),blend,GrowlPose.wolfPressure(expressionPhase)],
            ]
        }
        if portrait && portraitRig != 3 {
            let crop=from.crop
            wolfUniforms = [[Float(crop.topLeft.x),Float(crop.topLeft.y),Float(crop.size.x),Float(crop.size.y)],
                            [-Float(portraitRig),lids.x,lids.y,0]]
        }
        var body = [SIMD4<Float>.zero, .zero]
        if portrait || wolf {
            let joints = PortraitMotion.joints(portraitRig, wolf ? expressionPhase : phase)
            let crop = from.crop
            body = [[Float(crop.topLeft.x), Float(crop.topLeft.y), Float(crop.size.x), Float(crop.size.y)],
                    [Float(joints.count / 2),0,0,0]] + joints
        }
        body.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 5) }
        encoder.setFragmentTexture(rest.texture, index: 3)
        wolfUniforms.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 4) }
        let wings: [SIMD4<Float>] = wingbeat
            ? [from.wingGeometry, WingbeatPose.side(at: phase), WingbeatPose.side(at: phase - 0.064)]
            : [.zero, .zero, .zero]
        wings.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 2) }
        if glyphMode == nil {
            let aspect = Double(surface.width) / Double(surface.height)
            var spiral = animate && artworkMotion == .atlasSpiral ? AtlasSpiral.at(phase, crop: from.crop, aspect: aspect) : AtlasSpiral()
            encoder.setFragmentBytes(&spiral, length: MemoryLayout<AtlasSpiral>.stride, index: 3)
        }
        if let noise {
            let (low, high) = paintedColors()
            let grainTile = animate ? Float(Self.grainTile(at: phase)) : 0
            let points = glow > 0 ? from.eyes : []
            uniforms = [motion, [bend, palette != .original ? 1 : 0, preserveAccent ? 1 : 0, glow * 0.55 * (1-0.95*max(lids.x,lids.y))],
                        [size.x, size.y, Float(points.count), grain * 0.28], [grainTile, blend, 0, 0], low, high]
            encoder.setFragmentTexture(noise, index: 1)
            if points.isEmpty {
                var zero = SIMD2<Float>.zero
                encoder.setFragmentBytes(&zero, length: MemoryLayout<SIMD2<Float>>.stride, index: 1)
            } else {
                points.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) }
            }
        } else if glyphMode != nil {
            uniforms = [motion, [bend, blend, neutralPrint ? 1 : 0, glyphMode == .ascii ? 0.29 : 0]]
            if let glyphAtlas { encoder.setFragmentTexture(glyphAtlas, index: 1) }
        } else {
            uniforms = [motion, [bend, blend, palette == .original && !preserveAccent ? 1 : 0, 0]] + from.colors + to.colors + rest.colors
        }
        uniforms.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        if animate {
            toriiWater?.encode(encoder, time: phase, origin: from.crop.topLeft, crop: from.crop.size)
            reef?.encode(encoder, time: phase, width: surface.width, height: surface.height,
                         origin: from.crop.topLeft, crop: from.crop.size, plate: from.texture, colors: from.colors)
            courtyardCat?.encode(encoder, time: phase, surface: [Double(surface.width), Double(surface.height)],
                                 cropOrigin: from.crop.topLeft, cropSize: from.crop.size)
        }
        delayLine?.encode(encoder, time: animate ? phase : 0, origin: from.crop.topLeft, crop: from.crop.size)
        atmosphere?.encode(encoder, time: moving ? phase : 0, size: size, cropOrigin: from.crop.topLeft, cropSize: from.crop.size)
        encoder.endEncoding()
    }

    private static func grainTile(at phase: Double) -> Int {
        Int(abs(floor(phase * 7)).truncatingRemainder(dividingBy: 4))
    }

    // Only these authored poses have intervals with a completely stationary subject.
    // A painted grain tile can still change on its own clock during those intervals.
    private func heldFrame(at phase: Double) -> Int? {
        guard moving, atmosphere == nil else { return nil }
        if courtyardCat != nil {
            guard !CourtyardCat.isCrossing(at: phase) else { return nil }
        } else if animation == .wingbeat {
            guard WingbeatPose.side(at: phase) == WingbeatPose.restingSide,
                  WingbeatPose.side(at: phase - 0.064) == WingbeatPose.restingSide else { return nil }
        } else if animation == .breathe && artworkMotion == nil && portraitRig != 0 {
            guard PortraitMotion.joints(portraitRig, phase).isEmpty else { return nil }
            if portraitRig != 3 && (GrowlPose.lids(portraitRig, phase, 0) != 0 ||
                                    GrowlPose.lids(portraitRig, phase, 1) != 0) { return nil }
        } else {
            return nil
        }
        return treatment == .painted && grain > 0 ? Self.grainTile(at: phase) : 0
    }

    func draw(in view: MTKView) {
        let now = ProcessInfo.processInfo.systemUptime
        let elapsed = clock.elapsed(at: now)
        let phase = elapsed * speed
        let animate = moving && (clock.isRunning || elapsed > 0)
        let held = heldFrame(at: phase)
        if let held, held == lastHeldFrame, clock.isRunning, onFirstFrame == nil, plateSize == view.drawableSize { return }
        guard let pass = view.currentRenderPassDescriptor, let drawable = view.currentDrawable,
              let command = queue.makeCommandBuffer() else { return }
        do {
            let size = CGSize(width: drawable.texture.width, height: drawable.texture.height)
            let rebuilding = clock.isRunning && plateSize != size
            if rebuilding { clock.setRunning(false, at: now) }
            defer {
                if rebuilding { clock.setRunning(true, at: ProcessInfo.processInfo.systemUptime) }
            }
            try encode(into: pass, on: command, phase: phase,
                       animate: animate,
                       backingScale: Double(view.window?.backingScaleFactor ?? 1))
        } catch {
            // During startup the parent can switch to the browser renderer.
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            NSApplication.shared.terminate(nil)
            return
        }
        submit(command, to: drawable)
        lastHeldFrame = animate ? held : nil
        scheduleCoveredRelease()
    }

    func writeSnapshot(_ request: SnapshotRequest) throws {
        try writeSnapshotPNG(request, device: device, queue: queue) { pass, command in
            try encode(into: pass, on: command, phase: moving ? request.phase : 0,
                       animate: moving, backingScale: request.backingScale, snapshot: request)
            return true
        }
    }

    private func testSurface(storage: MTLStorageMode, width: Int = 3456, height: Int = 2234) throws -> MTLTexture {
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        desc.storageMode = storage
        desc.usage = .renderTarget
        guard let texture = device.makeTexture(descriptor: desc) else { throw RenderSetupError("Could not allocate a test surface.") }
        return texture
    }

    private func testFrame(_ texture: MTLTexture, at seconds: Double) throws {
        try autoreleasepool {
            let pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = texture
            pass.colorAttachments[0].loadAction = .dontCare
            pass.colorAttachments[0].storeAction = .store
            guard let command = queue.makeCommandBuffer() else { throw RenderSetupError("Could not create a test command.") }
            try encode(into: pass, on: command, phase: seconds * speed, animate: moving, backingScale: 2)
            command.commit()
            command.waitUntilCompleted()
            if let error = command.error { throw error }
        }
    }

    private func verifyHeldPortraitFrames() throws {
        guard moving, artworkMotion == nil,
              animation == .wingbeat || (animation == .breathe && portraitRig != 0) else { return }
        if atmosphere != nil {
            guard heldFrame(at: 0) == nil else { throw RenderSetupError("The atmosphere must keep drawing during a held pose.") }
            return
        }
        let texture = try testSurface(storage: .shared, width: 384, height: 248)
        let bounds = MTLRegionMake2D(0, 0, texture.width, texture.height)
        let total = animation == .wingbeat ? 216 : 330
        var previous = [UInt32](repeating: 0, count: texture.width * texture.height)
        var current = previous
        var last: Int?
        var skipped = 0, movingSteps = 0
        // Render even the proposed holds here. Compare actual Metal pixels over every
        // sampled step, including both eyelids, the delayed wing and painted grain.
        for i in 0..<total {
            let seconds = Double(i) / (30 * speed)
            let phase = seconds * speed
            try testFrame(texture, at: seconds)
            current.withUnsafeMutableBytes {
                texture.getBytes($0.baseAddress!, bytesPerRow: texture.width * 4, from: bounds, mipmapLevel: 0)
            }
            let held = heldFrame(at: phase)
            if let held, held == last {
                guard current == previous else { throw RenderSetupError("A held photo frame discarded a visible change.") }
                skipped += 1
            }
            if held == nil { movingSteps += 1 }
            swap(&current, &previous)
            last = held
        }
        guard skipped > 0, movingSteps > 0 else { throw RenderSetupError("The photo loop must include both held and moving poses.") }
        print("Held \(skipped) of \(total) authored frame steps with byte-identical Metal pixels.")
    }

    func verify() throws {
        func check(_ texture: MTLTexture, at seconds: Double) throws -> (UInt64, [UInt32], [UInt32], Int?) {
            try testFrame(texture, at: seconds)
            let legal = Set(plates.flatMap(\.colors).map { color in
                UInt32((color.z * 255).rounded()) | UInt32((color.y * 255).rounded()) << 8
                  | UInt32((color.x * 255).rounded()) << 16 | 0xff00_0000
            })
            let width = texture.width, height = texture.height
            var pixels = [UInt32](repeating: 0, count: width * height)
            pixels.withUnsafeMutableBytes { bytes in
                texture.getBytes(bytes.baseAddress!, bytesPerRow: width * 4,
                                 from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
            }
            let covered = treatment != .dither || atmosphere != nil || plates.count > 1 || artworkMotion != nil
                ? pixels.allSatisfy { $0 >> 24 == 255 }
                : pixels.allSatisfy { pixel in
                    if palette == .original && !preserveAccent {
                        return pixel >> 24 == 255 && [0, 8, 16].allSatisfy { ((pixel >> $0) & 255) % 51 == 0 }
                    }
                    return legal.contains(pixel)
                }
            guard covered else {
                throw RenderSetupError("Photo output failed opacity or palette verification.")
            }
            let checksum = pixels.reduce(UInt64(0)) { ($0 &* 31) &+ UInt64($1) }
            let center = height / 2 * width + width / 2
            let inkCount = glyphMode.map { _ in pixels.reduce(0) { $0 + ($1 == 0xff05_0607 ? 0 : 1) } }
            return (checksum, [pixels[0], pixels[width - 1], pixels[pixels.count - width], pixels[pixels.count - 1]],
                    Array(pixels[center..<center + 2]), inkCount)
        }
        let texture = try testSurface(storage: .shared)
        let (first, corners, center, inkCount) = try check(texture, at: 0)
        let (advanced, _, _, _) = try check(texture, at: 3)
        guard let plate = plates.first?.texture, treatment == .painted || (plate.width <= 640 && plate.height <= 640), moving || first == advanced else {
            throw RenderSetupError("The photo grid or still playback failed verification.")
        }
        let textureLabel = glyphMode != nil ? "glyph cell texture" : treatment == .painted ? "RGBA texture" : "index texture"
        let bytes = plate.width * plate.height * (treatment == .dither ? 1 : 4)
        func hex(_ values: [UInt32]) -> String { values.map { String(format: "%08x", $0) }.joined(separator: ", ") }
        print("Native \(treatmentName) photo at \(texture.width) × \(texture.height), \(plate.width) × \(plate.height) \(textureLabel) (\(bytes) bytes), motion changed pixels: \(first != advanced), corners: \(hex(corners)).")
        if treatment == .painted { print("Center pixels: \(hex(center)), frame checksum: \(first).") }
        if let inkCount { print("Inked pixels: \(inkCount), frame checksum: \(first).") }
        if let atmosphere { print("Atmosphere: \(atmosphere.effect.rawValue), checksums at 0 s and 3 s: \(first), \(advanced).") }
        if courtyardCat != nil && moving && atmosphere == nil {
            let (walking, _, _, _) = try check(texture, at: 3 / speed)
            let (empty, _, _, _) = try check(texture, at: 19 / speed)
            let (loop, _, _, _) = try check(texture, at: 27 / speed)
            guard walking != first, empty == first, walking == loop else {
                throw RenderSetupError("Cypress Court did not hold its quiet frame and repeat its crossing.")
            }
            print("Cypress Court holds the quiet frame and repeats the crossing after 24 scene seconds.")
        }
        if artworkMotion == .atlasSpiral && moving && atmosphere == nil && (treatment == .dither || grain == 0) {
            let (forward, _, _, _) = try check(texture, at: 2.5 / speed)
            let (backward, _, _, _) = try check(texture, at: 7.5 / speed)
            let (loop, _, _, _) = try check(texture, at: 10 / speed)
            let (repeatForward, _, _, _) = try check(texture, at: 12.5 / speed)
            guard forward != first, backward != first, forward != backward, loop == first, repeatForward == forward else {
                throw RenderSetupError("Tide Atlas did not repeat the two directions of its spiral.")
            }
            print("Tide Atlas rotates in both directions and repeats after 10 scene seconds.")
        }
        if artworkMotion == .reefPulse && moving {
            let (lit, _, _, _) = try check(texture, at: 2.5 / speed)
            let (receding, _, _, _) = try check(texture, at: 6.8 / speed)
            let (loop, _, _, _) = try check(texture, at: 10 / speed)
            let (repeatLit, _, _, _) = try check(texture, at: 12.5 / speed)
            guard lit != first, receding != first, lit != receding, loop == first, repeatLit == lit else {
                throw RenderSetupError("Lantern Reef failed its timed curl and light sequence.")
            }
            print("Lantern Reef repeats its arm curls and traveling light after 10 scene seconds.")
        }
        if artworkMotion == .delayLine && moving {
            let (lamp, _, _, _) = try check(texture, at: 14.25 / speed)
            let (sweep, _, _, _) = try check(texture, at: 7.25 / speed)
            let (repeatLamp, _, _, _) = try check(texture, at: 34.25 / speed)
            let (loop, _, _, _) = try check(texture, at: 20 / speed)
            guard lamp != first, sweep != first, lamp != sweep, repeatLamp == lamp, loop == first else {
                throw RenderSetupError("Delay Line failed to advance and repeat its sweep and lamp.")
            }
            print("Delay Line repeats its three sweeps and lamp after 20 scene seconds.")
        }
        if animation == .growl {
            print("Growl prepared \(plates.count) texture(s), \(plateBytes) allocated bytes.")
            if moving {
                for phase in [0.0, 1.35, 1.7, 2.09, 2.6, 5.0, 8.0] {
                    let (signature, _, center, _) = try check(texture, at: phase / speed)
                    print("Growl at \(phase) scene seconds: \(hex(center)), checksum \(signature).")
                }
            }
        }
        if plateBytes >= Self.minimumReleasableBytes {
            setSurfaceVisible(false)
            setSurfaceVisible(true)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: Self.coveredReleaseDelay + 0.10))
            guard !plates.isEmpty else {
                throw RenderSetupError("A brief cover dropped the photo textures.")
            }
            setSurfaceVisible(false)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: Self.coveredReleaseDelay + 0.10))
            guard plates.isEmpty else {
                throw RenderSetupError("Covered playback kept the photo textures.")
            }
            setSurfaceVisible(true)
            let began = ProcessInfo.processInfo.systemUptime
            let (restored, _, _, _) = try check(texture, at: 3)
            guard restored == advanced else {
                throw RenderSetupError("Rebuilding dropped photo textures changed the frame.")
            }
            let elapsed = (ProcessInfo.processInfo.systemUptime - began) * 1_000
            print(String(format: "Covered photo textures released and rebuilt at the same phase and pixels in %.1f ms including checksum verification.", elapsed))
        }
        try verifyHeldPortraitFrames()
    }

    func benchmark() throws {
        let texture = try testSurface(storage: .private)
        for i in 0..<10 { try testFrame(texture, at: Double(i) / 30) }
        let clock = ProcessInfo.processInfo
        var timings: [Double] = []
        for i in 0..<120 {
            let start = clock.systemUptime
            try testFrame(texture, at: Double(i) / 30)
            timings.append((clock.systemUptime - start) * 1000)
        }
        timings.sort()
        print(String(format: "120 %@ photo frames at %d × %d, encode + GPU completion, median %.2f ms / p95 %.2f ms",
                     treatmentName, texture.width, texture.height, timings[60], timings[113]))
    }
}
