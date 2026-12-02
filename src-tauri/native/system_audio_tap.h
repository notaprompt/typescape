#ifndef TYPESCAPE_SYSTEM_AUDIO_TAP_H
#define TYPESCAPE_SYSTEM_AUDIO_TAP_H

#import <Foundation/Foundation.h>
#include "system_audio_pcm.h"

@interface TSAudioTap : NSObject
- (OSStatus)start;
- (BOOL)stop;
- (void)setAnalyzing:(BOOL)analyzing;
- (TSAudioEnergy)takeEnergy;
@end

#endif
