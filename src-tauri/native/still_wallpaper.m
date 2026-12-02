#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include "wallpaper_window.h"

static NSScreen *wallpaperScreen(void) {
    CGDirectDisplayID target = typescape_wallpaper_display_id();
    for (NSScreen *screen in NSScreen.screens) {
        if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == target) return screen;
    }
    return nil;
}

bool typescape_wallpaper_geometry(uint32_t *width, uint32_t *height, double *pointWidth, double *pointHeight) {
    if (!NSThread.isMainThread || !width || !height || !pointWidth || !pointHeight) {
        return false;
    }
    NSScreen *screen = wallpaperScreen();
    if (!screen) {
        return false;
    }
    NSSize pixels = [screen convertRectToBacking:screen.frame].size;
    NSSize points = screen.frame.size;
    if (!isfinite(points.width) || !isfinite(points.height) || points.width < 1 || points.height < 1 ||
        !isfinite(pixels.width) || !isfinite(pixels.height) ||
        pixels.width < 1 || pixels.height < 1 || pixels.width > UINT32_MAX || pixels.height > UINT32_MAX) {
        return false;
    }
    *width = (uint32_t)pixels.width;
    *height = (uint32_t)pixels.height;
    *pointWidth = points.width;
    *pointHeight = points.height;
    return true;
}

static bool setStillOnScreen(const char *path, NSScreen *screen);

void typescape_observe_wallpaper_spaces(void (*changed)(void)) {
    static id observer;
    if (observer || !changed) return;
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    observer = [workspace.notificationCenter addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification
        object:workspace queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) { changed(); }];
}

void typescape_follow_still_wallpaper(const char *path, uint32_t display) {
    if (!NSThread.isMainThread || !path || !display) return;
    NSScreen *screen = wallpaperScreen();
    if (!screen || [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != display) return;
    NSURL *current = [NSWorkspace.sharedWorkspace desktopImageURLForScreen:screen];
    NSURL *requested = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    if ([current.URLByStandardizingPath isEqual:requested.URLByStandardizingPath]
        || [current.URLByResolvingSymlinksInPath isEqual:requested.URLByResolvingSymlinksInPath]) return;
    setStillOnScreen(path, screen);
}

bool typescape_set_still_wallpaper(const char *path) {
    if (!NSThread.isMainThread || !path) return false;
    NSScreen *screen = wallpaperScreen();
    return screen && setStillOnScreen(path, screen);
}

static bool setStillOnScreen(const char *path, NSScreen *screen) {
    NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    NSDictionary *imageOptions = @{(__bridge NSString *)kCGImageSourceShouldCache: @NO};
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, (__bridge CFDictionaryRef)imageOptions);
    if (!source) {
        return false;
    }
    CFStringRef type = CGImageSourceGetType(source);
    bool valid = type && CFEqual(type, CFSTR("public.png")) && CGImageSourceGetCount(source) == 1
        && CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete;
    CFRelease(source);
    if (!valid) {
        return false;
    }
    NSDictionary *options = @{
        NSWorkspaceDesktopImageScalingKey: @(NSImageScaleProportionallyUpOrDown),
        NSWorkspaceDesktopImageAllowClippingKey: @YES,
    };
    return [NSWorkspace.sharedWorkspace setDesktopImageURL:url forScreen:screen options:options error:NULL];
}
