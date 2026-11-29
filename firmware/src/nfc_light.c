#include "nfc_light.h"
#include "core.h"
#include "hardware/dma.h"
#include "hardware/pio.h"
#include "hardware/timer.h"
#include <string.h>

enum {
  LED_COUNT = 14,
  PWM_LIMIT = 76,
  REFRESH_MS = 10,
  TAP_MS = 240,
  ACTIVE_MS = 2000,
  SLEEP_FADE_MS = 500,
  // Minimum spacing between DMA starts: 14 x 24 bit x 1.25 us ~= 420 us of
  // data plus the WS2812B-V5 >280 us reset low, with margin.
  FRAME_GAP_US = 800,
};

typedef struct {
  uint8_t version, flash_on_tap, idle_mode, brightness, sleep_minutes;
  uint8_t rgb[3];
} NfcLightPolicy;

_Static_assert(sizeof(NfcLightPolicy) == NFC_LIGHT_POLICY_SIZE,
               "NFC light policy wire size");

static NfcLightPolicy policy;
static bool dirty, refresh, awake, tapped, preview, asleep, game_color_set;
static uint8_t game_color[3];
static uint32_t activity_at, tap_at, preview_at, refresh_at, dma_started_us;
static uint32_t pixels[LED_COUNT];
static int channel;

static bool decode(NfcLightPolicy *out, const uint8_t *p, size_t len) {
  if (len != NFC_LIGHT_POLICY_SIZE || p[0] != 1 || p[1] > 1 || p[2] > 3 ||
      p[3] > 100)
    return false;
  switch (p[4]) {
  case 1: case 3: case 5: case 10: case 30:
    memcpy(out, p, sizeof *out);
    return true;
  default:
    return false;
  }
}

void nfc_light_load_defaults(void) {
  policy = (NfcLightPolicy){1, 1, 2, 65, 5, {0x7c, 0xe3, 0xc6}};
  dirty = false;
}

bool nfc_light_record_decode(const uint8_t record[NFC_LIGHT_RECORD_SIZE]) {
  uint32_t checksum = (uint32_t)record[12] | (uint32_t)record[13] << 8 |
                      (uint32_t)record[14] << 16 | (uint32_t)record[15] << 24;
  return !memcmp(record, "NFL1", 4) && checksum == crc32(record, 12) &&
         decode(&policy, record + 4, NFC_LIGHT_POLICY_SIZE);
}

void nfc_light_record_encode(uint8_t record[NFC_LIGHT_RECORD_SIZE]) {
  memcpy(record, "NFL1", 4);
  memcpy(record + 4, &policy, sizeof policy);
  uint32_t checksum = crc32(record, 12);
  for (unsigned i = 0; i < 4; ++i)
    record[12 + i] = checksum >> (8 * i);
}

bool nfc_light_dirty(void) { return dirty; }
void nfc_light_saved(void) { dirty = false; }

bool nfc_light_apply(const uint8_t *bytes, size_t len, uint32_t now) {
  NfcLightPolicy next;
  if (!decode(&next, bytes, len))
    return false;
  if (memcmp(&next, &policy, sizeof policy)) {
    policy = next;
    dirty = true;
    tapped &= policy.flash_on_tap;
    preview = true;
    preview_at = now;
    nfc_light_wake(now);
  }
  return true;
}

void nfc_light_init(uint32_t now) {
  channel = dma_claim_unused_channel(true);
  dma_channel_config c = dma_channel_get_default_config(channel);
  channel_config_set_transfer_data_size(&c, DMA_SIZE_32);
  channel_config_set_read_increment(&c, true);
  channel_config_set_write_increment(&c, false);
  channel_config_set_dreq(&c, pio_get_dreq(pio0, NFC_LIGHT_SM, true));
  dma_channel_configure(channel, &c, &pio0->txf[NFC_LIGHT_SM], pixels, 0, false);
  activity_at = now;
  refresh = true;
  dma_started_us = time_us_32() - FRAME_GAP_US;
}

void nfc_light_wake(uint32_t now) {
  refresh |= asleep || !awake;
  activity_at = now;
  awake = true;
  asleep = false;
}

void nfc_light_tap(uint32_t now) {
  nfc_light_wake(now);
  tapped = policy.flash_on_tap;
  tap_at = now;
  refresh = true;
}

void nfc_light_game_rgb(const uint8_t color[3], uint32_t now) {
  nfc_light_wake(now);
  memcpy(game_color, color, sizeof game_color);
  game_color_set = true;
  preview = false;
  refresh = true;
}

void nfc_light_game_ended(void) {
  game_color_set = false;
  refresh = true;
}

enum { LIGHT_SLEEP, LIGHT_ACTIVE, LIGHT_IDLE, LIGHT_TAP_FLASH };

static uint8_t state(uint32_t now, bool game_active) {
  if (tapped && now - tap_at < TAP_MS)
    return LIGHT_TAP_FLASH;
  if (game_active || (awake && now - activity_at < ACTIVE_MS))
    return LIGHT_ACTIVE;
  if (policy.idle_mode == 0 &&
      (asleep || now - activity_at >= policy.sleep_minutes * 60000u))
    return LIGHT_SLEEP;
  return LIGHT_IDLE;
}

void nfc_light_status(uint8_t out[NFC_LIGHT_STATUS_SIZE], uint32_t now,
                      bool game_active) {
  memcpy(out, &policy, sizeof policy);
  out[8] = state(now, game_active);
  out[9] = dirty;
}

static uint32_t scale(uint8_t color, uint32_t level) {
  return ((uint32_t)color * color / 255u) * level / 255u;
}

static uint32_t pixel(const uint8_t color[3], uint32_t level) {
  return (scale(color[1], level) << 24) | (scale(color[0], level) << 16) |
         (scale(color[2], level) << 8);
}

void nfc_light_task(uint32_t now, bool game_active) {
  // The FIFO can still be sending after DMA completes. Space DMA starts by a
  // full frame plus the WS2812 reset gap, measured in microseconds, even when
  // a preview or game command requests an immediate refresh. Pixels are
  // rebuilt from current state at send time, so only the newest colour goes.
  if ((!refresh && now - refresh_at < REFRESH_MS) ||
      dma_channel_is_busy(channel) ||
      time_us_32() - dma_started_us < FRAME_GAP_US)
    return;
  if (now - activity_at >= ACTIVE_MS)
    awake = false;
  if (now - preview_at >= ACTIVE_MS)
    preview = false;
  if (now - tap_at >= TAP_MS)
    tapped = false;

  refresh_at = now;
  refresh = false;
  uint8_t current = state(now, game_active);
  uint32_t level = (uint32_t)policy.brightness * PWM_LIMIT / 100u;
  const uint8_t *color = policy.rgb;
  static const uint8_t mint[3] = {0xa0, 0xff, 0xea};
  bool gradient = current == LIGHT_IDLE && policy.idle_mode == 3;

  if (current == LIGHT_SLEEP) {
    asleep = true;
    level = 0;
  } else if (current == LIGHT_TAP_FLASH) {
    color = mint;
    if ((now - tap_at) / 80u == 1)
      level /= 4;
  } else if (current == LIGHT_ACTIVE && game_active && game_color_set &&
             !preview) {
    color = game_color;
  } else if (current == LIGHT_IDLE && policy.idle_mode == 2) {
    uint32_t phase = now % 4000u;
    level = level * (phase < 2000u ? phase : 4000u - phase) / 2000u;
  } else if (current == LIGHT_IDLE && policy.idle_mode == 0) {
    uint32_t remaining = policy.sleep_minutes * 60000u - (now - activity_at);
    if (remaining < SLEEP_FADE_MS)
      level = level * remaining / SLEEP_FADE_MS;
  }
  if (!gradient) {
    uint32_t value = pixel(color, level);
    for (unsigned i = 0; i < LED_COUNT; ++i)
      pixels[i] = value;
  } else {
    for (unsigned i = 0; i < LED_COUNT; ++i) {
      uint32_t phase = (now + i * 6000u / LED_COUNT) % 6000u;
      uint32_t offset = phase / 2000u, part = phase % 2000u;
      uint8_t blend[3];
      for (unsigned c = 0; c < 3; ++c)
        blend[c] = ((uint32_t)color[(c + offset) % 3] * (2000u - part) +
                    (uint32_t)color[(c + offset + 1) % 3] * part) / 2000u;
      pixels[i] = pixel(blend, level);
    }
  }
  dma_channel_set_read_addr(channel, pixels, false);
  dma_started_us = time_us_32();
  dma_channel_set_trans_count(channel, LED_COUNT, true);
}
