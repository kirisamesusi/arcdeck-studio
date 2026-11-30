#include "nfc_reader.h"
#include "nfc_light.h"
#include "nfc_pn532.h"
#include "nfc_uart.h"
#include "tusb.h"
#include <string.h>

enum { ABSENT, PROBING, READY, ERROR };
enum { AIME, PASSTHROUGH };
enum { PREF_AUTO, PREF_FELICA, PREF_TYPE_A };
enum { CARD_NONE, CARD_AIC, CARD_MIFARE, CARD_TUNION, CARD_SUICA, CARD_UNKNOWN };
enum { RF_OFF, RF_STUDIO, RF_GAME, RF_UNKNOWN };
enum { TECH_TYPE_A, TECH_FELICA };
enum {
  PN_VERSION = 0x02, PN_SAM = 0x14, PN_RF_CONFIG = 0x32, PN_EXCHANGE = 0x40,
  PN_LIST_TARGET = 0x4a, PN_RELEASE = 0x52,
};
static const uint8_t sam_normal[] = {0x01, 0x14, 0x00};
enum {
  SG_FW_VERSION = 0x30, SG_HW_VERSION = 0x32,
  SG_RADIO_ON = 0x40, SG_RADIO_OFF = 0x41, SG_POLL = 0x42,
  SG_SELECT = 0x43, SG_HALT = 0x44,
  SG_KEY_A = 0x50, SG_AUTH_A = 0x51, SG_READ = 0x52,
  SG_KEY_B = 0x54, SG_AUTH_B = 0x55,
  SG_TO_UPDATER = 0x60, SG_UPDATE_CHUNK = 0x61, SG_RESET = 0x62,
  SG_UPDATE_INIT = 0x63, SG_UPDATE_FINISH = 0x64, SG_FELICA_ENCAP = 0x71,
  SG_LED_CHANNELS = 0x80, SG_LED_RGB = 0x81, SG_LED_AUX = 0x82,
  SG_LED_INFO = 0xf0, SG_LED_RESET = 0xf5,
};
enum {
  SG_OK, SG_CARD_ERROR, SG_NOT_ACCEPTED, SG_BAD_COMMAND, SG_BAD_DATA,
  SG_BAD_SUM, SG_INTERNAL_ERROR,
};
enum {
  STEP_IDLE, STEP_WAKE, STEP_WAKE_SENT, STEP_VERSION, STEP_SAM, STEP_RETRIES,
  STEP_INIT_OFF,
  STEP_OFF, STEP_GAME_ON, STEP_GAME_OFF, STEP_GAME_RESET, STEP_GAME_TYPE_A,
  STEP_GAME_FELICA, STEP_GAME_EXCHANGE, STEP_GAME_HALT,
  STEP_STUDIO_TYPE_A, STEP_STUDIO_SUICA, STEP_STUDIO_FELICA, STEP_SUICA_BALANCE,
  STEP_TUNION_SELECT, STEP_TUNION_ID, STEP_TUNION_BALANCE,
};
enum {
  USB_BUDGET = 32, GAME_ACTIVE_MS = 2000, POLL_MS = 125,
  SG_SYNC = 0xe0, SG_ESCAPE = 0xd0, SG_MAX_DATA = 249, SG_FRAME_TIMEOUT_MS = 200,
  // Response budgets after the PN532 ACK. Card exchanges (APDUs, Suica
  // balance, MIFARE auth/read, FeliCa encapsulation) get the longer one.
  COMMAND_TIMEOUT_MS = 200, EXCHANGE_TIMEOUT_MS = 350,
  // Consecutive failed transactions on a READY module before it is ERROR.
  LINK_ERROR_LIMIT = 3,
};
// SG frame destinations served here: reader (0x00/0x01) and LED board (0x08).
enum { SG_ADDR_READER = 0x00, SG_ADDR_READER_ALT = 0x01, SG_ADDR_LED = 0x08 };

typedef struct {
  uint8_t number, tech, sak, id_len, id[10], pmm[8];
} Target;

typedef struct {
  uint8_t type, format, id_len, id[20], currency;
  uint32_t balance;
} Card;

static struct {
  uint8_t module, mode, pref, step, rf, off_attempts, link_errors;
  bool scan, scan_restart, pass_ready, full_probe, probe_retried;
  // sam_first: LowVbat recovery order (wake -> SAM Normal -> version check).
  bool sam_first;
  // game_radio: the game enabled polling with a successful RADIO_ON.
  bool game_seen, updater, present, game_radio;
  uint16_t event;
  uint32_t game_at, next_poll;
  uint8_t studio_tech, next_tech;
  Target target, present_target;
  Card card, candidate;
  uint8_t key[2][6];
  bool key_set[2];
} reader;

static struct {
  uint8_t request[256], response[513];
  size_t used, sent, length;
  bool receiving, escaped, pending, checksum_ok;
  uint32_t last_byte;
} sg;

static bool due(uint32_t now, uint32_t deadline) {
  return (int32_t)(now - deadline) >= 0;
}

static void forget_game_session(void) {
  memset(reader.key, 0, sizeof reader.key);
  memset(reader.key_set, 0, sizeof reader.key_set);
  reader.updater = false;
  reader.game_radio = false;
  reader.target.number = 0;
}

bool nfc_reader_game_active(uint32_t now) {
  return reader.game_seen && now - reader.game_at < GAME_ACTIVE_MS;
}

static void command(uint8_t step, uint8_t code, const uint8_t *p, size_t len,
                    uint32_t now) {
  reader.step = step;
  pn532_command(code, p, len, now, COMMAND_TIMEOUT_MS);
}

static void radio(uint8_t step, bool on, uint32_t now) {
  uint8_t data[] = {0x01, on};
  command(step, PN_RF_CONFIG, data, sizeof data, now);
}

static void start_probe(bool full, uint32_t now) {
  pn532_abort(now);
  reader.mode = AIME;
  reader.pass_ready = false;
  reader.module = PROBING;
  nfc_reader_stop_studio();
  reader.present = false;
  reader.full_probe = full;
  reader.probe_retried = false;
  reader.sam_first = false;
  reader.step = STEP_WAKE;
  reader.rf = RF_UNKNOWN;
  reader.off_attempts = 0;
  reader.link_errors = 0;
  forget_game_session();
  memset(&sg, 0, sizeof sg);
  if (tud_mounted()) {
    tud_cdc_n_read_flush(NFC_CDC_PORT);
    tud_cdc_n_write_clear(NFC_CDC_PORT);
  }
}

void nfc_reader_init(uint32_t now) {
  nfc_uart_init();
  reader.module = PROBING;
  reader.full_probe = true;
  reader.step = STEP_WAKE_SENT;
  pn532_wake(now);
}

void nfc_reader_stop_studio(void) {
  reader.scan = false;
  reader.scan_restart = false;
  if (reader.rf == RF_STUDIO)
    reader.present = false;
}

void nfc_reader_disconnected(void) {
  if (reader.rf == RF_GAME ||
      (reader.step >= STEP_GAME_ON && reader.step <= STEP_GAME_HALT)) {
    reader.present = false;
    reader.rf = RF_UNKNOWN;
  }
  forget_game_session();
  memset(&sg, 0, sizeof sg);
  nfc_light_game_ended();
  if (reader.pass_ready)
    nfc_uart_discard_input();
}

// Re-probe (op 0) and a mode switch (op 1) abort the PN532 transaction and
// drop the pending SG frame, so they are refused while a game owns CDC3.
// Status (cmd 21) stays readable; op 2/3 never touch a game transaction.
uint8_t nfc_reader_control(uint8_t op, uint8_t arg, uint32_t now) {
  switch (op) {
  case 0:
    if (arg)
      return 2;
    if (nfc_reader_game_active(now))
      return 3;
    start_probe(true, now);
    return 0;
  case 1:
    if (arg > PASSTHROUGH)
      return 2;
    if (arg == reader.mode)
      return 0;
    if (nfc_reader_game_active(now))
      return 3;
    if (arg == AIME) {
      start_probe(false, now);
    } else {
      if (reader.module == ABSENT)
        return 4;
      if (reader.step != STEP_IDLE)
        pn532_abort(now);
      reader.mode = PASSTHROUGH;
      reader.step = STEP_IDLE;
      nfc_reader_stop_studio();
      reader.off_attempts = 0;
      if (reader.module == PROBING)
        reader.module = ERROR;
      nfc_reader_disconnected();
      tud_cdc_n_read_flush(NFC_CDC_PORT);
      tud_cdc_n_write_clear(NFC_CDC_PORT);
    }
    return 0;
  case 2:
    if (arg > PREF_TYPE_A)
      return 2;
    if (arg != reader.pref) {
      reader.pref = arg;
      reader.next_tech = TECH_FELICA;
      reader.scan_restart = reader.scan;
    }
    return 0;
  case 3:
    if (arg > 1)
      return 2;
    if (arg && (reader.module != READY || reader.mode != AIME))
      return 4;
    if (arg && nfc_reader_game_active(now))
      return 3;
    if (arg && !reader.scan) {
      reader.next_poll = now;
      reader.next_tech = TECH_FELICA;
      nfc_light_wake(now);
    }
    if (arg)
      reader.scan = true;
    else
      nfc_reader_stop_studio();
    return 0;
  default:
    return 2;
  }
}

void nfc_reader_status(uint8_t out[NFC_STATUS_SIZE], uint32_t now) {
  const Card *c = &reader.card;
  memset(out, 0, NFC_STATUS_SIZE);
  out[0] = reader.module;
  out[1] = reader.mode;
  out[2] = reader.pref;
  out[3] = reader.scan;
  out[4] = reader.event;
  out[5] = reader.event >> 8;
  out[6] = c->type;
  out[7] = c->format;
  out[8] = c->id_len;
  memcpy(out + 9, c->id, c->id_len);
  out[29] = c->currency != 0;
  for (unsigned i = 0; i < 4; ++i)
    out[30 + i] = c->balance >> (8 * i);
  out[34] = c->currency;
  out[35] = reader.present | (nfc_reader_game_active(now) ? 2u : 0u);
}

static bool target_from_poll(Target *out, uint8_t tech, const uint8_t *p,
                             size_t n) {
  // Parse into a local so a rejected response never leaves a half-filled
  // target with a live target number behind.
  if (n < 2 || p[0] != 1 || p[1] != 1)
    return false;
  Target t = {.number = p[1], .tech = tech};
  if (tech == TECH_TYPE_A) {
    if (n < 6 || (p[5] != 4 && p[5] != 7 && p[5] != 10) || n < 6u + p[5])
      return false;
    t.sak = p[4];
    t.id_len = p[5];
    memcpy(t.id, p + 6, t.id_len);
  } else {
    if (n < 20 || (p[2] != 18 && p[2] != 20) || n < 2u + p[2] ||
        p[3] != 0x01)
      return false;
    t.id_len = 8;
    memcpy(t.id, p + 4, 8);
    memcpy(t.pmm, p + 12, 8);
  }
  *out = t;
  return true;
}

// Amusement IC cards carry the 0x01 0x2E issuer prefix in IDm. Any other
// FeliCa answering the wildcard poll stays `unknown` (Suica is tagged by the
// caller after a System Code 0x0003 hit).
static bool aic_idm(const Target *t) {
  return t->tech == TECH_FELICA && t->id[0] == 0x01 && t->id[1] == 0x2e;
}

static Card card_from_target(const Target *t) {
  Card c = {.id_len = t->id_len};
  uint8_t sak = t->sak & 0x7f;
  if (t->tech == TECH_FELICA)
    c.type = aic_idm(t) ? CARD_AIC : CARD_UNKNOWN;
  else if (sak == 0x08 || sak == 0x09 || sak == 0x18)
    c.type = CARD_MIFARE;
  else
    c.type = CARD_UNKNOWN;
  memcpy(c.id, t->id, t->id_len);
  return c;
}

static void publish_card(const Card *c, uint32_t now) {
  const Target *t = &reader.target, *previous = &reader.present_target;
  bool same = reader.present && t->tech == previous->tech &&
              t->id_len == previous->id_len &&
              !memcmp(t->id, previous->id, t->id_len);
  reader.present = true;
  reader.present_target = *t;
  // Preserve the richer transit snapshot during a game poll of the same card.
  if (!same || reader.rf == RF_STUDIO)
    reader.card = *c;
  if (!same || reader.event == 0) {
    if (++reader.event == 0)
      reader.event = 1;
    nfc_light_tap(now);
  }
}

static void list_target(uint8_t step, uint8_t tech, uint16_t system,
                        uint32_t now) {
  uint8_t data[] = {1, tech, 0x00, system >> 8, system, 0x00, 0x00};
  reader.target.number = 0;
  reader.rf = step >= STEP_STUDIO_TYPE_A ? RF_STUDIO : RF_GAME;
  command(step, PN_LIST_TARGET, data, tech == TECH_TYPE_A ? 2 : sizeof data,
          now);
}

static void exchange(uint8_t step, const uint8_t *frame, size_t len,
                     uint32_t now) {
  uint8_t data[1 + SG_MAX_DATA];
  data[0] = reader.target.number;
  memcpy(data + 1, frame, len);
  reader.step = step;
  pn532_command(PN_EXCHANGE, data, len + 1, now, EXCHANGE_TIMEOUT_MS);
}

static void finish_studio(bool found, uint32_t now) {
  if (found)
    publish_card(&reader.candidate, now);
  else
    reader.present = false;
  reader.next_tech = found ? reader.studio_tech : !reader.studio_tech;
  reader.next_poll = now + POLL_MS;
}

static void studio_poll(uint32_t now) {
  reader.studio_tech = reader.pref == PREF_FELICA ? TECH_FELICA :
                       reader.pref == PREF_TYPE_A ? TECH_TYPE_A :
                                                   reader.next_tech;
  if (reader.studio_tech == TECH_FELICA)
    list_target(STEP_STUDIO_SUICA, TECH_FELICA, 0x0003, now);
  else
    list_target(STEP_STUDIO_TYPE_A, TECH_TYPE_A, 0, now);
}

static bool apdu_ok(const uint8_t *p, size_t n) {
  return n >= 3 && p[0] == 0 && p[n - 2] == 0x90 && p[n - 1] == 0;
}

static bool decimal_id(const uint8_t *p) {
  for (unsigned i = 0; i < 19; ++i)
    if (p[i] < '0' || p[i] > '9')
      return false;
  return true;
}

static bool tunion_id(Card *c, const uint8_t *data, size_t len) {
  uint8_t id[19];
  if (len >= 29 && decimal_id(data + 10)) {
    memcpy(id, data + 10, sizeof id);
  } else if (len >= 19 && decimal_id(data)) {
    memcpy(id, data, sizeof id);
  } else if (len >= 20) {
    // EF 0x15 has the 19-digit PAN in the low 19 nibbles of bytes 10..19.
    for (unsigned i = 1; i < 20; ++i) {
      uint8_t digit = (data[10 + i / 2] >> (i % 2 ? 0 : 4)) & 0x0f;
      if (digit > 9)
        return false;
      id[i - 1] = '0' + digit;
    }
  } else {
    return false;
  }
  *c = (Card){.type = CARD_TUNION, .format = 1, .id_len = sizeof id};
  memcpy(c->id, id, sizeof id);
  return true;
}

static void studio_result(uint8_t step, const uint8_t *p, size_t n,
                          uint32_t now) {
  Target *t = &reader.target;
  Card *c = &reader.candidate;
  static const uint8_t select[] = {
      0x00, 0xa4, 0x04, 0x00, 0x08, 0xa0, 0x00, 0x00, 0x06,
      0x32, 0x01, 0x01, 0x05, 0x00,
  };
  static const uint8_t read_id[] = {0x00, 0xb0, 0x95, 0x00, 0x00};
  static const uint8_t read_balance[] = {0x80, 0x5c, 0x00, 0x02, 0x04};

  switch (step) {
  case STEP_STUDIO_TYPE_A:
    if (!target_from_poll(t, TECH_TYPE_A, p, n)) {
      if (reader.pref == PREF_AUTO && reader.next_tech == TECH_TYPE_A) {
        reader.studio_tech = TECH_FELICA;
        list_target(STEP_STUDIO_SUICA, TECH_FELICA, 0x0003, now);
      } else {
        finish_studio(false, now);
      }
      break;
    }
    *c = card_from_target(t);
    if (t->sak & 0x20) // ISO 14443-4 carries ISO 7816 APDUs.
      exchange(STEP_TUNION_SELECT, select, sizeof select, now);
    else
      finish_studio(true, now);
    break;
  case STEP_STUDIO_SUICA:
    if (target_from_poll(t, TECH_FELICA, p, n)) {
      uint8_t read_suica[] = {16, 0x06, 0, 0, 0, 0, 0, 0, 0, 0,
                              1, 0x0f, 0x09, 1, 0x80, 0x00};
      memcpy(read_suica + 2, t->id, 8);
      *c = card_from_target(t);
      c->type = CARD_SUICA;
      exchange(STEP_SUICA_BALANCE, read_suica, sizeof read_suica, now);
    } else {
      list_target(STEP_STUDIO_FELICA, TECH_FELICA, 0xffff, now);
    }
    break;
  case STEP_STUDIO_FELICA:
    if (target_from_poll(t, TECH_FELICA, p, n)) {
      *c = card_from_target(t);
      finish_studio(true, now);
    } else if (reader.pref == PREF_AUTO && reader.next_tech == TECH_FELICA) {
      reader.studio_tech = TECH_TYPE_A;
      list_target(STEP_STUDIO_TYPE_A, TECH_TYPE_A, 0, now);
    } else {
      finish_studio(false, now);
    }
    break;
  case STEP_SUICA_BALANCE:
    if (n == 30 && p[0] == 0 && p[1] == 29 && p[2] == 0x07 &&
        !memcmp(p + 3, t->id, 8) && p[11] == 0 && p[12] == 0 && p[13] == 1) {
      c->balance = p[24] | (uint32_t)p[25] << 8;
      c->currency = 2;
    }
    finish_studio(true, now);
    break;
  case STEP_TUNION_SELECT:
    if (apdu_ok(p, n))
      exchange(STEP_TUNION_ID, read_id, sizeof read_id, now);
    else
      finish_studio(true, now);
    break;
  case STEP_TUNION_ID:
    if (apdu_ok(p, n) && tunion_id(c, p + 1, n - 3))
      exchange(STEP_TUNION_BALANCE, read_balance, sizeof read_balance, now);
    else
      finish_studio(true, now);
    break;
  case STEP_TUNION_BALANCE:
    if (n == 7 && apdu_ok(p, n)) {
      c->balance = (uint32_t)p[1] << 24 | (uint32_t)p[2] << 16 |
                   (uint32_t)p[3] << 8 | p[4];
      c->currency = 1;
    }
    finish_studio(true, now);
    break;
  }
}

static void sg_emit(uint8_t byte) {
  if (byte == SG_SYNC || byte == SG_ESCAPE) {
    sg.response[sg.length++] = SG_ESCAPE;
    --byte;
  }
  sg.response[sg.length++] = byte;
}

static void sg_reply(uint8_t status, const uint8_t *data, size_t size) {
  const uint8_t header[] = {6 + size, sg.request[1], sg.request[2],
                            sg.request[3], status, size};
  uint8_t sum = 0;
  sg.sent = 0;
  sg.length = 1;
  sg.response[0] = SG_SYNC;
  for (size_t i = 0; i < sizeof header; ++i) {
    sum += header[i];
    sg_emit(header[i]);
  }
  for (size_t i = 0; i < size; ++i) {
    sum += data[i];
    sg_emit(data[i]);
  }
  sg_emit(sum);
  sg.pending = false;
}

static void sg_feed(uint8_t byte, uint32_t now) {
  if (now - sg.last_byte > SG_FRAME_TIMEOUT_MS)
    sg.receiving = false;
  sg.last_byte = now;
  if (byte == SG_SYNC) {
    sg.used = 0;
    sg.receiving = true;
    sg.escaped = false;
    return;
  }
  if (!sg.receiving)
    return;
  if (sg.escaped) {
    sg.escaped = false;
    if (byte != SG_ESCAPE - 1 && byte != SG_SYNC - 1) {
      sg.receiving = false;
      return;
    }
    ++byte;
  } else if (byte == SG_ESCAPE) {
    sg.escaped = true;
    return;
  }
  if (sg.used == 0 && byte < 5) {
    sg.receiving = false;
    return;
  }
  sg.request[sg.used++] = byte;
  if (sg.used == sg.request[0] + 1u) {
    uint8_t sum = 0;
    for (size_t i = 0; i < sg.request[0]; ++i)
      sum += sg.request[i];
    sg.receiving = false;
    sg.checksum_ok = byte == sum;
    // A valid frame for another device on the bus is neither executed,
    // answered, nor counted as game activity.
    uint8_t addr = sg.request[1];
    if (sg.checksum_ok && addr != SG_ADDR_READER &&
        addr != SG_ADDR_READER_ALT && addr != SG_ADDR_LED)
      return;
    sg.pending = true;
    if (sg.checksum_ok) {
      reader.game_at = now;
      reader.game_seen = true;
    }
  }
}

static size_t cdc_write_budget(size_t wanted) {
  size_t space = tud_cdc_n_write_available(NFC_CDC_PORT);
  if (space > USB_BUDGET)
    space = USB_BUDGET;
  return wanted < space ? wanted : space;
}

static void sg_usb(uint32_t now) {
  if (!tud_ready())
    return;
  if (sg.sent != sg.length) {
    size_t len = cdc_write_budget(sg.length - sg.sent);
    if (len) {
      sg.sent += tud_cdc_n_write(NFC_CDC_PORT, sg.response + sg.sent, len);
      tud_cdc_n_write_flush(NFC_CDC_PORT);
    }
    return;
  }
  uint8_t byte;
  for (unsigned i = 0; i < USB_BUDGET && !sg.pending &&
                       tud_cdc_n_read(NFC_CDC_PORT, &byte, 1); ++i) {
    nfc_light_wake(now);
    sg_feed(byte, now);
  }
}

static void passthrough_usb(uint32_t now) {
  if (!tud_ready())
    return;
  uint8_t byte;
  for (unsigned i = 0; i < USB_BUDGET && nfc_uart_writable() &&
                       tud_cdc_n_read(NFC_CDC_PORT, &byte, 1); ++i) {
    nfc_uart_write(byte);
    nfc_light_wake(now);
    reader.game_seen = true;
    reader.game_at = now;
  }
  uint8_t out[USB_BUDGET];
  size_t used = 0, limit = cdc_write_budget(sizeof out);
  while (used < limit && nfc_uart_read(out + used))
    ++used;
  if (used) {
    tud_cdc_n_write(NFC_CDC_PORT, out, used);
    tud_cdc_n_write_flush(NFC_CDC_PORT);
  }
}

static void game_poll_reply(bool found, uint32_t now) {
  uint8_t data[19] = {0};
  size_t size = 1;
  const Target *t = &reader.target;
  if (found) {
    Card card = card_from_target(t);
    publish_card(&card, now);
    data[0] = 1;
    data[1] = t->tech == TECH_TYPE_A ? 0x10 : 0x20;
    data[2] = t->tech == TECH_TYPE_A ? t->id_len : 16;
    memcpy(data + 3, t->id, t->id_len);
    if (t->tech == TECH_FELICA)
      memcpy(data + 11, t->pmm, sizeof t->pmm);
    size = 3u + data[2];
  } else {
    reader.present = false;
  }
  sg_reply(SG_OK, data, size);
}

// SG SELECT/AUTHORIZE/READ address MIFARE Classic by a 4-byte UID, so a game
// poll only reports Type-A targets those commands can actually open.
static bool game_selectable_mifare(const Target *t) {
  return t->id_len == 4 && card_from_target(t).type == CARD_MIFARE;
}

static bool game_target(uint8_t tech, const uint8_t *id, size_t len) {
  const Target *t = &reader.target;
  return reader.module == READY && reader.rf == RF_GAME && t->number &&
         t->tech == tech && t->id_len == len && !memcmp(t->id, id, len);
}

static void game_mifare(uint8_t cmd, const uint8_t *data, size_t size,
                         uint32_t now) {
  size_t expected = cmd == SG_SELECT ? 4 : 5;
  if (size != expected) {
    sg_reply(SG_BAD_DATA, NULL, 0);
    return;
  }
  bool use_key_b = cmd == SG_AUTH_B;
  bool auth = cmd == SG_AUTH_A || use_key_b;
  if (!game_target(TECH_TYPE_A, data, 4) ||
      (auth && !reader.key_set[use_key_b])) {
    sg_reply(SG_CARD_ERROR, NULL, 0);
  } else if (cmd == SG_SELECT) {
    sg_reply(SG_OK, NULL, 0);
  } else if (auth) {
    uint8_t frame[12] = {use_key_b ? 0x61 : 0x60, data[4]};
    memcpy(frame + 2, reader.key[use_key_b], 6);
    memcpy(frame + 8, data, 4);
    exchange(STEP_GAME_EXCHANGE, frame, sizeof frame, now);
  } else {
    uint8_t frame[] = {0x30, data[4]};
    exchange(STEP_GAME_EXCHANGE, frame, sizeof frame, now);
  }
}

static void game_dispatch(uint32_t now) {
  static const uint8_t firmware[] = {0x94};
  static const uint8_t hardware[] = "837-15396";
  static const uint8_t led_info[] = "000-00000\xff\x11\x40";
  const uint8_t *data = sg.request + 5;
  size_t size = sg.request[4];
  uint8_t cmd = sg.request[3], status = SG_OK;
  bool ready = reader.module == READY;
  if (!sg.checksum_ok) {
    sg_reply(SG_BAD_SUM, NULL, 0);
    return;
  }
  if (size != sg.request[0] - 5u) {
    sg_reply(SG_BAD_DATA, NULL, 0);
    return;
  }
  switch (cmd) {
  case SG_FW_VERSION:
    sg_reply(SG_OK, firmware, sizeof firmware);
    return;
  case SG_HW_VERSION:
    sg_reply(SG_OK, hardware, sizeof hardware - 1);
    return;
  case SG_RESET:
    forget_game_session();
    nfc_light_game_ended();
    if (ready) {
      radio(STEP_GAME_RESET, false, now);
      return;
    }
    status = SG_INTERNAL_ERROR;
    break;
  case SG_RADIO_ON:
  case SG_RADIO_OFF:
    if (size > (cmd == SG_RADIO_ON ? 1u : 0u)) {
      status = SG_BAD_DATA;
      break;
    }
    // Polling stays disabled until RADIO_ON is confirmed by the PN532.
    reader.game_radio = false;
    if (ready) {
      radio(cmd == SG_RADIO_ON ? STEP_GAME_ON : STEP_GAME_OFF,
            cmd == SG_RADIO_ON, now);
      return;
    }
    if (cmd == SG_RADIO_ON)
      status = SG_INTERNAL_ERROR;
    break;
  case SG_POLL:
    if (size) {
      status = SG_BAD_DATA;
    } else if (ready && reader.game_radio) {
      list_target(STEP_GAME_TYPE_A, TECH_TYPE_A, 0, now);
      return;
    } else {
      game_poll_reply(false, now);
      return;
    }
    break;
  case SG_SELECT:
  case SG_AUTH_A:
  case SG_AUTH_B:
  case SG_READ:
    game_mifare(cmd, data, size, now);
    return;
  case SG_HALT:
    if (size && size != 4) {
      status = SG_BAD_DATA;
    } else if (ready && reader.rf == RF_GAME && reader.target.number) {
      command(STEP_GAME_HALT, PN_RELEASE, &reader.target.number, 1, now);
      return;
    }
    break;
  case SG_KEY_A:
  case SG_KEY_B: {
    bool use_key_b = cmd == SG_KEY_B;
    if (size != sizeof reader.key[0]) {
      status = SG_BAD_DATA;
    } else {
      memcpy(reader.key[use_key_b], data, sizeof reader.key[0]);
      reader.key_set[use_key_b] = true;
    }
    break;
  }
  case SG_FELICA_ENCAP:
    if (size < 10 || data[8] != size - 8) {
      status = SG_BAD_DATA;
    } else if (!game_target(TECH_FELICA, data, 8)) {
      status = SG_CARD_ERROR;
    } else {
      exchange(STEP_GAME_EXCHANGE, data + 8, size - 8, now);
      return;
    }
    break;
  case SG_LED_RGB:
    // The LED controller accepts RGB as a one-way command.
    if (size == 3)
      nfc_light_game_rgb(data, now);
    sg.pending = false;
    return;
  case SG_LED_AUX:
    sg.pending = false;
    return;
  case SG_LED_INFO:
    sg_reply(SG_OK, led_info, sizeof led_info - 1);
    return;
  case SG_LED_RESET:
    nfc_light_game_ended();
    break;
  case SG_LED_CHANNELS:
    break;
  case SG_TO_UPDATER:
    forget_game_session();
    reader.updater = true;
    if (ready) {
      radio(STEP_GAME_OFF, false, now);
      return;
    }
    break;
  case SG_UPDATE_INIT:
  case SG_UPDATE_CHUNK:
  case SG_UPDATE_FINISH:
    // Match the reader's compatibility replies without writing game data to flash.
    if (!reader.updater)
      status = SG_NOT_ACCEPTED;
    else if (cmd == SG_UPDATE_CHUNK)
      status = 0x20;
    else if (cmd == SG_UPDATE_FINISH) {
      status = 0x08;
      reader.updater = false;
    }
    break;
  default:
    status = SG_BAD_COMMAND;
    break;
  }
  sg_reply(status, NULL, 0);
}

static void game_result(uint8_t step, const uint8_t *data, size_t size,
                        uint32_t now) {
  switch (step) {
  case STEP_GAME_ON:
    reader.rf = RF_GAME;
    reader.game_radio = true;
    break;
  case STEP_GAME_OFF:
  case STEP_GAME_RESET:
    reader.rf = RF_OFF;
    reader.game_radio = false;
    reader.target.number = 0;
    reader.present = false;
    break;
  case STEP_GAME_TYPE_A:
    // Studio keeps 7/10-byte UIDs; the game only sees selectable MIFARE.
    if (target_from_poll(&reader.target, TECH_TYPE_A, data, size) &&
        game_selectable_mifare(&reader.target))
      game_poll_reply(true, now);
    else
      list_target(STEP_GAME_FELICA, TECH_FELICA, 0xffff, now);
    return;
  case STEP_GAME_FELICA:
    game_poll_reply(target_from_poll(&reader.target, TECH_FELICA, data, size),
                    now);
    return;
  case STEP_GAME_EXCHANGE: {
    uint8_t cmd = sg.request[3];
    bool ok = size && data[0] == 0;
    if (cmd == SG_READ)
      ok = ok && size == 17;
    if (cmd == SG_FELICA_ENCAP)
      ok = ok && size >= 3 && size <= SG_MAX_DATA + 1 && data[1] == size - 1;
    size_t payload = ok && (cmd == SG_READ || cmd == SG_FELICA_ENCAP)
                         ? size - 1 : 0;
    sg_reply(ok ? SG_OK : SG_CARD_ERROR, data + 1, payload);
    return;
  }
  case STEP_GAME_HALT:
    reader.target.number = 0;
    sg_reply(size == 1 && !data[0] ? SG_OK : SG_CARD_ERROR, NULL, 0);
    return;
  }
  sg_reply(step == STEP_GAME_RESET ? SG_BAD_COMMAND : SG_OK, NULL, 0);
}

static void probe_result(uint8_t step, Pn532Result result,
                         const uint8_t *data, size_t size, uint32_t now) {
  static const uint8_t retries[] = {0x05, 0x00, 0x01, 0x00};
  // Normal order: version -> SAM. Recovery order (sam_first): SAM -> version,
  // because a PN532 cold-started in LowVbat only answers after SAM Normal.
  if (step == STEP_VERSION && result == PN532_OK && size == 4 &&
      data[0] == 0x32) {
    if (reader.sam_first)
      command(STEP_RETRIES, PN_RF_CONFIG, retries, sizeof retries, now);
    else
      command(STEP_SAM, PN_SAM, sam_normal, sizeof sam_normal, now);
  } else if (step == STEP_SAM && result == PN532_OK && size == 0) {
    if (reader.sam_first)
      command(STEP_VERSION, PN_VERSION, NULL, 0, now);
    else
      command(STEP_RETRIES, PN_RF_CONFIG, retries, sizeof retries, now);
  } else if (step == STEP_RETRIES && result == PN532_OK && size == 0) {
    radio(STEP_INIT_OFF, false, now);
  } else if (step == STEP_INIT_OFF && result == PN532_OK && size == 0) {
    reader.rf = RF_OFF;
    reader.module = READY;
    reader.link_errors = 0;
  } else {
    bool silent = result == PN532_NO_RESPONSE &&
                  (step == STEP_VERSION || step == STEP_SAM);
    if (!reader.probe_retried) {
      // A silent first command may be LowVbat: retry as wake -> SAM Normal ->
      // version check. Any other failure retries the full normal order.
      reader.probe_retried = true;
      reader.full_probe = true;
      reader.sam_first = silent;
      reader.step = STEP_WAKE;
      pn532_abort(now);
    } else {
      // Absent only if the retry's opening command got no answer at all.
      uint8_t opening = reader.sam_first ? STEP_SAM : STEP_VERSION;
      reader.module = silent && step == opening ? ABSENT : ERROR;
      reader.off_attempts = reader.module == ABSENT ? 2 : 0;
    }
  }
}

static void handle_result(Pn532Result result, const uint8_t *data, size_t size,
                          uint32_t now) {
  uint8_t step = reader.step;
  reader.step = STEP_IDLE;
  if (result == PN532_OK)
    reader.link_errors = 0;
  if (step == STEP_WAKE || step == STEP_WAKE_SENT ||
      (step >= STEP_VERSION && step <= STEP_INIT_OFF)) {
    probe_result(step, result, data, size, now);
  } else if (step == STEP_OFF) {
    if (result == PN532_OK && size == 0) {
      reader.rf = RF_OFF;
      reader.off_attempts = 0;
    } else if (++reader.off_attempts >= 2) {
      reader.module = ERROR;
      nfc_reader_stop_studio();
    } else {
      pn532_abort(now);
    }
  } else if (result == PN532_OK && step >= STEP_STUDIO_TYPE_A) {
    studio_result(step, data, size, now);
  } else if (result == PN532_OK && step >= STEP_GAME_ON) {
    game_result(step, data, size, now);
  } else if (step != STEP_IDLE) {
    // Abort the transaction; the ACK drain also discards any partial frame.
    pn532_abort(now);
    reader.target.number = 0;
    bool game = step >= STEP_GAME_ON && step <= STEP_GAME_HALT;
    if (++reader.link_errors >= LINK_ERROR_LIMIT) {
      reader.module = ERROR;
      nfc_reader_stop_studio();
      reader.rf = RF_UNKNOWN;
      reader.present = false;
    } else if (step == STEP_GAME_ON || step == STEP_GAME_OFF ||
               step == STEP_GAME_RESET) {
      // A failed RF Configuration leaves the field state unknown; the task
      // loop forces it off before anything else runs.
      reader.rf = RF_UNKNOWN;
    } else if (!game) {
      // Studio retries on its normal cadence rather than back-to-back.
      reader.next_poll = now + POLL_MS;
    }
    if (sg.pending && game)
      sg_reply(SG_INTERNAL_ERROR, NULL, 0);
  }
}

void nfc_reader_task(uint32_t now) {
  if (reader.game_seen && !nfc_reader_game_active(now)) {
    reader.game_seen = false;
    nfc_light_game_ended();
  }
  if (reader.mode == PASSTHROUGH && reader.pass_ready) {
    passthrough_usb(now);
    return;
  }
  if (reader.mode == AIME)
    sg_usb(now);

  const bool studio = reader.scan && !nfc_reader_game_active(now);
  if (reader.step >= STEP_STUDIO_TYPE_A && (!studio || reader.scan_restart)) {
    pn532_abort(now);
    reader.step = STEP_IDLE;
    reader.target.number = 0;
  } else if (reader.step >= STEP_GAME_ON && reader.step <= STEP_GAME_HALT &&
             !sg.pending) {
    pn532_abort(now);
    reader.step = STEP_IDLE;
  }
  if (reader.scan_restart) {
    reader.scan_restart = false;
    reader.next_poll = now;
  }
  pn532_tick(now);
  const uint8_t *data;
  size_t size;
  Pn532Result result = pn532_take(&data, &size);
  if (result != PN532_PENDING)
    handle_result(result, data, size, now);
  if (!pn532_idle())
    return;

  if (reader.step == STEP_WAKE) {
    pn532_wake(now);
    reader.step = STEP_WAKE_SENT;
    return;
  }
  if (reader.step == STEP_WAKE_SENT) {
    if (reader.full_probe && !reader.sam_first)
      command(STEP_VERSION, PN_VERSION, NULL, 0, now);
    else
      command(STEP_SAM, PN_SAM, sam_normal, sizeof sam_normal, now);
    return;
  }
  bool stop_rf = reader.rf == RF_UNKNOWN ||
                 (reader.rf == RF_GAME && !nfc_reader_game_active(now)) ||
                 (reader.rf == RF_STUDIO && !studio);
  if (stop_rf && reader.off_attempts < 2) {
    reader.target.number = 0;
    reader.present = false;
    radio(STEP_OFF, false, now);
  } else if (reader.mode == AIME && sg.pending) {
    game_dispatch(now);
  } else if (reader.mode == PASSTHROUGH) {
    nfc_uart_discard_input();
    reader.pass_ready = true;
  } else if (studio && reader.module == READY && due(now, reader.next_poll)) {
    studio_poll(now);
  }
}
