#include "board_pins.h"
#include "button_inputs.h"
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
#define TOUCH_RECORD_OFFSET FLASH_PAGE_SIZE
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
#if ARCDECK_OPTICAL_LAB && !ARCDECK_PRIME_KEYS
#include "optical_lab.h"
#define OPTICAL_CAP MGMT_CAP_OPTICAL_LAB
static OpticalLab optical;
#else
#define OPTICAL_CAP 0
#endif
static uint32_t mgmt_ms, sequence;
static uint32_t io_last_ms, psoc_baud = 230400;
static bool io_seen, legacy_hid;
static uint16_t io_sequence;
static IoFade io_fade;
static uint8_t billboard[24];
static uint8_t io_commands[8][64], io_replies[8][64];
static uint8_t io_command_head, io_command_tail, io_reply_head, io_reply_tail;
enum { STREAM_OFF, STREAM_LEGACY, STREAM_EXTENDED, STREAM_PERIOD_MS = 20 };
static uint8_t live;
static bool maintenance, dirty;
static uint32_t stream_at;
static uint8_t stream_tx[MGMT_ENCODE_MAX + MGMT_FRAME_OVERHEAD];
static size_t stream_tx_len;
static uint8_t management_tx[MGMT_ENCODE_MAX + MGMT_FRAME_OVERHEAD];
static size_t management_tx_len;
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
static TouchSettings persisted_touch = {.mode = TOUCH_ITO};
_Static_assert(TOUCH_RECORD_SIZE <= FLASH_PAGE_SIZE, "Touch record exceeds page");
enum {
  SAVE_CONFIG = 1u << 0,
  SAVE_LIGHT = 1u << 1,
  SAVE_LINK = 1u << 2,
  SAVE_DELAY = 1u << 3,
  SAVE_NFC_LIGHT = 1u << 4,
};
static bool light_dirty;
#define DELAY_RING_MASK (INPUT_DELAY_SLOTS - 1)
static uint16_t button_delay_ms, touch_delay_ms;
static bool delay_dirty;
static uint8_t btn_delay_ring[INPUT_DELAY_SLOTS];
#if !ARCDECK_PRIME_KEYS
static TouchDelay touch_a_delay;
static TouchWindow touch_window;
static uint32_t stream_seq;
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
static MainKeyPresence main_keys;
static Touch touch;
static PsocParser psoc;
static uint32_t button_edge_ms, cal_chord_ms;
static uint16_t button_edge_mask;
static bool cal_chord_held, cal_chord_fired;
enum { CAL_CHORD = (1 << 8) | (1 << 9), CAL_CHORD_MS = 3000 };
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
static bool io_buttons_active(uint32_t now) {
  return
#if !ARCDECK_PRIME_KEYS
         (heartbeat_seen && now - heartbeat_ms < HEARTBEAT_TIMEOUT_MS) ||
#endif
         (io_seen && now - io_last_ms < HEARTBEAT_TIMEOUT_MS);
}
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
#if !ARCDECK_PRIME_KEYS
  config_boot_wiring(&config, arcdeck_fw_meta.target_id, va || vb);
#endif
  persisted_config = config;
  lighting_defaults(&light_policy);
  nfc_light_load_defaults();
  button_delay_ms = 0;
  touch_delay_ms = 0;
  if (va || vb) {
    const uint8_t *p =
        (const uint8_t *)(XIP_BASE + CFG_OFFSET + loaded_slot * 4096 + 140);
    touch_record_decode(&persisted_touch, p - 140 + TOUCH_RECORD_OFFSET);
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
#if !ARCDECK_PRIME_KEYS
    // Pre-0.2.5 Curva Flash records stored active_high=0 for the 8 main keys
    // before GP1A173LCS5F active-high+pull-up support. Migrate once while
    // respecting any explicit polarity saved by 0.2.5+ (stamped with "CVM1").
    const uint8_t *mig = p - 140 + 208;
    bool has_cvm1 = !memcmp(mig, "CVM1", 4) && rd32(mig + 4) == crc32(mig, 4);
    if (!has_cvm1 && (config.active_high & 0x00ffu) == 0) {
      config.active_high |= 0x00ffu;
      persisted_config.active_high |= 0x00ffu;
    }
#endif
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
static bool save_record(unsigned sections, const TouchSettings *new_touch) {
  uint8_t page[FLASH_PAGE_SIZE], touch_page[FLASH_PAGE_SIZE];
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
#if !ARCDECK_PRIME_KEYS
  memcpy(page + 208, "CVM1", 4);
  wr32(page + 212, crc32(page + 208, 4));
#endif
  memset(touch_page, 0xff, sizeof touch_page);
  touch_record_encode(new_touch ? new_touch : &persisted_touch, touch_page);
  int slot = 1 - loaded_slot;
  uint32_t offset = CFG_OFFSET + slot * FLASH_SECTOR_SIZE;
  const uint8_t *written = (const uint8_t *)(XIP_BASE + offset);
  /* Only core 0 is running. Interrupts are disabled while XIP is unavailable.
     The other sector remains valid if power fails during erase/program. */
  uint32_t ints = save_and_disable_interrupts();
  flash_range_erase(offset, FLASH_SECTOR_SIZE);
  flash_range_program(offset + TOUCH_RECORD_OFFSET, touch_page, sizeof touch_page);
  // CVR1 is the journal commit marker. Program it after the extension is intact.
  bool extension_ok = !memcmp(written + TOUCH_RECORD_OFFSET, touch_page,
                              sizeof touch_page);
  if (extension_ok)
    flash_range_program(offset, page, sizeof page);
  restore_interrupts(ints);
  Config check;
  uint32_t seq;
  /* Compare the whole programmed page, CVR1 (0..136) included: a failed
     erase/program can leave an older CRC-valid record that record_read()
     would accept. Unused gaps are 0xff in both the page and erased flash. */
  if (!extension_ok || memcmp(written, page, sizeof page) ||
      !record_read(slot, &check, &seq))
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
  if (new_touch)
    persisted_touch = *new_touch;
  return true;
}
static bool send_cdc(uint8_t port, const uint8_t *p, size_t n) {
  if (tud_ready() && tud_cdc_n_write_available(port) >= n) {
    tud_cdc_n_write(port, p, n);
    tud_cdc_n_write_flush(port);
    return true;
  }
  return false;
}
static void management_flush(void) {
  if (management_tx_len && send_cdc(1, management_tx, management_tx_len))
    management_tx_len = 0;
}
static void reply(uint8_t cmd, uint8_t seq, uint8_t status, const uint8_t *p,
                  uint16_t n) {
  static uint8_t data[MGMT_REPLY_MAX];
  if (n >= sizeof data) {
    status = 2;
    n = 0;
  }
  data[0] = status;
  if (n)
    memcpy(data + 1, p, n);
  management_tx_len = mgmt_encode(management_tx, cmd | 0x80, seq, data, n + 1);
  management_flush();
}
static void snapshot(uint8_t out[TOUCH_SNAPSHOT_SIZE], uint32_t now) {
  memset(out, 0, TOUCH_SNAPSHOT_SIZE);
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
  out[22] |= touch_has_base(&touch) ? 1 : 0;
  // Bit 5 advertises bit 4. A legacy snapshot does NOT certify a clean link.
  out[22] |= 0x20 | (link_dirty ? 0x10 : 0);
  for (int i = 0; i < 34; i++) {
    uint16_t base = touch_baseline_raw(&touch, i);
    out[23 + 2 * i] = touch.raw[i];
    out[24 + 2 * i] = touch.raw[i] >> 8;
    out[91 + 2 * i] = base;
    out[92 + 2 * i] = base >> 8;
    if (touch.active[i])
      out[159 + i / 8] |= 1 << (i % 8);
  }
  snapshot_main_keys(out, main_keys.present);
#endif
}
static void stream_tick(uint32_t now) {
  if (!live || (int32_t)(now - stream_at) < STREAM_PERIOD_MS)
    return;
  uint32_t windows = (now - stream_at) / STREAM_PERIOD_MS;
  stream_at += windows * STREAM_PERIOD_MS;
  uint8_t data[TOUCH_SNAPSHOT_EXT_SIZE];
  snapshot(data, now);
  uint16_t size = TOUCH_SNAPSHOT_SIZE;
#if !ARCDECK_PRIME_KEYS
  if (live == STREAM_EXTENDED) {
    stream_seq += windows;
    if (windows > 1) {
      touch_window_break(&touch_window);
      touch_window.samples = 0;
    }
    touch_window_encode(&touch_window, data + size, stream_seq, stream_at);
    size = TOUCH_SNAPSHOT_EXT_SIZE;
  }
#endif
  stream_tx_len = mgmt_encode(stream_tx, 0x40, 0, data, size);
}
static void stream_flush(void) {
  // Keep only the latest unsent snapshot. Leave room for a full management
  // response while an already-started stream frame finishes on the wire.
  _Static_assert(TOUCH_SNAPSHOT_EXT_SIZE + MGMT_REPLY_MAX +
                     2 * MGMT_FRAME_OVERHEAD <= CFG_TUD_CDC_TX_BUFSIZE,
                 "CDC queue must reserve capacity for a management response");
  if (stream_tx_len && !management_tx_len && !tud_cdc_n_available(1) &&
      tud_cdc_n_write_available(1) == CFG_TUD_CDC_TX_BUFSIZE &&
      send_cdc(1, stream_tx, stream_tx_len))
    stream_tx_len = 0;
}
static void stream_set(uint8_t mode, uint32_t now) {
#if ARCDECK_OPTICAL_LAB && !ARCDECK_PRIME_KEYS
  if (mode == STREAM_OFF)
    optical = (OpticalLab){0};
#endif
  if (mode == live)
    return;
  live = mode;
  stream_at = now;
  stream_tx_len = 0;
#if !ARCDECK_PRIME_KEYS
  stream_seq = 0;
  memset(&touch_window, 0, sizeof touch_window);
  touch_delay_reset(&touch_a_delay);
#endif
  light_runtime.detection_session = live;
}
static void delay_rings_reset(void) {
  memset(btn_delay_ring, 0, sizeof btn_delay_ring);
#if !ARCDECK_PRIME_KEYS
  touch_delay_reset(&touch_a_delay);
#endif
  delay_ring_pos = 0;
}
static void maintenance_set(bool enabled) {
  if (maintenance != enabled)
    delay_rings_reset();
  maintenance = enabled;
}
static uint16_t delayed_buttons(void) {
  if (!button_delay_ms)
    return buttons;
  uint16_t idx = (delay_ring_pos - button_delay_ms) & DELAY_RING_MASK;
  return (uint16_t)((buttons & 0xff00u) | btn_delay_ring[idx]);
}
static uint16_t button_levels(void) {
  uint16_t levels = 0;
  for (size_t i = 0; i < sizeof pins; i++)
    if (gpio_get(pins[i]))
      levels |= 1u << i;
  return levels;
}
#if !ARCDECK_PRIME_KEYS
static void touch_path_invalidate(void) {
  touch.fault_pending = false; // Stream resets, configuration changes and calibration.
  touch_delay_reset(&touch_a_delay);
  if (live == STREAM_EXTENDED) {
    touch_window_break(&touch_window);
    stream_tx_len = 0;
  }
}
static void reset_psoc_stream(uint32_t now) {
  touch_stream_reset(&touch, now);
  touch_path_invalidate();
}
static bool expire_psoc_fault(uint32_t at_ms) {
  if (!touch_fault_expire(&touch, at_ms))
    return false;
  touch_path_invalidate();
  return true;
}
static void handle_psoc_error(uint32_t at_ms) {
  if (touch_fault_error(&touch, at_ms)) {
    if (live == STREAM_EXTENDED)
      touch_window_break(&touch_window);
  } else {
    touch_path_invalidate();
  }
}
static uint8_t delayed_touch_a(void) {
  return touch_delay_output(&touch_a_delay, &touch, touch_delay_ms);
}
static void touch_pack5_delayed(const Touch *t, uint8_t out[7]) {
  touch_pack5_with_a(t, delayed_touch_a(), out);
}
static bool rebuilding(void) {
  return touch.calibrating && touch.cal_rebuild;
}
static bool rebuild_busy(uint32_t now) {
  // Sampling happens before the ordinary 1 ms key debounce and HID task.
  // Include raw key levels and queued game traffic even on the final frame.
  if (flash_busy(now) || buttons || candidate ||
      io_command_head != io_command_tail || tud_cdc_n_available(0))
    return true;
  return pressed_buttons(button_levels(), config.active_high, main_keys.present) != 0;
}
static void start_touch_calibration(uint32_t now) {
  touch_start_calibration(&touch, now);
  touch_path_invalidate();
}
static void touch_chord_tick(uint32_t now) {
  if ((buttons & CAL_CHORD) != CAL_CHORD)
    cal_chord_fired = false;
  if (buttons != CAL_CHORD || candidate != CAL_CHORD || game_busy(now) ||
      touch.calibrating || !touch_idle(&touch) || cal_chord_fired) {
    cal_chord_held = false;
    return;
  }
  if (!cal_chord_held) {
    cal_chord_held = true;
    cal_chord_ms = now;
  } else if (now - cal_chord_ms >= CAL_CHORD_MS) {
    cal_chord_held = false;
    cal_chord_fired = true;
    start_touch_calibration(now);
  }
}
#endif
static void inputs_configure(void) {
#if !ARCDECK_PRIME_KEYS
  main_keys_configure(&main_keys, config.active_high);
#endif
  for (size_t i = 0; i < sizeof pins; i++) {
    gpio_init(pins[i]);
    gpio_set_dir(pins[i], GPIO_IN);
    if (board_button_pull_down(i, config.active_high))
      gpio_pull_down(pins[i]);
    else
      gpio_pull_up(pins[i]);
  }
  buttons = candidate = 0;
  memset(changed, 0, sizeof changed);
  delay_rings_reset();
}
#if !ARCDECK_PRIME_KEYS
// Synchronous on the sampling core. UART IRQs stay enabled, but no normal
// GPIO reader can run until the original pull-ups have settled.
static uint8_t main_keys_pull_down_sample(uint8_t mask) {
  for (unsigned i = 0; i < 8; i++)
    if (mask & (1u << i))
      gpio_pull_down(pins[i]);
  busy_wait_us_32(80);
  uint8_t levels = button_levels();
  for (unsigned i = 0; i < 8; i++)
    if (mask & (1u << i))
      gpio_pull_up(pins[i]);
  busy_wait_us_32(120);
  return levels & mask;
}
static uint8_t main_keys_probe(uint8_t mask) {
  uint8_t down = main_keys_pull_down_sample(mask);
  return mask & ~down & button_levels();
}
#endif
#if ARCDECK_OPTICAL_LAB && !ARCDECK_PRIME_KEYS
static uint8_t optical_command(uint32_t now, const uint8_t *p, uint16_t n, uint8_t *out) {
  if ((n != 1 && n != 2) || p[0] != OPTICAL_TOKEN ||
      (n == 2 && !optical_valid_mask(p[1])))
    return 2;
  bool paused = !live || maintenance || touch.calibrating || flash_busy(now) ||
                io_command_head != io_command_tail || tud_cdc_n_available(0);
  if (n == 2) {
    // Explicit start only, never infer polarity from a key held at boot.
    if (p[1] && (paused || buttons || candidate ||
                 (pressed_buttons(button_levels(), config.active_high, main_keys.present) & p[1])))
      return 3;
    optical = (OpticalLab){.selected = p[1]};
  } else if (paused) {
    optical_break(&optical);
  } else if (optical.selected &&
             (!optical.sampled || now - optical.sampled_ms >= OPTICAL_MIN_MS)) {
    // cmd31 remains an independent, explicitly armed diagnostic. Keep its
    // normalized samples and always restore the production pull-ups.
    uint8_t mask = optical.selected;
    uint8_t before = pressed_buttons(button_levels(), config.active_high, 0xff) & mask;
    uint8_t test = mask & (~config.active_high | before);
    uint8_t down = test ? main_keys_pull_down_sample(test) : 0;
    uint8_t opposite = pressed_buttons(down, config.active_high, 0xff) & mask;
    uint8_t after = pressed_buttons(button_levels(), config.active_high, 0xff) & mask;
    // An unconfirmed high following the pull is floating, not a press.
    uint8_t absent = before & after & ~opposite & ~main_keys.present;
    before &= ~absent;
    after &= ~absent;
    opposite |= absent;
    uint8_t removed = optical_observe(&optical, now, before, opposite, after,
                                       candidate, buttons, changed,
                                       button_delay_ms + config.debounce_ms);
    clear_removed_buttons(removed, &buttons, &candidate, btn_delay_ring);
  }
  optical_view(&optical, paused && optical.selected, out);
  return 0;
}
#endif
static void manage(uint8_t cmd, uint8_t seq, const uint8_t *p, uint16_t n,
                   void *ctx) {
  uint32_t now = *(const uint32_t *)ctx;
  mgmt_ms = now;
  // The management payload reserves one byte for status. snprintf also needs
  // one byte for a terminator, which is excluded from the transmitted JSON.
  static uint8_t out[MGMT_REPLY_MAX];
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
        (char *)out, MGMT_MAX,
                   "{\"product\":\"%s\",\"version\":\"%s\",\"serial\":\"%s\","
                   "\"protocol\":1,\"schema\":1,\"flash\":%u,\"bootRole\":%u,"
                   "\"inputPresenceMask\":%u,\"lightingPolicy\":1,\"ioHid\":1,"
#if ARCDECK_PRIME_KEYS
                   "\"psocLink\":0,\"touchSupported\":0,\"hwRole\":\"prime-keys\""
#else
                   "\"psocLink\":1,\"touchModel\":%u,"
                   "\"capMask\":%u"
#endif
                   ",\"nfc\":1}",
        arcdeck_fw_product, arcdeck_fw_meta.version, id, PICO_FLASH_SIZE_BYTES,
        // Advertise scanned inputs, not an electrical wiring detector.
        boot_role, ARCDECK_PRIME_KEYS ? 1023u : (1u << sizeof pins) - 1u
#if !ARCDECK_PRIME_KEYS
        , touch.mode == TOUCH_CLASSIC ? 161u : touch.mode == TOUCH_ENHANCED ? 180u : 200u,
        (unsigned)(MGMT_CAP_TOUCH_STREAM | MGMT_CAP_TOUCH_DISABLE |
                   MGMT_CAP_TOUCH_REBUILD | MGMT_CAP_BOOT_CAL |
                   MGMT_CAP_WEAK_BOOST | MGMT_CAP_BUTTON_PRESENCE | OPTICAL_CAP)
#endif
    );
    if (written < 0 || (size_t)written >= MGMT_MAX)
      status = 2;
    else
      len = written;
    break;
  }
  case 2:
    snapshot(out, now);
    len = TOUCH_SNAPSHOT_SIZE;
    // Optional section flags. Empty cmd2 and both streaming layouts stay unchanged.
    if (n == 1 && p[0] == 1) {
      uint8_t flags = (light_dirty ? 1u : 0u) | (delay_dirty ? 2u : 0u) |
                      (nfc_light_dirty() ? 4u : 0u);
#if !ARCDECK_PRIME_KEYS
      flags |= 8u | (touch.mode != persisted_touch.mode ? 16u : 0u);
#endif
      out[len++] = flags;
    }
    break;
  case 3:
    config_encode(&config, out);
    len = CONFIG_SIZE;
    break;
  case 4: {
    Config next;
#if !ARCDECK_PRIME_KEYS
    uint8_t previous_format = config.psoc_format;
#endif
    if (!maintenance)
      status = 3;
    else if (!config_decode(&next, p, n)
#if !ARCDECK_PRIME_KEYS
             || (touch.mode == TOUCH_ITO && !touch_config_valid(&next))
#endif
    )
      status = 2;
    else {
#if ARCDECK_OPTICAL_LAB && !ARCDECK_PRIME_KEYS
      if ((config.active_high ^ next.active_high) & 0xff)
        optical = (OpticalLab){0};
#endif
      config = next;
      dirty = true;
#if !ARCDECK_PRIME_KEYS
      touch_apply_config(&touch, &config, now);
      touch_path_invalidate();
      if (previous_format != config.psoc_format) {
        tail = head;
        psoc = (PsocParser){.discard = true, .last_us = time_us_32()};
        reset_psoc_stream(now);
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
    else if (touch.mode == TOUCH_ITO) {
      if (game_busy(now) || buttons || candidate || !touch_idle(&touch))
        status = 3;
      else
        start_touch_calibration(now);
    }
    else
      touch_calibrate(&touch);
    break;
#endif
  case 6:
    if (!maintenance || flash_busy(now))
      status = 3;
#if !ARCDECK_PRIME_KEYS
    else if (persisted_touch.mode == TOUCH_ITO && !touch_config_valid(&config))
      status = 2;
#endif
    else if (!save_record(SAVE_CONFIG, NULL))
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
    if (n != 1 || p[0] > (ARCDECK_PRIME_KEYS ? STREAM_LEGACY : STREAM_EXTENDED))
      status = 2;
    else
      stream_set(p[0], now);
    break;
  case 10:
    if (n != 1 || p[0] > 1)
      status = 2;
#if !ARCDECK_PRIME_KEYS
    else if (p[0] && rebuilding())
      status = 3;
#endif
    // Never lock out maintenance mode on stuck/inverted buttons; entering
    // maintenance mutes HID/game output so the user can fix polarity or flash.
    else if (p[0] && flash_busy(now))
      status = 3;
    else {
      maintenance_set(p[0]);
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
    else if (light_dirty && !save_record(SAVE_LIGHT, NULL))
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
    else if (link_dirty && !save_record(SAVE_LINK, NULL))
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
    else if (delay_dirty && !save_record(SAVE_DELAY, NULL))
      status = 5;
    break;
  case 21:
    if (n)
      status = 2;
    else {
      nfc_reader_status(out, now);
      // Bit 3 advertises bit 2. Only the NFC light policy is persistent.
      out[35] |= 8u | (nfc_light_dirty() ? 4u : 0u);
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
    else if (nfc_light_dirty() && !save_record(SAVE_NFC_LIGHT, NULL))
      status = 5;
    break;
#if !ARCDECK_PRIME_KEYS
#if ARCDECK_OPTICAL_LAB
  case OPTICAL_CMD:
    status = optical_command(now, p, n, out);
    if (!status)
      len = OPTICAL_VIEW;
    break;
#endif
  case MGMT_TOUCH_MODE_READ:
    if (n)
      status = 2;
    else {
      out[0] = touch.mode;
      len = 1;
    }
    break;
  case MGMT_TOUCH_MODE_SET: {
    // The original one-byte form always persists. A second byte selects save.
    if ((n != 1 && n != 2) || p[0] > TOUCH_ITO || (n == 2 && p[1] > 1)) {
      status = 2;
      break;
    }
    bool save = n == 1 || p[1];
    if (!maintenance || flash_busy(now))
      status = 3;
    else if (p[0] == TOUCH_ITO &&
             (!touch_config_valid(&config) ||
              (save && !touch_config_valid(&persisted_config))))
      status = 2;
    else {
      TouchSettings next = persisted_touch;
      next.mode = p[0];
      if (save && next.mode != persisted_touch.mode && !save_record(0, &next))
        status = 5;
      else if (next.mode != touch.mode) {
        touch_configure_mode(&touch, &config, &persisted_touch, next.mode,
                             to_ms_since_boot(get_absolute_time()));
        touch_path_invalidate();
      }
    }
    break;
  }
  case MGMT_TOUCH_REF_SAVE: {
    if (n)
      status = 2;
    else if (!maintenance || (touch.cal_rebuild ? rebuild_busy(now) : flash_busy(now)))
      status = 3;
    else {
      TouchSettings next = persisted_touch;
      if (!touch_reference_for_save(&touch, &config, &next))
        status = 4;
      else if ((!persisted_touch.have_ref ||
                memcmp(persisted_touch.ref_base, next.ref_base,
                       sizeof next.ref_base)) &&
               !save_record(0, &next))
        status = 5;
    }
    break;
  }
  case MGMT_TOUCH_CAL_START:
    status = touch_calibration_request(&touch, now,
        n == 2 ? maintenance || rebuild_busy(now) : game_busy(now) || buttons || candidate,
        p, n, out);
    if (!status) {
      len = n ? 4 * CHANNELS : 0;
      touch_path_invalidate();
      if (rebuilding())
        stream_tx_len = 0;
    }
    break;
  case MGMT_TOUCH_WEAK_SET:
    status = touch_weak_request(&touch, game_busy(now) || maintenance, p, n);
    if (!status)
      touch_path_invalidate();
    break;
  case MGMT_TOUCH_TELEMETRY:
    len = touch_telemetry_request(&touch, &config, out, button_edge_ms,
                                  button_edge_mask, buttons, p, n);
    if (!len)
      status = 2;
    break;
#endif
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
    maintenance_set(false);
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
    if (n == 3 && b[3] < 34 && !game_busy(now) && !rebuilding()) {
      uint16_t threshold = b[4] | b[5] << 8;
      if (touch.mode == TOUCH_ITO && !threshold)
        break;
      if (config.threshold[b[3]] != threshold) {
        config.threshold[b[3]] = threshold;
        touch_apply_config(&touch, &config, now);
        touch_path_invalidate();
        dirty = true;
      }
      legacy_reply(cmd, &v, 1);
    }
    break;
  case 7:
    if (!n)
      legacy_reply(cmd, config.map, 34);
    break;
  case 8:
    if (n == 34 && !game_busy(now) && !rebuilding()) {
      uint8_t tmp[CONFIG_SIZE];
      config_encode(&config, tmp);
      memcpy(tmp + 68, b + 3, 34);
      if (config_decode(&config, tmp, CONFIG_SIZE)) {
        touch_apply_config(&touch, &config, now);
        touch_path_invalidate();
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
        maintenance_set(false);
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
#if !ARCDECK_PRIME_KEYS
enum { CAL_LED_LEVEL = 51, CAL_READY_MS = 2500 };
static uint8_t cal_breath(uint32_t elapsed) {
  uint32_t phase = (elapsed + 1500) % 3000;
  uint32_t ramp = phase <= 1500 ? phase : 3000 - phase;
  return 3 + (CAL_LED_LEVEL - 3) * ramp * ramp / (1500 * 1500);
}
static uint8_t cal_fault_leds(uint64_t faults) {
  // The strip has eight button groups, each driven as a pair of pixels.
  // A/B line up with the buttons; D/E and the centers straddle two groups.
  uint8_t aligned = (uint8_t)faults | (uint8_t)(faults >> 8);
  uint8_t between = (uint8_t)(faults >> 18) | (uint8_t)(faults >> 26);
  if (faults & (UINT64_C(1) << 16))
    between |= 1u << 2; // C1, between buttons 2 and 3.
  if (faults & (UINT64_C(1) << 17))
    between |= 1u << 6; // C2, between buttons 6 and 7.
  return aligned | between | (between >> 1) | (between << 7);
}
static void cal_led_overlay(uint32_t now) {
  uint32_t fill = 0;
  if (touch.cal_idle_lights)
    return; // Leave the normal lighting policy in control for the final window.
  bool replace_ring = true;
  if (cal_chord_held) {
    unsigned remaining = 3 - (now - cal_chord_ms) / 1000;
    for (unsigned i = 0; i < 8; i++)
      led_pixels[2 * i] = led_pixels[2 * i + 1] =
          i < remaining ? CAL_LED_LEVEL * 0x01010100u : 0;
    return;
  } else if (touch.cal_blocked && !touch.calibrating) {
    fill = (uint32_t)cal_breath(now - touch.cal_start_ms) << 16;
  } else if (touch.calibrating) {
    fill = cal_breath(now - touch.cal_start_ms) * 0x01010100u;
  } else if (touch.cal_succeeded && now - touch.cal_success_ms < CAL_READY_MS) {
    fill = CAL_LED_LEVEL << 24; // Green in DMA's GRB order.
  } else {
    replace_ring = false;
  }
  uint8_t amber = replace_ring ? 0 : cal_fault_leds(touch.cal_fault_mask);
  uint32_t phase = now % 1200;
  bool flash = phase < 120 || (phase >= 240 && phase < 360);
  for (unsigned i = 0; i < 8; i++) {
    if (amber & (1u << i))
      led_pixels[2 * i] = led_pixels[2 * i + 1] =
          flash ? (25u << 24) | (CAL_LED_LEVEL << 16) : 0;
    else if (replace_ring)
      led_pixels[2 * i] = led_pixels[2 * i + 1] = fill;
  }
}
#endif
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
#if !ARCDECK_PRIME_KEYS
  if (touch.cal_idle_lights) {
    state = LIGHT_IDLE;
    policy_output = true;
  }
#endif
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
#if !ARCDECK_PRIME_KEYS
  cal_led_overlay(now);
#endif
  dma_channel_set_read_addr(led_dma, led_pixels, false);
  dma_channel_set_trans_count(led_dma, 16, true);
#if !ARCDECK_PRIME_KEYS
  // Start the 200 ms quiet period after the 16 pixels have latched.
  touch_idle_lights_started(&touch, now + 2);
#endif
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
#if !ARCDECK_PRIME_KEYS
    touch_interrupt_rebuild(&touch);
#endif
    nfc_reader_stop_studio();
    stream_set(STREAM_OFF, now);
    management.used = 0;
    management_tx_len = 0;
    if (maintenance) {
      maintenance_set(false);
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
  stream_set(STREAM_OFF, to_ms_since_boot(get_absolute_time()));
  maintenance_set(false);
#if !ARCDECK_PRIME_KEYS
  touch_interrupt_rebuild(&touch);
  scan = heartbeat_seen = false;
  gn = 0;
#endif
  io_seen = false;
  io_command_head = io_command_tail = io_reply_head = io_reply_tail = 0;
  management.used = 0;
  management_tx_len = 0;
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
  if (input_touch)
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
  psoc = (PsocParser){.discard = true, .last_us = time_us_32()};
  psoc_baud = baud;
  restore_interrupts(flags);
  reset_psoc_stream(now);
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
  uint32_t tick = to_ms_since_boot(get_absolute_time());
  nfc_light_init(tick);
  nfc_reader_init(tick);
  tusb_init();
  watchdog_enable(2000, true);
#if !ARCDECK_PRIME_KEYS
  uint32_t game_tick = 0;
  // Migrate the old zero threshold in RAM. The journal copy remains available
  // for independent section saves.
  if (persisted_touch.mode == TOUCH_ITO)
    dirty = touch_config_migrate_ito(&config);
  uint32_t boot_ms = to_ms_since_boot(get_absolute_time());
  touch_configure(&touch, &config, &persisted_touch, boot_ms);
  // Enhanced used to seed from the first frame, bypassing boot verification.
  if (touch.mode == TOUCH_ENHANCED) {
    start_touch_calibration(boot_ms);
    touch.cal_retry = true;
  }
#endif
  uint8_t previous_keys[14] = {0};
  bool hid_sent = false;
  while (true) {
    watchdog_update();
    tud_task();
    management_flush();
    uint32_t now = to_ms_since_boot(get_absolute_time());
    if (now - mgmt_ms > MGMT_TIMEOUT_MS) {
      nfc_reader_stop_studio();
      stream_set(STREAM_OFF, now);
      if (maintenance) {
        maintenance_set(false);
        stop_lights();
      }
    }
#if !ARCDECK_PRIME_KEYS
    // Samples queued after this watermark may still be waiting in the UART ring
    // when the loop reaches the USB writer.
    uint32_t sample_watermark = now;
    static uint32_t dropped, errors;
    if (dropped != uart_dropped || errors != uart_errors) {
      tail = head;
      psoc = (PsocParser){.discard = true, .last_us = time_us_32()};
      dropped = uart_dropped;
      errors = uart_errors;
      handle_psoc_error(now);
    }
    while (tail != head) {
      uint16_t pos = tail;
      __dmb();
      uint32_t frame_ms = now;
      if (psoc.used == sizeof psoc.data - 1) {
        // Recover the actual sample timestamp across the IRQ clock's 32-bit wrap.
        uint64_t sample_us = time_us_64();
        uint32_t age_us = (uint32_t)sample_us - ring[pos].us;
        frame_ms = (uint32_t)((sample_us - age_us) / 1000u);
        // Reset before psoc_feed counts the first recovered frame.
        expire_psoc_fault(frame_ms);
        if (live == STREAM_EXTENDED)
          stream_tick(frame_ms);
      }
      uint32_t previous_errors = touch.errors;
      if (psoc_feed(&psoc, &touch, ring[pos].byte, ring[pos].us,
                    config.psoc_format)) {
        touch.fault_pending = false;
        if (live == STREAM_EXTENDED)
          touch_window_sample(&touch_window, &touch, &config, frame_ms);
        if (rebuilding() && rebuild_busy(now))
          touch_interrupt_rebuild(&touch);
        touch.last_frame_ms = frame_ms;
        uint32_t gaps = touch.gap_100ms_count;
        bool collecting = touch.calibrating;
        touch_tick(&touch, &config, frame_ms);
        if (gaps != touch.gap_100ms_count || (collecting && !touch.calibrating))
          touch_delay_reset(&touch_a_delay);
      } else if (previous_errors != touch.errors) {
        handle_psoc_error(frame_ms);
      }
      tail = (pos + 1) & 511;
    }
    now = to_ms_since_boot(get_absolute_time());
    expire_psoc_fault(now);
    uint32_t gaps = touch.gap_100ms_count;
    touch_poll(&touch, now);
    if (gaps != touch.gap_100ms_count)
      touch_delay_reset(&touch_a_delay);
#endif
    uint8_t b[64];
    // Prime-Keys keeps CDC0 enumerated for USB compatibility.
    for (int port = ARCDECK_PRIME_KEYS ? 1 : 0; port < 3; port++)
      if (port == 1) {
        for (unsigned i = 0; i < sizeof b && !management_tx_len; i++) {
          int byte = tud_cdc_n_read_char(1);
          if (byte < 0)
            break;
          mgmt_feed(&management, (uint8_t)byte, now, manage, &now);
        }
      } else if (tud_cdc_n_available(port)) {
        uint32_t n = tud_cdc_n_read(port, b, sizeof b);
        for (uint32_t i = 0; i < n; i++) {
          if (port == 2)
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
#if !ARCDECK_PRIME_KEYS
    if (rebuilding() && rebuild_busy(now))
      touch_interrupt_rebuild(&touch);
#endif
    if (now != tick) {
      uint32_t elapsed = now - tick;
      tick = now;
      if (elapsed > INPUT_DELAY_SLOTS)
        elapsed = INPUT_DELAY_SLOTS;
      uint16_t levels = button_levels();
#if !ARCDECK_PRIME_KEYS
      if (touch.mode != TOUCH_ITO && !touch.calibrating)
        touch_tick(&touch, &config, now);
      uint16_t previous_buttons = buttons;
      // Unplugging and holding a blocked beam look identical on pull-down.
      // Only demote while Studio is actively connected and idle, so long Holds
      // in both serial-game and standalone HID keyboard play never drop.
      bool studio_live = mgmt_ms && now - mgmt_ms < MGMT_TIMEOUT_MS;
      uint8_t removed = main_keys_tick(
          &main_keys, now, levels, game_busy(now) || !studio_live, main_keys_probe);
      clear_removed_buttons(removed, &buttons, &candidate, btn_delay_ring);
      uint8_t present = main_keys.present;
#else
      uint8_t present = 0xff;
#endif
      debounce_buttons(pressed_buttons(levels, config.active_high, present), now,
                       config.debounce_ms, &buttons, &candidate, changed);
#if !ARCDECK_PRIME_KEYS
      if (buttons != previous_buttons) {
        button_edge_ms = now;
        button_edge_mask = buttons ^ previous_buttons;
      }
      touch_chord_tick(now);
#endif
      uint8_t cur_btn = buttons & 0xffu;
      uint8_t prev_btn = btn_delay_ring[delay_ring_pos];
#if !ARCDECK_PRIME_KEYS
      touch_delay_tick(&touch_a_delay, touch_a_mask(&touch), elapsed);
#endif
      // Hold previous samples across any stalled milliseconds so new transitions
      // land only in the current slot and never fire early.
      for (uint32_t s = 1; s < elapsed; s++) {
        delay_ring_pos = (delay_ring_pos + 1) & DELAY_RING_MASK;
        btn_delay_ring[delay_ring_pos] = prev_btn;
      }
      delay_ring_pos = (delay_ring_pos + 1) & DELAY_RING_MASK;
      btn_delay_ring[delay_ring_pos] = cur_btn;
      uint16_t out_buttons = delayed_buttons();
      uint8_t keys[14] = {0};
      // Only mute USB HID keyboard when a dedicated button IO protocol is active
      // (serial IO heartbeat or ArcDeck HID IO); standard COM touch/LED games
      // still rely on USB HID keyboard for button input.
      if (!maintenance && !io_buttons_active(now))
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
#if !ARCDECK_PRIME_KEYS
    stream_tick(live == STREAM_EXTENDED ? sample_watermark : now);
#else
    stream_tick(now);
#endif
    stream_flush();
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
