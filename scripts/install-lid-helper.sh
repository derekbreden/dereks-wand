#!/usr/bin/env bash
set -euo pipefail

# One-time setup for Think "Car Trip Mode" (lid-shut sleep control on Apple Silicon).
# Installs:
#   1. /usr/local/libexec/think-sleep-ctl        (root-owned script limited strictly to pmset disablesleep 1/0/status)
#   2. /etc/sudoers.d/think-sleep-ctl            (passwordless sudo for ONLY those 3 fixed subcommands)
#   3. /Library/LaunchDaemons/com.example.think-sleep-reset.plist
#                                                (boot fail-safe: always resets disablesleep 0 on macOS boot)

HELPER_DIR="/usr/local/libexec"
HELPER_PATH="${HELPER_DIR}/think-sleep-ctl"
SUDOERS_PATH="/etc/sudoers.d/think-sleep-ctl"
DAEMON_LABEL="com.example.think-sleep-reset"
DAEMON_PLIST="/Library/LaunchDaemons/${DAEMON_LABEL}.plist"
TARGET_USER="${SUDO_USER:-$(id -un)}"

usage() {
  cat <<EOF
Usage: sudo $(basename "$0") [--uninstall]

Installs the minimal least-privilege helper for Think Car Trip Mode so Think
can toggle lid-shut sleep protection without prompting for a password, and
installs a boot-time fail-safe that always restores normal sleep after reboot.
EOF
}

UNINSTALL="no"
for arg in "$@"; do
  case "$arg" in
    --uninstall)
      UNINSTALL="yes"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run with sudo:" >&2
  echo "  sudo \"$0\"$*" >&2
  exit 1
fi

if [[ "${UNINSTALL}" == "yes" ]]; then
  /usr/bin/pmset -a disablesleep 0 || true
  launchctl bootout system "${DAEMON_PLIST}" 2>/dev/null || true
  rm -f "${DAEMON_PLIST}" "${SUDOERS_PATH}" "${HELPER_PATH}"
  echo "Uninstalled Think Car Trip helper and restored normal Mac sleep."
  exit 0
fi

if [[ -z "${TARGET_USER}" || "${TARGET_USER}" == "root" ]]; then
  echo "Error: could not determine non-root target user (run via sudo from your normal macOS account)." >&2
  exit 1
fi

# 1. Install minimal root-owned helper script (strictly 3 fixed actions, no arbitrary args)
mkdir -p "${HELPER_DIR}"
chown root:wheel "${HELPER_DIR}"
chmod 755 "${HELPER_DIR}"

cat > "${HELPER_PATH}" <<'EOF'
#!/bin/sh
set -eu
case "${1:-}" in
  disable)
    exec /usr/bin/pmset -a disablesleep 1
    ;;
  enable)
    exec /usr/bin/pmset -a disablesleep 0
    ;;
  status)
    exec /usr/bin/pmset -g
    ;;
  *)
    echo "Usage: think-sleep-ctl {disable|enable|status}" >&2
    exit 64
    ;;
esac
EOF
chown root:wheel "${HELPER_PATH}"
chmod 755 "${HELPER_PATH}"

# 2. Install validated drop-in sudoers rule limited ONLY to the 3 fixed commands
TMP_SUDOERS="$(mktemp /tmp/think-sleep-ctl.sudoers.XXXXXX)"
trap 'rm -f "${TMP_SUDOERS}"' EXIT

cat > "${TMP_SUDOERS}" <<EOF
# Managed by Dereks Wand Car Trip Mode
${TARGET_USER} ALL=(root) NOPASSWD: ${HELPER_PATH} disable, ${HELPER_PATH} enable, ${HELPER_PATH} status
EOF
chmod 440 "${TMP_SUDOERS}"
/usr/sbin/visudo -cf "${TMP_SUDOERS}" >/dev/null
mv "${TMP_SUDOERS}" "${SUDOERS_PATH}"
chown root:wheel "${SUDOERS_PATH}"
chmod 440 "${SUDOERS_PATH}"

# 3. Install boot-time fail-safe LaunchDaemon (always restores normal sleep after reboot)
cat > "${DAEMON_PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/pmset</string>
    <string>-a</string>
    <string>disablesleep</string>
    <string>0</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
EOF
chown root:wheel "${DAEMON_PLIST}"
chmod 644 "${DAEMON_PLIST}"

# Ensure normal sleep is restored right now on install
/usr/bin/pmset -a disablesleep 0

echo "Installed Think Car Trip helper for user '${TARGET_USER}':"
echo "  Helper:     ${HELPER_PATH}"
echo "  Sudoers:    ${SUDOERS_PATH}"
echo "  Boot guard: ${DAEMON_PLIST}"
echo "Verifying passwordless status check..."
su - "${TARGET_USER}" -c "/usr/bin/sudo -n ${HELPER_PATH} status >/dev/null"
echo "Ready! You can now toggle Car Trip Mode from Think on your Mac or iPhone."
