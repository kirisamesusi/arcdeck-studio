#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum {
  PN532_PENDING,
  PN532_OK,
  PN532_NO_RESPONSE,
  PN532_LINK_ERROR,
} Pn532Result;

void pn532_tick(uint32_t now);
bool pn532_idle(void);
void pn532_wake(uint32_t now);
void pn532_abort(uint32_t now);
void pn532_command(uint8_t command, const uint8_t *data, size_t size,
                   uint32_t now, uint32_t timeout);
Pn532Result pn532_take(const uint8_t **data, size_t *size);
