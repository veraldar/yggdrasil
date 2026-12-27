# rig-limits.sh — sourced by the rigs that stay up (skins, mods, the twin): they cannot take turns the way a gate does
# (scripts/heavy.sh), so all of them together share one memory limit and each unit has its own (R1227-9). Out of memory,
# systemd-oomd or the kernel takes a rig's unit, never the hub. A rig's unit peaked at 0.8G in December.
#   . "<repo>/sim/rig-limits.sh";  systemd-run --user "${RIG_LIMITS[@]}" …
RIG_LIMITS=(--slice=app-rigs.slice -p "MemoryMax=${RIG_UNIT_MEM:-2G}" -p MemorySwapMax=512M)
systemctl --user set-property --runtime app-rigs.slice "MemoryMax=${RIGS_MEM:-8G}" MemorySwapMax=2G 2>/dev/null || true
