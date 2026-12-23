#pragma once

#include "json.hpp"

#include <algorithm>
#include <cmath>
#include <optional>
#include <string>
#include <vector>

namespace arcdeck {

struct RectDip {
  double x{};
  double y{};
  double width{};
  double height{};
};

struct DisplaySignature {
  std::string device;
  std::string label;
  int width{};
  int height{};
  bool portrait{};
};

struct CabinetModePref {
  bool enabled{};
  std::optional<DisplaySignature> display;
};

struct DisplayMetrics {
  DisplaySignature sig;
  RectDip bounds;
  RectDip work_area;
};

inline double portrait_zoom(double width, double height) {
  if (!std::isfinite(width) || !std::isfinite(height) || width <= 0.0 || height <= width)
    return 1.0;
  const double value = std::clamp(width / 1440.0, 0.5, 3.0);
  return std::abs(value - 1.0) < 0.02 ? 1.0 : value;
}

inline Json cabinet_geometry(const RectDip &area, const RectDip &content, double zoom, bool active) {
  if (!active || !std::isfinite(zoom) || zoom <= 0.0 || area.height <= area.width)
    return Json(nullptr);
  const double diameter = std::min(area.width, (area.height * 9.0) / 16.0);
  const double x = (area.x + area.width / 2.0 - content.x) / zoom;
  const double bottom = (content.y + content.height - area.y - area.height) / zoom;
  const double top_visible_h = std::round((area.height * 0.244) / zoom);
  const double beam_bottom = std::round((area.height * 0.44) / zoom);
  const double circle_diameter = std::min(area.width, (area.height * 522.0) / 946.0) / zoom;
  const double circle_bottom = (content.y + content.height - (area.y + area.height * 0.995)) / zoom;
  return Object{
    {"diameter", diameter / zoom},
    {"x", x},
    {"bottom", bottom},
    {"topVisibleH", top_visible_h},
    {"beamTop", top_visible_h},
    {"beamBottom", beam_bottom},
    {"circleDiameter", circle_diameter},
    {"circleBottom", circle_bottom},
    {"circleX", x},
  };
}

inline CabinetModePref parse_cabinet_mode(const Json &doc) {
  CabinetModePref pref{};
  try {
    if (doc.null()) return pref;
    const auto &mode = doc.get("cabinetMode");
    if (mode.null() || !mode.get("enabled").boolean()) return pref;
    const auto &disp = mode.get("display");
    if (disp.null() || !disp.get("portrait").boolean()) return pref;
    const int w = int(disp.get("width").integer(1, 65535));
    const int h = int(disp.get("height").integer(1, 65535));
    if (h <= w) return pref;
    DisplaySignature sig{};
    if (!disp.get("device").null()) sig.device = disp.get("device").string();
    if (!disp.get("label").null()) sig.label = disp.get("label").string();
    if (sig.device.empty() && sig.label.empty()) return pref;
    sig.width = w;
    sig.height = h;
    sig.portrait = true;
    pref.enabled = true;
    pref.display = std::move(sig);
  } catch (const std::exception &) {
    return CabinetModePref{};
  }
  return pref;
}

inline Json serialize_cabinet_mode(const CabinetModePref &pref) {
  if (!pref.enabled || !pref.display || !pref.display->portrait ||
      pref.display->width <= 0 || pref.display->height <= pref.display->width)
    return Object{{"enabled", false}, {"display", nullptr}};
  return Object{
    {"enabled", true},
    {"display", Object{
      {"device", pref.display->device},
      {"label", pref.display->label},
      {"width", pref.display->width},
      {"height", pref.display->height},
      {"portrait", true},
    }},
  };
}

inline const DisplayMetrics *match_cabinet_display(const std::vector<DisplayMetrics> &displays,
                                                   const CabinetModePref &pref) {
  if (!pref.enabled || !pref.display || !pref.display->portrait) return nullptr;
  const auto &saved = *pref.display;
  if (!saved.device.empty()) {
    for (const auto &d : displays) {
      if (d.sig.device == saved.device) {
        if (!saved.label.empty() && !d.sig.label.empty() && d.sig.label != saved.label)
          break;
        return d.sig.portrait ? &d : nullptr;
      }
    }
  }
  if (saved.label.empty()) return nullptr;
  const DisplayMetrics *found = nullptr;
  for (const auto &d : displays) {
    if (d.sig.portrait && d.sig.label == saved.label &&
        d.sig.width == saved.width && d.sig.height == saved.height) {
      if (found) return nullptr; // Ambiguous twin portrait panels
      found = &d;
    }
  }
  return found;
}

}
