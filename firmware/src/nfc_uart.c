#include "nfc_uart.h"
#include "board_pins.h"
#include "hardware/clocks.h"
#include "hardware/gpio.h"
#include "hardware/irq.h"
#include "hardware/pio.h"
#include "hardware/sync.h"
#include "pio_uart.pio.h"

enum { RX_SM = 0, TX_SM = 1, RX_MASK = 1023 };

static uint8_t rx_ring[RX_MASK + 1];
static volatile uint16_t rx_head, rx_tail;
static volatile bool rx_overflow;

static void on_pio_rx(void) {
  // A joined FIFO holds eight bytes. Bound the interrupt even on a busy line.
  for (unsigned i = 0; i < 8 && !pio_sm_is_rx_fifo_empty(pio1, RX_SM); ++i) {
    uint8_t byte = pio_sm_get(pio1, RX_SM) >> 24;
    uint16_t next = (rx_head + 1) & RX_MASK;
    if (next != rx_tail) {
      rx_ring[rx_head] = byte;
      __dmb();
      rx_head = next;
    } else {
      // The byte is lost; the consumer must not splice the stream around it.
      rx_overflow = true;
    }
  }
}

void nfc_uart_init(void) {
  const float divisor = (float)clock_get_hz(clk_sys) / (8u * 115200u);
  pio_sm_claim(pio1, RX_SM);
  pio_sm_claim(pio1, TX_SM);

  gpio_pull_up(PIN_NFC_UART_RX);
  pio_gpio_init(pio1, PIN_NFC_UART_RX);
  uint rx_offset = pio_add_program(pio1, &nfc_uart_rx_program);
  pio_sm_config rx = nfc_uart_rx_program_get_default_config(rx_offset);
  sm_config_set_in_pins(&rx, PIN_NFC_UART_RX);
  sm_config_set_jmp_pin(&rx, PIN_NFC_UART_RX);
  sm_config_set_in_shift(&rx, true, false, 32);
  sm_config_set_fifo_join(&rx, PIO_FIFO_JOIN_RX);
  sm_config_set_clkdiv(&rx, divisor);
  pio_sm_init(pio1, RX_SM, rx_offset, &rx);
  pio_sm_set_consecutive_pindirs(pio1, RX_SM, PIN_NFC_UART_RX, 1, false);
  irq_set_exclusive_handler(PIO1_IRQ_0, on_pio_rx);
  pio_set_irq0_source_enabled(pio1, pis_sm0_rx_fifo_not_empty, true);
  irq_set_enabled(PIO1_IRQ_0, true);
  pio_sm_set_enabled(pio1, RX_SM, true);

  uint tx_offset = pio_add_program(pio1, &nfc_uart_tx_program);
  pio_sm_config tx = nfc_uart_tx_program_get_default_config(tx_offset);
  sm_config_set_out_pins(&tx, PIN_NFC_UART_TX, 1);
  sm_config_set_sideset_pins(&tx, PIN_NFC_UART_TX);
  sm_config_set_out_shift(&tx, true, false, 32);
  sm_config_set_fifo_join(&tx, PIO_FIFO_JOIN_TX);
  sm_config_set_clkdiv(&tx, divisor);
  pio_sm_init(pio1, TX_SM, tx_offset, &tx);
  uint32_t tx_pin = 1u << PIN_NFC_UART_TX;
  pio_sm_set_pins_with_mask(pio1, TX_SM, tx_pin, tx_pin);
  pio_sm_set_consecutive_pindirs(pio1, TX_SM, PIN_NFC_UART_TX, 1, true);
  pio_gpio_init(pio1, PIN_NFC_UART_TX);
  pio_sm_set_enabled(pio1, TX_SM, true);
}

bool nfc_uart_read(uint8_t *byte) {
  uint16_t pos = rx_tail;
  if (pos == rx_head)
    return false;
  __dmb();
  *byte = rx_ring[pos];
  __dmb();
  rx_tail = (pos + 1) & RX_MASK;
  return true;
}

bool nfc_uart_writable(void) {
  return !pio_sm_is_tx_fifo_full(pio1, TX_SM);
}

void nfc_uart_write(uint8_t byte) { pio_sm_put(pio1, TX_SM, byte); }

void nfc_uart_discard_input(void) {
  uint32_t ints = save_and_disable_interrupts();
  rx_tail = rx_head;
  rx_overflow = false;
  restore_interrupts(ints);
}

bool nfc_uart_take_overflow(void) {
  uint32_t ints = save_and_disable_interrupts();
  bool lost = rx_overflow;
  rx_overflow = false;
  restore_interrupts(ints);
  return lost;
}
