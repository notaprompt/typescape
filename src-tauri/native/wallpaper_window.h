#ifndef TYPESCAPE_WALLPAPER_WINDOW_H
#define TYPESCAPE_WALLPAPER_WINDOW_H

#include <stdbool.h>
#include <stdint.h>

// The Studio and its native helper must place the surface and still on the same screen.
uint32_t typescape_wallpaper_display_id(void);
bool typescape_prefers_builtin_display(void);
bool typescape_has_display_choice(void);
void typescape_set_builtin_display(bool builtin);

// Pass an AppKit NSWindow on the main thread. Its placement is refreshed when
// macOS changes the display configuration.
bool typescape_place_wallpaper_window(void *window);

// Read the normalized cursor position in the current wallpaper view on the main thread.
bool typescape_wallpaper_pointer(void *window, double *x, double *y);

// AppKit delivers primary-display changes on the main thread.
void typescape_observe_wallpaper_displays(void (*changed)(void));

// Observe one desktop window per process on the AppKit main thread. The
// callback runs on that thread and the snapshot is safe to read on any thread.
void typescape_observe_wallpaper_visibility(void *window, void (*changed)(bool visible));
bool typescape_wallpaper_surface_visible(void);
void typescape_observe_studio_visibility(void *window, void (*changed)(bool visible));
bool typescape_studio_surface_visible(void);

#endif
