#include "board_pins.h"
#include "core.h"
#include "fw_meta.h"
#include "hardware/clocks.h"
#include "hardware/dma.h"
#include "hardware/flash.h"
#include "hardware/irq.h"
#include "hardware/pio.h"
#include "hardware/sync.h"
#include "hardware/uart.h"
#include "hardware/watchdog.h"
#include "io_compat.h"
#include "lighting.h"
#include "nfc_light.h"
#include "nfc_reader.h"
#include "pico/bootrom.h"
#include "pico/stdlib.h"
#include "pico/unique_id.h"
#include "status_led.h"
#include "tusb.h"
#include "ws2812.pio.h"
#include <stdio.h>
#include <string.h>
#define LED_WS2812_SM 0
#define STATUS_LED_SM 1
#define CFG_OFFSET (PICO_FLASH_SIZE_BYTES - 8192)
#define MGMT_TIMEOUT_MS 5000u
/* The game DLLs send a 0x11 heartbeat every 250 ms. A game is treated as gone
   only after HEARTBEAT_TIMEOUT_MS of silence (three consecutive missed beats),
   so ordinary host scheduling jitter never re-enables keyboard HID output. */
#define HEARTBEAT_TIMEOUT_MS 1000u
/* Delay between acknowledging cmd 8/17 and actually rebooting. */
#define REBOOT_DELAY_MS 150u
enum { REBOOT_NONE, REBOOT_RESTART, REBOOT_BOOTSEL };
Config config;
uint8_t boot_role;
static MgmtParser management;
static uint16_t buttons, candidate;
#define PIN_ENTRY(pin) pin,
static const uint8_t pins[] = {BOARD_BUTTON_PINS(PIN_ENTRY)};
#undef PIN_ENTRY
_Static_assert(sizeof pins == sizeof config.key, "Button pins must match Config");
static uint32_t changed[sizeof pins];
static uint32_t mgmt_ms, sequence;
static uint32_t io_last_ms, psoc_baud = 230400;
static bool io_seen, legacy_hid;
static uint16_t io_sequence;
static IoFade io_fade;
static uint8_t billboard[24];
static uint8_t io_commands[8][64], io_replies[8][64];
static uint8_t io_command_head, io_command_tail, io_reply_head, io_reply_tail;
static bool live, maintenance, dirty;
static LightPolicy light_policy;
static LightRuntime light_runtime;
/* Last values known to be in flash, per independently saved section. A
   section save commits only its own runtime value; every other section is
   rewritten from its persisted copy so unsaved trial edits never leak. */
static Config persisted_config;
static LightPolicy persisted_light_policy;
static uint32_t persisted_psoc_baud = 230400;
static uint16_t persisted_button_delay_ms, persisted_touch_delay_ms;
static uint8_t persisted_nfc_light[NFC_LIGHT_RECORD_SIZE];
enum {
  SAVE_CONFIG = 1u << 0,
  SAVE_LIGHT = 1u << 1,
  SAVE_LINK = 1u << 2,
  SAVE_DELAY = 1u << 3,
  SAVE_NFC_LIGHT = 1u << 4,
};
static bool light_dirty;
#define INPUT_DELAY_MAX_MS 1000u
#define DELAY_RING_MASK 1023u
static uint16_t button_delay_ms, touch_delay_ms;
static bool delay_dirty;
static uint8_t btn_delay_ring[1024];
#if !ARCDECK_PRIME_KEYS
static uint8_t touch_a_delay_ring[1024];
#endif
static uint16_t delay_ring_pos;
static uint8_t loaded_slot = 1;
static uint32_t led_pixels[16];
static uint8_t rgb[24];
static int led_dma;
static uint32_t led_last;
static uint32_t status_led_last;
static uint8_t reboot_kind = REBOOT_NONE;
static uint32_t reboot_at;
static void stop_lights(void);
static void stop_legacy_fade(void);
#if !ARCDECK_PRIME_KEYS
static Touch touch;
static PsocParser psoc;
static bool heartbeat_seen, scan, link_dirty;
static uint32_t heartbeat_ms;
static void set_psoc_baud(uint32_t baud, uint32_t now);
static struct {
  uint8_t byte;
  uint32_t us;
} ring[512];
static volatile uint16_t head, tail;
static volatile uint32_t uart_dropped, uart_errors;
#endif
static bool game_busy(uint32_t now) {
  return
#if !ARCDECK_PRIME_KEYS
         scan ||
         (heartbeat_seen && now - heartbeat_ms < HEARTBEAT_TIMEOUT_MS) ||
#endif
         (io_seen && now - io_last_ms < HEARTBEAT_TIMEOUT_MS) ||
         (light_runtime.seen && !light_runtime.closed &&
          now - light_runtime.last < 1000);
}
/* Flash erase/program and reboot run with interrupts off and stall the PN532
   link, so they are refused while a game is using the CDC3 card reader too.
   Kept separate from game_busy(): NFC activity must not suppress HID keys or
   switch the button lights to game mode. */
static bool flash_busy(uint32_t now) {
  return game_busy(now) || nfc_reader_game_active(now);
}
static void wr32(uint8_t *p, uint32_t v) {
  for (int i = 0; i < 4; i++)
    p[i] = v >> (8 * i);
}
static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 |
         (uint32_t)p[3] << 24;
}
#if !ARCDECK_PRIME_KEYS
static void on_uart(void) {
  while (uart_is_readable(uart0)) {
    uint32_t dr = uart_get_hw(uart0)->dr;
    if (dr & 0xf00) {
      uart_errors++;
      continue;
    }
    uint16_t next = (head + 1) & 511;
    if (next == tail)
      uart_dropped++;
    else {
      ring[head].byte = dr;
      ring[head].us = time_us_32();
      __dmb();
      head = next;
    }
  }
}
#endif
static bool record_read(int slot, Config *out, uint32_t *seq) {
  const uint8_t *p = (const uint8_t *)(XIP_BASE + CFG_OFFSET + slot * 4096);
  if (memcmp(p, "CVR1", 4) || rd32(p + 4) != 1 ||
      rd32(p + 133) != crc32(p, 133) ||
      !config_decode(out, p + 12, CONFIG_SIZE))
    return false;
  *seq = rd32(p + 8);
  return true;
}
static void load_config(void) {
  Config a, b;
  uint32_t sa = 0, sb = 0;
  bool va = record_read(0, &a, &sa), vb = record_read(1, &b, &sb);
  config_defaults(&config);
  if (va && (!vb || (int32_t)(sa - sb) > 0)) {
    config = a;
    sequence = sa;
    loaded_slot = 0;
  } else if (vb) {
    config = b;
    sequence = sb;
    loaded_slot = 1;
  }
  persisted_config = config;
  lighting_defaults(&light_policy);
  nfc_light_load_defaults();
  button_delay_ms = 0;
  touch_delay_ms = 0;
  if (va || vb) {
    const uint8_t *p =
        (const uint8_t *)(XIP_BASE + CFG_OFFSET + loaded_slot * 4096 + 140);
    lighting_record_decode(&light_policy, p);
    nfc_light_record_decode(p + 52);
    const uint8_t *link = p + 20;
    uint32_t baud = rd32(link + 4);
    if (!memcmp(link, "CVU1", 4) && rd32(link + 8) == crc32(link, 8) &&
        (baud == 230400 || baud == 222222))
      psoc_baud = baud;
    const uint8_t *d = p + 36;
    if (!memcmp(d, "CVD1", 4) && rd32(d + 8) == crc32(d, 8)) {
      uint16_t bd = (uint16_t)d[4] | ((uint16_t)d[5] << 8);
      uint16_t td = (uint16_t)d[6] | ((uint16_t)d[7] << 8);
      if (bd <= INPUT_DELAY_MAX_MS && td <= INPUT_DELAY_MAX_MS) {
        button_delay_ms = bd;
#if !ARCDECK_PRIME_KEYS
        touch_delay_ms = td;
#endif
      }
    }
  }
  persisted_light_policy = light_policy;
  persisted_psoc_baud = psoc_baud;
  persisted_button_delay_ms = button_delay_ms;
  persisted_touch_delay_ms = touch_delay_ms;
  nfc_light_record_encode(persisted_nfc_light);
}
/* Writes one full record. Sections named in `sections` take their current
   runtime value; all others are copied from their persisted_* snapshot. Only
   the named sections' snapshots and dirty flags change, and only after the
   programmed page has been read back intact. */
static bool save_record(unsigned sections) {
  uint8_t page[256];
  memset(page, 0xff, sizeof page);
  memcpy(page, "CVR1", 4);
  wr32(page + 4, 1);
  wr32(page + 8, sequence + 1);
  config_encode((sections & SAVE_CONFIG) ? &config : &persisted_config,
                page + 12);
  wr32(page + 133, crc32(page, 133));
  lighting_record_encode((sections & SAVE_LIGHT) ? &light_policy
                                                 : &persisted_light_policy,
                         page + 140);
  uint32_t baud = (sections & SAVE_LINK) ? psoc_baud : persisted_psoc_baud;
  uint16_t bd = (sections & SAVE_DELAY) ? button_delay_ms
                                        : persisted_button_delay_ms;
  uint16_t td = (sections & SAVE_DELAY) ? touch_delay_ms
                                        : persisted_touch_delay_ms;
  memcpy(page + 160, "CVU1", 4);
  wr32(page + 164, baud);
  wr32(page + 168, crc32(page + 160, 8));
  memcpy(page + 176, "CVD1", 4);
  page[180] = bd;
  page[181] = bd >> 8;
  page[182] = td;
  page[183] = td >> 8;
  wr32(page + 184, crc32(page + 176, 8));
  if (sections & SAVE_NFC_LIGHT)
    nfc_light_record_encode(page + 192);
  else
    memcpy(page + 192, persisted_nfc_light, NFC_LIGHT_RECORD_SIZE);
  int slot = 1 - loaded_slot;
  /* Only core 0 is running. Interrupts are disabled while XIP is unavailable.
     The other sector remains valid if power fails during erase/program. */
  uint32_t ints = save_and_disable_interrupts();
  flash_range_erase(CFG_OFFSET + slot * 4096, 4096);
  flash_range_program(CFG_OFFSET + slot * 4096, page, 256);
  restore_interrupts(ints);
  Config check;
  uint32_t seq;
  /* Compare the whole programmed page, CVR1 (0..136) included: a failed
     erase/program can leave an older CRC-valid record that record_read()
     would accept. Unused gaps are 0xff in both the page and erased flash. */
  const uint8_t *written =
      (const uint8_t *)(XIP_BASE + CFG_OFFSET + slot * 4096);
  if (memcmp(written, page, sizeof page) || !record_read(slot, &check, &seq))
    return false;
  sequence = seq;
  loaded_slot = slot;
  persisted_config = check;
  if (sections & SAVE_CONFIG)
    dirty = false;
  if (sections & SAVE_LIGHT) {
    persisted_light_policy = light_policy;
    light_dirty = false;
  }
  if (sections & SAVE_LINK) {
    persisted_psoc_baud = baud;
#if !ARCDECK_PRIME_KEYS
    link_dirty = false;
#endif
  }
  if (sections & SAVE_DELAY) {
    persisted_button_delay_ms = bd;
    persisted_touch_delay_ms = td;
    delay_dirty = false;
  }
  if (sections & SAVE_NFC_LIGHT) {
    memcpy(persisted_nfc_light, page + 192, NFC_LIGHT_RECORD_SIZE);
    nfc_light_saved();
  }
  return true;
}
static void send_cdc(uint8_t port, const uint8_t *p, size_t n) {
  if (tud_ready() && tud_cdc_n_write_available(port) >= n) {
    tud_cdc_n_write(port, p, n);
    tud_cdc_n_write_flush(port);
  }
}
static void reply(uint8_t cmd, uint8_t seq, uint8_t status, const uint8_t *p,
                  uint16_t n) {
  uint8_t data[MGMT_MAX], out[MGMT_MAX + 9];
  data[0] = status;
  if (n)
    memcpy(data + 1, p, n);
  size_t len = mgmt_encode(out, cmd | 0x80, seq, data, n + 1);
  send_cdc(1, out, len);
}
static void snapshot(uint8_t out[164], uint32_t now) {
  memset(out, 0, 164);
  wr32(out, now);
  out[20] = buttons;
  out[21] = buttons >> 8;
  out[22] = (maintenance ? 2 : 0) | (dirty ? 4 : 0) |
            (game_busy(now) ? 8 : 0);
#if ARCDECK_PRIME_KEYS
  wr32(out + 16, 0xffffffff);
#else
  wr32(out + 4, touch.frames);
  wr32(out + 8, touch.errors + uart_errors);
  wr32(out + 12, uart_dropped);
  wr32(out + 16, touch.frames ? now - touch.last_frame_ms : 0xffffffff);
  out[22] |= touch.calibrated ? 1 : 0;
  for (int i = 0; i < 34; i++) {
    out[23 + 2 * i] = touch.raw[i];
    out[24 + 2 * i] = touch.raw[i] >> 8;
    out[91 + 2 * i] = touch.baseline[i];
    out[92 + 2 * i] = touch.baseline[i] >> 8;
    if (touch.active[i])
      out[159 + i / 8] |= 1 << (i % 8);
  }
#endif
}
static void delay_rings_reset(void) {
  memset(btn_delay_ring, 0, sizeof btn_delay_ring);
#if !ARCDECK_PRIME_KEYS
  memset(touch_a_delay_ring, 0, sizeof touch_a_delay_ring);
#endif
  delay_ring_pos = 0;
}
static uint16_t delayed_buttons(void) {
  if (!button_delay_ms)
    return buttons;
  uint16_t idx = (delay_ring_pos - button_delay_ms) & DELAY_RING_MASK;
  return (uint16_t)((buttons & 0xff00u) | btn_delay_ring[idx]);
}
#if !ARCDECK_PRIME_KEYS
static uint8_t current_touch_a(void) {
  uint8_t mask = 0;
  for (int i = 0; i < 8; i++)
    if (touch.active[i])
      mask |= (uint8_t)(1u << i);
  return mask;
}
static uint8_t delayed_touch_a(void) {
  if (!touch_delay_ms)
    return current_touch_a();
  return touch_a_delay_ring[(delay_ring_pos - touch_delay_ms) & DELAY_RING_MASK];
}
static void touch_pack5_delayed(const Touch *t, uint8_t out[7]) {
  touch_pack5(t, out);
  if (touch_delay_ms) {
    uint8_t a_mask = delayed_touch_a();
    out[0] = (out[0] & ~0x1fu) | (a_mask & 0x1fu);
    out[1] = (out[1] & ~0x07u) | ((a_mask >> 5) & 0x07u);
  }
}
#endif
static void inputs_configure(void) {
  for (size_t i = 0; i < sizeof pins; i++) {
    gpio_init(pins[i]);
    gpio_set_dir(pins[i], GPIO_IN);
    if (config.active_high & (1 << i))
      gpio_pull_down(pins[i]);
    else
      gpio_pull_up(pins[i]);
  }
  buttons = candidate = 0;
  memset(changed, 0, sizeof changed);
  delay_rings_reset();
}
static void manage(uint8_t cmd, uint8_t seq, const uint8_t *p, uint16_t n,
                   void *ctx) {
  uint32_t now = *(const uint32_t *)ctx;
  mgmt_ms = now;
  // The management payload reserves one byte for status. snprintf also needs
  // one byte for a terminator, which is excluded from the transmitted JSON.
  uint8_t out[MGMT_MAX];
  uint16_t len = 0;
  uint8_t status = 0;
  /* A restart/BOOTSEL request is already acknowledged: refuse everything else
     (including a second cmd 8/17) until it runs or is abandoned. */
  if (reboot_kind != REBOOT_NONE) {
    reply(cmd, seq, 3, NULL, 0);
    return;
  }
  switch (cmd) {
  case 1: {
    char id[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
    pico_get_unique_board_id_string(id, sizeof id);
    int written = snprintf(
        (char *)out, sizeof out,
                   "{\"product\":\"%s\",\"version\":\"%s\",\"serial\":\"%s\","
                   "\"protocol\":1,\"schema\":1,\"flash\":%u,\"bootRole\":%u,"
                   "\"inputPresenceMask\":1023,\"lightingPolicy\":1,\"ioHid\":1,"
#if ARCDECK_PRIME_KEYS
                   "\"psocLink\":0,\"touchSupported\":0,\"hwRole\":\"prime-keys\""
#else
                   "\"psocLink\":1,\"touchSupported\":1,\"touchModel\":161"
#endif
                   ",\"nfc\":1}",
        arcdeck_fw_product, arcdeck_fw_meta.version, id, PICO_FLASH_SIZE_BYTES,
        boot_role);
    if (written < 0 || (size_t)written >= sizeof out)
      status = 2;
    else
      len = written;
    break;
  }
  case 2:
    snapshot(out, now);
    len = 164;
    break;
  case 3:
    config_encode(&config, out);
    len = CONFIG_SIZE;
    break;
  case 4: {
#if !ARCDECK_PRIME_KEYS
    uint8_t previous_format = config.psoc_format;
#endif
    if (!maintenance)
      status = 3;
    else if (!config_decode(&config, p, n))
      status = 2;
    else {
      dirty = true;
#if !ARCDECK_PRIME_KEYS
      touch_release(&touch);
      if (previous_format != config.psoc_format) {
        psoc.used = 0;
        psoc.discard = true;
        touch.calibrated = false;
        touch.last_frame_ms = now - 101;
      }
#endif
      inputs_configure();
    }
    break;
  }
#if !ARCDECK_PRIME_KEYS
  case 5:
    if (!maintenance)
      status = 3;
    else if (!touch.frames || now - touch.last_frame_ms > 100)
      status = 4;
    else
      touch_calibrate(&touch);
    break;
#endif
  case 6:
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (!save_record(SAVE_CONFIG))
      status = 5;
    break;
  case 7:
    if (!maintenance)
      status = 3;
    else if (n != 27)
      status = 2;
    else
      memcpy(rgb, p, 24);
    break;
  case 8:
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (n != 4 || memcmp(p, "BOOT", 4))
      status = 2;
    else {
      reply(cmd, seq, 0, NULL, 0);
      reboot_kind = REBOOT_BOOTSEL;
      reboot_at = now + REBOOT_DELAY_MS;
      return;
    }
    break;
  case 9:
    if (n != 1 || p[0] > 1)
      status = 2;
    else {
      live = p[0];
      light_runtime.detection_session = live;
    }
    break;
  case 10:
    if (n != 1 || p[0] > 1)
      status = 2;
    else if (p[0] && (flash_busy(now) || buttons))
      status = 3;
    else {
      maintenance = p[0];
#if !ARCDECK_PRIME_KEYS
      touch_release(&touch);
#endif
      delay_rings_reset();
      stop_lights();
    }
    break;
  case 11:
    lighting_encode(&light_policy, out);
    out[8] = lighting_state(&light_policy, &light_runtime, now, game_busy(now),
                            live);
    out[9] = light_dirty;
    len = 10;
    break;
  case 12: {
    LightPolicy next;
    if (!lighting_decode(&next, p, n))
      status = 2;
    else {
      uint8_t before[LIGHT_POLICY_SIZE];
      lighting_encode(&light_policy, before);
      if (memcmp(before, p, n)) {
        light_policy = next;
        light_dirty = true;
      }
    }
    break;
  }
  case 13:
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (light_dirty && !save_record(SAVE_LIGHT))
      status = 5;
    break;
#if !ARCDECK_PRIME_KEYS
  case 14:
    if (n)
      status = 2;
    else {
      wr32(out, psoc_baud);
      len = 4;
    }
    break;
  case 15:
    if (!maintenance)
      status = 3;
    else if (n != 4 || (rd32(p) != 230400 && rd32(p) != 222222))
      status = 2;
    else if (psoc_baud != rd32(p)) {
      set_psoc_baud(rd32(p), now);
      link_dirty = true;
    }
    break;
  case 16:
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (n)
      status = 2;
    else if (link_dirty && !save_record(SAVE_LINK))
      status = 5;
    break;
#endif
  case 17:
    if (n)
      status = 2;
    else if (!maintenance || flash_busy(now) || dirty ||
             config.role == boot_role)
      status = 3;
    else {
      reply(cmd, seq, 0, NULL, 0);
      reboot_kind = REBOOT_RESTART;
      reboot_at = now + REBOOT_DELAY_MS;
      return;
    }
    break;
  case 18:
    if (n)
      status = 2;
    else {
      out[0] = button_delay_ms;
      out[1] = button_delay_ms >> 8;
      out[2] = touch_delay_ms;
      out[3] = touch_delay_ms >> 8;
      out[4] = INPUT_DELAY_MAX_MS & 0xff;
      out[5] = INPUT_DELAY_MAX_MS >> 8;
      out[6] = delay_dirty ? 1 : 0;
      len = 7;
    }
    break;
  case 19:
    if (n != 4)
      status = 2;
    else {
      uint16_t bd = (uint16_t)p[0] | ((uint16_t)p[1] << 8);
      uint16_t td = (uint16_t)p[2] | ((uint16_t)p[3] << 8);
#if ARCDECK_PRIME_KEYS
      if (bd > INPUT_DELAY_MAX_MS || td != 0)
        status = 2;
#else
      if (bd > INPUT_DELAY_MAX_MS || td > INPUT_DELAY_MAX_MS)
        status = 2;
#endif
      else if (bd != button_delay_ms || td != touch_delay_ms) {
        button_delay_ms = bd;
        touch_delay_ms = td;
        delay_dirty = true;
        delay_rings_reset();
      }
    }
    break;
  case 20:
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (n)
      status = 2;
    else if (delay_dirty && !save_record(SAVE_DELAY))
      status = 5;
    break;
  case 21:
    if (n)
      status = 2;
    else {
      nfc_reader_status(out, now);
      len = NFC_STATUS_SIZE;
    }
    break;
  case 22:
    status = n == 2 ? nfc_reader_control(p[0], p[1], now) : 2;
    break;
  case 23:
    if (n)
      status = 2;
    else {
      nfc_light_status(out, now, nfc_reader_game_active(now));
      len = NFC_LIGHT_STATUS_SIZE;
    }
    break;
  case 24:
    if (!nfc_light_apply(p, n, now))
      status = 2;
    break;
  case 25:
    if (n)
      status = 2;
    else if (!maintenance || flash_busy(now))
      status = 3;
    else if (nfc_light_dirty() && !save_record(SAVE_NFC_LIGHT))
      status = 5;
    break;
  default:
    status = 1;
    break;
  }
  reply(cmd, seq, status, out, len);
}
#if !ARCDECK_PRIME_KEYS
static uint8_t gamebuf[260];
static size_t gn;
static uint32_t game_last;
static uint8_t delays[2];
#endif
static void legacy_reply(uint8_t cmd, const uint8_t *p, uint8_t n) {
  uint8_t out[260] = {0xff, cmd, n};
  memcpy(out + 3, p, n);
  uint8_t sum = 0;
  for (int i = 0; i < n + 3; i++)
    sum += out[i];
  out[n + 3] = sum;
  if (legacy_hid) {
    uint8_t next = (io_reply_head + 1) & 7;
    if (n + 4u <= 64 && next != io_reply_tail) {
      memset(io_replies[io_reply_head], 0, 64);
      memcpy(io_replies[io_reply_head], out, n + 4);
      io_reply_head = next;
    }
  }
#if !ARCDECK_PRIME_KEYS
  else
    send_cdc(0, out, n + 4);
#endif
}
static void game_command(const uint8_t *b, uint32_t now) {
  uint8_t cmd = b[1], n = b[2], v = 1;
  if (cmd == 0x11) {
    if (legacy_hid) {
      io_last_ms = now;
      io_seen = true;
    }
#if !ARCDECK_PRIME_KEYS
    else {
      heartbeat_ms = now;
      heartbeat_seen = true;
    }
#endif
    return;
  }
  switch (cmd) {
#if !ARCDECK_PRIME_KEYS
  case 2:
    if (n == 27 && !maintenance) {
      memset(&io_fade, 0, sizeof io_fade);
      stop_legacy_fade();
      memcpy(rgb, b + 3, 24);
      lighting_control(&light_runtime, now);
    }
    break;
  case 3:
    scan = true;
    maintenance = false;
    break;
  case 4:
    scan = false;
    io_seen = false;
    lighting_closed(&light_runtime, now);
    break;
  case 5: {
    uint8_t p[3];
    if (n == 1 && b[3] < 34) {
      p[0] = b[3];
      p[1] = config.threshold[b[3]];
      p[2] = config.threshold[b[3]] >> 8;
      legacy_reply(cmd, p, 3);
    }
    break;
  }
  case 6:
    if (n == 3 && b[3] < 34 && !game_busy(now)) {
      config.threshold[b[3]] = b[4] | b[5] << 8;
      dirty = true;
      legacy_reply(cmd, &v, 1);
    }
    break;
  case 7:
    if (!n)
      legacy_reply(cmd, config.map, 34);
    break;
  case 8:
    if (n == 34 && !game_busy(now)) {
      uint8_t tmp[CONFIG_SIZE];
      config_encode(&config, tmp);
      memcpy(tmp + 68, b + 3, 34);
      if (config_decode(&config, tmp, CONFIG_SIZE)) {
        dirty = true;
        legacy_reply(cmd, &v, 1);
      }
    }
    break;
  case 0x12: {
    uint8_t p[2];
    if (n == 1 && b[3] < 2) {
      p[0] = b[3];
      p[1] = delays[b[3]];
      legacy_reply(cmd, p, 2);
    }
    break;
  }
  /* Retain read/write compatibility, but these historical settings are not scan
   * delays. */
  case 0x13:
    if (n == 2 && b[3] < 2 && b[4] < 10) {
      delays[b[3]] = b[4];
      legacy_reply(cmd, b + 3, 1);
    }
    break;
#endif
  case 0x14:
    if (!maintenance && io_button_lights(&io_fade, rgb, b + 3, n, now)) {
      stop_legacy_fade();
      lighting_control(&light_runtime, now);
    }
    break;
  case 0x15:
    if (!maintenance && n == 24) {
      memcpy(billboard, b + 3, 24);
      /* This mainboard has no separate billboard output pin. */
    }
    break;
  case 0x16:
    if (legacy_hid)
      legacy_reply(cmd, &v, 1);
    break;
  case 0xf0: {
    if (n)
      break;
    const char *version = arcdeck_fw_meta.version;
    size_t version_len = strlen(version), name_len = strlen(arcdeck_fw_product);
    pico_unique_board_id_t id;
    uint8_t info[IO_COMMAND_BYTES - 4], at = 0;
    if (version_len + name_len + sizeof id.id + 3 > sizeof info)
      break;
    pico_get_unique_board_id(&id);
    info[at++] = version_len;
    memcpy(info + at, version, version_len);
    at += version_len;
    info[at++] = name_len;
    memcpy(info + at, arcdeck_fw_product, name_len);
    at += name_len;
    info[at++] = sizeof id.id;
    memcpy(info + at, id.id, sizeof id.id);
    at += sizeof id.id;
    legacy_reply(cmd, info, at);
    break;
  }
  default:
    break;
  }
}
#if !ARCDECK_PRIME_KEYS
static void game_feed(uint8_t b, uint32_t now) {
  if (now - game_last > 200)
    gn = 0;
  game_last = now;
  if (!gn && b != 0xff && b != '{')
    return;
  gamebuf[gn++] = b;
  if (gamebuf[0] == '{') {
    if (b == '}') {
      if (gn == 6 && !memcmp(gamebuf, "{STAT}", 6)) {
        scan = true;
        maintenance = false;
      } else if (gn == 6 && !memcmp(gamebuf, "{HALT}", 6)) {
        scan = false;
        lighting_closed(&light_runtime, now);
      } else if (gn == 6 && (gamebuf[1] == 'L' || gamebuf[1] == 'R')) {
        uint8_t out[6] = {'(', 0, 0, 0, 0, ')'};
        memcpy(out + 1, gamebuf + 1, 4);
        if (!memcmp(gamebuf, "{RSET}", 6))
          memcpy(out, "(RSET)", 6);
        send_cdc(0, out, 6);
        scan = false;
      }
      gn = 0;
    } else if (gn >= 32)
      gn = 0;
    return;
  }
  if (gn < 3)
    return;
  if (gn == gamebuf[2] + 4u) {
    uint8_t sum = 0;
    for (size_t i = 0; i < gn - 1; i++)
      sum += gamebuf[i];
    if (sum == b)
      game_command(gamebuf, now);
    gn = 0;
  }
}
#endif
typedef struct {
  uint8_t data[80];
  uint8_t used;
  bool escape;
  uint32_t last;
} LightParser;
static LightParser lp[2];
static uint8_t light_tx[512];
static uint16_t light_tx_head, light_tx_tail;
static uint8_t eeprom[8];
static struct {
  uint8_t start, end, from[24], target[3];
  uint32_t at, ms;
  bool armed, active;
} fade;
static void stop_legacy_fade(void) {
  fade.active = fade.armed = false;
}
static void stop_lights(void) {
  memset(&io_fade, 0, sizeof io_fade);
  fade.active = fade.armed = false;
  memset(rgb, 0, sizeof rgb);
}
static void light_write(int source, const uint8_t *p, size_t n) {
  if (source) {
    size_t free = (light_tx_tail - light_tx_head - 1) & 511;
    if (free < n)
      return;
    while (n--) {
      light_tx[light_tx_head] = *p++;
      light_tx_head = (light_tx_head + 1) & 511;
    }
  } else
    send_cdc(2, p, n);
}
static void light_command(int source, uint8_t *r, size_t n, uint32_t now) {
  if (n < 5 || r[2] < 1)
    return;
  uint8_t cmd = r[3], reply_data[16] = {0}, extra = 0, report = 1;
  size_t payload = r[2] - 1;
  if (!maintenance)
    switch (cmd) {
    case 0x31:
      if (payload != 4 || r[4] >= 8)
        report = 4;
      else {
        memset(&io_fade, 0, sizeof io_fade);
        memcpy(rgb + 3 * r[4], r + 5, 3);
      }
      break;
    case 0x32:
    case 0x33:
      if (payload < (cmd == 0x33 ? 7u : 6u) || r[4] >= 8 || r[5] > 8 ||
          r[5] < r[4] || (cmd == 0x33 && !r[10])) {
        report = 4;
        break;
      }
      if (cmd == 0x32) {
        memset(&io_fade, 0, sizeof io_fade);
        for (int i = r[4]; i < r[5]; i++)
          memcpy(rgb + 3 * i, r + 7, 3);
        fade.active = false;
      } else {
        memset(&io_fade, 0, sizeof io_fade);
        fade.start = r[4];
        fade.end = r[5];
        memcpy(fade.from, rgb, 24);
        memcpy(fade.target, r + 7, 3);
        fade.ms = 4095u * 8 / r[10];
        fade.armed = true;
      }
      break;
    case 0x39:
      if (payload != 3)
        report = 4;
      break;
    case 0x3c:
      if (fade.armed) {
        fade.armed = false;
        fade.active = true;
        fade.at = now;
      }
      break;
    case 0x7b:
      if (payload != 2 || r[4] >= 8)
        report = 4;
      else
        eeprom[r[4]] = r[5];
      break;
    case 0x7c:
      if (payload != 1 || r[4] >= 8)
        report = 4;
      else {
        reply_data[0] = eeprom[r[4]];
        extra = 1;
      }
      break;
    case 0xf0:
      memcpy(reply_data, "15070-04\xff", 9);
      reply_data[9] = 144;
      extra = 10;
      break;
    case 0xf1:
      reply_data[1] = 1;
      extra = 4;
      break;
    case 0xf2:
      extra = 2;
      break;
    case 0xf3:
      reply_data[0] = 1;
      reply_data[1] = 1;
      reply_data[2] = 1;
      extra = 3;
      break;
    case 0x10:
      memset(rgb, 0, 24);
      break;
    default:
      report = 3;
      break;
    }
  else
    report = 2;
  if (report == 1 && (cmd == 0x31 || cmd == 0x32 || cmd == 0x33 ||
                      cmd == 0x3c || cmd == 0x10))
    lighting_control(&light_runtime, now);
  uint8_t raw[24] = {r[1], r[0], 3 + extra, 1, cmd, report}, out[52] = {0xe0},
          sum = 0;
  memcpy(raw + 6, reply_data, extra);
  size_t used = 1;
  for (int i = 0; i < 7 + extra; i++) {
    uint8_t v;
    if (i == 6 + extra)
      v = sum;
    else {
      v = raw[i];
      sum += v;
    }
    if (v == 0xe0 || v == 0xd0) {
      out[used++] = 0xd0;
      out[used++] = v - 1;
    } else
      out[used++] = v;
  }
  light_write(source, out, used);
}
static void light_feed(int source, uint8_t b, uint32_t now) {
  LightParser *l = &lp[source];
  if (now - l->last > 200)
    l->used = 0;
  l->last = now;
  if (b == 0xe0) {
    l->used = 1;
    l->escape = false;
    return;
  }
  if (!l->used)
    return;
  if (l->escape) {
    b++;
    l->escape = false;
  } else if (b == 0xd0) {
    l->escape = true;
    return;
  }
  if (l->used >= sizeof l->data) {
    l->used = 0;
    return;
  }
  l->data[l->used++ - 1] = b;
  if (l->used < 4)
    return;
  size_t expect = l->data[2] + 5u;
  if (expect > sizeof l->data) {
    l->used = 0;
    return;
  }
  if (l->used == expect) {
    uint8_t sum = 0;
    for (int i = 0; i < l->used - 2; i++)
      sum += l->data[i];
    if (sum == b)
      light_command(source, l->data, l->used - 1, now);
    l->used = 0;
  }
}
static void ws2812_init(uint sm, uint pin, uint off) {
  pio_gpio_init(pio0, pin);
  pio_sm_set_consecutive_pindirs(pio0, sm, pin, 1, true);
  pio_sm_config c = curva_ws2812_program_get_default_config(off);
  sm_config_set_sideset_pins(&c, pin);
  sm_config_set_out_shift(&c, false, true, 24);
  sm_config_set_fifo_join(&c, PIO_FIFO_JOIN_TX);
  sm_config_set_clkdiv(&c, (float)clock_get_hz(clk_sys) / 8000000.0f);
  pio_sm_init(pio0, sm, off, &c);
  pio_sm_set_enabled(pio0, sm, true);
}
static uint32_t status_led_pixel(uint32_t now) {
#if ARCDECK_PRIME_KEYS
  return prime_keys_status_pixel(game_busy(now) || live || maintenance, now);
#else
  return psoc_status_pixel(&touch, now);
#endif
}
static void leds_init(void) {
  uint off = pio_add_program(pio0, &curva_ws2812_program);
  ws2812_init(LED_WS2812_SM, PIN_LED_WS2812, off);
  // The onboard pixel uses a separate state machine, sharing only the PIO
  // program instructions with the external strip. No extra DMA is needed.
  pio_sm_claim(pio0, STATUS_LED_SM);
  ws2812_init(STATUS_LED_SM, PIN_LED_STATUS, off);
  pio_sm_put(pio0, STATUS_LED_SM, status_led_pixel(0));
  led_dma = dma_claim_unused_channel(true);
  dma_channel_config dc = dma_channel_get_default_config(led_dma);
  channel_config_set_transfer_data_size(&dc, DMA_SIZE_32);
  channel_config_set_read_increment(&dc, true);
  channel_config_set_write_increment(&dc, false);
  channel_config_set_dreq(&dc, pio_get_dreq(pio0, LED_WS2812_SM, true));
  dma_channel_configure(led_dma, &dc, &pio0->txf[LED_WS2812_SM], led_pixels, 0,
                        false);
  pio_sm_claim(pio0, NFC_LIGHT_SM);
  ws2812_init(NFC_LIGHT_SM, PIN_NFC_LED_DIN, off);
}
static void status_led_tick(uint32_t now) {
  if (now - status_led_last < 10 || pio_sm_is_tx_fifo_full(pio0, STATUS_LED_SM))
    return;
  status_led_last = now;
  pio_sm_put(pio0, STATUS_LED_SM, status_led_pixel(now));
}
static void leds_tick(uint32_t now) {
  if (now - led_last < 10 || dma_channel_is_busy(led_dma))
    return;
  led_last = now;
  if (!maintenance)
    io_fade_tick(&io_fade, rgb, now);
  uint8_t state = lighting_state(&light_policy, &light_runtime, now,
                                 game_busy(now),
                                 live && now - mgmt_ms < MGMT_TIMEOUT_MS);
  if (fade.active && !maintenance) {
    uint32_t elapsed = now - fade.at;
    if (elapsed > fade.ms)
      elapsed = fade.ms;
    for (int i = fade.start; i < fade.end; i++)
      for (int j = 0; j < 3; j++)
        rgb[3 * i + j] = ((uint32_t)fade.from[3 * i + j] * (fade.ms - elapsed) +
                          (uint32_t)fade.target[j] * elapsed) /
                         fade.ms;
    if (elapsed == fade.ms)
      fade.active = false;
  }
  uint8_t effect[27];
  bool policy_output = !maintenance && state != LIGHT_GAME;
  if (policy_output)
    lighting_effect(&light_policy, state, now, effect);
  // Global brightness cap: UI 0..100 maps to 0..50% actual LED PWM (128/255).
  // Maintenance LED test/identify keeps a visible 50% cap even when dimmed to 0%.
  uint32_t global_level =
      maintenance ? 128u : (uint32_t)light_policy.brightness * 128u / 100u;
  for (int i = 0; i < 8; i++) {
    uint32_t r = policy_output ? effect[3 * i] : rgb[3 * i],
             g = policy_output ? effect[3 * i + 1] : rgb[3 * i + 1],
             b = policy_output ? effect[3 * i + 2] : rgb[3 * i + 2];
    if (!policy_output) {
      r = (r * r / 255) * global_level / 255;
      g = (g * g / 255) * global_level / 255;
      b = (b * b / 255) * global_level / 255;
    }
    led_pixels[2 * i] = led_pixels[2 * i + 1] = ((g << 16) | (r << 8) | b) << 8;
  }
  dma_channel_set_read_addr(led_dma, led_pixels, false);
  dma_channel_set_trans_count(led_dma, 16, true);
}
void tud_cdc_line_state_cb(uint8_t itf, bool dtr, bool rts) {
  (void)rts;
  if (dtr || (ARCDECK_PRIME_KEYS && itf == 0))
    return;
  tud_cdc_n_read_flush(itf);
  tud_cdc_n_write_clear(itf);
  uint32_t now = to_ms_since_boot(get_absolute_time());
  bool hid_game = io_seen && now - io_last_ms < HEARTBEAT_TIMEOUT_MS;
  if (itf == 0) {
#if !ARCDECK_PRIME_KEYS
    if (!hid_game)
      lighting_closed(&light_runtime, now);
    scan = heartbeat_seen = false;
    gn = 0;
#endif
  } else if (itf == 1) {
    nfc_reader_stop_studio();
    light_runtime.detection_session = false;
    live = false;
    management.used = 0;
    if (maintenance) {
      maintenance = false;
      stop_lights();
    }
  } else if (itf == 2) {
    if (!hid_game)
      lighting_closed(&light_runtime, now);
    memset(&lp[0], 0, sizeof lp[0]);
  } else if (itf == NFC_CDC_PORT) {
    nfc_reader_disconnected();
  }
}
void tud_umount_cb(void) {
  nfc_reader_stop_studio();
  nfc_reader_disconnected();
  memset(&light_runtime, 0, sizeof light_runtime);
  maintenance = live = false;
#if !ARCDECK_PRIME_KEYS
  scan = heartbeat_seen = false;
  gn = 0;
#endif
  io_seen = false;
  io_command_head = io_command_tail = io_reply_head = io_reply_tail = 0;
  management.used = 0;
  delay_rings_reset();
  stop_lights();
}
void curva_hid_command_received(const uint8_t *p, uint16_t n) {
  size_t length;
  uint8_t next = (io_command_head + 1) & 7;
  if (next == io_command_tail || !io_command_valid(p, n, &length))
    return;
  memset(io_commands[io_command_head], 0, 64);
  memcpy(io_commands[io_command_head], p, length);
  io_command_head = next;
}
uint16_t curva_hid_input_get(uint8_t *p, uint16_t n) {
  if (n < IO_INPUT_BYTES)
    return 0;
  const Touch *input_touch = NULL;
#if !ARCDECK_PRIME_KEYS
  if (!maintenance)
    input_touch = &touch;
#endif
  io_input_report(p, maintenance ? 0 : delayed_buttons(), input_touch,
                  io_sequence);
#if !ARCDECK_PRIME_KEYS
  if (input_touch && touch_delay_ms)
    p[4] = delayed_touch_a();
#endif
  return IO_INPUT_BYTES;
}
static void io_tick(uint32_t now) {
  while (io_command_tail != io_command_head) {
    const uint8_t *p = io_commands[io_command_tail];
    legacy_hid = true;
    game_command(p, now);
    legacy_hid = false;
    io_command_tail = (io_command_tail + 1) & 7;
  }
  if (io_reply_tail != io_reply_head && tud_hid_n_ready(2) &&
      tud_hid_n_report(2, 0, io_replies[io_reply_tail], 64))
    io_reply_tail = (io_reply_tail + 1) & 7;
  static uint32_t input_at;
  if (now - input_at >= 3 && tud_hid_n_ready(1)) {
    uint8_t report[IO_INPUT_BYTES];
    curva_hid_input_get(report, sizeof report);
    if (tud_hid_n_report(1, 0, report, sizeof report)) {
      io_sequence++;
      input_at = now;
    }
  }
}
#if !ARCDECK_PRIME_KEYS
static void set_psoc_baud(uint32_t baud, uint32_t now) {
  uart_set_irq_enables(uart0, false, false);
  while (uart_is_readable(uart0))
    (void)uart_getc(uart0);
  uart_set_baudrate(uart0, baud);
  uint32_t flags = save_and_disable_interrupts();
  tail = head;
  memset(&psoc, 0, sizeof psoc);
  touch_release(&touch);
  touch.calibrated = false;
  touch.last_frame_ms = now - 101;
  psoc_baud = baud;
  restore_interrupts(flags);
  uart_set_irq_enables(uart0, true, false);
}
#endif
int main(void) {
  load_config();
  boot_role = config.role;
  inputs_configure();
#if !ARCDECK_PRIME_KEYS
  gpio_init(PIN_PSOC_XRES);
  gpio_put(PIN_PSOC_XRES, BOARD_PSOC_XRES_STARTUP_LEVEL);
  gpio_set_dir(PIN_PSOC_XRES, GPIO_OUT);
  sleep_ms(10);
  gpio_put(PIN_PSOC_XRES, BOARD_PSOC_XRES_RUN_LEVEL);
  uart_init(uart0, psoc_baud);
  gpio_set_function(PIN_PSOC_UART_RX, GPIO_FUNC_UART);
  gpio_pull_up(PIN_PSOC_UART_RX);
  uart_set_format(uart0, 8, 1, UART_PARITY_NONE);
  uart_set_fifo_enabled(uart0, false);
  irq_set_exclusive_handler(UART0_IRQ, on_uart);
  irq_set_enabled(UART0_IRQ, true);
  uart_set_irq_enables(uart0, true, false);
#endif
  uart_init(uart1, 115200);
  gpio_set_function(PIN_GAME_UART_TX, GPIO_FUNC_UART);
  gpio_set_function(PIN_GAME_UART_RX, GPIO_FUNC_UART);
  gpio_pull_up(PIN_GAME_UART_RX);
  leds_init();
  uint32_t tick = to_ms_since_boot(get_absolute_time()), stream = 0;
  nfc_light_init(tick);
  nfc_reader_init(tick);
  tusb_init();
  watchdog_enable(2000, true);
#if !ARCDECK_PRIME_KEYS
  uint32_t game_tick = 0;
#endif
  uint8_t previous_keys[14] = {0};
  bool hid_sent = false;
  while (true) {
    watchdog_update();
    tud_task();
    uint32_t now = to_ms_since_boot(get_absolute_time());
    if (now - mgmt_ms > MGMT_TIMEOUT_MS) {
      nfc_reader_stop_studio();
      live = false;
      if (maintenance) {
        maintenance = false;
        stop_lights();
      }
    }
#if !ARCDECK_PRIME_KEYS
    static uint32_t dropped, errors;
    if (dropped != uart_dropped || errors != uart_errors) {
      psoc.used = 0;
      psoc.discard = true;
      tail = head;
      psoc.last_us = time_us_32();
      dropped = uart_dropped;
      errors = uart_errors;
      touch_release(&touch);
      touch.calibrated = false;
    }
    while (tail != head) {
      uint16_t pos = tail;
      __dmb();
      if (psoc_feed(&psoc, &touch, ring[pos].byte, ring[pos].us,
                    config.psoc_format)) {
        touch.last_frame_ms = now;
        touch_tick(&touch, &config, now);
      }
      tail = (pos + 1) & 511;
    }
#endif
    uint8_t b[64];
    // Prime-Keys keeps CDC0 enumerated for USB compatibility.
    for (int port = ARCDECK_PRIME_KEYS ? 1 : 0; port < 3; port++)
      if (tud_cdc_n_available(port)) {
        uint32_t n = tud_cdc_n_read(port, b, sizeof b);
        for (uint32_t i = 0; i < n; i++) {
          if (port == 1)
            mgmt_feed(&management, b[i], now, manage, &now);
          else if (port == 2)
            light_feed(0, b[i], now);
#if !ARCDECK_PRIME_KEYS
          else
            game_feed(b[i], now);
#endif
        }
      }
    for (int count = 0; count < 64 && uart_is_readable(uart1); count++)
      light_feed(1, uart_getc(uart1), now);
    while (light_tx_tail != light_tx_head && uart_is_writable(uart1)) {
      uart_get_hw(uart1)->dr = light_tx[light_tx_tail];
      light_tx_tail = (light_tx_tail + 1) & 511;
    }
    io_tick(now);
    if (now != tick) {
      uint32_t elapsed = now - tick;
      tick = now;
      if (elapsed > 1024)
        elapsed = 1024;
#if !ARCDECK_PRIME_KEYS
      touch_tick(&touch, &config, now);
#endif
      for (size_t i = 0; i < sizeof pins; i++) {
        bool v = gpio_get(pins[i]) == !!(config.active_high & (1 << i));
        if (v != !!(candidate & (1 << i))) {
          candidate ^= 1 << i;
          changed[i] = now;
        }
        if (now - changed[i] >= config.debounce_ms) {
          if (v)
            buttons |= 1 << i;
          else
            buttons &= ~(1 << i);
        }
      }
      uint8_t cur_btn = buttons & 0xffu;
      uint8_t prev_btn = btn_delay_ring[delay_ring_pos];
#if !ARCDECK_PRIME_KEYS
      uint8_t cur_a = current_touch_a();
      uint8_t prev_a = touch_a_delay_ring[delay_ring_pos];
#endif
      // Hold previous samples across any stalled milliseconds so new transitions
      // land only in the current slot and never fire early.
      for (uint32_t s = 1; s < elapsed; s++) {
        delay_ring_pos = (delay_ring_pos + 1) & DELAY_RING_MASK;
        btn_delay_ring[delay_ring_pos] = prev_btn;
#if !ARCDECK_PRIME_KEYS
        touch_a_delay_ring[delay_ring_pos] = prev_a;
#endif
      }
      delay_ring_pos = (delay_ring_pos + 1) & DELAY_RING_MASK;
      btn_delay_ring[delay_ring_pos] = cur_btn;
#if !ARCDECK_PRIME_KEYS
      touch_a_delay_ring[delay_ring_pos] = cur_a;
#endif
      uint16_t out_buttons = delayed_buttons();
      uint8_t keys[14] = {0};
      if (!maintenance && !game_busy(now))
        for (int i = 0; i < 14; i++)
          if (out_buttons & (1 << i))
            keys[i] = config.key[i];
      if (tud_hid_ready() && (!hid_sent || memcmp(keys, previous_keys, 14))) {
        if (tud_hid_report(0, keys, 14)) {
          memcpy(previous_keys, keys, 14);
          hid_sent = true;
        }
      }
      if (!tud_mounted())
        hid_sent = false;
    }
#if !ARCDECK_PRIME_KEYS
    if (now - game_tick >= 1 && !maintenance) {
      game_tick = now;
      uint16_t out_buttons = delayed_buttons();
      if (heartbeat_seen && now - heartbeat_ms < HEARTBEAT_TIMEOUT_MS) {
        uint8_t out[14] = {0xff,
                           1,
                           10,
                           out_buttons & 15,
                           out_buttons & 0xf0,
                           out_buttons >> 8,
                           0,
                           0,
                           0,
                           0,
                           0,
                           0,
                           0,
                           10};
        touch_pack5_delayed(&touch, out + 6);
        send_cdc(0, out, 14);
      } else if (scan) {
        uint8_t out[9] = {0x28, 0, 0, 0, 0, 0, 0, 0, 0x29};
        touch_pack5_delayed(&touch, out + 1);
        send_cdc(0, out, 9);
      }
    }
#endif
    if (live && now - stream >= 20) {
      uint8_t data[164], out[173];
      snapshot(data, now);
      send_cdc(1, out, mgmt_encode(out, 0x40, 0, data, 164));
      stream = now;
    }
    leds_tick(now);
    status_led_tick(now);
    nfc_reader_task(now);
    nfc_light_task(now, nfc_reader_game_active(now));
    if (reboot_kind != REBOOT_NONE) {
      /* A game or CDC3 card session that started after cmd 8/17 was accepted
         wins: abandon the reboot instead of yanking USB from under it. The
         host sees no re-enumeration and reports the request as failed. */
      if (flash_busy(now))
        reboot_kind = REBOOT_NONE;
      else if ((int32_t)(now - reboot_at) >= 0) {
        if (reboot_kind == REBOOT_BOOTSEL)
          reset_usb_boot(0, 0);
        watchdog_reboot(0, 0, 1);
        for (;;) // Committed: wait for the watchdog without feeding it.
          tight_loop_contents();
      }
    }
  }
}
