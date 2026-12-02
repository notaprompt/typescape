#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdatomic.h>

#include "wallpaper_power.h"
#include "wallpaper_window.h"

static atomic_bool motionAllowed = true;
static atomic_bool sessionAwake = true;

@interface TypescapeWallpaperPower : NSObject
- (instancetype)initWithCallback:(TypescapeMotionChanged)callback;
@end

@implementation TypescapeWallpaperPower {
    TypescapeMotionChanged _callback;
    bool _displayAsleep;
    bool _systemAsleep;
    bool _sessionInactive;
}

- (instancetype)initWithCallback:(TypescapeMotionChanged)callback {
    self = [super init];
    if (self) {
        _callback = callback;
        _displayAsleep = CGDisplayIsAsleep(typescape_wallpaper_display_id());
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        _sessionInactive = [session[(__bridge NSString *)kCGSessionOnConsoleKey] isEqual:@NO];
        NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
        for (NSNotificationName name in @[
            NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification,
            NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
            NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceSessionDidBecomeActiveNotification,
            NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification
        ]) {
            [workspace.notificationCenter addObserver:self selector:@selector(handleNotification:)
                                                 name:name object:workspace];
        }
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(handleNotification:)
                                                   name:NSProcessInfoPowerStateDidChangeNotification
                                                 object:NSProcessInfo.processInfo];
        [self publish];
    }
    return self;
}

- (void)publish {
    bool awake = !_displayAsleep && !_systemAsleep && !_sessionInactive;
    bool allowed = awake
        && !NSProcessInfo.processInfo.lowPowerModeEnabled
        && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    bool wasAwake = atomic_exchange_explicit(&sessionAwake, awake, memory_order_relaxed);
    bool previous = atomic_exchange_explicit(&motionAllowed, allowed, memory_order_relaxed);
    if ((previous != allowed || wasAwake != awake) && _callback) _callback(allowed);
}

- (void)applyNotification:(NSNotificationName)name {
    if ([name isEqualToString:NSWorkspaceWillSleepNotification]) {
        _systemAsleep = true;
    } else if ([name isEqualToString:NSWorkspaceDidWakeNotification]) {
        _systemAsleep = false;
        _displayAsleep = CGDisplayIsAsleep(typescape_wallpaper_display_id());
    } else if ([name isEqualToString:NSWorkspaceScreensDidSleepNotification]) {
        _displayAsleep = true;
    } else if ([name isEqualToString:NSWorkspaceScreensDidWakeNotification]) {
        _displayAsleep = false;
    } else if ([name isEqualToString:NSWorkspaceSessionDidResignActiveNotification]) {
        _sessionInactive = true;
    } else if ([name isEqualToString:NSWorkspaceSessionDidBecomeActiveNotification]) {
        _sessionInactive = false;
        _displayAsleep = CGDisplayIsAsleep(typescape_wallpaper_display_id());
    }
    [self publish];
}

- (void)handleNotification:(NSNotification *)note {
    NSNotificationName name = note.name;
    if (NSThread.isMainThread) {
        [self applyNotification:name];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{ [self applyNotification:name]; });
    }
}

@end

void typescape_observe_wallpaper_motion(TypescapeMotionChanged callback) {
    static dispatch_once_t once;
    static TypescapeWallpaperPower *observer;
    dispatch_once(&once, ^{
        observer = [[TypescapeWallpaperPower alloc] initWithCallback:callback];
    });
    // Keep the observer alive for this process.
    (void)observer;
}

bool typescape_wallpaper_motion_allowed(void) {
    return atomic_load_explicit(&motionAllowed, memory_order_relaxed);
}

bool typescape_session_is_awake(void) {
    return atomic_load_explicit(&sessionAwake, memory_order_relaxed);
}
