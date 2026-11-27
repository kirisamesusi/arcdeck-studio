#pragma once
#include <stdbool.h>
#include <stdint.h>
#define LIGHT_POLICY_SIZE 8
enum { LIGHT_SLEEP, LIGHT_GAME, LIGHT_DETECTION, LIGHT_IDLE };
typedef struct {
  uint8_t detection, mode, brightness, minutes, color[3];
} LightPolicy;
typedef struct {
  uint32_t last, closed_at;
  bool seen, closed, detection_session;
} LightRuntime;
void lighting_defaults(LightPolicy *p);
bool lighting_decode(LightPolicy *p, const uint8_t *data, unsigned len);
void lighting_encode(const LightPolicy *p, uint8_t out[LIGHT_POLICY_SIZE]);
void lighting_record_encode(const LightPolicy *p, uint8_t out[16]);
bool lighting_record_decode(LightPolicy *p, const uint8_t record[16]);
void lighting_control(LightRuntime *r, uint32_t now);
void lighting_closed(LightRuntime *r, uint32_t now);
uint8_t lighting_state(const LightPolicy *p, const LightRuntime *r,
                       uint32_t now, bool game_alive, bool host_alive);
void lighting_effect(const LightPolicy *p, uint8_t state, uint32_t now,
                     uint8_t out[27]);
