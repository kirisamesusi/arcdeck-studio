#pragma once

#include "update_network.hpp"

namespace arcdeck {

// destination must be a newly created, empty directory on the install volume.
void extract_update_zip(std::span<const uint8_t> zip, const Path &destination, std::stop_token stop);
bool plain_update_path(const Path &path, bool directory);
Path update_sibling(const Path &directory, std::wstring_view suffix);

}
