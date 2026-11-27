#include "io_compat.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
int main(void) {
  Touch t = {0};
  uint8_t report[24];
  for (unsigned i = 0; i < 34; i++) {
    memset(t.active, 0, 34);
    t.active[i] = 1;
    io_input_report(report, 0x3fff, &t, 0x1234);
    assert(report[0] == 255 && report[1] == 63);
    assert(report[2] == 0x34 && report[3] == 0x12);
    for (unsigned j = 0; j < 5; j++)
      assert(report[4 + j] == (i / 8 == j ? (1u << (i % 8)) : 0));
    for (unsigned j = 9; j < sizeof report; j++)
      assert(!report[j]);
  }
  memset(report, 0xff, sizeof report);
  io_input_report(report, 0x3fff, NULL, 0x1234);
  assert(report[0] == 255 && report[1] == 63);
  assert(report[2] == 0x34 && report[3] == 0x12);
  for (unsigned i = 4; i < sizeof report; i++)
    assert(report[i] == 0);

  uint8_t command[64] = {0xff, 0x11, 0, 0x10};
  size_t n = 0;
  assert(io_command_valid(command, 64, &n) && n == 4);
  assert(io_command_valid(command, 4, &n));
  assert(!io_command_valid(command, 3, &n));
  command[3] ^= 1;
  assert(!io_command_valid(command, 64, &n));
  command[3] ^= 1;
  command[2] = 61;
  assert(!io_command_valid(command, 64, &n));
  IoFade f = {0};
  uint8_t rgb[24] = {0}, payload[56] = {0};
  for (unsigned i = 0; i < 8; i++) {
    payload[7 * i] = 100;
    payload[7 * i + 3] = 200;
    payload[7 * i + 4] = 80;
    payload[7 * i + 5] = 40;
    payload[7 * i + 6] = i == 0 ? 0 : 255;
  }
  assert(io_button_lights(&f, rgb, payload, 56, 1000));
  assert(rgb[0] == 200 && rgb[1] == 80 && rgb[2] == 40);
  assert(rgb[3] == 100 && f.duration[1] == 128);
  io_fade_tick(&f, rgb, 1064);
  assert(rgb[3] == 150 && rgb[4] == 40 && rgb[5] == 20);
  io_fade_tick(&f, rgb, 1128);
  assert(rgb[3] == 200 && rgb[4] == 80 && !f.duration[1]);
  uint8_t before[24];
  memcpy(before, rgb, 24);
  assert(!io_button_lights(&f, rgb, payload, 55, 1200));
  assert(!memcmp(before, rgb, 24));
  memset(payload, 0, sizeof payload);
  payload[0] = 20;
  assert(io_button_lights(&f, rgb, payload, 24, 2000));
  assert(rgb[0] == 20 && !rgb[1]);
  payload[0] = 100;
  payload[24] = 255;
  assert(io_button_lights(&f, rgb, payload, 25, 3000));
  io_fade_tick(&f, rgb, 3064);
  assert(rgb[0] == 60);
  memset(payload, 0, sizeof payload);
  payload[0] = 200;
  payload[3] = 255;
  assert(io_button_lights(&f, rgb, payload, 32, 0xffffffc0));
  io_fade_tick(&f, rgb, 0x40);
  assert(rgb[0] == 200 && !f.duration[0]);
  puts("IO PASS: 34 touch bits, key status, sequence, padded HID command validation, per-key fade layouts and wrap");
}
