#!/bin/bash
#
# Build "Todo List.app" — a universal (arm64 + x86_64) macOS app bundle.
#
#   ./build.sh              build dist/Todo List.app
#   ./build.sh --install    build, then copy to ~/Applications
#
# Requires the Xcode command line tools (swiftc, iconutil, codesign) and,
# only for regenerating the icon, rsvg-convert.
#
set -euo pipefail

cd "$(dirname "$0")"

APP_NAME="Todo List"
EXECUTABLE="TodoList"
BUNDLE_ID="local.todolist.panel"
VERSION="1.9.3"
DEPLOYMENT_TARGET="12.0"

BUILD_DIR="build"
DIST_DIR="dist"
APP_DIR="${DIST_DIR}/${APP_NAME}.app"
CONTENTS="${APP_DIR}/Contents"

log() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}" "${CONTENTS}/MacOS" "${CONTENTS}/Resources/web/js"

# ------------------------------------------------------------------ icon ---
if [ ! -f "${BUILD_DIR}/AppIcon.icns" ]; then
  if [ -f icon/icon.svg ] && command -v rsvg-convert >/dev/null 2>&1; then
    log "Rendering app icon"
    rsvg-convert -w 1024 -h 1024 icon/icon.svg -o "${BUILD_DIR}/icon-1024.png"
    ICONSET="${BUILD_DIR}/AppIcon.iconset"
    mkdir -p "${ICONSET}"
    for size in 16 32 128 256 512; do
      sips -z "${size}" "${size}" "${BUILD_DIR}/icon-1024.png" \
        --out "${ICONSET}/icon_${size}x${size}.png" >/dev/null
      double=$((size * 2))
      sips -z "${double}" "${double}" "${BUILD_DIR}/icon-1024.png" \
        --out "${ICONSET}/icon_${size}x${size}@2x.png" >/dev/null
    done
    iconutil -c icns "${ICONSET}" -o "${BUILD_DIR}/AppIcon.icns"
  else
    log "rsvg-convert unavailable; building without a custom icon"
  fi
fi

# ------------------------------------------------------------- executable ---
log "Compiling Swift sources"
SOURCES=(Sources/*.swift)
ARCHS=()
for arch in arm64 x86_64; do
  if xcrun swiftc -O -swift-version 5 \
      -target "${arch}-apple-macos${DEPLOYMENT_TARGET}" \
      "${SOURCES[@]}" \
      -o "${BUILD_DIR}/${EXECUTABLE}-${arch}" 2>"${BUILD_DIR}/compile-${arch}.log"; then
    ARCHS+=("${BUILD_DIR}/${EXECUTABLE}-${arch}")
    log "  ${arch} ok"
  else
    log "  ${arch} failed"
    cat "${BUILD_DIR}/compile-${arch}.log" >&2
    # A missing cross-architecture SDK slice is not fatal: build what we can.
    if [ "${arch}" = "x86_64" ] && [ ${#ARCHS[@]} -gt 0 ]; then
      log "  continuing with native architecture only"
    else
      exit 1
    fi
  fi
done

if [ ${#ARCHS[@]} -gt 1 ]; then
  lipo -create "${ARCHS[@]}" -output "${CONTENTS}/MacOS/${EXECUTABLE}"
else
  cp "${ARCHS[0]}" "${CONTENTS}/MacOS/${EXECUTABLE}"
fi
chmod +x "${CONTENTS}/MacOS/${EXECUTABLE}"

# ----------------------------------------------------------------- bundle ---
log "Assembling bundle"
cp Info.plist "${CONTENTS}/Info.plist"
printf 'APPL????' > "${CONTENTS}/PkgInfo"
if [ -f "${BUILD_DIR}/AppIcon.icns" ]; then
  cp "${BUILD_DIR}/AppIcon.icns" "${CONTENTS}/Resources/AppIcon.icns"
fi
cp web/index.html web/style.css web/shell.css web/doing.css web/nesting.css web/xp.css \
   web/stats.css web/adhd.css web/ai.css web/dense.css web/fold.css \
   web/react.production.min.js web/react-dom.production.min.js \
   "${CONTENTS}/Resources/web/"
cp web/js/*.js "${CONTENTS}/Resources/web/js/"

# Ad-hoc signature: enough for a locally built app to launch without prompts.
codesign --force --deep --sign - "${APP_DIR}" 2>/dev/null || log "codesign skipped"

log "Built ${APP_DIR}"
echo "    $(du -sh "${APP_DIR}" | cut -f1)  $(lipo -archs "${CONTENTS}/MacOS/${EXECUTABLE}" 2>/dev/null || true)"

if [ "${1:-}" = "--install" ]; then
  mkdir -p "${HOME}/Applications"
  rm -rf "${HOME}/Applications/${APP_NAME}.app"
  cp -R "${APP_DIR}" "${HOME}/Applications/"
  log "Installed to ~/Applications/${APP_NAME}.app"
fi
