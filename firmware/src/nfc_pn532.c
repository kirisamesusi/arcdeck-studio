#include "nfc_pn532.h"
#include "nfc_uart.h"
#include <string.h>

enum { MAX_PAYLOAD = 264, UART_BUDGET = 32, ACK_TIMEOUT_MS = 35 };
enum { LINK_IDLE, LINK_SEND, LINK_WAIT, LINK_DRAIN, LINK_DONE };
enum {
  RX_SYNC, RX_LEN, RX_LCS, RX_EXT_HI, RX_EXT_LO, RX_EXT_LCS,
  RX_PAYLOAD, RX_DCS, RX_POST,
};

static struct {
  uint8_t tx[MAX_PAYLOAD + 10], rx[MAX_PAYLOAD];
  size_t tx_pos, tx_len, rx_pos, rx_len;
  // `deadline` is the current phase (ACK, then response). `hard_deadline`
  // bounds the whole exchange and is never extended by repeated ACKs.
  uint32_t deadline, hard_deadline, timeout;
  uint8_t state, rx_state, sync_zeros, header, checksum, command;
  bool saw_ack, abort_after_send;
  Pn532Result result;
} link;

static const uint8_t ack[] = {0x00, 0x00, 0xff, 0x00, 0xff, 0x00};

static bool due(uint32_t now, uint32_t deadline) {
  return (int32_t)(now - deadline) >= 0;
}

static void reset_rx(void) {
  link.rx_state = RX_SYNC;
  link.sync_zeros = 0;
}

static void complete(Pn532Result result) {
  link.state = LINK_DONE;
  link.result = result;
}

static void finish_frame(uint8_t postamble, uint32_t now) {
  if (postamble || link.checksum) {
    complete(PN532_LINK_ERROR);
  } else if (link.rx_len == 0) {
    if (link.header == 0) {
      // Only the first ACK starts the response timer; duplicates are ignored.
      if (!link.saw_ack) {
        link.saw_ack = true;
        link.deadline = now + link.timeout;
      }
    } else {
      complete(PN532_LINK_ERROR); // PN532 NACK.
    }
  } else if (link.rx_len == 1 && link.rx[0] == 0x7f) {
    complete(PN532_LINK_ERROR);
  } else if (link.rx_len >= 2 && link.rx[0] == 0xd5 &&
             link.rx[1] == (uint8_t)(link.command + 1)) {
    complete(PN532_OK);
  }
  reset_rx();
}

static void receive(uint8_t byte, uint32_t now) {
  switch (link.rx_state) {
  case RX_SYNC:
    if (byte == 0) {
      if (link.sync_zeros < 2)
        ++link.sync_zeros;
    } else {
      if (byte == 0xff && link.sync_zeros == 2)
        link.rx_state = RX_LEN;
      link.sync_zeros = 0;
    }
    break;
  case RX_LEN:
    link.header = byte;
    link.rx_state = RX_LCS;
    break;
  case RX_LCS:
    link.checksum = 0;
    link.rx_pos = 0;
    if (link.header == 0xff && byte == 0xff) {
      link.rx_state = RX_EXT_HI;
    } else if ((link.header == 0 && byte == 0xff) ||
               (link.header == 0xff && byte == 0)) {
      link.rx_len = 0;
      link.rx_state = RX_POST;
    } else if (link.header && (uint8_t)(link.header + byte) == 0) {
      link.rx_len = link.header;
      link.rx_state = RX_PAYLOAD;
    } else {
      complete(PN532_LINK_ERROR);
    }
    break;
  case RX_EXT_HI:
    link.rx_len = (size_t)byte << 8;
    link.checksum = byte;
    link.rx_state = RX_EXT_LO;
    break;
  case RX_EXT_LO:
    link.rx_len |= byte;
    link.checksum += byte;
    link.rx_state = RX_EXT_LCS;
    break;
  case RX_EXT_LCS:
    if ((uint8_t)(link.checksum + byte) || link.rx_len == 0 ||
        link.rx_len > sizeof link.rx) {
      complete(PN532_LINK_ERROR);
    } else {
      link.checksum = 0;
      link.rx_state = RX_PAYLOAD;
    }
    break;
  case RX_PAYLOAD:
    link.rx[link.rx_pos++] = byte;
    link.checksum += byte;
    if (link.rx_pos == link.rx_len)
      link.rx_state = RX_DCS;
    break;
  case RX_DCS:
    link.checksum += byte;
    link.rx_state = RX_POST;
    break;
  case RX_POST:
    finish_frame(byte, now);
    break;
  }
}

bool pn532_idle(void) { return link.state == LINK_IDLE; }

static void send_raw(const uint8_t *bytes, size_t len, uint32_t now,
                     uint32_t quiet_ms) {
  memcpy(link.tx, bytes, len);
  link.tx_pos = 0;
  link.tx_len = len;
  link.timeout = quiet_ms;
  link.deadline = now + 50;
  link.state = LINK_SEND;
  link.abort_after_send = false;
}

void pn532_wake(uint32_t now) {
  static const uint8_t wake[] = {0x55, 0x55, 0x00, 0x00, 0x00};
  nfc_uart_discard_input();
  send_raw(wake, sizeof wake, now, 10);
}

void pn532_abort(uint32_t now) {
  // Finish queuing any partly transmitted frame before appending the abort
  // ACK; injecting it inside a frame would cause an HSU checksum error.
  if (link.state == LINK_SEND) {
    link.abort_after_send = true;
    return;
  }
  send_raw(ack, sizeof ack, now, 4);
}

void pn532_command(uint8_t command, const uint8_t *data, size_t size,
                   uint32_t now, uint32_t timeout) {
  if (size > MAX_PAYLOAD - 2) {
    complete(PN532_LINK_ERROR);
    return;
  }
  size_t len = size + 2;
  size_t at = 0;
  link.tx[at++] = 0x00;
  link.tx[at++] = 0x00;
  link.tx[at++] = 0xff;
  if (len <= 0xff) {
    link.tx[at++] = len;
    link.tx[at++] = (uint8_t)-len;
  } else {
    uint8_t hi = len >> 8, lo = len;
    link.tx[at++] = 0xff;
    link.tx[at++] = 0xff;
    link.tx[at++] = hi;
    link.tx[at++] = lo;
    link.tx[at++] = (uint8_t)-(hi + lo);
  }
  link.tx[at++] = 0xd4;
  link.tx[at++] = command;
  uint8_t sum = 0xd4 + command;
  for (size_t i = 0; i < size; ++i) {
    link.tx[at++] = data[i];
    sum += data[i];
  }
  link.tx[at++] = (uint8_t)-sum;
  link.tx[at++] = 0x00;
  link.tx_pos = 0;
  link.tx_len = at;
  link.command = command;
  link.saw_ack = false;
  link.timeout = timeout;
  link.deadline = now + 50;
  link.abort_after_send = false;
  // A stale overflow belongs to input received before this command.
  (void)nfc_uart_take_overflow();
  reset_rx();
  link.state = LINK_SEND;
}

void pn532_tick(uint32_t now) {
  if (link.state == LINK_SEND) {
    for (unsigned i = 0; i < UART_BUDGET && link.tx_pos < link.tx_len &&
                         nfc_uart_writable(); ++i)
      nfc_uart_write(link.tx[link.tx_pos++]);
    if (link.tx_pos == link.tx_len) {
      if (link.abort_after_send) {
        link.state = LINK_DRAIN;
        pn532_abort(now);
      } else if (link.tx[0] == 0x55 || link.tx_len == sizeof ack) {
        link.deadline = now + link.timeout;
        link.state = LINK_DRAIN;
      } else {
        link.deadline = now + ACK_TIMEOUT_MS;
        link.hard_deadline = now + ACK_TIMEOUT_MS + link.timeout;
        link.state = LINK_WAIT;
      }
    } else if (due(now, link.deadline)) {
      complete(PN532_LINK_ERROR);
    }
  }
  if (link.state == LINK_DRAIN && due(now, link.deadline)) {
    nfc_uart_discard_input();
    link.state = LINK_IDLE;
  }
  if (link.state != LINK_WAIT)
    return;

  if (nfc_uart_take_overflow()) {
    // Bytes were dropped mid-stream: never parse a spliced frame.
    nfc_uart_discard_input();
    reset_rx();
    complete(PN532_LINK_ERROR);
    return;
  }
  uint8_t byte;
  for (unsigned i = 0; i < UART_BUDGET && link.state == LINK_WAIT &&
                       nfc_uart_read(&byte); ++i)
    receive(byte, now);
  if (link.state == LINK_WAIT &&
      (due(now, link.deadline) || due(now, link.hard_deadline)))
    complete(link.saw_ack ? PN532_LINK_ERROR : PN532_NO_RESPONSE);
}

Pn532Result pn532_take(const uint8_t **data, size_t *size) {
  if (link.state != LINK_DONE)
    return PN532_PENDING;
  *data = link.rx + 2;
  *size = link.result == PN532_OK ? link.rx_len - 2 : 0;
  link.state = LINK_IDLE;
  return link.result;
}
