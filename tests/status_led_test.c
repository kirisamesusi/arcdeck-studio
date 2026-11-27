#include "status_led.h"
#include <assert.h>
#include <stdio.h>

static void assert_blue(uint32_t pixel) {
  assert((pixel & 0xffff00ffu) == 0);
  assert((pixel >> 8) >= 2 && (pixel >> 8) <= 26);
}
int main(void) {
  Touch touch = {0};
  const uint32_t red = 26u << 16;
  assert(psoc_status_pixel(&touch, 0) == red);
  assert(psoc_status_pixel(&touch, 100000) == red);

  // Noise and an incomplete packet must not make an absent PSoC look present.
  PsocParser parser = {0};
  for (unsigned i = 0; i < 70; i++)
    assert(!psoc_feed(&parser, &touch, 0xff, i * 44, 0));
  assert(psoc_status_pixel(&touch, 5) == red);
  for (unsigned i = 0; i < 69; i++)
    assert(!psoc_feed(&parser, &touch, 0, 5000 + i * 44, 0));
  assert(psoc_status_pixel(&touch, 8) == red);
  assert(psoc_feed(&parser, &touch, 0, 5000 + 69 * 44, 0));
  assert_blue(psoc_status_pixel(&touch, 8));

  touch.frames = 1;
  touch.last_frame_ms = 1000;
  assert_blue(psoc_status_pixel(&touch, 1100));
  assert(psoc_status_pixel(&touch, 1101) == red);
  touch.last_frame_ms = 1102;
  assert_blue(psoc_status_pixel(&touch, 1102));

  // Scan a full breathing cycle: only blue, a bounded peak, slow fade, repeat.
  uint32_t first = 0, peak = 0, previous = 0;
  for (uint32_t now = 0; now <= 4000; now += 10) {
    touch.last_frame_ms = now;
    uint32_t pixel = psoc_status_pixel(&touch, now);
    assert_blue(pixel);
    uint32_t blue = pixel >> 8;
    if (!now)
      first = blue;
    if (now == 2000)
      peak = blue;
    if (now && now <= 2000)
      assert(blue >= previous);
    if (now > 2000)
      assert(blue <= previous);
    previous = blue;
  }
  assert(first == 2 && peak == 26 && previous == first);
  touch.last_frame_ms = 0xffffffd0u;
  assert_blue(psoc_status_pixel(&touch, 20));
  assert(psoc_status_pixel(&touch, 60) == red);
  puts("STATUS LED PASS: boot red, valid-frame detection, stale/recovery, "
       "4-second blue breath, 10% limit, GRB packing, uint32 wrap");
}
