#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

static const size_t maxOriginalEdge = 16384;
static const uint64_t maxOriginalPixels = 64000000;
// Match the native photo player's decode budget for Painted playback.
static const size_t maxPortableEdge = 4096;
static const uint64_t maxPortablePixels = 8294400;

static size_t encodePhoto(CGImageRef image, bool png, double quality, uint8_t *output, size_t capacity) {
    NSMutableData *data = [NSMutableData data];
    CFStringRef format = png ? CFSTR("public.png") : CFSTR("public.jpeg");
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, format, 1, NULL);
    if (!destination) {
        return 0;
    }
    // Write pixels from the rotated thumbnail without copying original metadata.
    NSDictionary *options = png ? nil : @{
        (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality),
    };
    CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)options);
    BOOL encoded = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    if (!encoded) {
        return 0;
    }
    if (data.length > 0 && data.length <= capacity) {
        memcpy(output, data.bytes, data.length);
    }
    return data.length;
}

static bool imageHasAlpha(CGImageRef image) {
    CGImageAlphaInfo alpha = CGImageGetAlphaInfo(image);
    return alpha != kCGImageAlphaNone && alpha != kCGImageAlphaNoneSkipFirst && alpha != kCGImageAlphaNoneSkipLast;
}

// Read the alpha plane in strips. A 4096-pixel-wide image needs 256 KiB.
static bool hasOnlyOpaquePixels(CGImageRef image) {
    if (CGImageGetBitsPerComponent(image) > 8) return false;
    size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    size_t rows = MIN(height, 64);
    CGContextRef context = CGBitmapContextCreate(NULL, width, rows, 8, width, NULL, (CGBitmapInfo)kCGImageAlphaOnly);
    if (!context) return false;
    CGContextSetBlendMode(context, kCGBlendModeCopy);
    CGContextSetInterpolationQuality(context, kCGInterpolationNone);
    uint8_t *alpha = CGBitmapContextGetData(context);
    bool opaque = true;
    for (size_t y = 0; y < height && opaque; y += rows) {
        // Overlap the final strip so the context always covers valid pixels.
        size_t start = MIN(y, height - rows);
        CGRect slice = CGRectMake(0, -(CGFloat)start, width, height);
        memset(alpha, 0, width * rows);
        CGContextDrawImage(context, slice, image);
        for (size_t i = 0; i < width * rows; i++) {
            if (alpha[i] != 255) { opaque = false; break; }
        }
    }
    CGContextRelease(context);
    return opaque;
}

static bool appendJPEG(uint8_t *output, size_t capacity, size_t *written, const uint8_t *bytes, size_t length) {
    if (length > capacity - *written) return false;
    memcpy(output + *written, bytes, length);
    *written += length;
    return true;
}

static const uint8_t *jpegMarker(const uint8_t *cursor, const uint8_t *end, bool inScan) {
    while (cursor < end) {
        const uint8_t *marker = inScan ? memchr(cursor, 0xff, end - cursor) : cursor;
        if (!marker || *marker != 0xff) return NULL;
        cursor = marker + 1;
        while (cursor < end && *cursor == 0xff) cursor++;
        if (cursor == end) return NULL;
        uint8_t code = *cursor;
        // Byte stuffing and restart markers belong to the compressed scan.
        if (!inScan || (code != 0 && (code < 0xd0 || code > 0xd7))) return cursor - 1;
        cursor++;
    }
    return NULL;
}

// Keep ordinary DCT JPEG scans byte-for-byte and discard data unrelated to
// decoding. Profiled or unusual JPEGs use the ImageIO conversion below.
static size_t copyPortableJPEG(const uint8_t *bytes, size_t length, uint8_t *output, size_t capacity) {
    if (length < 4 || bytes[0] != 0xff || bytes[1] != 0xd8) return 0;
    static const uint8_t jfif[] = {0xff, 0xe0, 0, 16, 'J', 'F', 'I', 'F', 0, 1, 1, 0, 0, 1, 0, 1, 0, 0};
    const uint8_t *cursor = bytes + 2, *end = bytes + length;
    size_t written = 0;
    bool inScan = false, sawScan = false, sawFrame = false, wroteJFIF = false, wroteAdobe = false;
    if (!appendJPEG(output, capacity, &written, bytes, 2)) return 0;
    while (cursor < end) {
        const uint8_t *marker = jpegMarker(cursor, end, inScan);
        if (!marker) return 0;
        if (inScan && (marker == cursor || !appendJPEG(output, capacity, &written, cursor, marker - cursor))) return 0;
        uint8_t code = marker[1];
        if (code == 0xd9) {
            return sawScan && appendJPEG(output, capacity, &written, marker, 2) ? written : 0;
        }
        if (end - marker < 4) return 0;
        size_t size = (size_t)marker[2] * 256 + marker[3];
        if (size < 2 || size > (size_t)(end - marker) - 2) return 0;
        const uint8_t *payload = marker + 4;
        size_t payloadSize = size - 2;
        cursor = marker + 2 + size;
        inScan = code == 0xda;

        if (code >= 0xe0 && code <= 0xef) {
            if (code == 0xe2 && payloadSize >= 12 && memcmp(payload, "ICC_PROFILE\0", 12) == 0) return 0;
            if (code == 0xe0 && !wroteJFIF && payloadSize >= 14 && memcmp(payload, "JFIF\0", 5) == 0) {
                if (!appendJPEG(output, capacity, &written, jfif, sizeof(jfif))) return 0;
                wroteJFIF = true;
            } else if (code == 0xee && !wroteAdobe && payloadSize == 12 && memcmp(payload, "Adobe", 5) == 0 && payload[11] <= 2) {
                if (!appendJPEG(output, capacity, &written, marker, size + 2)) return 0;
                wroteAdobe = true;
            }
            continue;
        }
        if (code == 0xfe) continue; // Comment.
        switch (code) {
        case 0xc0: case 0xc1: case 0xc2: // Sequential or progressive DCT frame.
            if (sawFrame || sawScan) return 0;
            sawFrame = true;
            break;
        case 0xda: // Start of scan.
            if (!sawFrame) return 0;
            sawScan = true;
            break;
        case 0xc4: case 0xdb: case 0xdd: // Huffman, quantization, or restart interval.
            break;
        default:
            return 0;
        }
        if (!appendJPEG(output, capacity, &written, marker, size + 2)) return 0;
    }
    return 0;
}

// SIZE_MAX rejects oversized dimensions. SIZE_MAX - 1 keeps a portable original.
size_t typescape_resize_camera_photo(const uint8_t *bytes, size_t length, uint8_t *output, size_t capacity, bool keepPortable) {
    @autoreleasepool {
        CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, bytes, (CFIndex)length, kCFAllocatorNull);
        if (!data) {
            return 0;
        }
        CGImageSourceRef source = CGImageSourceCreateWithData(data, (__bridge CFDictionaryRef)@{
            (__bridge NSString *)kCGImageSourceShouldCache: @NO,
        });
        CFRelease(data);
        if (!source) {
            return 0;
        }
        CFStringRef type = CGImageSourceGetType(source);
        BOOL heif = type && (CFEqual(type, CFSTR("public.heic")) || CFEqual(type, CFSTR("public.heif"))
            || CFEqual(type, CFSTR("public.heics")));
        BOOL losslessFirst = type && (CFEqual(type, CFSTR("public.png"))
            || CFEqual(type, CFSTR("org.webmproject.webp")));
        BOOL jpeg = type && CFEqual(type, CFSTR("public.jpeg"));
        if ((!heif && !jpeg && !losslessFirst) || (losslessFirst && CGImageSourceGetCount(source) != 1)) {
            CFRelease(source);
            return 0;
        }
        size_t index = heif ? CGImageSourceGetPrimaryImageIndex(source) : 0;
        NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, index, NULL));
        size_t width = [properties[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedIntegerValue];
        size_t height = [properties[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedIntegerValue];
        size_t longest = MAX(width, height);
        if (!width || !height || CGImageSourceGetStatusAtIndex(source, index) != kCGImageStatusComplete) {
            CFRelease(source);
            return 0;
        }
        if (longest > maxOriginalEdge || (uint64_t)width * height > maxOriginalPixels) {
            CFRelease(source);
            return SIZE_MAX;
        }
        NSUInteger orientation = [properties[(__bridge NSString *)kCGImagePropertyOrientation] unsignedIntegerValue];
        if (orientation <= 1 && longest <= maxPortableEdge && (uint64_t)width * height <= maxPortablePixels
            && CGImageSourceGetCount(source) == 1) {
            if (keepPortable && !heif && length <= capacity) {
                CFRelease(source);
                return SIZE_MAX - 1;
            }
            if (jpeg && !keepPortable) {
                size_t copied = copyPortableJPEG(bytes, length, output, capacity);
                if (copied) {
                    CFRelease(source);
                    return copied;
                }
            }
        }
        BOOL sourceHasAlpha = !jpeg && [properties[(__bridge NSString *)kCGImagePropertyHasAlpha] boolValue];
        BOOL checkedOpacity = NO, opaque = NO;
        double scale = fmin(1, fmin((double)maxPortableEdge / longest, sqrt((double)maxPortablePixels / ((uint64_t)width * height))));
        size_t edge = (size_t)floor(longest * scale);
        size_t encoded = 0;
        for (int attempt = 0; attempt < 5 && !encoded; attempt++) {
            @autoreleasepool {
                CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, index, (__bridge CFDictionaryRef)@{
                    (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                    (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
                    (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
                    (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(edge),
                });
                if (!image) {
                    break;
                }
                size_t scaledWidth = CGImageGetWidth(image);
                size_t scaledHeight = CGImageGetHeight(image);
                if (MAX(scaledWidth, scaledHeight) <= maxPortableEdge && (uint64_t)scaledWidth * scaledHeight <= maxPortablePixels) {
                    BOOL alpha = sourceHasAlpha || (losslessFirst && imageHasAlpha(image));
                    BOOL tryPNG = alpha || losslessFirst;
                    size_t encodedBytes = encodePhoto(image, tryPNG, 0.92, output, capacity);
                    if (alpha && !checkedOpacity && (encodedBytes == 0 || encodedBytes > capacity)) {
                        checkedOpacity = YES;
                        NSUInteger depth = [properties[(__bridge NSString *)kCGImagePropertyDepth] unsignedIntegerValue];
                        opaque = depth <= 8 && hasOnlyOpaquePixels(image);
                    }
                    if (opaque) alpha = NO;
                    if (tryPNG && !alpha && (encodedBytes == 0 || encodedBytes > capacity)) {
                        encodedBytes = encodePhoto(image, false, 0.92, output, capacity);
                    }
                    if (!alpha && (encodedBytes == 0 || encodedBytes > capacity)) {
                        encodedBytes = encodePhoto(image, false, 0.82, output, capacity);
                    }
                    if (encodedBytes > 0 && encodedBytes <= capacity) {
                        encoded = encodedBytes;
                    } else {
                        // Estimate the next area from the actual encoded size.
                        // Keep the resize small when the result nearly fits.
                        double shrink = encodedBytes > 0 ? 0.98 * sqrt((double)capacity / encodedBytes) : 0.76;
                        edge = MAX(1, (size_t)floor(edge * fmin(0.95, fmax(0.76, shrink))));
                    }
                } else {
                    // ImageIO can round the short edge up by one pixel.
                    edge = MAX(1, edge - 1);
                }
                CGImageRelease(image);
            }
        }
        CFRelease(source);
        return encoded;
    }
}
