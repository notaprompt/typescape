import Metal

/// Two instanced draws use the existing plate for the five curls and light the seven spots on each arm.
/// The attachment blend performs the browser's source-over and screen operations in drawing order.
final class LanternReef {
    private let curls: MTLRenderPipelineState
    private let lights: MTLRenderPipelineState
    private let painted: Bool

    init(device: MTLDevice, library: MTLLibrary, painted: Bool) throws {
        self.painted = painted
        let descriptor = MTLRenderPipelineDescriptor()
        let color = descriptor.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm
        color.isBlendingEnabled = true
        color.sourceRGBBlendFactor = .one
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.sourceAlphaBlendFactor = .zero
        color.destinationAlphaBlendFactor = .one
        descriptor.vertexFunction = library.makeFunction(name: "reef_curl_vertex")
        descriptor.fragmentFunction = library.makeFunction(name: painted ? "reef_painted_curl" : "reef_dither_curl")
        curls = try device.makeRenderPipelineState(descriptor: descriptor)
        color.destinationRGBBlendFactor = .oneMinusSourceColor
        descriptor.vertexFunction = library.makeFunction(name: "reef_light_vertex")
        descriptor.fragmentFunction = library.makeFunction(name: "reef_light")
        lights = try device.makeRenderPipelineState(descriptor: descriptor)
    }

    func encode(_ encoder: MTLRenderCommandEncoder, time: Double, width: Int, height: Int,
                origin: SIMD2<Double>, crop: SIMD2<Double>, plate: MTLTexture, colors: [SIMD4<Float>]) {
        let phase = time - floor(time / 10) * 10
        let surface = SIMD2(Double(width), Double(height))
        let offset = SIMD2<Float>(origin * surface), span = SIMD2<Float>(crop * surface)
        var placement = SIMD4(offset.x, offset.y, span.x, span.y)
        var timing = SIMD4(Float(width), Float(height), Float(phase), min(640, max(1, ceil(span.y * 0.29))))
        encoder.setVertexBytes(&placement, length: 16, index: 0)
        encoder.setVertexBytes(&timing, length: 16, index: 1)
        encoder.setRenderPipelineState(curls)
        encoder.setFragmentTexture(plate, index: 0)
        if !painted {
            colors.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        }
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: 5)
        encoder.setRenderPipelineState(lights)
        var tint: SIMD4<Float> = painted ? [93,216,245,255] : [211,239,255,255]
        tint /= 255
        encoder.setFragmentBytes(&tint, length: 16, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: 35)
    }
}
