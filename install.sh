#!/usr/bin/env bash
# Cai mod TabJump v0.3 vao Vivaldi (Linux).
#
#   sudo bash install.sh              cai + them hook tu cai lai khi Vivaldi cap nhat
#   sudo bash install.sh --no-hook    chi cai, khong them hook
#   sudo bash install.sh --uninstall  go mod va hook (tra window.html ve nhu cu)
#
# Hook (apt hoac pacman) chi goi: /usr/local/share/vivaldi-tabjump/install.sh --auto
# Che do --auto khong lam gi neu mod van con nguyen; chi cai lai khi ban cap nhat
# Vivaldi da xoa mod. Moi loi deu bi bo qua de khong bao gio lam hong apt/pacman.
#
# Vivaldi nam cho khac thi dat VIVALDI_DIR=/duong/dan/resources/vivaldi

set -euo pipefail

SHARE=/usr/local/share/vivaldi-tabjump
APT_HOOK=/etc/apt/apt.conf.d/99vivaldi-tabjump
PACMAN_HOOK=/etc/pacman.d/hooks/vivaldi-tabjump.hook
TAG='<script src="tabjump.js" charset="utf-8" defer></script>'
MODE=install
HOOK=1
for a in "$@"; do
  case "$a" in
    --uninstall) MODE=uninstall ;;
    --auto) MODE=auto ;;
    --no-hook) HOOK=0 ;;
    -h|--help) sed -n 2,12p "$0"; exit 0 ;;
    *) echo "Khong hieu tham so: $a" >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "Can quyen root. Chay lai: sudo bash $0 $*" >&2
  exit 1
fi

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DIRS=()
if [ -n "${VIVALDI_DIR:-}" ]; then
  DIRS=("$VIVALDI_DIR")
else
  for d in /opt/vivaldi/resources/vivaldi /opt/vivaldi-snapshot/resources/vivaldi \
           /usr/lib/vivaldi/resources/vivaldi /usr/share/vivaldi/resources/vivaldi; do
    [ -f "$d/window.html" ] && DIRS+=("$d")
  done
fi

# Hook mode: quiet, never fails, touches nothing if the mod is still in place.
if [ "$MODE" = auto ]; then
  [ -f "$SHARE/tabjump.js" ] || exit 0
  for d in "${DIRS[@]}"; do
    if grep -qF "$TAG" "$d/window.html" 2>/dev/null && cmp -s "$SHARE/tabjump.js" "$d/tabjump.js"; then
      continue
    fi
    {
      sed -i '\#<script src="tabjump\(-bridge\)\?\.js"#d' "$d/window.html"
      install -m 644 "$SHARE/tabjump.js" "$d/tabjump.js"
      if grep -q '</body>' "$d/window.html"; then
        sed -i "s#</body>#  $TAG\n</body>#" "$d/window.html"
      else
        echo "$TAG" >> "$d/window.html"
      fi
      echo "TabJump: da cai lai mod vao $d (khoi dong lai Vivaldi)"
    } || true
  done
  exit 0
fi

if [ "${#DIRS[@]}" -eq 0 ] && [ "$MODE" = install ]; then
  if [ -d /var/lib/flatpak/app/com.vivaldi.Vivaldi ]; then
    echo "Vivaldi ban Flatpak: thu muc cai dat chi doc, khong mod duoc. Dung ban .deb/.rpm tu vivaldi.com." >&2
  else
    echo "Khong tim thay Vivaldi. Dat VIVALDI_DIR=/duong/dan/toi/resources/vivaldi roi chay lai." >&2
  fi
  exit 1
fi

# Remove old hooks, saved copy and old bridge; added back below if wanted.
rm -f "$APT_HOOK" "$PACMAN_HOOK"
if [ "$SRC_DIR" != "$SHARE" ]; then rm -rf "$SHARE"; fi

for d in "${DIRS[@]}"; do
  sed -i '\#<script src="tabjump\(-bridge\)\?\.js"#d' "$d/window.html"
  rm -f "$d/tabjump.js" "$d/tabjump-bridge.js"
  if [ "$MODE" = install ]; then
    install -m 644 "$SRC_DIR/tabjump.js" "$d/tabjump.js"
    [ -f "$d/window.html.tabjump.bak" ] || cp "$d/window.html" "$d/window.html.tabjump.bak"
    if grep -q '</body>' "$d/window.html"; then
      sed -i "s#</body>#  $TAG\n</body>#" "$d/window.html"
    else
      echo "$TAG" >> "$d/window.html"
    fi
    echo "Da cai vao $d"
  else
    rm -f "$d/window.html.tabjump.bak"
    echo "Da go khoi $d"
  fi
done

if [ "$MODE" = uninstall ]; then
  rm -rf "$SHARE"
  echo "Da go hook. Xong, thoat han Vivaldi roi mo lai."
  exit 0
fi

if [ "$HOOK" = 1 ]; then
  if [ "$SRC_DIR" != "$SHARE" ]; then
    mkdir -p "$SHARE"
    install -m 644 "$SRC_DIR/tabjump.js" "$SHARE/tabjump.js"
    install -m 755 "$SRC_DIR/install.sh" "$SHARE/install.sh"
  fi
  if [ -d /etc/apt/apt.conf.d ]; then
    cat > "$APT_HOOK" <<EOF
// TabJump: cai lai mod neu ban cap nhat Vivaldi da xoa no. Go: sudo $SHARE/install.sh --uninstall
DPkg::Post-Invoke { "[ -x $SHARE/install.sh ] && $SHARE/install.sh --auto || true"; };
EOF
    echo "Da them hook apt: mod tu cai lai sau moi lan Vivaldi cap nhat."
  elif command -v pacman >/dev/null 2>&1; then
    mkdir -p "$(dirname "$PACMAN_HOOK")"
    cat > "$PACMAN_HOOK" <<EOF
[Trigger]
Operation = Install
Operation = Upgrade
Type = Package
Target = vivaldi*

[Action]
Description = TabJump: cai lai mod cho Vivaldi
When = PostTransaction
Exec = /bin/sh -c '$SHARE/install.sh --auto || true'
EOF
    echo "Da them hook pacman: mod tu cai lai sau moi lan Vivaldi cap nhat."
  else
    echo "Khong co apt/pacman (vd Fedora): sau moi lan Vivaldi cap nhat, chay lai: sudo $SHARE/install.sh --auto"
  fi
else
  echo "Khong them hook. Moi lan Vivaldi cap nhat, chay lai lenh nay."
fi

echo "Xong. Thoat han Vivaldi roi mo lai."
exit 0
