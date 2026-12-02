import Foundation
import Metal

enum PhotoAtmosphereEffect: String, Decodable { case none, snow, embers, glitter }

final class PhotoAtmosphere {
    private struct Instance {
        var geometry: SIMD4<Float> // center in points, radius, shape
        var color: SIMD4<Float>
    }

    let effect: PhotoAtmosphereEffect
    private let pipeline: MTLRenderPipelineState
    private let seeds: [SIMD4<Double>]
    private let torii: Bool
    private let painted: Bool
    private var instances: [Instance]

    init(effect: PhotoAtmosphereEffect, seed: UInt32, painted: Bool, torii: Bool, device: MTLDevice, library: MTLLibrary) throws {
        self.effect = effect
        self.painted = painted
        self.torii = torii
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "photo_atmosphere_vertex")
        descriptor.fragmentFunction = library.makeFunction(name: "photo_atmosphere_fragment")
        let color = descriptor.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm
        color.isBlendingEnabled = true
        color.sourceRGBBlendFactor = .sourceAlpha
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.sourceAlphaBlendFactor = .one
        color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)

        var samples = [UInt32](repeating: 0, count: 68 * 4)
        typescape_photo_particle_seeds(seed, &samples)
        seeds = stride(from: 0, to: samples.count, by: 4).map { i in
            SIMD4(Double(samples[i]), Double(samples[i + 1]), Double(samples[i + 2]), Double(samples[i + 3])) / 4_294_967_296
        }
        instances = [Instance](repeating: Instance(geometry: .zero, color: .zero), count: seeds.count)
    }

    func encode(_ encoder: MTLRenderCommandEncoder, time: Double, size: SIMD2<Float>,
                cropOrigin: SIMD2<Double>, cropSize: SIMD2<Double>) {
        var size = size
        let count: Int
        if torii && effect == .snow {
            count = prepareTorii(time: time, size: size, origin: cropOrigin, crop: cropSize)
        } else if effect == .glitter {
            count = prepareGlitter(time: time, size: size)
        } else {
            prepareDrift(time: time, size: size)
            count = instances.count
        }
        guard count > 0 else { return }
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBytes(&size, length: MemoryLayout<SIMD2<Float>>.stride, index: 0)
        instances.withUnsafeBytes { bytes in
            encoder.setVertexBytes(bytes.baseAddress!, length: count * MemoryLayout<Instance>.stride, index: 1)
        }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: count)
    }

    // Same artwork-space particle score as AsciiRenderer.toriiSnow. Fill the existing instance buffer.
    private func prepareTorii(time: Double, size: SIMD2<Float>, origin: SIMD2<Double>, crop: SIMD2<Double>) -> Int {
        let time = time - floor(time / 16) * 16, cycle = time / 16, turn = 2 * Double.pi
        var count = 0
        for (i, seed) in seeds.enumerated() {
            let sx = seed.x, sy = seed.y, z = seed.z, angle = seed.w * 6.28
            let x, y, radius, opacity, tilt: Double
            if i >= 52 {
                let branch = (i - 52) % 3
                let age = time - (4.3 + 0.64 * Double(branch) + 0.8 * sx)
                let life = 2.9 + sy * 2.2
                guard age > 0 && age < life else { continue }
                let travel = age / life
                let startX = branch == 0 ? 0.444 : branch == 1 ? 0.586 : 0.669
                let startY = branch == 0 ? 0.267 : branch == 1 ? 0.119 : 0.103
                x = startX + (z - 0.5) * 0.025 - (0.14 + 0.16*sx)*travel + 0.014*sin(age*3+angle)*travel
                y = startY + (0.23 + 0.20*sy)*pow(travel, 1.55)
                radius = 0.0014 + 0.0015*z
                opacity = 0.87*min(1, age/0.22, (life-age)/0.7)
                tilt = -0.58 + 0.37*cos(age*3+angle)
            } else {
                let layer = i < 20 ? 0 : i < 40 ? 1 : 2
                let depth = 0.21 + 0.29 * Double(layer) + 0.16*z
                let descent = sy + cycle * Double(layer+1), fall = descent-floor(descent)
                let sweep = pow(max(0, cos(turn*(cycle-0.34-0.12*(1-sx)))),4)
                let lateral = sx + 0.015*depth*sin(turn*(cycle*2+sy)) - depth*0.13*sweep
                let tumble=sin(turn*cycle*Double(layer+2)+angle)
                let flutter=layer==2 ? 0.012*tumble*depth+0.008*sin(turn*cycle*5+angle) : 0
                x = -0.10 + 1.20*(lateral-floor(lateral))+flutter
                y = -0.04 + fall*(layer == 0 ? 0.70 : 1.10)
                radius = layer==2 ? (0.0042+0.0022*z)*(0.88+0.12*tumble) : 0.0008+0.0021*depth*depth
                opacity = (0.34+0.44*depth)*min(1,fall/0.025,(1-fall)/0.08)
                tilt = -0.72*sweep + (layer==2 ? 0.58 : 0.18)*tumble
            }
            let center = SIMD2<Float>(origin + crop*SIMD2(x,y))*size
            instances[count] = Instance(geometry: [center.x,center.y,Float(radius*crop.y)*size.y*1.25,Float(6+tilt)],
                                        color: [225/255,232/255,231/255,Float(opacity)])
            count += 1
        }
        return count
    }

    private func prepareDrift(time: Double, size: SIMD2<Float>) {
        let embers = effect == .embers
        let glyphSize = max(5, size.x / 180)
        let height = Double(size.y)
        for (i, seed) in seeds.enumerated() {
            let depth = 0.2 + seed.z * 0.9
            let phase = seed.w * 6.28
            let x = seed.x + sin(time * 0.45 + phase) * 0.015
            let y = seed.y + time * (embers ? -1 : 1) * (10 + depth * 23) / height
            let accent = i % (embers ? 4 : 6) == 0
            let shape: Float = painted || !accent ? 0 : (embers ? 1 : 2)
            let radius = painted ? Float(0.5 + depth * 1.4) : glyphSize * (accent ? 0.29 : 0.09)
            let rgb: SIMD3<Float> = embers ? (i % 3 == 0 ? [255, 215, 150] : [239, 147, 85]) : [184, 217, 232]
            let opacity = (0.15 + depth * 0.5) * (embers ? 0.75 + 0.25 * sin(time * 2 + phase) : 1)
            instances[i] = Instance(geometry: [Float(x - floor(x)) * size.x, Float(y - floor(y)) * size.y,
                                               radius * 1.25, shape], color: SIMD4(rgb / 255, Float(opacity)))
        }
    }

    private func prepareGlitter(time: Double, size: SIMD2<Float>) -> Int {
        var count = 0
        // Use the same seeded positions, pulse and drift as the browser effect.
        for (i, seed) in seeds.prefix(36).enumerated() {
            let cycle = time / 8 + seed.w
            let phase = cycle - floor(cycle)
            if phase >= 0.34 { continue }
            let depth = 0.2 + seed.z * 0.9
            let pulse = sin(Double.pi * phase / 0.34)
            let x = seed.x + sin(phase * Double.pi * 2) * 0.004
            let y = seed.y - sin(phase * Double.pi) * 0.008 * depth
            let glint = i % 5 == 0
            let radius = glint ? 1.55 + depth * 1.25 : 0.55 + depth * 0.75
            let rgb: SIMD3<Float> = i % 3 == 0 ? [204, 232, 255] : [250, 224, 174]
            let opacity = pulse * pulse * (0.22 + depth * 0.53)
            instances[count] = Instance(geometry: [Float(x - floor(x)) * size.x, Float(y - floor(y)) * size.y,
                                                    Float(radius * 1.25), glint ? 1 : 0], color: SIMD4(rgb / 255, Float(opacity)))
            count += 1
        }
        return count
    }
}

// Only the small region around a surfacing fish needs this pass.
final class ToriiWater {
    private let pipeline: MTLRenderPipelineState
    private let water, flank: SIMD4<Float>
    init(device: MTLDevice, library: MTLLibrary, palette: FieldSettings.Palette) throws {
        let descriptor=MTLRenderPipelineDescriptor()
        descriptor.vertexFunction=library.makeFunction(name:"torii_water_vertex")
        descriptor.fragmentFunction=library.makeFunction(name:"torii_water_fragment")
        let color=descriptor.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm
        color.isBlendingEnabled=true
        color.sourceRGBBlendFactor = .sourceAlpha
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.sourceAlphaBlendFactor = .one
        color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        pipeline=try device.makeRenderPipelineState(descriptor:descriptor)
        let colors: (SIMD4<Float>, SIMD4<Float>)
        switch palette {
        case .original: colors=([159,172,165,255],[168,134,96,255])
        case .ice: colors=([132,180,213,255],[211,239,255,255])
        case .mono: colors=([160,181,186,255],[233,244,241,255])
        case .mint: colors=([120,199,149,255],[200,244,181,255])
        case .amber: colors=([233,163,92,255],[255,225,165,255])
        case .miami: colors=([251,136,189,255],[116,229,228,255])
        }
        water=colors.0/255; flank=colors.1/255
    }
    func encode(_ encoder: MTLRenderCommandEncoder, time: Double, origin: SIMD2<Double>, crop: SIMD2<Double>) {
        let t=time-floor(time/16)*16
        guard t>2 && t<13.8 else{return}
        func ease(_ value:Double)->Double{let v=max(0,min(1,value));return v*v*(3-2*v)}
        let u=max(0,min(1,(t-2)/10)),turn=Double.pi*2
        let center=origin+crop*SIMD2(0.302+0.232*u+0.008*sin(turn*u),0.758-0.038*u+0.004*sin(turn*u))
        let unit=crop*SIMD2(0.0145,0.0081)
        let uniforms:[SIMD4<Float>]=[
            [Float(center.x),Float(center.y),Float(unit.x),Float(unit.y)],
            [Float(turn*(u*6+0.10*sin(turn*u))),Float(ease((t-2)/1.7)*ease((11.9-t)/2.3)),Float(ease((t-2.1)/2.4)*ease((13.8-t)/2.7)),Float(max(0,min(1,(t-10.5)/3.3)))],
            water,flank]
        encoder.setRenderPipelineState(pipeline)
        uniforms.withUnsafeBytes {
            encoder.setVertexBytes($0.baseAddress!,length:$0.count,index:0)
            encoder.setFragmentBytes($0.baseAddress!,length:$0.count,index:0)
        }
        encoder.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:6)
    }
}
