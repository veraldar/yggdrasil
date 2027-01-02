# A stranger's walk on a clean Omarchy

A disposable computer with Omarchy and a root installed the way a stranger installs one, and one script that
walks the layer through it: install, checks, bar, panel, menu, `/layer`, a question, the root stopped, a restart,
update, rollback, uninstall byte for byte, no root at all, the root uninstalled under the layer.

Needs Docker and `/dev/kvm` (no root rights, no QEMU on the host), and for the pictures' reading `magick` and
`tesseract`. Disk: about 8 GB; nothing runs with less than 15 GB free. It is a heavy job: run it through
`scripts/heavy.sh`.

    python3 layer/tests/clean/build.py                 # once; --from root|omarchy|boot makes a stage again
    python3 layer/tests/clean/walk.py layer            # the source tree as it is
    python3 layer/tests/clean/walk.py <package folder or URL> --env NAME={url}
    python3 layer/tests/clean/build.py --remove        # images, disks and the key; pictures and logs stay

Pictures, logs and `report.md`: `~/.cache/layer-clean/results/<time>/`.
A walk starts from a thin copy of the made disk, so it costs a boot, not an install.

## What is real

- A KVM virtual machine: its own kernel (`linux-omarchy`), systemd, btrfs with zstd, restart, greetd's
  automatic sign-in, Hyprland under uwsm, the Omarchy shell.
- Omarchy's packages from its public stable channel, the list in `omarchy-base.packages`, the setup steps of its
  installer and `omarchy-provision-user`, one user with a password for `sudo`.
- The root: the public v1.2.2 `install.sh`, home network only, no trunk.

## What is not

- Not installed from the ISO: no installer screens, bootloader, disk encryption, snapshots or boot splash.
- The apps in `guest/leave-out.packages` are left out (disk). A hardware step of the installer is not run.
- Graphics are computed by the processor (no GPU); one screen of 1920 × 1080.
- The root is installed without the speech parts (`--skip voice,agent`).
- The model is `fake_model.py`: it answers "done", or asks a question when told to.
- Added for the test: ssh allowed through the firewall, a notification counter, the model server.
- During a walk the machine has no network (unless the package is a URL).

`--fake-app-door` puts a stand-in where the app's `/api/roots` is, only to see what lies behind a layer that
cannot read a v1.2.2 app. A walk that used it says so in its report and proves nothing about the sign-in.
