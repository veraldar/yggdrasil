#!/bin/bash
# Runs as root inside the clean machine: Omarchy's own packages, then the setup steps of Omarchy's
# installer, then one user as the installer makes them.
set -euo pipefail
export LANG=C.UTF-8
here=$(dirname "$(readlink -f "$0")")

retry() { local n; for n in 1 2 3; do "$@" && return 0; echo "retry $n: $*"; sleep 10; done; "$@"; }

retry pacman -Syu --noconfirm
retry pacman -S --noconfirm --needed --ask 4 omarchy omarchy-settings
# from here on, the package's own channel files
cp /usr/share/omarchy/default/pacman/pacman-stable.conf /etc/pacman.conf
cp /usr/share/omarchy/default/pacman/mirrorlist-stable /etc/pacman.d/mirrorlist
sed -i 's/^\[options\]/[options]\nDisableSandbox/' /etc/pacman.conf

grep -v '^[[:space:]]*#' /usr/share/omarchy/install/omarchy-base.packages | grep . >/root/base.packages
grep -vxF -f "$here/leave-out.packages" /root/base.packages >/root/wanted.packages
echo "packages: $(wc -l </root/wanted.packages) of $(wc -l </root/base.packages) (left out: $(tr '\n' ' ' <"$here/leave-out.packages"))"
# in batches, the download cache emptied after each: the host's disk is small
while mapfile -t -n 25 batch && ((${#batch[@]})); do
  retry pacman -S --noconfirm --needed --ask 4 "${batch[@]}"
  pacman -Scc --noconfirm >/dev/null
  echo "installed up to ${batch[-1]}; used $(df -h --output=used / | tail -n 1)"
done </root/wanted.packages

export OMARCHY_PATH=/usr/share/omarchy OMARCHY_INSTALL=/usr/share/omarchy/install OMARCHY_SETUP_CONTEXT=iso-chroot
export PATH=$OMARCHY_PATH/bin:$PATH
ufw allow 22/tcp >/dev/null   # the test's own way in: a real Omarchy lets nothing in
: >/root/setup.skipped
for step in config/theme-system config/browser-policy config/increase-lockout-limit config/lockscreen-pam \
            config/ssh-command-path config/ssh-keepalive config/locale config/enable-services config/firewall \
            login/greetd; do
  echo "== setup: $step"
  bash -eE -c 'source "$1"' bash "$OMARCHY_INSTALL/$step.sh" </dev/null || echo "$step" >>/root/setup.skipped
done

useradd -m -G wheel,video,input,render -s /bin/bash test
echo 'test:test' | chpasswd
echo '%wheel ALL=(ALL:ALL) ALL' >/etc/sudoers.d/wheel   # with a password, as a real install
install -d -m 700 -o test -g test /home/test/.ssh
install -m 600 -o test -g test /root/.ssh/authorized_keys /home/test/.ssh/authorized_keys
runuser -l test -c "OMARCHY_PATH=$OMARCHY_PATH OMARCHY_INSTALL=$OMARCHY_INSTALL OMARCHY_SETUP_CONTEXT=iso-chroot \
  PATH=$OMARCHY_PATH/bin:/usr/local/bin:/usr/bin omarchy-provision-user --first-install" </dev/null \
  || echo provision-user >>/root/setup.skipped
omarchy-system-login test --autologin
systemctl enable greetd

# the kernel the packages brought is the one the machine starts with
kernel=$(ls -t /usr/lib/modules | head -n 1)
cp "/usr/lib/modules/$kernel/vmlinuz" /boot/clean-vmlinuz
mkinitcpio -c /etc/mkinitcpio-clean.conf -k "$kernel" -g /boot/clean-initramfs.img
echo "skipped setup steps: $(tr '\n' ' ' </root/setup.skipped)"
pacman -Q omarchy omarchy-settings quickshell hyprland linux-omarchy
