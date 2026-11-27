#pragma once
#include "core.h"

// One WS2812 pixel, packed as GRB in the most significant 24 bits for PIO.
uint32_t psoc_status_pixel(const Touch *touch, uint32_t now);
uint32_t prime_keys_status_pixel(bool session, uint32_t now);
