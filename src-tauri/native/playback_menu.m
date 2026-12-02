#import <AppKit/AppKit.h>

typedef void (*TSPlaybackAction)(void);

@interface TSPlaybackMenu : NSObject
@property(nonatomic) TSPlaybackAction openStudio;
@property(nonatomic) TSPlaybackAction stopPlayback;
- (void)open:(id)sender;
- (void)stop:(id)sender;
@end

@implementation TSPlaybackMenu
- (void)open:(id)sender { self.openStudio(); }
- (void)stop:(id)sender { self.stopPlayback(); }
@end

// The Rust controller calls this on the AppKit main thread. The item exists
// only while live wallpaper or system audio can still be running.
void typescape_update_playback_menu(bool wallpaper, bool systemAudio,
    TSPlaybackAction openStudio, TSPlaybackAction stopPlayback) {
    static NSStatusItem *item;
    static TSPlaybackMenu *target;
    static NSMenuItem *stop;
    NSStatusBar *bar = NSStatusBar.systemStatusBar;
    if (!wallpaper && !systemAudio) {
        if (item) [bar removeStatusItem:item];
        item = nil;
        stop = nil;
        target = nil;
        return;
    }

    if (!item) {
        target = [TSPlaybackMenu new];
        target.openStudio = openStudio;
        target.stopPlayback = stopPlayback;
        item = [bar statusItemWithLength:NSVariableStatusItemLength];
        NSImage *icon = [NSImage imageWithSystemSymbolName:@"desktopcomputer"
            accessibilityDescription:@"Typescape playback"];
        icon.template = YES;
        if (icon) item.button.image = icon;
        else item.button.title = @"Typescape";
        item.button.toolTip = @"Typescape playback";
        [item.button setAccessibilityLabel:@"Typescape playback"];

        NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Typescape"];
        NSMenuItem *open = [menu addItemWithTitle:@"Open Studio"
            action:@selector(open:) keyEquivalent:@""];
        open.target = target;
        stop = [menu addItemWithTitle:@"" action:@selector(stop:) keyEquivalent:@""];
        stop.target = target;
        item.menu = menu;
    }
    stop.title = wallpaper ? @"Stop Live Wallpaper and Music" : @"Stop System Audio";
}
