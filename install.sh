#!/usr/bin/env bash

set -euo pipefail

YURU_HOME="${YURU_HOME:-$HOME/.yuru}"
YURU_BIN_DIR="$YURU_HOME/bin"
YURU_APPLICATIONS_DIR="${YURU_APPLICATIONS_DIR:-$HOME/Applications}"
APP_PATH="$YURU_APPLICATIONS_DIR/Yuru.app"
WRAPPER_TARGET="$YURU_BIN_DIR/yuru"
DOWNLOAD_URL="https://github.com/jinjor/yuru/releases/latest/download/Yuru-darwin-arm64.zip"

# `curl ... | bash` で単体で動くスクリプト。他のファイルに依存させないこと。

require_macos() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Yuru is currently supported on macOS only." >&2
    exit 1
  fi
  if [[ "$(uname -m)" != "arm64" ]]; then
    echo "Yuru is built for Apple silicon only." >&2
    exit 1
  fi
}

require_command() {
  local command_name="$1"
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
}

warn_if_bin_dir_is_world_writable() {
  local permissions

  permissions="$(stat -f "%Sp" "$YURU_BIN_DIR")"
  if [[ "${permissions:8:1}" == "w" ]]; then
    echo "Warning: $YURU_BIN_DIR is world-writable ($permissions)." >&2
  fi
}

print_zsh_path_setup() {
  cat <<'EOF'

Copy and run these commands to add Yuru to PATH:

  printf '\nexport PATH="$HOME/.yuru/bin:$PATH"\n' >> "$HOME/.zshrc"
  source "$HOME/.zshrc"
EOF
}

print_shell_path_setup() {
  case "$(basename "${SHELL:-}")" in
    zsh)
      print_zsh_path_setup
      ;;
    *)
      echo
      echo "PATH setup is not supported yet for shell: ${SHELL:-unknown}" >&2
      echo "Add $YURU_BIN_DIR to PATH to run 'yuru'." >&2
      ;;
  esac
}

# 更新は `yuru latest` の役目なので、すでにある Yuru.app は置き換えない。
install_app() {
  local staging_dir

  if [[ -d "$APP_PATH" ]]; then
    echo "Yuru.app is already installed. Run 'yuru latest' to update it."
    return
  fi

  staging_dir="$(mktemp -d "$YURU_APPLICATIONS_DIR/.yuru-install.XXXXXX")"
  trap "rm -rf '$staging_dir'" EXIT
  echo "Downloading Yuru"
  # 転送先も HTTPS に限る。
  curl --fail --proto '=https' --location --show-error --progress-bar \
    --output "$staging_dir/Yuru.zip" "$DOWNLOAD_URL"
  ditto -x -k "$staging_dir/Yuru.zip" "$staging_dir"
  codesign --verify --deep --strict "$staging_dir/Yuru.app"
  # app のタイムスタンプは 1980 年なので、アイコンなどのキャッシュが更新されるよう現在時刻にする。
  touch "$staging_dir/Yuru.app"
  mv "$staging_dir/Yuru.app" "$APP_PATH"
}

install_wrapper() {
  cp "$APP_PATH/Contents/Resources/app/bin/yuru" "$WRAPPER_TARGET"
  chmod 755 "$WRAPPER_TARGET"
}

print_next_steps() {
  echo "Installed yuru to $WRAPPER_TARGET"
  echo "App location: $APP_PATH"
  if [[ ":$PATH:" == *":$YURU_BIN_DIR:"* ]]; then
    echo "Yuru is ready. Run 'yuru' to open it."
    return
  fi

  print_shell_path_setup
}

main() {
  require_macos
  require_command git
  require_command node

  mkdir -p "$YURU_HOME" "$YURU_BIN_DIR" "$YURU_APPLICATIONS_DIR"
  warn_if_bin_dir_is_world_writable
  install_app
  install_wrapper
  print_next_steps
}

main "$@"
