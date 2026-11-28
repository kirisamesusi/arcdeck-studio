#include "lighting.h"
#include "core.h"
#include <string.h>
void lighting_defaults(LightPolicy *p) {
  *p = (LightPolicy){1, 0, 50, 3, {0x57, 0x9b, 0xff}};
}
void lighting_encode(const LightPolicy *p, uint8_t out[LIGHT_POLICY_SIZE]) {
  out[0] = 1;
  out[1] = p->detection;
  out[2] = p->mode;
  out[3] = p->brightness;
  out[4] = p->minutes;
  memcpy(out + 5, p->color, 3);
}
bool lighting_decode(LightPolicy *p, const uint8_t *b, unsigned len) {
  if (len != LIGHT_POLICY_SIZE || b[0] != 1 || b[1] > 1 || b[2] > 3 ||
      b[3] > 100 || b[4] < 1 || b[4] > 30)
    return false;
  *p = (LightPolicy){b[1], b[2], b[3], b[4], {b[5], b[6], b[7]}};
  return true;
}
void lighting_record_encode(const LightPolicy *p, uint8_t out[16]) {
  memcpy(out, "LTP2", 4);
  lighting_encode(p, out + 4);
  uint32_t crc = crc32(out, 12);
  for (int i = 0; i < 4; i++)
    out[12 + i] = crc >> (8 * i);
}
bool lighting_record_decode(LightPolicy *p, const uint8_t record[16]) {
  uint32_t crc = (uint32_t)record[12] | (uint32_t)record[13] << 8 |
                 (uint32_t)record[14] << 16 | (uint32_t)record[15] << 24;
  if (crc != crc32(record, 12))
    return false;
  if (!memcmp(record, "LTP2", 4))
    return lighting_decode(p, record + 4, LIGHT_POLICY_SIZE);
  // Migrate legacy LTP1 (1..20 idle brightness) onto the 0..100 global scale.
  if (!memcmp(record, "LTP1", 4) && record[7] >= 1 && record[7] <= 20) {
    uint8_t migrated[LIGHT_POLICY_SIZE];
    memcpy(migrated, record + 4, LIGHT_POLICY_SIZE);
    migrated[3] = (uint8_t)(migrated[3] * 5);
    return lighting_decode(p, migrated, LIGHT_POLICY_SIZE);
  }
  return false;
}
void lighting_control(LightRuntime *r, uint32_t now) {
  r->last = now;
  r->seen = true;
  r->closed = false;
  r->detection_session = false;
}
void lighting_closed(LightRuntime *r, uint32_t now) {
  if (r->seen && !r->closed) {
    r->closed = true;
    r->closed_at = now;
  }
}
uint8_t lighting_state(const LightPolicy *p, const LightRuntime *r,
                       uint32_t now, bool game_alive, bool host_alive) {
  uint32_t timeout = (uint32_t)p->minutes * 60000;
  if (r->seen && !r->closed && (game_alive || now - r->last < timeout))
    return LIGHT_GAME;
  if (p->mode)
    return LIGHT_IDLE;
  if (host_alive && r->detection_session && p->detection)
    return LIGHT_DETECTION;
  if (r->seen && r->closed && now - r->closed_at < timeout)
    return LIGHT_GAME;
  return LIGHT_SLEEP;
}
static uint8_t scale(uint8_t color, uint32_t level) {
  return ((uint32_t)color * color / 255) * level / 255;
}
void lighting_effect(const LightPolicy *p, uint8_t state, uint32_t now,
                     uint8_t out[27]) {
  memset(out, 0, 27);
  if (state == LIGHT_SLEEP)
    return;
  // UI 0..100 maps linearly to 0..50% actual LED output cap (128/255).
  uint32_t level = (uint32_t)p->brightness * 128 / 100;
  if (state == LIGHT_IDLE && p->mode == 2) {
    uint32_t phase = now % 4000, triangle = phase < 2000 ? phase : 4000 - phase;
    level = level * triangle / 2000;
  }
  for (int i = 0; i < 8; i++) {
    uint8_t c[3];
    memcpy(c, p->color, 3);
    if (state == LIGHT_IDLE && p->mode == 3) {
      // Rotate the chosen RGB color through a cyclic channel crossfade.
      uint32_t phase = (now % 6000) * 3 / 6000,
               part = (now % 2000) * 255 / 2000;
      for (int j = 0; j < 3; j++)
        c[j] = ((uint32_t)p->color[(j + phase) % 3] * (255 - part) +
                (uint32_t)p->color[(j + phase + 1) % 3] * part) /
               255;
    }
    for (int j = 0; j < 3; j++)
      out[3 * i + j] = scale(c[j], level);
  }
  uint8_t maximum = p->color[0];
  for (int i = 1; i < 3; i++)
    if (p->color[i] > maximum)
      maximum = p->color[i];
  out[24] = out[25] = out[26] = level * maximum / 255;
}
