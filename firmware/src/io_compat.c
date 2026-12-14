#include "io_compat.h"
#include <string.h>
void io_input_report(uint8_t out[IO_INPUT_BYTES], uint16_t buttons,
                     const Touch *touch, uint16_t sequence) {
  memset(out, 0, IO_INPUT_BYTES);
  out[0] = buttons;
  out[1] = (buttons >> 8) & 0x3f;
  out[2] = sequence;
  out[3] = sequence >> 8;
  if (!touch)
    return;
  for (unsigned i = 0; i < 34; i++)
    if (touch->active[i] && touch_output_allowed(touch, i))
      out[4 + i / 8] |= 1u << (i % 8);
}
bool io_command_valid(const uint8_t *p, size_t received, size_t *length) {
  if (received < 4 || received > IO_COMMAND_BYTES || p[0] != 0xff)
    return false;
  size_t n = (size_t)p[2] + 4;
  if (n > received || n > IO_COMMAND_BYTES)
    return false;
  uint8_t sum = 0;
  for (size_t i = 0; i + 1 < n; i++)
    sum += p[i];
  if (sum != p[n - 1])
    return false;
  *length = n;
  return true;
}
void io_fade_tick(IoFade *f, uint8_t rgb[24], uint32_t now) {
  for (unsigned i = 0; i < 8; i++) {
    uint32_t duration = f->duration[i];
    if (!duration)
      continue;
    uint32_t elapsed = now - f->at[i];
    if (elapsed >= duration) {
      memcpy(rgb + 3 * i, f->target[i], 3);
      f->duration[i] = 0;
    } else
      for (unsigned j = 0; j < 3; j++)
        rgb[3 * i + j] = ((uint32_t)f->from[i][j] * (duration - elapsed) +
                           (uint32_t)f->target[i][j] * elapsed) / duration;
  }
}
bool io_button_lights(IoFade *f, uint8_t rgb[24], const uint8_t *p,
                       size_t n, uint32_t now) {
  if (n != 24 && n != 25 && n != 32 && n != 56)
    return false;
  io_fade_tick(f, rgb, now);
  for (unsigned i = 0; i < 8; i++) {
    const uint8_t *target = p + 3 * i, *from = rgb + 3 * i;
    uint8_t speed = n == 25 ? p[24] : 0;
    if (n == 32) {
      target = p + 4 * i;
      speed = target[3];
    } else if (n == 56) {
      from = p + 7 * i;
      target = from + 3;
      speed = from[6];
    }
    memcpy(f->from[i], from, 3);
    memcpy(f->target[i], target, 3);
    f->at[i] = now;
    f->duration[i] = speed ? (4095u / speed) * 8 : 0;
    memcpy(rgb + 3 * i, speed ? f->from[i] : target, 3);
  }
  return true;
}
