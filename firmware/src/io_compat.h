#pragma once
#include "core.h"
#define IO_INPUT_BYTES 24
#define IO_COMMAND_BYTES 64
typedef struct {
  uint8_t from[8][3], target[8][3];
  uint32_t at[8], duration[8];
} IoFade;
// A NULL touch source leaves the touch bitmap zero.
void io_input_report(uint8_t out[IO_INPUT_BYTES], uint16_t buttons,
                     const Touch *touch, uint16_t sequence);
bool io_command_valid(const uint8_t *packet, size_t received, size_t *length);
bool io_button_lights(IoFade *fade, uint8_t rgb[24], const uint8_t *payload,
                       size_t length, uint32_t now);
void io_fade_tick(IoFade *fade, uint8_t rgb[24], uint32_t now);
void curva_hid_command_received(const uint8_t *p, uint16_t n);
uint16_t curva_hid_input_get(uint8_t *p, uint16_t n);
