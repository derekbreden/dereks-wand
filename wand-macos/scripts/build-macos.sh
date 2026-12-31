#!/usr/bin/env zsh
set -euo pipefail

SCRIPT_DIR="${0:A:h}"
ROOT_DIR="${SCRIPT_DIR:h}"
THINK_DIR="${ROOT_DIR:h}"
OUTPUT_DIR="${1:-${ROOT_DIR}/.build}"

BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/wand-macos.XXXXXXXX")"
APP_BUNDLE="${BUILD_DIR}/Dereks Wand.app"
ICONSET_DIR="${BUILD_DIR}/AppIcon.iconset"

cleanup() {
  rm -rf "${BUILD_DIR}"
}
trap cleanup EXIT

mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Resources" "${ICONSET_DIR}"

echo "==> [1/3] Preparing ThinkCore (Swift 6, native arm64 macOS)..."
if [[ -n "${PREBUILT_THINKCORE_DIR:-}" && -f "${PREBUILT_THINKCORE_DIR}/libThinkCore.a" && -f "${PREBUILT_THINKCORE_DIR}/ThinkCore.swiftmodule" ]]; then
  echo "    Reusing prebuilt ThinkCore from ${PREBUILT_THINKCORE_DIR}"
  cp "${PREBUILT_THINKCORE_DIR}/ThinkCore."* "${BUILD_DIR}/"
  cp "${PREBUILT_THINKCORE_DIR}/libThinkCore.a" "${BUILD_DIR}/libThinkCore.a"
else
  mkdir -p "${BUILD_DIR}/ThinkCoreSrc" "${BUILD_DIR}/ThinkCoreObj"
  cp "${THINK_DIR}/ios/Packages/ThinkCore/Sources/ThinkCore/"*.swift "${BUILD_DIR}/ThinkCoreSrc/"
  SWIFT_CORE_OPT="${SWIFT_CORE_OPT:--Onone}"
  (
    cd "${BUILD_DIR}/ThinkCoreObj"
    xcrun swiftc \
      -swift-version 6 \
      ${SWIFT_CORE_OPT} -whole-module-optimization -num-threads 1 \
      -parse-as-library \
      -module-name ThinkCore \
      -emit-module -emit-module-path "${BUILD_DIR}/ThinkCore.swiftmodule" \
      -c "${BUILD_DIR}/ThinkCoreSrc/"*.swift
  )
  libtool -static -o "${BUILD_DIR}/libThinkCore.a" "${BUILD_DIR}/ThinkCoreObj/"*.o
fi

echo "==> [2/3] Compiling Dereks Wand.app native macOS binary & AppIcon.icns..."
SWIFT_APP_OPT="${SWIFT_APP_OPT:--Onone}"
xcrun swiftc \
  -swift-version 6 \
  ${SWIFT_APP_OPT} -whole-module-optimization -num-threads 1 \
  -parse-as-library \
  -I "${BUILD_DIR}" \
  "${BUILD_DIR}/libThinkCore.a" \
  -framework AppKit \
  -framework SwiftUI \
  -framework AVFoundation \
  -framework WebKit \
  -framework QuickLookUI \
  -framework UserNotifications \
  -framework CoreImage \
  -framework Security \
  -framework UniformTypeIdentifiers \
  "${THINK_DIR}/native/"*.swift \
  "${THINK_DIR}/glass/"*.swift \
  "${ROOT_DIR}/DereksWand/App/"*.swift \
  "${ROOT_DIR}/DereksWand/Services/"*.swift \
  "${ROOT_DIR}/DereksWand/Views/"*.swift \
  -o "${APP_BUNDLE}/Contents/MacOS/Dereks Wand"

cp "${ROOT_DIR}/DereksWand/Resources/Info.plist" "${APP_BUNDLE}/Contents/Info.plist"
cp "${THINK_DIR}/glass/Tap.wav" "${APP_BUNDLE}/Contents/Resources/Tap.wav"
printf "APPL????" > "${APP_BUNDLE}/Contents/PkgInfo"

SRC_ICON="${THINK_DIR}/ios/Think/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
if [[ ! -f "${SRC_ICON}" ]]; then
  SRC_ICON="${THINK_DIR}/public/icon-512.png"
fi
BASE_PNG="${BUILD_DIR}/icon-1024.png"
sips -s format png -z 1024 1024 "${SRC_ICON}" --out "${BASE_PNG}" >/dev/null

for sz in 16 32 128 256 512; do
  sz2=$(( sz * 2 ))
  sips -s format png -z "${sz}" "${sz}" "${BASE_PNG}" --out "${ICONSET_DIR}/icon_${sz}x${sz}.png" >/dev/null
  sips -s format png -z "${sz2}" "${sz2}" "${BASE_PNG}" --out "${ICONSET_DIR}/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "${ICONSET_DIR}" -o "${APP_BUNDLE}/Contents/Resources/AppIcon.icns"

echo "==> [3/3] Signing Dereks Wand.app for local use in ${OUTPUT_DIR}..."
codesign --force --deep --entitlements "${ROOT_DIR}/DereksWand/Resources/DereksWand.entitlements" --sign - "${APP_BUNDLE}"
codesign --verify --deep --strict "${APP_BUNDLE}"

mkdir -p "${OUTPUT_DIR}"
target="${OUTPUT_DIR}/Dereks Wand.app"
if [[ -e "$target" || -L "$target" ]]; then
  if [[ "${OUTPUT_DIR}" != "${ROOT_DIR}/.build" || -L "${OUTPUT_DIR}" || -L "$target" ]]; then
    echo "The output already exists. Choose a new directory." >&2
    exit 1
  fi
  rm -rf "$target"
fi
ditto "${APP_BUNDLE}" "$target"
echo "==> Built $target"
