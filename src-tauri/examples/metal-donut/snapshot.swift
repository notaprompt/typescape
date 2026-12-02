import CoreGraphics
import CoreVideo
import Darwin
import Foundation
import ImageIO
import IOSurface
import Metal
import UniformTypeIdentifiers

struct SnapshotRequest {
    let width: Int
    let height: Int
    let phase: Double
    let growlOffset: Double
    let backingScale: Double

    static func parse(_ args: [String]) throws -> SnapshotRequest? {
        guard let index = args.firstIndex(of: "--snapshot") else { return nil }
        guard index + 3 < args.count,
              let width = Int(args[index + 1]), let height = Int(args[index + 2]),
              let phase = Double(args[index + 3]), abs(phase) <= Double(Float.greatestFiniteMagnitude),
              (1...7680).contains(width), (1...7680).contains(height), width * height <= 24_000_000 else {
            throw RenderSetupError("The still wallpaper dimensions or phase are invalid.")
        }
        var growlOffset: Double = 0
        if let offset = args.firstIndex(of: "--growl-offset") {
            guard offset + 1 < args.count, let value = Double(args[offset + 1]),
                  abs(value) <= Double(Float.greatestFiniteMagnitude) else {
                throw RenderSetupError("The still wallpaper Growl phase is invalid.")
            }
            growlOffset = value
        }
        var backingScale = 1.0
        if let offset = args.firstIndex(of: "--backing-scale") {
            guard offset + 1 < args.count, let value = Double(args[offset + 1]), value.isFinite, value > 0,
                  Float(Double(max(width, height)) / value).isFinite else {
                throw RenderSetupError("The still wallpaper display scale is invalid.")
            }
            backingScale = value
        }
        return SnapshotRequest(width: width, height: height, phase: phase, growlOffset: growlOffset, backingScale: backingScale)
    }
}

private func sharedSnapshotTexture(_ descriptor: MTLTextureDescriptor, device: MTLDevice) -> MTLTexture? {
    guard device.hasUnifiedMemory, device.supportsFamily(.apple7) else { return nil }
    let properties: [CFString: Any] = [
        kIOSurfaceWidth: descriptor.width,
        kIOSurfaceHeight: descriptor.height,
        kIOSurfaceBytesPerElement: 4,
        kIOSurfaceBytesPerRow: IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, descriptor.width * 4),
        kIOSurfacePixelFormat: kCVPixelFormatType_32BGRA,
    ]
    guard let surface = IOSurfaceCreate(properties as CFDictionary) else { return nil }
    return device.makeTexture(descriptor: descriptor, iosurface: surface, plane: 0)
}

private func sharedSnapshotPixels(_ texture: MTLTexture) -> (CGDataProvider, Int)? {
    guard let surface = texture.iosurface,
          IOSurfaceLock(surface, .readOnly, nil) == kIOReturnSuccess else { return nil }
    let rowBytes = IOSurfaceGetBytesPerRow(surface)
    let count = rowBytes * texture.height
    guard rowBytes >= texture.width * 4, count <= IOSurfaceGetAllocSize(surface) else {
        IOSurfaceUnlock(surface, .readOnly, nil)
        return nil
    }
    let owner = Unmanaged.passRetained(surface)
    // The provider owns the read lock until Core Graphics finishes with the
    // same storage Metal rendered into.
    if let provider = CGDataProvider(dataInfo: owner.toOpaque(), data: IOSurfaceGetBaseAddress(surface),
            size: count, releaseData: { info, _, _ in
                guard let info else { return }
                let surface = Unmanaged<IOSurfaceRef>.fromOpaque(info).takeRetainedValue()
                IOSurfaceUnlock(surface, .readOnly, nil)
            }) {
        return (provider, rowBytes)
    }
    owner.release()
    IOSurfaceUnlock(surface, .readOnly, nil)
    return nil
}

private func readSnapshotPixels(_ texture: MTLTexture) throws -> (CGDataProvider, Int) {
    if let shared = sharedSnapshotPixels(texture) { return shared }
    let rowBytes = texture.width * 4
    let count = rowBytes * texture.height
    let pixels = UnsafeMutableRawPointer.allocate(byteCount: count, alignment: 16)
    texture.getBytes(pixels, bytesPerRow: rowBytes,
        from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0)
    guard let provider = CGDataProvider(dataInfo: nil, data: pixels, size: count, releaseData: { _, data, _ in
        UnsafeMutableRawPointer(mutating: data).deallocate()
    }) else {
        pixels.deallocate()
        throw RenderSetupError("Could not read the still wallpaper pixels.")
    }
    return (provider, rowBytes)
}

func writeSnapshotPNG(_ request: SnapshotRequest, device: MTLDevice, queue: MTLCommandQueue,
                      encode: (MTLRenderPassDescriptor, MTLCommandBuffer) throws -> Bool) throws {
    let image: CGImage = try autoreleasepool {
        let width = request.width, height = request.height
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
            width: width, height: height, mipmapped: false)
        descriptor.storageMode = device.hasUnifiedMemory ? .shared : .managed
        descriptor.usage = .renderTarget
        guard let texture = sharedSnapshotTexture(descriptor, device: device) ?? device.makeTexture(descriptor: descriptor),
              let command = queue.makeCommandBuffer() else {
            throw RenderSetupError("Could not allocate the still wallpaper surface.")
        }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        guard try encode(pass, command) else { throw RenderSetupError("Could not render the still wallpaper.") }
        if texture.storageMode == .managed {
            guard let blit = command.makeBlitCommandEncoder() else {
                throw RenderSetupError("Could not synchronize the still wallpaper.")
            }
            blit.synchronize(resource: texture)
            blit.endEncoding()
        }
        command.commit()
        command.waitUntilCompleted()
        if let error = command.error { throw error }

        let (provider, rowBytes) = try readSnapshotPixels(texture)
        let bitmap = CGBitmapInfo.byteOrder32Little.union(CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let result = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                    bytesPerRow: rowBytes, space: space, bitmapInfo: bitmap, provider: provider,
                    decode: nil, shouldInterpolate: false, intent: .defaultIntent) else {
            throw RenderSetupError("Could not read the still wallpaper image.")
        }
        return result
    }

    // ImageIO writes PNG directly to the pipe. The helper holds no second
    // compressed copy, and the studio receives only the finished PNG bytes.
    var callbacks = CGDataConsumerCallbacks(putBytes: { _, bytes, count in
        fwrite(bytes, 1, count, stdout)
    }, releaseConsumer: nil)
    guard let consumer = CGDataConsumer(info: nil, cbks: &callbacks),
          let destination = CGImageDestinationCreateWithDataConsumer(consumer, UTType.png.identifier as CFString, 1, nil) else {
        throw RenderSetupError("Could not initialize the still wallpaper PNG encoder.")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination), fflush(stdout) == 0 else {
        throw RenderSetupError("Could not write the still wallpaper PNG.")
    }
}
