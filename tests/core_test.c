#include "core.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static int packets;
static void packet(uint8_t cmd, uint8_t seq, const uint8_t *p, uint16_t n,
                   void *ctx) {
  (void)ctx;
  assert(cmd == 4 && seq == 9 && n == 3 && p[2] == 3);
  packets++;
}
int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--vectors")) {
    Config c;
    uint8_t wire[CONFIG_SIZE], packet_bytes[32], payload[] = {1, 2, 3};
    config_defaults(&c);
    config_encode(&c, wire);
    printf("CONFIG ");
    for (size_t i = 0; i < sizeof wire; i++)
      printf("%02x", wire[i]);
    printf("\nPACKET ");
    size_t n = mgmt_encode(packet_bytes, 4, 9, payload, sizeof payload);
    for (size_t i = 0; i < n; i++)
      printf("%02x", packet_bytes[i]);
    puts("");
    return 0;
  }
  assert(crc16((const uint8_t *)"123456789", 9) == 0x29b1);
  assert(crc32((const uint8_t *)"123456789", 9) == 0xcbf43926);
  Config c, decoded;
  config_defaults(&c);
  uint8_t data[CONFIG_SIZE];
  config_encode(&c, data);
  assert(config_decode(&decoded, data, sizeof data));
  assert(decoded.threshold[33] == 2000 && decoded.map[33] == 33 &&
         decoded.key[11] == 0x3d);
  data[69] = 0;
  assert(!config_decode(&decoded, data, sizeof data));
  assert(decoded.map[1] == 1);
  config_encode(&c, data);
  data[120] = 2;
  assert(!config_decode(&decoded, data, sizeof data));
  uint8_t msg[32], payload[3] = {1, 2, 3};
  size_t size = mgmt_encode(msg, 4, 9, payload, 3);
  MgmtParser mp = {0};
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 1, packet, NULL);
  assert(packets == 1);
  msg[size - 1] ^= 1;
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 2, packet, NULL);
  assert(packets == 1);
  msg[size - 1] ^= 1;
  for (size_t i = 0; i < 5; i++)
    mgmt_feed(&mp, msg[i], 3, packet, NULL);
  for (size_t i = 5; i < size; i++)
    mgmt_feed(&mp, msg[i], 500, packet, NULL);
  assert(packets == 1);
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 1000, packet, NULL);
  assert(packets == 2);
  Touch t = {0};
  PsocParser parser = {0};
  uint8_t frame[70] = {0};
  for (int i = 0; i < 34; i++) {
    frame[2 + i * 2] = 0x10;
    frame[3 + i * 2] = 0x27;
  }
  uint32_t us = 10000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 1 && t.raw[33] == 10000);
  touch_tick(&t, &c, us / 1000);
  assert(t.calibrated && !t.active[0]);
  t.raw[8] = 13000;
  t.frames++;
  touch_tick(&t, &c, us / 1000 + 1);
  assert(t.active[8]);
  uint8_t packed[7];
  touch_pack5(&t, packed);
  assert(packed[1] == 8);
  touch_tick(&t, &c, us / 1000 + 101);
  assert(!t.active[8] && !t.calibrated);
  /* Zero-valued samples are valid payload, not a new frame header. */
  memset(frame, 0, sizeof frame);
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 3 && t.raw[0] == 0);
  /* A malformed frame locks out a continuous stream until the next gap. */
  frame[0] = 1;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  frame[0] = 0;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 3 && t.errors == 1);
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 4);
  /* New format requires a checksum; never auto-switch the selected format. */
  frame[1] = 0x34;
  frame[2] = 0x12;
  frame[69] = 0x46;
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 1);
  }
  assert(t.frames == 5 && t.raw[0] == 0x1234);
  frame[69] ^= 1;
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 1);
  }
  assert(t.frames == 5 && t.errors == 2);
  /* A/D uses mapped samples and frame counts, not repeated millisecond ticks. */
  memset(&t, 0, sizeof t);
  t.frames = 1;
  t.last_frame_ms = 1000;
  for (int i = 0; i < 34; i++)
    t.raw[i] = 10000;
  touch_calibrate(&t);
  c.map[0] = 16;
  c.map[16] = 0;
  t.raw[16] = 14000;
  t.frames++;
  touch_tick(&t, &c, 1001);
  assert(t.baseline[16] == 10000 && t.active[0] && t.held_frames[0] == 1);
  touch_tick(&t, &c, 1002);
  assert(t.held_frames[0] == 1);
  t.raw[16] = 10000;
  t.frames++;
  touch_tick(&t, &c, 1003);
  assert(t.active[0]);
  t.frames++;
  touch_tick(&t, &c, 1004);
  assert(!t.active[0] && t.cooldown[0] == 2);
  /* A saturated absolute reading alone does not force an unrelated touch. */
  t.raw[8] = 65535;
  t.baseline[8] = 65535;
  t.frames++;
  touch_tick(&t, &c, 1005);
  assert(!t.active[8]);
  puts("CORE PASS: CRC, config validation, framed commands, both PSoC formats, "
       "resync, timeout, mapping and frame-based dynamic release");
  return 0;
}
