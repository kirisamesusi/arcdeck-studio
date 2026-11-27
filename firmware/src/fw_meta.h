#pragma once
#include <stdint.h>

typedef struct __attribute__((packed)) {
  char magic[12];
  uint16_t struct_size;
  uint16_t target_kind;
  uint32_t cap_flags;
  char target_id[24];
  char version[16];
  uint32_t meta_crc32;
} ArcDeckFwMeta;

extern const ArcDeckFwMeta arcdeck_fw_meta;
extern const char arcdeck_fw_product[];
