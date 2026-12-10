#pragma once

#include "firmware_image.hpp"

struct IFileDialog;

namespace arcdeck {

struct FileDialogSpec {
  const wchar_t *title, *pattern;
  const wchar_t *default_name{};
  bool folder{};
};

class FilePicker {
  IFileDialog *active_{};
public:
  Path show(HWND owner, const FileDialogSpec &spec);
  void cancel();
};
Json port_helper(const Path &helper, const std::vector<std::wstring> &args, const Json &input = {});
Json apply_port_plan(const Path &helper, const Json &request);

}
