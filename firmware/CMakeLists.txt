cmake_minimum_required(VERSION 3.13)
if(NOT PICO_SDK_PATH)
  set(PICO_SDK_PATH $ENV{PICO_SDK_PATH})
endif()
include(${PICO_SDK_PATH}/external/pico_sdk_import.cmake)
project(curva_rp2040 C CXX ASM)
set(CMAKE_C_STANDARD 11)
pico_sdk_init()
option(ARCDECK_PRIME_KEYS "Build the Prime Zero Keys firmware" OFF)
option(ARCDECK_OPTICAL_LAB "Allow session-only Curva main-key weak-pull checks" OFF)
set(FW_VERSION "0.2.4")
# Capability bits: TOUCH_PSOC, KEYS_14, LED_WS2812, IO_HID (low to high).
if(ARCDECK_PRIME_KEYS)
  set(FW_PRODUCT_NAME "ArcDeck Prime Zero Keys")
  set(FW_TARGET_ID "arcdeck-prime-keys-v1")
  set(FW_TARGET_KIND 2)
  set(FW_CAP_FLAGS 14)
else()
  set(FW_PRODUCT_NAME "Curva RP2040-Zero")
  set(FW_TARGET_ID "arcdeck-curva-zero-v1")
  set(FW_TARGET_KIND 1)
  set(FW_CAP_FLAGS 15)
endif()

find_package(Python3 REQUIRED COMPONENTS Interpreter)
set(meta_crc_script "${CMAKE_CURRENT_SOURCE_DIR}/fw_meta_crc32.py")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${meta_crc_script}")
execute_process(
  COMMAND "${Python3_EXECUTABLE}" "${meta_crc_script}"
          "${FW_TARGET_KIND}" "${FW_CAP_FLAGS}" "${FW_TARGET_ID}" "${FW_VERSION}"
  RESULT_VARIABLE meta_crc_result
  OUTPUT_VARIABLE FW_META_CRC32
  OUTPUT_STRIP_TRAILING_WHITESPACE
)
if(NOT meta_crc_result STREQUAL "0")
  message(FATAL_ERROR "Failed to calculate ArcDeckFwMeta CRC32: ${meta_crc_result}")
endif()
configure_file(src/fw_meta.c.in fw_meta.c @ONLY)
add_executable(curva_rp2040 src/main.c src/core.c src/io_compat.c src/lighting.c
  src/status_led.c src/usb_descriptors.c src/nfc_light.c src/nfc_uart.c
  src/nfc_pn532.c src/nfc_reader.c "${CMAKE_CURRENT_BINARY_DIR}/fw_meta.c")
target_compile_definitions(curva_rp2040 PRIVATE ARCDECK_PRIME_KEYS=$<BOOL:${ARCDECK_PRIME_KEYS}>)
if(ARCDECK_OPTICAL_LAB AND NOT ARCDECK_PRIME_KEYS)
  target_compile_definitions(curva_rp2040 PRIVATE ARCDECK_OPTICAL_LAB=1)
endif()
target_include_directories(curva_rp2040 PRIVATE src)
target_compile_options(curva_rp2040 PRIVATE -Wall -Wextra -Werror)
target_link_libraries(curva_rp2040 pico_stdlib pico_unique_id hardware_uart hardware_pio hardware_dma hardware_flash hardware_sync hardware_watchdog tinyusb_device tinyusb_board)
pico_generate_pio_header(curva_rp2040 ${CMAKE_CURRENT_LIST_DIR}/src/ws2812.pio)
pico_generate_pio_header(curva_rp2040 ${CMAKE_CURRENT_LIST_DIR}/src/pio_uart.pio)
pico_enable_stdio_usb(curva_rp2040 0)
pico_enable_stdio_uart(curva_rp2040 0)
pico_set_program_name(curva_rp2040 "${FW_PRODUCT_NAME}")
pico_set_program_version(curva_rp2040 "${FW_VERSION}")
pico_add_extra_outputs(curva_rp2040)
# The last two 4 KiB sectors are reserved for journalled configuration.
target_link_options(curva_rp2040 PRIVATE
  "-Wl,-T,${CMAKE_CURRENT_LIST_DIR}/config_guard.ld"
  "-Wl,--undefined=arcdeck_fw_meta")
