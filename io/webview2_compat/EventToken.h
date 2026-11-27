#pragma once

// Windows SDK ABI declaration required by WebView2.h. MinGW omits this header.
typedef struct EventRegistrationToken {
  INT64 value;
} EventRegistrationToken;
