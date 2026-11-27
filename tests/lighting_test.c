#include "lighting.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
int main(void) {
  LightPolicy p, q;
  lighting_defaults(&p);
  uint8_t wire[8], out[27];
  lighting_encode(&p, wire);
  assert(lighting_decode(&q, wire, 8));
  wire[2] = 4;
  assert(!lighting_decode(&q, wire, 8));
  lighting_encode(&p, wire);
  wire[3] = 21;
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
    assert(out[i] <= 21);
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
    for (int brightness = 1; brightness <= 20; brightness++) {
      p.mode = mode;
      p.brightness = brightness;
      lighting_encode(&p, wire);
      assert(lighting_decode(&q, wire, 8));
      for (uint32_t time = 0; time < 7000; time += 71) {
        lighting_effect(&p, LIGHT_IDLE, time, out);
        for (int i = 0; i < 27; i++)
          assert(out[i] <= brightness * 255 / 100);
      }
    }
  puts("LIGHTING PASS: policy validation, boot-off, detection, game priority, "
       "close delay, idle effects, brightness bounds, uint32 wrap");
}
