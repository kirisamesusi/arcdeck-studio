#include "lighting.h"
#include "core.h"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <assert.h>
#include <stdio.h>
#include <string.h>

// UI brightness 0..100 maps linearly onto a 0..128 (50%) LED output cap.
static int level_cap(int brightness) {
  return brightness * 128 / 100;
}

static void legacy_record(uint8_t record[16], uint8_t brightness) {
  LightPolicy legacy;
  lighting_defaults(&legacy);
  memcpy(record, "LTP1", 4);
  lighting_encode(&legacy, record + 4);
  record[7] = brightness;
  uint32_t crc = crc32(record, 12);
  for (int i = 0; i < 4; i++)
    record[12 + i] = (uint8_t)(crc >> (8 * i));
}

static void test_brightness_scale(void) {
  LightPolicy p, q;
  uint8_t wire[8], out[27];
  lighting_defaults(&p);
  const uint8_t accepted[] = {0, 20, 21, 100};
  for (size_t i = 0; i < sizeof accepted; i++) {
    lighting_encode(&p, wire);
    wire[3] = accepted[i];
    assert(lighting_decode(&q, wire, 8) && q.brightness == accepted[i]);
  }
  lighting_encode(&p, wire);
  wire[3] = 101;
  assert(!lighting_decode(&q, wire, 8));
  wire[3] = 255;
  assert(!lighting_decode(&q, wire, 8));

  // Brightness 0 is a valid "dark idle"; 100 reaches exactly the 128 cap.
  p.mode = 1;
  p.color[0] = p.color[1] = p.color[2] = 0xff;
  p.brightness = 0;
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  for (int i = 0; i < 27; i++)
    assert(!out[i]);
  p.brightness = 100;
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  assert(out[0] == 128 && out[26] == 128);
  p.brightness = 20;
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  assert(out[26] == level_cap(20));
  p.brightness = 21;
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  assert(out[26] == level_cap(21) && level_cap(21) > level_cap(20));

  // Record round trip keeps the new 0..100 scale (LTP2).
  uint8_t record[16];
  p.brightness = 100;
  lighting_record_encode(&p, record);
  assert(!memcmp(record, "LTP2", 4));
  assert(lighting_record_decode(&q, record) && q.brightness == 100);
  p.brightness = 0;
  lighting_record_encode(&p, record);
  assert(lighting_record_decode(&q, record) && q.brightness == 0);

  // Legacy LTP1 records (1..20) migrate x5 onto 0..100; anything else rejects.
  const uint8_t legacy_in[] = {1, 4, 20}, legacy_out[] = {5, 20, 100};
  for (size_t i = 0; i < sizeof legacy_in; i++) {
    legacy_record(record, legacy_in[i]);
    assert(lighting_record_decode(&q, record) && q.brightness == legacy_out[i]);
  }
  const uint8_t legacy_bad[] = {0, 21, 100};
  for (size_t i = 0; i < sizeof legacy_bad; i++) {
    legacy_record(record, legacy_bad[i]);
    assert(!lighting_record_decode(&q, record));
  }
}

int main(void) {
  LightPolicy p, q;
  lighting_defaults(&p);
  uint8_t wire[8], out[27];
  lighting_encode(&p, wire);
  assert(lighting_decode(&q, wire, 8));
  wire[2] = 4;
  assert(!lighting_decode(&q, wire, 8));
  lighting_encode(&p, wire);
  wire[3] = 101;
  assert(!lighting_decode(&q, wire, 8));
  uint8_t record[16];
  lighting_record_encode(&p, record);
  assert(lighting_record_decode(&q, record));
  record[7] ^= 1;
  assert(!lighting_record_decode(&q, record));
  memset(record, 255, 16);
  assert(!lighting_record_decode(&q, record));
  LightRuntime r = {0};
  assert(lighting_state(&p, &r, 0, false, false) == LIGHT_SLEEP);
  r.detection_session = true;
  assert(lighting_state(&p, &r, 0, false, true) == LIGHT_DETECTION);
  lighting_control(&r, 1000);
  assert(lighting_state(&p, &r, 1001, false, true) == LIGHT_GAME);
  assert(lighting_state(&p, &r, 181000, false, true) == LIGHT_SLEEP);
  lighting_control(&r, 200000);
  lighting_closed(&r, 200001);
  assert(lighting_state(&p, &r, 200002, false, true) == LIGHT_GAME);
  assert(lighting_state(&p, &r, 380001, false, true) == LIGHT_SLEEP);
  p.mode = 1;
  LightRuntime detection_only = {0};
  detection_only.detection_session = true;
  assert(lighting_state(&p, &detection_only, 0, false, true) == LIGHT_IDLE);
  assert(lighting_state(&p, &r, 200002, false, true) == LIGHT_IDLE);
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  assert(out[2] > 0 && out[26] > 0);
  for (int i = 0; i < 27; i++)
    assert(out[i] <= level_cap(p.brightness));
  p.mode = 2;
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  for (int i = 0; i < 27; i++)
    assert(out[i] == 0);
  lighting_effect(&p, LIGHT_IDLE, 2000, out);
  assert(out[2] > 0);
  p.mode = 3;
  uint8_t other[27];
  lighting_effect(&p, LIGHT_IDLE, 0, out);
  lighting_effect(&p, LIGHT_IDLE, 2300, other);
  assert(memcmp(out, other, 24));
  lighting_effect(&p, LIGHT_SLEEP, 2000, out);
  for (int i = 0; i < 27; i++)
    assert(!out[i]);
  r = (LightRuntime){0};
  lighting_control(&r, 0xffffff00u);
  assert(lighting_state(&p, &r, 200, false, false) == LIGHT_GAME);
  for (int mode = 0; mode <= 3; mode++)
    for (int brightness = 0; brightness <= 100; brightness++) {
      p.mode = mode;
      p.brightness = brightness;
      lighting_encode(&p, wire);
      assert(lighting_decode(&q, wire, 8));
      for (uint32_t time = 0; time < 7000; time += 71) {
        lighting_effect(&p, LIGHT_IDLE, time, out);
        for (int i = 0; i < 27; i++)
          assert(out[i] <= level_cap(brightness));
      }
    }
  test_brightness_scale();
  puts("LIGHTING PASS: policy validation, boot-off, detection, game priority, "
       "close delay, idle effects, 0..100 brightness bounds, LTP1 migration, "
       "uint32 wrap");
}
