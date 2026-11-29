#pragma once

#include <cstdint>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace arcdeck {

struct Json {
  using Array = std::vector<Json>;
  using Object = std::map<std::string, Json, std::less<>>;
  std::variant<std::nullptr_t, bool, double, std::string, Array, Object> value{};

  Json() = default;
  Json(std::nullptr_t) : value(nullptr) {}
  Json(bool v) : value(v) {}
  Json(double v) : value(v) {}
  Json(int v) : value(double(v)) {}
  Json(unsigned v) : value(double(v)) {}
  Json(size_t v) : value(double(v)) {}
  Json(const char *v) : value(v ? std::variant<std::nullptr_t, bool, double, std::string, Array, Object>(std::string(v)) : std::variant<std::nullptr_t, bool, double, std::string, Array, Object>(nullptr)) {}
  Json(std::string v) : value(std::move(v)) {}
  Json(Array v) : value(std::move(v)) {}
  Json(Object v) : value(std::move(v)) {}

  bool null() const { return std::holds_alternative<std::nullptr_t>(value); }
  const Array &array() const;
  const Object &object() const;
  const std::string &string() const;
  bool boolean() const;
  double number() const;
  uint32_t integer(uint32_t min = 0, uint32_t max = UINT32_MAX) const;
  const Json &get(std::string_view key) const;
  const Json &at(size_t index) const;
  Json &operator[](std::string key) { return std::get<Object>(value)[std::move(key)]; }
  std::string dump() const;
  static Json parse(std::string_view text);
};

using Array = Json::Array;
using Object = Json::Object;

}
