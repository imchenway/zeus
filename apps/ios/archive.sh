#!/usr/bin/env bash
set -euo pipefail

mode=${1:?需要指定 archive 或 upload}
archive=${2:?需要指定 xcarchive 路径}
ios_dir=$(cd "$(dirname "$0")" && pwd)
options=(-project "$ios_dir/Zeus.xcodeproj" -scheme ZeusMobileTest -configuration Release
  -destination 'generic/platform=iOS' -archivePath "$archive")
if [[ -n "${IOS_BUILD_NUMBER:-}" ]]; then
  options+=("CURRENT_PROJECT_VERSION=$IOS_BUILD_NUMBER")
fi
if [[ -n "${IOS_BUNDLE_ID:-}" ]]; then
  options+=("PRODUCT_BUNDLE_IDENTIFIER=$IOS_BUNDLE_ID")
fi

case "$mode" in
  archive)
    exec xcodebuild "${options[@]}" CODE_SIGNING_ALLOWED=NO archive
    ;;
  upload) ;;
  *) echo '需要指定 archive 或 upload。' >&2; exit 2 ;;
esac

# 使用发布团队的 API 密钥申请签名，并由 Xcode 将归档交给 Apple。
: "${APPLE_TEAM_ID:?缺少 Apple Team ID}" "${APPLE_API_KEY_ID:?缺少 API Key ID}"
: "${APPLE_API_ISSUER:?缺少 API Issuer ID}" "${APPLE_API_KEY_P8:?缺少 App Store Connect API 私钥}"
umask 077
signing_dir=$(mktemp -d)
trap 'rm -rf "$signing_dir"' EXIT
key_path="$signing_dir/AuthKey_${APPLE_API_KEY_ID}.p8"
printf '%s\n' "$APPLE_API_KEY_P8" > "$key_path"
unset APPLE_API_KEY_P8
auth=(-allowProvisioningUpdates -authenticationKeyPath "$key_path"
  -authenticationKeyID "$APPLE_API_KEY_ID" -authenticationKeyIssuerID "$APPLE_API_ISSUER")
xcodebuild "${options[@]}" "${auth[@]}" "DEVELOPMENT_TEAM=$APPLE_TEAM_ID" archive

plist="$signing_dir/ExportOptions.plist"
plutil -create xml1 "$plist"
plutil -insert method -string app-store-connect "$plist"
plutil -insert destination -string upload "$plist"
plutil -insert signingStyle -string automatic "$plist"
plutil -insert teamID -string "$APPLE_TEAM_ID" "$plist"
plutil -insert manageAppVersionAndBuildNumber -bool false "$plist"
xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$plist" \
  -exportPath "$signing_dir/export" "${auth[@]}"
