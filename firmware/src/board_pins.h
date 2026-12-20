#pragma once
#include <stdbool.h>
#include <stdint.h>

#define PIN_BTN_MAIN_0 7
#define PIN_BTN_MAIN_1 8
#define PIN_BTN_MAIN_2 9
#define PIN_BTN_MAIN_3 10
#define PIN_BTN_MAIN_4 11
#define PIN_BTN_MAIN_5 12
#define PIN_BTN_MAIN_6 13
#define PIN_BTN_MAIN_7 14
#define PIN_BTN_FUNC_0 0
#define PIN_BTN_FUNC_1 15
#define PIN_BTN_FUNC_2 26
#define PIN_BTN_FUNC_3 27
#define PIN_BTN_FUNC_4 28
#define PIN_BTN_FUNC_5 29
#define PIN_LED_WS2812 3
#define PIN_LED_STATUS 16
#define PIN_PSOC_UART_RX 1
#define PIN_PSOC_XRES 2
#define PIN_NFC_UART_RX 4
#define PIN_NFC_UART_TX 5
#define PIN_NFC_LED_DIN 6
#define PIN_GAME_UART_TX 20
#define PIN_GAME_UART_RX 21

#if ARCDECK_PRIME_KEYS
#define BOARD_BUTTON_DEFAULT_ACTIVE_HIGH_MASK 0u
#else
#define BOARD_BUTTON_DEFAULT_ACTIVE_HIGH_MASK 0x00ffu
#endif
static inline bool board_button_pull_down(unsigned index, uint16_t active_high) {
#if !ARCDECK_PRIME_KEYS
  // GP1A173LCS5F releases its open collector when the beam is blocked.
  if (index < 8)
    return false;
#endif
  return (active_high & (1u << index)) != 0;
}

#define BOARD_PSOC_XRES_STARTUP_LEVEL 0
#define BOARD_PSOC_XRES_RUN_LEVEL 1

// Wire order for the 14-bit button masks and key usage array.
#define BOARD_BUTTON_PINS(X)                                                   \
  X(PIN_BTN_MAIN_0) X(PIN_BTN_MAIN_1) X(PIN_BTN_MAIN_2) X(PIN_BTN_MAIN_3)       \
  X(PIN_BTN_MAIN_4) X(PIN_BTN_MAIN_5) X(PIN_BTN_MAIN_6) X(PIN_BTN_MAIN_7)       \
  X(PIN_BTN_FUNC_0) X(PIN_BTN_FUNC_1) X(PIN_BTN_FUNC_2) X(PIN_BTN_FUNC_3)       \
  X(PIN_BTN_FUNC_4) X(PIN_BTN_FUNC_5)

#if ARCDECK_PRIME_KEYS
#define BOARD_PSOC_PINS(X)
#else
#define BOARD_PSOC_PINS(X) X(PIN_PSOC_UART_RX) X(PIN_PSOC_XRES)
#endif
#define BOARD_USED_PINS(X)                                                     \
  BOARD_BUTTON_PINS(X) X(PIN_LED_WS2812) X(PIN_LED_STATUS)                      \
  X(PIN_GAME_UART_TX) X(PIN_GAME_UART_RX) BOARD_PSOC_PINS(X)                     \
  X(PIN_NFC_UART_RX) X(PIN_NFC_UART_TX) X(PIN_NFC_LED_DIN)

#define BOARD_GPIO_RANGE(pin)                                                   \
  _Static_assert((pin) >= 0 && (pin) < 30, #pin " must be a valid RP2040 GPIO");
BOARD_USED_PINS(BOARD_GPIO_RANGE)
#undef BOARD_GPIO_RANGE

// Disjoint one-bit masks have the same sum and bitwise OR.
#define BOARD_GPIO_SUM(pin) + (1ull << (pin))
#define BOARD_GPIO_OR(pin) | (1ull << (pin))
_Static_assert((0 BOARD_USED_PINS(BOARD_GPIO_SUM)) ==
                   (0 BOARD_USED_PINS(BOARD_GPIO_OR)),
               "ArcDeck GPIO assignments overlap");
#undef BOARD_GPIO_SUM
#undef BOARD_GPIO_OR
#undef BOARD_USED_PINS
#undef BOARD_PSOC_PINS
