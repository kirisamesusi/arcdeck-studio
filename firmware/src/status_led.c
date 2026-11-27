#include "status_led.h"

uint32_t psoc_status_pixel(const Touch *touch, uint32_t now) {
  // Match the touch input's 100 ms stale-frame limit. USB/game activity does
  // not establish a PSoC connection; only a recently accepted frame does.
  if (!touch->frames || now - touch->last_frame_ms > 100)
    return 26u << 16; // Red, approximately 10% of full scale, in GRB order.

  // A four-second blue breath, with a small visible floor and a 10% peak.
  uint32_t phase = now % 4000;
  uint32_t ramp = phase < 2000 ? phase : 4000 - phase;
  uint32_t blue = 2 + 24 * ramp * ramp / 4000000;
  return blue << 8;
}
