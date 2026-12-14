#!/usr/bin/env bash
# Makes or removes a throwaway Debian 13 guest in VirtualBox for the Linux VM drill:
#
#   scripts/vm-drill/virtualbox.sh up <work folder>     prints the ssh options for run.sh
#   scripts/vm-drill/virtualbox.sh down <work folder>   powers the guest off and deletes it
#
# It needs VirtualBox 7.1 or newer, which runs arm64 guests on Apple silicon. It installs no
# system service and changes no host setting: the guest's files live in <work folder>, its
# only port is SSH on 127.0.0.1:2222, and `down` unregisters and deletes it. It downloads the
# official Debian cloud image once into <work folder>/cache.
set -euo pipefail

ACTION="${1:?usage: virtualbox.sh up|down <work folder>}"
WORK="$(mkdir -p "${2:?usage: virtualbox.sh up|down <work folder>}" && cd "$2" && pwd)"
NAME="skishes-drill"
PORT="${SKISHES_DRILL_SSH_PORT:-2222}"
ARCH="$(uname -m | sed -e 's/aarch64/arm64/' -e 's/x86_64/amd64/')"
IMAGE_URL="https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-$ARCH.tar.xz"

down() {
  VBoxManage controlvm "$NAME" poweroff >/dev/null 2>&1 || true
  sleep 2
  VBoxManage unregistervm "$NAME" --delete >/dev/null 2>&1 || true
  rm -rf "$WORK/vm" "$WORK/seed.iso" "$WORK/seed"
}

up() {
  down
  mkdir -p "$WORK/cache" "$WORK/vm"
  if [ ! -f "$WORK/cache/disk.raw" ]; then
    curl -fL --retry 3 -o "$WORK/cache/image.tar.xz" "$IMAGE_URL"
    tar -xJf "$WORK/cache/image.tar.xz" -C "$WORK/cache"
    rm "$WORK/cache/image.tar.xz"
  fi
  VBoxManage convertfromraw "$WORK/cache/disk.raw" "$WORK/vm/disk.vdi" --format VDI >/dev/null
  VBoxManage modifymedium disk "$WORK/vm/disk.vdi" --resize 8192 >/dev/null

  [ -f "$WORK/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -f "$WORK/id_ed25519"
  mkdir -p "$WORK/seed"
  cat >"$WORK/seed/meta-data" <<EOF
instance-id: $NAME-$(date +%s)
local-hostname: $NAME
EOF
  cat >"$WORK/seed/user-data" <<EOF
#cloud-config
users:
  - name: drill
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - $(cat "$WORK/id_ed25519.pub")
EOF
  if command -v hdiutil >/dev/null; then
    hdiutil makehybrid -quiet -iso -joliet -default-volume-name cidata -o "$WORK/seed.iso" "$WORK/seed"
  else
    xorriso -as genisoimage -quiet -volid cidata -joliet -rock -o "$WORK/seed.iso" "$WORK/seed"
  fi

  # An arm64 guest needs the qemuramfb display: the default VGA device and an x86 serial port
  # fail with VERR_PGM_RAM_CONFLICT. VBoxManage can screenshot the console for debugging.
  local ostype=Debian_64 display=vmsvga
  [ "$ARCH" = arm64 ] && ostype=Debian_arm64 && display=qemuramfb
  VBoxManage createvm --name "$NAME" --ostype "$ostype" --basefolder "$WORK/vm" --register >/dev/null
  VBoxManage modifyvm "$NAME" --firmware efi --memory 2048 --cpus 2 --audio-enabled off --usb-xhci on \
    --graphicscontroller "$display" --nic1 nat --nictype1 virtio --nat-pf1 "ssh,tcp,127.0.0.1,$PORT,,22"
  VBoxManage storagectl "$NAME" --name disks --add virtio --controller VirtIO --portcount 2
  VBoxManage storageattach "$NAME" --storagectl disks --port 0 --type hdd --medium "$WORK/vm/disk.vdi"
  VBoxManage storageattach "$NAME" --storagectl disks --port 1 --type dvddrive --medium "$WORK/seed.iso"
  VBoxManage startvm "$NAME" --type headless >/dev/null

  for _ in $(seq 1 90); do
    if ssh -q -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=3 \
      -i "$WORK/id_ed25519" -p "$PORT" drill@127.0.0.1 'cloud-init status --wait >/dev/null 2>&1; true'; then
      echo "drill@127.0.0.1 -p $PORT -i $WORK/id_ed25519"
      return 0
    fi
    sleep 5
  done
  VBoxManage controlvm "$NAME" screenshotpng "$WORK/console.png" >/dev/null 2>&1 || true
  echo "The guest did not answer on SSH. See $WORK/console.png." >&2
  return 1
}

case "$ACTION" in
  up) up ;;
  down) down ;;
  *) echo "usage: virtualbox.sh up|down <work folder>" >&2; exit 2 ;;
esac
