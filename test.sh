#!/usr/bin/env bash
# Run all tests for ordinary.click (API Lambda, Processor Lambda, Client-Side SPA)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-eu-west-1}"

echo "=== 1. API Handler Tests (lambda/api) ==="
python3 tests/test_api_handler.py
python3 tests/test_api_admin.py
python3 tests/test_api_edits.py
python3 tests/test_ig_archive.py
python3 tests/test_api_ig_routes.py

echo ""
echo "=== 2. Processor Lambda Tests (lambda/processor) ==="
if [ -f "$HOME/.venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source "$HOME/.venv/bin/activate"
fi
python3 tests/test_photo_edits.py
python3 tests/test_processor.py
python3 tests/test_backfill_taken_at.py
python3 tests/test_link_ig_media.py

echo ""
echo "=== 3. Infrastructure & Dev Server Tests ==="
python3 tests/test_infra.py
python3 tests/test_dev_server.py

echo ""
echo "=== 4. Frontend SPA & Admin Tests (site/) ==="
node --test tests/test_site.js tests/test_home.js tests/test_route_core.js tests/test_route_data.js \
    tests/test_route_lanes.js tests/test_route_forks.js tests/test_route_hash.js tests/test_route_state.js \
    tests/test_route_geometry.js tests/test_route_hit.js tests/test_route_draw.js tests/test_route_panel.js \
    tests/test_route_view_logic.js tests/test_route_flag.js tests/test_route_router.js \
    tests/test_route_menu.js tests/test_route_desk.js tests/test_route_map_view.js tests/test_route_view.js \
    tests/test_route_phone.js tests/test_route_phone_view.js tests/test_route_capture_date.js tests/test_route_time.js tests/test_route_tiprow.js \
    tests/test_route_home.js tests/test_admin_auth.js tests/test_admin_upload.js tests/test_admin_replace.js \
    tests/test_admin_dashboard.js tests/test_admin_markup.js tests/test_admin_rewrite.js \
    tests/test_admin_e2e.js tests/test_admin_recent_locations.js tests/test_admin_place_search.js \
    tests/test_admin_location_map.js tests/test_admin_location_picker.js \
    tests/test_admin_tag_rules.js tests/test_admin_photo_selection.js tests/test_admin_tag_paint.js \
    tests/test_admin_tag_bar.js tests/test_admin_tag_manager.js tests/test_admin_feedback.js tests/test_admin_modal.js \
    tests/test_admin_upload_batch.js tests/test_admin_pending_poll.js tests/test_admin_ig_archive.js tests/test_admin_google_photos.js \
    tests/test_admin_toast.js tests/test_admin_bulk_location.js tests/test_admin_photo_editor.js tests/test_geo_place.js

echo ""
echo "=========================================="
echo "All test suites passed successfully! (4/4)"
echo "=========================================="
