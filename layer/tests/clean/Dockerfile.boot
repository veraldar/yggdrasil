# The first disk of the clean machine: a minimal Arch with Omarchy's kernel, ssh and network. Omarchy
# itself is installed later, inside the running machine (guest/omarchy.sh).
FROM archlinux:latest
RUN printf '%s\n' '[options]' 'Architecture = auto' 'SigLevel = Required DatabaseOptional' 'ParallelDownloads = 5' \
      'DisableSandbox' \
      '[omarchy]' 'SigLevel = Optional TrustAll' 'Server = https://pkgs.omarchy.org/stable/$arch' \
      '[core]' 'Include = /etc/pacman.d/mirrorlist' '[extra]' 'Include = /etc/pacman.d/mirrorlist' \
      '[multilib]' 'Include = /etc/pacman.d/mirrorlist' > /etc/pacman.conf \
 && echo 'Server = https://stable-mirror.omarchy.org/$repo/os/$arch' > /etc/pacman.d/mirrorlist \
 && pacman-key --init && pacman-key --populate archlinux \
 && pacman -Syy --noconfirm archlinux-keyring omarchy-keyring && pacman-key --populate omarchy \
 && sed -i '/^SigLevel = Optional TrustAll/d' /etc/pacman.conf
RUN pacman -Syuu --noconfirm \
 && pacman -S --noconfirm --needed base linux-omarchy mkinitcpio openssh sudo networkmanager btrfs-progs \
 && pacman -Scc --noconfirm
# its own small initramfs: virtio and btrfs, nothing detected from the build host
RUN printf '%s\n' 'MODULES=(virtio virtio_pci virtio_blk virtio_net virtio_gpu btrfs)' 'BINARIES=()' 'FILES=()' \
      'HOOKS=(base udev modconf block filesystems)' > /etc/mkinitcpio-clean.conf \
 && kernel=$(ls /usr/lib/modules | head -n 1) && mkdir -p /boot \
 && cp /usr/lib/modules/$kernel/vmlinuz /boot/clean-vmlinuz \
 && mkinitcpio -c /etc/mkinitcpio-clean.conf -k $kernel -g /boot/clean-initramfs.img
RUN systemctl enable sshd NetworkManager && systemctl mask NetworkManager-wait-online.service
