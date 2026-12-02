#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <stdatomic.h>

#include "wallpaper_window.h"
#include "wallpaper_power.h"

static NSString *const builtinPreference = @"TypescapePreferBuiltInDisplay";

bool typescape_prefers_builtin_display(void) {
    return [NSProcessInfo.processInfo.arguments containsObject:@"--built-in-display"]
        || [NSUserDefaults.standardUserDefaults boolForKey:builtinPreference];
}

static CGDirectDisplayID builtinDisplay(void) {
    CGDirectDisplayID displays[32];
    uint32_t count = 0;
    if (CGGetActiveDisplayList(32, displays, &count) == kCGErrorSuccess) {
        for (uint32_t i = 0; i < count; ++i) {
            if (CGDisplayIsBuiltin(displays[i])) return displays[i];
        }
    }
    return kCGNullDirectDisplay;
}

uint32_t typescape_wallpaper_display_id(void) {
    CGDirectDisplayID internal = typescape_prefers_builtin_display() ? builtinDisplay() : kCGNullDirectDisplay;
    return internal ? internal : CGMainDisplayID();
}

bool typescape_has_display_choice(void) {
    CGDirectDisplayID internal = builtinDisplay();
    return internal && internal != CGMainDisplayID();
}

void typescape_set_builtin_display(bool builtin) {
    [NSUserDefaults.standardUserDefaults setBool:builtin forKey:builtinPreference];
}

static atomic_bool surfaceVisible = false;
static atomic_bool studioVisible = false;

@interface TypescapeWindowVisibility : NSObject
- (instancetype)initWithSnapshot:(atomic_bool *)snapshot;
- (void)observeWindow:(NSWindow *)window changed:(void (*)(bool))changed;
@end

@implementation TypescapeWindowVisibility {
    __weak NSWindow *_window;
    void (*_changed)(bool);
    atomic_bool *_snapshot;
}

- (instancetype)initWithSnapshot:(atomic_bool *)snapshot {
    self = [super init];
    if (self) {
        _snapshot = snapshot;
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(occlusionChanged:)
                                                   name:NSWindowDidChangeOcclusionStateNotification object:nil];
        if (snapshot == &studioVisible) {
            [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(occlusionChanged:)
                name:TypescapeSessionAwakeDidChangeNotification object:nil];
        }
    }
    return self;
}

- (void)observeWindow:(NSWindow *)window changed:(void (*)(bool))changed {
    _window = window;
    _changed = changed;
    [self publish];
}

- (void)occlusionChanged:(NSNotification *)notification {
    if (notification.object == _window || [notification.name isEqualToString:TypescapeSessionAwakeDidChangeNotification]) {
        [self publish];
    }
}

- (void)publish {
    const bool visible = (_window.occlusionState & NSWindowOcclusionStateVisible) != 0
        && (_snapshot != &studioVisible || typescape_session_is_awake());
    const bool previous = atomic_exchange_explicit(_snapshot, visible, memory_order_relaxed);
    if (_changed && previous != visible) _changed(visible);
}

@end

void typescape_observe_wallpaper_visibility(void *windowPointer, void (*changed)(bool)) {
    if (!NSThread.isMainThread) return;
    static TypescapeWindowVisibility *observer;
    if (!observer) observer = [[TypescapeWindowVisibility alloc] initWithSnapshot:&surfaceVisible];
    [observer observeWindow:(__bridge NSWindow *)windowPointer changed:changed];
}

bool typescape_wallpaper_surface_visible(void) {
    return atomic_load_explicit(&surfaceVisible, memory_order_relaxed);
}

void typescape_observe_studio_visibility(void *windowPointer, void (*changed)(bool)) {
    if (!NSThread.isMainThread) return;
    static TypescapeWindowVisibility *observer;
    if (!observer) observer = [[TypescapeWindowVisibility alloc] initWithSnapshot:&studioVisible];
    [observer observeWindow:(__bridge NSWindow *)windowPointer changed:changed];
}

bool typescape_studio_surface_visible(void) {
    return atomic_load_explicit(&studioVisible, memory_order_relaxed);
}

@interface TypescapeWallpaperPlacement : NSObject
- (instancetype)initWithWindow:(NSWindow *)window;
- (BOOL)fitPrimaryScreen;
@end

@implementation TypescapeWallpaperPlacement {
    __weak NSWindow *_window;
}

- (instancetype)initWithWindow:(NSWindow *)window {
    self = [super init];
    if (self) {
        _window = window;
        [NSNotificationCenter.defaultCenter addObserver:self
                                               selector:@selector(displayChanged:)
                                                   name:NSApplicationDidChangeScreenParametersNotification
                                                 object:NSApplication.sharedApplication];
    }
    return self;
}

- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
}

- (BOOL)fitPrimaryScreen {
    NSWindow *window = _window;
    NSScreen *primary = nil;
    CGDirectDisplayID target = typescape_wallpaper_display_id();
    for (NSScreen *candidate in NSScreen.screens) {
        if ([candidate.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == target) { primary = candidate; break; }
    }
    if (!window || !primary || NSIsEmptyRect(primary.frame)) {
        return NO;
    }
    // Use AppKit points directly, including the menu-bar and camera band.
    // AppKit and the content view handle the drawable backing scale.
    NSRect frame = primary.frame;
    if (!NSEqualRects(frame, window.frame)) {
        [window setFrame:frame display:NO animate:NO];
    }
    window.contentView.needsDisplay = YES;
    return NSContainsRect(window.frame, frame);
}

- (void)displayChanged:(NSNotification *)notification {
    (void)notification;
    [self fitPrimaryScreen];
}
@end

void typescape_observe_wallpaper_displays(void (*changed)(void)) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification
                                                        object:NSApplication.sharedApplication
                                                         queue:nil
                                                    usingBlock:^(__unused NSNotification *notification) {
            changed();
        }];
    });
}

bool typescape_place_wallpaper_window(void *windowPointer) {
    if (!windowPointer || !NSThread.isMainThread) {
        return false;
    }
    NSWindow *window = (__bridge NSWindow *)windowPointer;
    // AppKit's opening animation briefly insets even a correctly sized desktop window.
    window.animationBehavior = NSWindowAnimationBehaviorNone;
    window.level = CGWindowLevelForKey(kCGDesktopIconWindowLevelKey) - 1;
    window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorIgnoresCycle |
                                NSWindowCollectionBehaviorFullScreenNone;
    window.ignoresMouseEvents = YES;
    window.hasShadow = NO;
    window.opaque = YES;
    window.backgroundColor = [NSColor colorWithSRGBRed:4.0 / 255.0
                                                 green:5.0 / 255.0
                                                  blue:6.0 / 255.0
                                                 alpha:1.0];

    static char placementKey;
    TypescapeWallpaperPlacement *placement = objc_getAssociatedObject(window, &placementKey);
    if (!placement) {
        placement = [[TypescapeWallpaperPlacement alloc] initWithWindow:window];
        objc_setAssociatedObject(window, &placementKey, placement, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return [placement fitPrimaryScreen];
}

bool typescape_wallpaper_pointer(void *windowPointer, double *x, double *y) {
    if (!windowPointer || !NSThread.isMainThread) return false;
    NSWindow *window = (__bridge NSWindow *)windowPointer;
    NSView *view = window.contentView;
    if (!view) return false;
    NSRect bounds = view.bounds;
    if (NSIsEmptyRect(bounds)) return false;

    // The window and the cursor share AppKit screen points at any backing scale.
    NSPoint local = [view convertPoint:[window convertPointFromScreen:NSEvent.mouseLocation] fromView:nil];
    double horizontal = (local.x - NSMinX(bounds)) / NSWidth(bounds);
    double vertical = (view.isFlipped ? local.y - NSMinY(bounds) : NSMaxY(bounds) - local.y) / NSHeight(bounds);
    if (!(horizontal >= 0 && horizontal < 1 && vertical >= 0 && vertical < 1)) return false;
    *x = horizontal;
    *y = vertical;
    return true;
}
