#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum {
  NFC_LIGHT_SM = 2, NFC_LIGHT_POLICY_SIZE = 8, NFC_LIGHT_RECORD_SIZE = 16,
  NFC_LIGHT_STATUS_SIZE = 10,
};

void nfc_light_load_defaults(void);
bool nfc_light_record_decode(const uint8_t record[NFC_LIGHT_RECORD_SIZE]);
void nfc_light_record_encode(uint8_t record[NFC_LIGHT_RECORD_SIZE]);
bool nfc_light_dirty(void);
void nfc_light_saved(void);
bool nfc_light_apply(const uint8_t *bytes, size_t len, uint32_t now);
void nfc_light_status(uint8_t out[NFC_LIGHT_STATUS_SIZE], uint32_t now,
                      bool game_active);
void nfc_light_init(uint32_t now);
void nfc_light_wake(uint32_t now);
void nfc_light_tap(uint32_t now);
void nfc_light_game_rgb(const uint8_t color[3], uint32_t now);
void nfc_light_game_ended(void);
void nfc_light_task(uint32_t now, bool game_active);
