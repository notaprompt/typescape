// Exercise the real observer without broadcasting lock events to other Mac apps.
#import "../../src-tauri/native/wallpaper_power.m"
#include <stdio.h>

@interface StudioWindow : NSObject
@property BOOL exposed;
@end
@implementation StudioWindow
- (NSWindowOcclusionState)occlusionState { return self.exposed ? NSWindowOcclusionStateVisible : 0; }
@end

static bool reported;
static void visibleChanged(bool visible) { reported = visible; }

int main(void) {
    @autoreleasepool {
        StudioWindow *window = [StudioWindow new];
        window.exposed = YES;
        TypescapeWallpaperPower *power = [[TypescapeWallpaperPower alloc] initWithCallback:NULL];
        typescape_observe_studio_visibility((__bridge void *)window, visibleChanged);
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        if ([session[@"CGSSessionScreenIsLocked"] boolValue] && typescape_studio_surface_visible()) {
            fprintf(stderr, "Startup exposed Studio even though the Mac is already locked.\n"); return 1;
        }
        [power applyNotification:NSWorkspaceDidWakeNotification];
        [power applyNotification:NSWorkspaceSessionDidBecomeActiveNotification];
        [power applyNotification:NSWorkspaceScreensDidWakeNotification];
        [power applyNotification:@"com.apple.screenIsUnlocked"];
        if (!reported || !typescape_studio_surface_visible()) return 2;
        [power applyNotification:@"com.apple.screenIsLocked"];
        if (reported || typescape_studio_surface_visible() || typescape_session_is_awake() || typescape_wallpaper_motion_allowed()) {
            fprintf(stderr, "An exposed Studio window kept drawing after lock.\n"); return 3;
        }
        window.exposed = NO;
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:window];
        [power applyNotification:@"com.apple.screenIsUnlocked"];
        if (reported || typescape_studio_surface_visible()) return 4;
        window.exposed = YES;
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:window];
        if (!reported || !typescape_studio_surface_visible()) return 5;
        [power applyNotification:NSWorkspaceScreensDidSleepNotification];
        [power applyNotification:@"com.apple.screenIsLocked"];
        [power applyNotification:@"com.apple.screenIsUnlocked"];
        if (reported || typescape_session_is_awake()) return 6;
        return 0;
    }
}
