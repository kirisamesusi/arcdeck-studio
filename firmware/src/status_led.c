#include "status_led.h"

static uint32_t breath(uint32_t now, uint32_t floor, uint32_t range) {
  uint32_t phase = now % 4000;
  uint32_t ramp = phase < 2000 ? phase : 4000 - phase;
  return floor + range * ramp * ramp / 4000000;
}

uint32_t psoc_status_pixel(const Touch *touch, uint32_t now) {
  // Match the touch input's 100 ms stale-frame limit. USB/game activity does
  // not establish a PSoC connection; only a recently accepted frame does.
  if (!touch->frames || now - touch->last_frame_ms > 100)
    return 26u << 16; // Red, approximately 10% of full scale, in GRB order.

  // A four-second blue breath, with a small visible floor and a 10% peak.
  return breath(now, 2, 24) << 8;
}

uint32_t prime_keys_status_pixel(bool session, uint32_t now) {
  // Dim purple in standby, brighter purple breathing during a session.
  uint32_t blue = session ? breath(now, 10, 16) : 6;
  return ((blue / 2) << 16) | (blue << 8);
}
