#pragma once

#include "windows.hpp"

using MaiTouch = void (__cdecl *)(uint8_t player, const uint8_t *seven_bytes);

extern "C" {
uint16_t mai2_io_get_api_version();
HRESULT mai2_io_init();
HRESULT mai2_io_poll();
void mai2_io_get_opbtns(uint8_t *out);
void mai2_io_get_gamebtns(uint16_t *player_one, uint16_t *player_two);
HRESULT mai2_io_touch_init(MaiTouch callback);
void mai2_io_touch_update(uint8_t player_one, uint8_t player_two);
void mai2_io_touch_set_sens();
HRESULT mai2_io_led_init();
void mai2_io_led_gs_update(uint8_t player, const uint8_t *rgb_speed);
HRESULT mai2_io_led_set_fet_output(uint8_t player, const uint8_t *three_bytes);
void mai2_io_led_billboard_set(uint8_t player, const uint8_t *rgb);
void mai2_io_led_cam_set();
void mai2_io_led_dc_update();
}
