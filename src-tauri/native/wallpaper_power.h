#ifndef TYPESCAPE_WALLPAPER_POWER_H
#define TYPESCAPE_WALLPAPER_POWER_H

#include <stdbool.h>

#ifdef __OBJC__
#import <Foundation/Foundation.h>
FOUNDATION_EXPORT NSNotificationName const TypescapeSessionAwakeDidChangeNotification;
#endif

typedef void (*TypescapeMotionChanged)(bool allowed);

// Install one observer per process on the main thread. Changes to motion or
// session wakefulness are reported there. Both snapshots are thread-safe.
void typescape_observe_wallpaper_motion(TypescapeMotionChanged callback);
bool typescape_wallpaper_motion_allowed(void);
bool typescape_session_is_awake(void);

#endif
