#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#define CHANNELS 34
#define CONFIG_SIZE 121
#define MGMT_MAX 256
#define PSOC_IDLE_US 100
typedef struct {
  uint16_t threshold[34];
  uint8_t map[34], key[14], role;
  uint16_t active_high;
  uint8_t debounce_ms, psoc_format;
} Config;
typedef struct {
  uint16_t raw[34], baseline[34], original[34];
  uint16_t held_frames[16], peak[16], dynamic_threshold[16];
  uint8_t state[16], cooldown[16], release_count[16], recovery[16];
  uint8_t active[34];
  bool calibrated;
  uint32_t frames, errors, overflow, last_frame_ms, processed_frames;
} Touch;
typedef struct {
  uint8_t data[70];
  uint16_t used;
  uint32_t last_us;
  bool discard;
} PsocParser;
typedef struct {
  uint8_t data[MGMT_MAX + 9];
  size_t used;
  uint32_t last_ms;
} MgmtParser;
typedef void (*PacketHandler)(uint8_t cmd, uint8_t seq, const uint8_t *data,
                              uint16_t len, void *ctx);
void config_defaults(Config *c);
void config_encode(const Config *c, uint8_t out[CONFIG_SIZE]);
bool config_decode(Config *c, const uint8_t *data, size_t len);
uint16_t crc16(const uint8_t *p, size_t n);
uint32_t crc32(const uint8_t *p, size_t n);
void touch_calibrate(Touch *t);
void touch_tick(Touch *t, const Config *c, uint32_t now_ms);
void touch_release(Touch *t);
bool psoc_feed(PsocParser *p, Touch *t, uint8_t b, uint32_t now_us,
               uint8_t format);
void mgmt_feed(MgmtParser *p, uint8_t b, uint32_t now_ms, PacketHandler handler,
               void *ctx);
size_t mgmt_encode(uint8_t *out, uint8_t cmd, uint8_t seq, const uint8_t *data,
                   uint16_t len);
void touch_pack5(const Touch *t, uint8_t out[7]);
