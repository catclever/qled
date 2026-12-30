#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

VERSION=""
OUT_DIR="${ROOT_DIR}/dist"
REBUILD_WEB=0

usage() {
    cat <<'EOF'
Usage: scripts/package_release.sh [--version <semver>] [--out-dir <path>] [--rebuild-web]

Options:
  --version <semver>  Release version (defaults to CFBundleShortVersionString in Info.plist)
  --out-dir <path>    Output directory for release artifacts (default: dist/)
  --rebuild-web       Rebuild WebEditor bundle and Sources/Qled/Resources/index.html
  -h, --help          Show this help message

Environment:
  QLED_RELEASE_SIGN_IDENTITY  Code signing identity (default: "-" ad-hoc signing)
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --version)
            if [[ $# -lt 2 ]]; then
                echo "Error: --version requires a value" >&2
                usage >&2
                exit 1
            fi
            VERSION="$2"
            shift 2
            ;;
        --out-dir)
            if [[ $# -lt 2 ]]; then
                echo "Error: --out-dir requires a value" >&2
                usage >&2
                exit 1
            fi
            OUT_DIR="$2"
            shift 2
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

INFO_PLIST="${ROOT_DIR}/Info.plist"
if [[ ! -f "${INFO_PLIST}" ]]; then
    echo "Error: Missing Info.plist at ${INFO_PLIST}" >&2
    exit 1
fi

if [[ -z "${VERSION}" ]]; then
    VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${INFO_PLIST}")"
fi
VERSION="${VERSION#v}"

if [[ -z "${VERSION}" ]]; then
    echo "Error: Could not determine release version." >&2
    exit 1
fi

ARCH="$(uname -m)"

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

echo "==> Building Qled (release) for v${VERSION} (${ARCH})..."
(
    cd "${ROOT_DIR}"
    swift build --disable-sandbox -c release --product Qled
)

BIN_DIR="$(
    cd "${ROOT_DIR}"
    swift build --disable-sandbox -c release --show-bin-path
)"
BIN_PATH="${BIN_DIR}/Qled"

if [[ ! -x "${BIN_PATH}" ]]; then
    echo "Error: Built executable not found at ${BIN_PATH}" >&2
    exit 1
fi

TMP_BASE="${TMPDIR:-/tmp}"
TMP_BASE="${TMP_BASE%/}"
STAGING_DIR="$(mktemp -d "${TMP_BASE}/qled-release.XXXXXX")"
cleanup() {
    rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

APP_BUNDLE="${STAGING_DIR}/Qled.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

echo "==> Staging clean Qled.app in ${STAGING_DIR}..."
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${BIN_PATH}" "${MACOS_DIR}/Qled"
chmod +x "${MACOS_DIR}/Qled"
cp "${INFO_PLIST}" "${CONTENTS_DIR}/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${VERSION}" "${CONTENTS_DIR}/Info.plist"
cp "${WEB_HTML}" "${RESOURCES_DIR}/index.html"

ICON_SOURCE="${ROOT_DIR}/Resources/AppIcon.icns"
if [[ -f "${ICON_SOURCE}" ]]; then
    cp "${ICON_SOURCE}" "${RESOURCES_DIR}/AppIcon.icns"
else
    echo "Note: ${ICON_SOURCE} not found; skipping AppIcon.icns copy."
fi

printf 'APPL????' > "${CONTENTS_DIR}/PkgInfo"

SIGN_IDENTITY="${QLED_RELEASE_SIGN_IDENTITY:--}"
echo "==> Signing staged Qled.app (identity: ${SIGN_IDENTITY})..."
codesign --force --deep --sign "${SIGN_IDENTITY}" "${APP_BUNDLE}"

mkdir -p "${OUT_DIR}"
OUT_DIR="$(cd "${OUT_DIR}" && pwd)"

ZIP_NAME="Qled-v${VERSION}-macos-${ARCH}.zip"
DMG_NAME="Qled-v${VERSION}-macos-${ARCH}.dmg"
ZIP_PATH="${OUT_DIR}/${ZIP_NAME}"
DMG_PATH="${OUT_DIR}/${DMG_NAME}"
CHECKSUMS_PATH="${OUT_DIR}/SHA256SUMS.txt"

rm -f "${ZIP_PATH}" "${DMG_PATH}" "${CHECKSUMS_PATH}"

echo "==> Creating ${ZIP_NAME}..."
ditto -c -k --sequesterRsrc --keepParent "${APP_BUNDLE}" "${ZIP_PATH}"

echo "==> Creating ${DMG_NAME}..."
DMG_STAGE="${STAGING_DIR}/dmg-root"
mkdir -p "${DMG_STAGE}"
ditto "${APP_BUNDLE}" "${DMG_STAGE}/Qled.app"
ln -s /Applications "${DMG_STAGE}/Applications"

hdiutil create \
    -volname "Qled v${VERSION}" \
    -srcfolder "${DMG_STAGE}" \
    -ov \
    -format UDZO \
    "${DMG_PATH}"

echo "==> Writing SHA256SUMS.txt..."
(
    cd "${OUT_DIR}"
    shasum -a 256 "${ZIP_NAME}" "${DMG_NAME}" > SHA256SUMS.txt
)

echo "==> Release artifacts created in ${OUT_DIR}:"
ls -lh "${ZIP_PATH}" "${DMG_PATH}" "${CHECKSUMS_PATH}"
cat "${CHECKSUMS_PATH}"
