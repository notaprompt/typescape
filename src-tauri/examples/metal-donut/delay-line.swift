import Foundation
import Metal

/// Each revolution samples three targets. The phosphor retains their earlier
/// positions, so the marks travel only when the receiver samples them again.
final class DelayLine {
    private struct Mark {
        let shape: SIMD4<Float>
        let style: SIMD4<Float>
    }

    private struct Contact {
        let track: Int
        let range, bearing, span, hit: Double
    }

    private struct Clutter {
        let range, bearing, span, gain: Double
    }

    private static let period = 20.0
    private static let revolution = period / 3
    private static let rate = 2 * Double.pi / revolution
    private static let start = -0.63

    private static func wrap(_ value: Double, _ cycle: Double) -> Double {
        value - floor(value / cycle) * cycle
    }

    private static let contacts: [Contact] = {
        let tracks: [[SIMD2<Double>]] = [
            [[0.49, -0.64], [0.42, -0.39], [0.51, -0.25]],
            [[-0.47, 0.32], [-0.60, 0.23], [-0.56, 0.46]],
            [[0.12, 0.48], [0.23, 0.58], [0.32, 0.51]],
        ]
        let spans = [0.079, 0.053, 0.043]
        return tracks.enumerated().flatMap { track, points in
            points.enumerated().map { turn, point in
                let bearing = atan2(point.y, point.x)
                let hit = wrap(Double(turn) * revolution + (bearing - start) / rate, period)
                return Contact(track: track, range: hypot(point.x, point.y), bearing: bearing, span: spans[track], hit: hit)
            }
        }
    }()

    private static let clutter: [Clutter] = (0..<29).map { index in
        let i = Double(index)
        return Clutter(range: 0.77 + 0.042 * sin(i * 0.42) + 0.018 * sin(i * 1.87),
                       bearing: 2.46 + i * 0.035 + 0.009 * sin(i * 2.4),
                       span: 0.009 + 0.015 * pow(cos(i * 0.78), 2),
                       gain: 0.22 + 0.16 * pow(sin(i * 1.73), 2))
    }

    private let pipeline: MTLRenderPipelineState
    private var marks: [Mark] = []

    init(device: MTLDevice, library: MTLLibrary) throws {
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "delay_line_vertex")
        descriptor.fragmentFunction = library.makeFunction(name: "delay_line_light")
        let color = descriptor.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm
        color.isBlendingEnabled = true
        color.sourceRGBBlendFactor = .one
        color.destinationRGBBlendFactor = .oneMinusSourceColor
        color.sourceAlphaBlendFactor = .zero
        color.destinationAlphaBlendFactor = .one
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        marks.reserveCapacity(73) // beam + clutter + at most 42 echo strokes + panel lamp
    }

    private func arc(_ range: Double, _ bearing: Double, _ span: Double,
                     _ width: Double, _ opacity: Double, hot: Bool = false) {
        marks.append(Mark(shape: [Float(range), Float(bearing), Float(span), Float(width)],
                          style: [1, Float(opacity), hot ? 1 : 0, 0]))
    }

    func encode(_ encoder: MTLRenderCommandEncoder, time: Double, origin: SIMD2<Double>, crop: SIMD2<Double>) {
        let phase = Self.wrap(time, Self.period)
        let sweep = Self.wrap(Self.start + Self.rate * phase, 2 * .pi)
        marks.removeAll(keepingCapacity: true)
        marks.append(Mark(shape: [0, Float(sweep), 0, 0], style: .zero))
        for mark in Self.clutter {
            let age = Self.wrap(sweep - mark.bearing, 2 * .pi) / Self.rate
            let glow = mark.gain * (1 - exp(-age / 0.065)) * exp(-age / 0.74)
            if glow > 0.007 { arc(mark.range, mark.bearing, mark.span, 0.009, glow) }
        }
        var lamp = 0.0
        for contact in Self.contacts {
            let age = Self.wrap(phase - contact.hit, Self.period)
            let tail = min(1, max(0, (14 - age) / 2))
            let level = (1 - exp(-age / 0.072)) * (0.51 * exp(-age / 1.63) + 0.49 * exp(-age / 5.1)) * tail
            let r = contact.range, a = contact.bearing, s = contact.span
            if contact.track == 0 {
                let thermal = pow(1 - exp(-age / 0.44), 2) * exp(-age / 1.08) * tail
                lamp = max(lamp, thermal * (r < 0.65 ? 2.1 : 0.62))
            }
            guard level >= 0.006 else { continue }
            // Match the coverage of the antialiased contact strokes on the WebKit canvas.
            let ink = level * 0.8
            arc(r, a, s, 0.033, ink * 0.30)
            arc(r, a - 0.12 * s, 0.77 * s, 0.012, ink, hot: true)
            arc(r - 0.013, a + 0.72 * s, 0.35 * s, 0.006, ink * 0.81)
            arc(r + 0.036, a - 0.40 * s, 0.31 * s, 0.008, ink * 0.53)
            if contact.track == 0 {
                arc(r - 0.054, a + 0.094, 0.022, 0.010, ink * 0.78, hot: true)
                arc(r - 0.091, a + 0.119, 0.015, 0.007, ink * 0.56)
            }
        }
        if lamp > 0.002 { marks.append(Mark(shape: .zero, style: [2, Float(min(1, lamp)), 0, 0])) }

        var placement = SIMD4(Float(origin.x), Float(origin.y), Float(crop.x), Float(crop.y))
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBytes(&placement, length: MemoryLayout<SIMD4<Float>>.stride, index: 0)
        marks.withUnsafeBytes { encoder.setVertexBytes($0.baseAddress!, length: $0.count, index: 1) }
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: marks.count)
    }
}
