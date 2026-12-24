#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#define CHANNELS 34
#define CONFIG_SIZE 121
#define MGMT_MAX 256
#define MGMT_ENCODE_MAX 512
#define MGMT_FRAME_OVERHEAD 9
#define TOUCH_TELEMETRY_SIZE (20 + 13 * CHANNELS + 8)
#define TOUCH_FAULT_SIZE ((CHANNELS + 1) / 2)
#define TOUCH_TELEMETRY_EXT_SIZE (TOUCH_TELEMETRY_SIZE + TOUCH_FAULT_SIZE)
#define TOUCH_TELEMETRY_BOOT_SIZE (TOUCH_TELEMETRY_EXT_SIZE + 6)
#define TOUCH_TELEMETRY_WEAK_SIZE (TOUCH_TELEMETRY_BOOT_SIZE + 10)
#define MGMT_REPLY_MAX MGMT_ENCODE_MAX
#define TOUCH_SNAPSHOT_SIZE 164
#define TOUCH_WINDOW_SIZE (7 + 4 * CHANNELS)
#define TOUCH_SNAPSHOT_EXT_SIZE (TOUCH_SNAPSHOT_SIZE + TOUCH_WINDOW_SIZE)
#define TOUCH_CAL_FRAMES 16
#define INPUT_DELAY_MAX_MS 1000u
#define INPUT_DELAY_SLOTS 1024u
#define PSOC_IDLE_US 100
enum { TOUCH_CLASSIC, TOUCH_ENHANCED, TOUCH_ITO };
enum { TOUCH_FAULT_HOLDOVER_MS = 38 };
enum {
  TOUCH_FAULT_OK, TOUCH_FAULT_TIMEOUT, TOUCH_FAULT_BAD_VALUE,
  TOUCH_FAULT_RANGE, TOUCH_FAULT_DRIFT
};
enum {
  MGMT_CAP_TOUCH_STREAM = 1u << 0,
  MGMT_CAP_TOUCH_DISABLE = 1u << 1,
  MGMT_CAP_TOUCH_REBUILD = 1u << 2,
  MGMT_CAP_OPTICAL_LAB = 1u << 3,
  MGMT_CAP_BOOT_CAL = 1u << 4,
  MGMT_CAP_WEAK_BOOST = 1u << 5,
  MGMT_CAP_BUTTON_PRESENCE = 1u << 6,
  MGMT_CAL_REBUILD = 1,
  MGMT_CAL_WAS_REBUILD = 1u << 4,
  MGMT_CAL_INTERRUPTED = 1u << 5,
  MGMT_TOUCH_VIEW_CONFIRMED = 1u << 0,
  MGMT_TOUCH_VIEW_FAULTS = 1u << 1,
  MGMT_TOUCH_VIEW_BOOT = 1u << 2,
  MGMT_TOUCH_VIEW_WEAK = 1u << 3,
};
enum {
  MGMT_TOUCH_MODE_READ = 26,
  MGMT_TOUCH_MODE_SET = 27,
  MGMT_TOUCH_REF_SAVE = 28,
  MGMT_TOUCH_CAL_START = 29,
  MGMT_TOUCH_TELEMETRY = 30,
  MGMT_TOUCH_WEAK_SET = 32,
};
typedef struct {
  int32_t ref_base[CHANNELS]; // Physical channel order, Q8.
  uint8_t mode;
  bool have_ref;
} TouchSettings;
enum { TOUCH_RECORD_SIZE = 12 + 4 * CHANNELS };
typedef struct {
  uint16_t threshold[34];
  uint8_t map[34], key[14], role;
  uint16_t active_high;
  uint8_t debounce_ms, psoc_format;
} Config;
typedef struct {
  uint16_t raw[TOUCH_CAL_FRAMES][CHANNELS];
  uint8_t pos, count;
} TouchHistory;
typedef struct {
  TouchHistory history;
  int32_t base_q8[CHANNELS];
  uint16_t peak[CHANNELS], range16[CHANNELS], samples;
  uint32_t last_ms;
  uint64_t sources, peak_sources;
  bool seen, broken, slow_cadence;
} TouchWindow;
typedef struct {
  uint8_t samples[INPUT_DELAY_SLOTS];
  uint16_t pos;
} TouchDelay;
enum {
  CAL_IDLE, CAL_WARMUP, CAL_ESTIMATE, CAL_VERIFY, CAL_PASS, CAL_PARTIAL, CAL_FAILED
};
enum { BOOT_CAL_CAPACITY = 640 };
// One sensor stream per board. Only the scratch space is shared between phases.
typedef struct {
  uint16_t raw[CHANNELS][BOOT_CAL_CAPACITY];
  uint16_t candidate[CHANNELS], mad[CHANNELS];
  uint8_t fault[CHANNELS], invalid[CHANNELS];
  uint32_t above_ms[CHANNELS];
  uint64_t weak, severe, above;
  uint8_t next_zone;
  bool analyzing;
} BootCal;
typedef struct {
  int16_t common, local;
  uint8_t agreement;
  bool seen;
} TouchCorrelation;
typedef struct {
  uint16_t raw[34], baseline[34], original[34];
  uint16_t held_frames[16], peak[16], dynamic_threshold[16];
  uint8_t state[16], cooldown[16], release_count[16], recovery[16];
  uint8_t active[34];
  bool calibrated;
  uint32_t frames, errors, overflow, last_frame_ms, processed_frames;
  uint16_t valley[16];
  int32_t base_q8[CHANNELS], confirmed_base[CHANNELS];
  uint8_t below[CHANNELS]; // Logical zone order.
  uint64_t bad_mask; // Held logical zones with one invalid sample.
  uint64_t weak_mask, weak_boost_mask, boost_override, boost_on, near_on; // Logical.
  uint64_t noisy_phys_mask;
  uint16_t noise_floor;
  int32_t follow_remainder[CHANNELS]; // Physical, sub-step EMA remainder.
  TouchCorrelation correlation[CHANNELS]; // Logical.
  uint8_t mode, stage;
  uint16_t cal_n;
  bool cal_idle_lights, cal_lights_ready;
  uint64_t isolated_phys_mask, ref_deviation_mask;
  uint8_t isolated_fault[CHANNELS];
  const Config *config;
  bool have_base, calibrating, cal_retry, cal_succeeded, have_confirmed;
  bool cal_blocked, cal_rebuild, cal_interrupted;
  bool stream_seen, stream_lost, gap_8ms_seen, gap_100ms_seen, gap_broken;
  bool fault_pending;
  uint8_t slow_intervals;
  uint64_t cal_fault_mask;
  uint8_t cal_fault_code[CHANNELS];
  uint64_t disabled_mask, disabled_sources, base_sources, confirmed_sources;
  uint64_t pending_sources;
  uint32_t gap_8ms_count, gap_100ms_count, stream_ms, stream_frames;
  uint32_t cal_start_ms, cal_boot_ms, cal_success_ms;
  uint32_t cal_window_ms;
  TouchHistory recovery_history;
  const TouchSettings *settings;
} Touch;
static inline bool touch_output_allowed(const Touch *t, unsigned i) {
  unsigned p = t->config ? t->config->map[i] : i;
  return !t->calibrating && !t->cal_blocked && !t->stream_lost &&
         !(t->disabled_mask & (UINT64_C(1) << i)) &&
         p < CHANNELS && !(t->isolated_phys_mask & (UINT64_C(1) << p));
}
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
#if !ARCDECK_PRIME_KEYS
void config_boot_wiring(Config *c, const char *target, bool saved);
#endif
void config_encode(const Config *c, uint8_t out[CONFIG_SIZE]);
bool config_decode(Config *c, const uint8_t *data, size_t len);
bool touch_config_valid(const Config *c);
bool touch_config_migrate_ito(Config *c);
uint16_t crc16(const uint8_t *p, size_t n);
uint32_t crc32(const uint8_t *p, size_t n);
bool touch_record_decode(TouchSettings *s, const uint8_t in[TOUCH_RECORD_SIZE]);
void touch_record_encode(const TouchSettings *s, uint8_t out[TOUCH_RECORD_SIZE]);
bool touch_configure(Touch *t, const Config *c, const TouchSettings *s,
                     uint32_t now_ms);
bool touch_configure_mode(Touch *t, const Config *c, const TouchSettings *s,
                          uint8_t mode, uint32_t now_ms);
void touch_apply_config(Touch *t, const Config *c, uint32_t now_ms);
bool touch_reference_for_save(const Touch *t, const Config *c,
                              TouchSettings *next);
uint8_t touch_weak_request(Touch *t, bool busy, const uint8_t *request, size_t len);
void touch_start_calibration(Touch *t, uint32_t now_ms);
void touch_idle_lights_started(Touch *t, uint32_t now_ms);
bool touch_idle(const Touch *t);
uint8_t touch_calibration_request(Touch *t, uint32_t now_ms, bool busy,
                                  const uint8_t *request, size_t len, uint8_t *out);
void touch_interrupt_rebuild(Touch *t);
void touch_poll(Touch *t, uint32_t now_ms);
void touch_fault_holdover(Touch *t);
bool touch_fault_error(Touch *t, uint32_t now_ms);
bool touch_fault_expire(Touch *t, uint32_t now_ms);
void touch_stream_reset(Touch *t, uint32_t now_ms);
bool touch_has_base(const Touch *t);
uint16_t touch_baseline_raw(const Touch *t, unsigned source);
void touch_encode_base(const Touch *t, uint8_t out[4 * CHANNELS]);
void touch_telemetry(const Touch *t, uint8_t out[TOUCH_TELEMETRY_SIZE],
                     uint32_t edge_ms, uint16_t edge_mask, uint16_t buttons);
void touch_telemetry_view(const Touch *t, uint8_t out[TOUCH_TELEMETRY_SIZE],
                         uint32_t edge_ms, uint16_t edge_mask, uint16_t buttons,
                         bool confirmed);
size_t touch_telemetry_request(const Touch *t, const Config *c, uint8_t *out,
                               uint32_t edge_ms, uint16_t edge_mask,
                               uint16_t buttons, const uint8_t *request,
                               size_t len);
void touch_window_break(TouchWindow *w);
void touch_window_sample(TouchWindow *w, const Touch *t, const Config *c,
                         uint32_t now_ms);
void touch_window_encode(TouchWindow *w, uint8_t out[TOUCH_WINDOW_SIZE],
                         uint32_t seq, uint32_t now_ms);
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
void touch_pack5_with_a(const Touch *t, uint8_t a_mask, uint8_t out[7]);
uint8_t touch_a_mask(const Touch *t);
void touch_delay_reset(TouchDelay *d);
void touch_delay_tick(TouchDelay *d, uint8_t mask, uint32_t elapsed_ms);
uint8_t touch_delay_output(const TouchDelay *d, const Touch *t,
                            uint16_t delay_ms);
