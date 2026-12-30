#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

BUILD_CONFIG="release"
DO_INSTALL=0
REBUILD_WEB=0

usage() {
    cat <<'EOF'
Usage: scripts/build_app.sh [--debug | --release] [--install] [--rebuild-web]

Options:
  --debug        Build the SwiftPM executable in debug configuration
  --release      Build the SwiftPM executable in release configuration (default)
  --install      Install Qled.app to /Applications/Qled.app and clean build/Qled.app
  --rebuild-web  Rebuild WebEditor bundle and Sources/Qled/Resources/index.html
  -h, --help     Show this help message

Environment:
  QLED_CODESIGN_IDENTITY  Code signing identity (default: "-" ad-hoc signing)
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --debug)
            BUILD_CONFIG="debug"
            shift
            ;;
        --release)
            BUILD_CONFIG="release"
            shift
            ;;
        --install)
            DO_INSTALL=1
            shift
            ;;
        --rebuild-web)
            REBUILD_WEB=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Error: Unknown argument: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

WEB_HTML="${ROOT_DIR}/Sources/Qled/Resources/index.html"
if [[ "${REBUILD_WEB}" -eq 1 || ! -f "${WEB_HTML}" ]]; then
    echo "==> Building WebEditor bundle..."
    npm --prefix "${ROOT_DIR}/WebEditor" run build
    npm --prefix "${ROOT_DIR}/WebEditor" run build:html
fi

if [[ ! -f "${WEB_HTML}" ]]; then
    echo "Error: Missing web bundle HTML at ${WEB_HTML}" >&2
    exit 1
fi

echo "==> Building Qled (${BUILD_CONFIG})..."
(
    cd "${ROOT_DIR}"
    swift build --disable-sandbox -c "${BUILD_CONFIG}" --product Qled
)

BIN_DIR="$(
    cd "${ROOT_DIR}"
    swift build --disable-sandbox -c "${BUILD_CONFIG}" --show-bin-path
)"
BIN_PATH="${BIN_DIR}/Qled"

if [[ ! -x "${BIN_PATH}" ]]; then
    echo "Error: Built executable not found at ${BIN_PATH}" >&2
    exit 1
fi

BUILD_DIR="${ROOT_DIR}/build"
APP_BUNDLE="${BUILD_DIR}/Qled.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

echo "==> Assembling ${APP_BUNDLE}..."
mkdir -p "${BUILD_DIR}"
touch "${BUILD_DIR}/.metadata_never_index"
rm -rf "${APP_BUNDLE}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${BIN_PATH}" "${MACOS_DIR}/Qled"
chmod +x "${MACOS_DIR}/Qled"
cp "${ROOT_DIR}/Info.plist" "${CONTENTS_DIR}/Info.plist"
cp "${WEB_HTML}" "${RESOURCES_DIR}/index.html"

ICON_SOURCE="${ROOT_DIR}/Resources/AppIcon.icns"
if [[ -f "${ICON_SOURCE}" ]]; then
    cp "${ICON_SOURCE}" "${RESOURCES_DIR}/AppIcon.icns"
else
    echo "Note: ${ICON_SOURCE} not found; skipping AppIcon.icns copy."
fi

printf 'APPL????' > "${CONTENTS_DIR}/PkgInfo"

CODESIGN_IDENTITY="${QLED_CODESIGN_IDENTITY:--}"
echo "==> Signing ${APP_BUNDLE} (identity: ${CODESIGN_IDENTITY})..."
codesign --force --deep --sign "${CODESIGN_IDENTITY}" "${APP_BUNDLE}"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

if [[ "${DO_INSTALL}" -eq 1 ]]; then
    INSTALL_DEST="/Applications/Qled.app"
    echo "==> Installing to ${INSTALL_DEST}..."
    rm -rf "${INSTALL_DEST}"
    ditto "${APP_BUNDLE}" "${INSTALL_DEST}"

    if [[ -x "${LSREGISTER}" ]]; then
        "${LSREGISTER}" -u "${APP_BUNDLE}" >/dev/null 2>&1 || true
    fi
    rm -rf "${APP_BUNDLE}"

    if [[ -x "${LSREGISTER}" ]]; then
        "${LSREGISTER}" -f "${INSTALL_DEST}"
    fi
    echo "==> Installed and registered ${INSTALL_DEST}"
else
    if [[ -x "${LSREGISTER}" ]]; then
        "${LSREGISTER}" -f "${APP_BUNDLE}"
    fi
    echo "==> Built and registered ${APP_BUNDLE}"
fi
