#include "core.h"
#include "fw_meta.h"
#include "io_compat.h"
#include "pico/unique_id.h"
#include "tusb.h"
extern Config config;
extern uint8_t boot_role;
static tusb_desc_device_t device = {.bLength = sizeof(tusb_desc_device_t),
                                    .bDescriptorType = TUSB_DESC_DEVICE,
                                    .bcdUSB = 0x0200,
                                    .bDeviceClass = TUSB_CLASS_MISC,
                                    .bDeviceSubClass = MISC_SUBCLASS_COMMON,
                                    .bDeviceProtocol = MISC_PROTOCOL_IAD,
                                    .bMaxPacketSize0 = 64,
                                    .idVendor = 0xaff1,
                                    .idProduct = 0x52a5,
                                    .bcdDevice = 0x0101,
                                    .iManufacturer = 1,
                                    .iProduct = 2,
                                    .iSerialNumber = 3,
                                    .bNumConfigurations = 1};
uint8_t const *tud_descriptor_device_cb(void) {
  device.idProduct = boot_role == 2 ? 0x52a6 : 0x52a5;
  return (const uint8_t *)&device;
}
/* Historical 14-byte key array, Report protocol. The archived descriptor had
   logical maximum 1 despite emitting key usage IDs. Advertise the actual
   0..221 range using a two-byte maximum, while preserving the report layout. */
static const uint8_t hid[] = {0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07,
                              0x19, 0x00, 0x29, 0xdd, 0x15, 0x00, 0x26, 0xdd,
                              0x00, 0x75, 0x08, 0x95, 0x0e, 0x81, 0x00, 0xc0};
static const uint8_t io_input_hid[] = {
    0x06, 0xca, 0xff, 0x09, 0x01, 0xa1, 0x01, 0x15, 0x00, 0x26, 0xff,
    0x00, 0x75, 0x08, 0x95, 0x18, 0x09, 0x01, 0x81, 0x02, 0xc0};
static const uint8_t io_command_hid[] = {
    0x06, 0xca, 0xff, 0x09, 0x02, 0xa1, 0x01, 0x15, 0x00, 0x26, 0xff,
    0x00, 0x75, 0x08, 0x95, 0x40, 0x09, 0x01, 0x81, 0x02, 0x95, 0x40,
    0x09, 0x01, 0x91, 0x02, 0xc0};
uint8_t const *tud_hid_descriptor_report_cb(uint8_t instance) {
  return instance == 0 ? hid : instance == 1 ? io_input_hid
                                            : instance == 2 ? io_command_hid : NULL;
}
#define TOTAL_LEN                                                              \
  (TUD_CONFIG_DESC_LEN + 4 * TUD_CDC_DESC_LEN + 2 * TUD_HID_DESC_LEN + TUD_HID_INOUT_DESC_LEN)
static const uint8_t desc[] = {
    TUD_CONFIG_DESCRIPTOR(1, 11, 0, TOTAL_LEN, 0, 100),
    TUD_CDC_DESCRIPTOR(0, 4, 0x81, 8, 0x02, 0x82, 64),
    TUD_CDC_DESCRIPTOR(2, 5, 0x83, 8, 0x04, 0x84, 64),
    TUD_CDC_DESCRIPTOR(4, 6, 0x85, 8, 0x06, 0x86, 64),
    TUD_HID_DESCRIPTOR(6, 7, HID_ITF_PROTOCOL_NONE, sizeof(hid), 0x87, 16, 1),
    TUD_HID_DESCRIPTOR(7, 8, HID_ITF_PROTOCOL_NONE, sizeof(io_input_hid), 0x88, 24, 1),
    TUD_HID_INOUT_DESCRIPTOR(8, 9, HID_ITF_PROTOCOL_NONE, sizeof(io_command_hid),
                             0x09, 0x89, 64, 1),
    TUD_CDC_DESCRIPTOR(9, 10, 0x8A, 8, 0x0B, 0x8B, 64)};
_Static_assert(sizeof desc == TOTAL_LEN, "USB configuration length");
uint8_t const *tud_descriptor_configuration_cb(uint8_t index) {
  (void)index;
  return desc;
}
uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
  (void)langid;
  static uint16_t out[64];
  char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
  const char *strings[] = {
      "",           "Curva DIY",        arcdeck_fw_product, "",
      "Curva Game", "Curva Management", "Curva Lighting",    "Curva Keys",
      "Curva Mai Input", "Curva Mai Command", "Curva NFC"};
  if (index == 0) {
    out[0] = (TUSB_DESC_STRING << 8) | 4;
    out[1] = 0x0409;
    return out;
  }
  if (index >= sizeof(strings) / sizeof(strings[0]))
    return NULL;
  const char *s = strings[index];
  if (index == 3) {
    pico_get_unique_board_id_string(serial, sizeof serial);
    s = serial;
  }
  int n = 0;
  while (s[n] && n < 63) {
    out[n + 1] = (uint8_t)s[n];
    n++;
  }
  out[0] = (TUSB_DESC_STRING << 8) | (2 * n + 2);
  return out;
}
uint16_t tud_hid_get_report_cb(uint8_t i, uint8_t id, hid_report_type_t type,
                               uint8_t *buf, uint16_t len) {
  return i == 1 && id == 0 && type == HID_REPORT_TYPE_INPUT
             ? curva_hid_input_get(buf, len) : 0;
}
void tud_hid_set_report_cb(uint8_t i, uint8_t id, hid_report_type_t type,
                           uint8_t const *buf, uint16_t len) {
  if (i == 2 && id == 0 && type == HID_REPORT_TYPE_OUTPUT)
    curva_hid_command_received(buf, len);
}
