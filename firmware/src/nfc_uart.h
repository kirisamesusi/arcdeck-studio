#pragma once

#include <stdbool.h>
#include <stdint.h>

void nfc_uart_init(void);
bool nfc_uart_read(uint8_t *byte);
bool nfc_uart_writable(void);
void nfc_uart_write(uint8_t byte);
void nfc_uart_discard_input(void);
// Returns and clears whether the RX ring dropped bytes since the last call or
// discard. A true result means buffered input is no longer contiguous.
bool nfc_uart_take_overflow(void);
