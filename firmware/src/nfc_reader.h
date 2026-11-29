#pragma once

#include <stdbool.h>
#include <stdint.h>

enum { NFC_CDC_PORT = 3, NFC_STATUS_SIZE = 36 };

void nfc_reader_init(uint32_t now);
void nfc_reader_task(uint32_t now);
void nfc_reader_stop_studio(void);
void nfc_reader_disconnected(void);
bool nfc_reader_game_active(uint32_t now);
uint8_t nfc_reader_control(uint8_t op, uint8_t arg, uint32_t now);
void nfc_reader_status(uint8_t out[NFC_STATUS_SIZE], uint32_t now);
