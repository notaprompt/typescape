import Foundation
import Metal

final class CourtyardCat {
    private struct Frame {
        let position: SIMD2<Double>
        let scale: Double
        let start: Int
    }
    private let pipeline: MTLRenderPipelineState
    private let marks: MTLBuffer
    private let frames: [Frame]
    private let ink, highlight: SIMD4<Float>
    private static let fps = 30, period = 24

    init(device: MTLDevice, library: MTLLibrary, palette: FieldSettings.Palette) throws {
        let colors: (SIMD4<Float>, SIMD4<Float>)
        switch palette {
        case .original: colors = ([39,43,32,255],[246,219,156,255])
        case .mono: colors = ([86,98,105,255],[233,244,241,255])
        case .amber: colors = ([162,100,61,255],[255,225,165,255])
        case .ice: colors = ([52,109,147,255],[211,239,255,255])
        case .mint: colors = ([48,119,97,255],[200,244,181,255])
        case .miami: colors = ([140,83,186,255],[116,229,228,255])
        }
        (ink,highlight) = (colors.0/255,colors.1/255)
        guard let url = Bundle.main.url(forResource:"courtyard", withExtension:"lzfse") else {
            throw RenderSetupError("The courtyard gait drawing is missing.")
        }
        let data = try (NSData(contentsOf:url) as NSData?).flatMap { try $0.decompressed(using:.lzfse) as Data }
        guard let data, data.count >= 16 else { throw RenderSetupError("Invalid courtyard drawing.") }
        let sequence: ([Frame], MTLBuffer) = try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            func uint32(_ i: Int) -> Int { Int(raw.loadUnaligned(fromByteOffset:i, as:UInt32.self)) }
            func float(_ i: Int) -> Double { Double(raw.loadUnaligned(fromByteOffset:i, as:Float.self)) }
            let count = Self.fps*Self.period, first = 16+(count+1)*16, number = uint32(12)
            guard data.starts(with: Data("TCAT".utf8)), uint32(4)==Self.fps, uint32(8)==count,
                  number>0, data.count==first+number*16 else { throw RenderSetupError("Invalid courtyard pose table.") }
            var result=[Frame]();result.reserveCapacity(count+1)
            for i in 0...count {
                let at=16+i*16, start=uint32(at+12)
                guard start >= (result.last?.start ?? 0), start<=number else { throw RenderSetupError("Invalid courtyard mark range.") }
                result.append(Frame(position:[float(at),float(at+4)],scale:float(at+8),start:start))
            }
            guard result.last?.start==number, let gpu=device.makeBuffer(length:number*16,options:.storageModeShared) else {
                throw RenderSetupError("Could not upload the courtyard drawing.")
            }
            let unpacked=gpu.contents().bindMemory(to:UInt8.self,capacity:number*16)
            for field in 0..<16 {
                let plane=first+field*number
                for i in 0..<number { unpacked[i*16+field]=raw[plane+i] }
            }
            var lastX:Int16=0, lastY:Int16=0
            for i in 0..<number {
                let mark=gpu.contents().advanced(by:i*16), kind=mark.load(as:UInt8.self)
                let values=mark.bindMemory(to:Int16.self,capacity:8)
                lastX=lastX &+ values[1]; lastY=lastY &+ values[2]
                values[1]=lastX; values[2]=lastY
                if kind>=2 { values[3]=values[3] &+ lastX; values[4]=values[4] &+ lastY }
                if kind==2 { values[5]=values[5] &+ lastX; values[6]=values[6] &+ lastY }
            }
            return (result,gpu)
        }
        (frames,marks)=sequence
        let descriptor=MTLRenderPipelineDescriptor()
        descriptor.vertexFunction=library.makeFunction(name:"courtyard_cat_vertex")
        descriptor.fragmentFunction=library.makeFunction(name:"courtyard_cat_fragment")
        let color=descriptor.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm
        color.isBlendingEnabled=true
        color.sourceRGBBlendFactor = .one; color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.sourceAlphaBlendFactor = .one; color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        pipeline=try device.makeRenderPipelineState(descriptor:descriptor)
    }

    static func isCrossing(at time: Double) -> Bool {
        let count=fps*period
        let frame=((Int((time*Double(fps)).rounded())%count)+count)%count
        return frame>fps && frame<18*fps
    }

    func encode(_ encoder: MTLRenderCommandEncoder, time: Double, surface: SIMD2<Double>,
                cropOrigin: SIMD2<Double>, cropSize: SIMD2<Double>) {
        let count=Self.fps*Self.period
        let i=((Int((time*Double(Self.fps)).rounded())%count)+count)%count
        let frame=frames[i], marksCount=frames[i+1].start-frame.start
        guard marksCount>0 else { return }
        let origin=(cropOrigin+cropSize*frame.position)*surface
        let units=cropSize*surface*frame.scale/SIMD2(1000,563)
        let pier=(cropOrigin+cropSize*SIMD2(0.7093,274.0/563.0))*surface
        let uniforms: [SIMD4<Float>] = [
            [Float(origin.x),Float(origin.y),Float(units.x),Float(units.y)],
            [Float(surface.x),Float(surface.y),Float(pier.x),Float(pier.y)],ink,highlight]
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBuffer(marks,offset:frame.start*16,index:1)
        uniforms.withUnsafeBytes {
            encoder.setVertexBytes($0.baseAddress!,length:$0.count,index:0)
            encoder.setFragmentBytes($0.baseAddress!,length:$0.count,index:0)
        }
        encoder.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:6,instanceCount:marksCount)
    }
}
