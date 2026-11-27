#pragma once

#include "firmware_image.hpp"

namespace arcdeck {

Path file_dialog(HWND owner, const wchar_t *title, const wchar_t *pattern,
                 const wchar_t *default_name = nullptr, bool folder = false);
Json port_helper(const Path &helper, const std::vector<std::wstring> &args, const Json &input = {});
Json apply_port_plan(const Path &helper, const Json &request);

}
