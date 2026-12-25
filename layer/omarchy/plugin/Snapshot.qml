import QtQuick
import qs.Commons
import "Model.js" as Model

// The snapshot file, watched. The service replaces it by rename; WatchedFile
// watches the path, so each new file is read. `parsed` changes on every write,
// `now` moves when the data goes stale (and each second while `ticking`).
QtObject {
  id: root

  property string path: ""
  property bool ticking: false
  property double now: Date.now()

  readonly property var parsed: Model.parse(file.text)
  readonly property bool fresh: parsed.status === "ok" && !Model.isStale(parsed.doc, now)

  function reread() {
    file.reread()
    now = Date.now()
  }

  onParsedChanged: {
    now = Date.now()
    if (parsed.status === "ok" && !Model.isStale(parsed.doc, now)) {
      // One shot: only a service that stops writing lets it fire.
      staleTimer.interval = Model.staleIn(parsed.doc, now) + 100
      staleTimer.restart()
    } else {
      staleTimer.stop()
    }
  }

  onTickingChanged: if (ticking) now = Date.now()

  readonly property WatchedFile file: WatchedFile { path: root.path }

  readonly property Timer staleTimer: Timer {
    onTriggered: root.now = Date.now()
  }

  // The watch does not wake for a folder that did not exist yet (first boot, a
  // reinstall). Without fresh data, look again every 5 s; with it, never.
  readonly property Timer retry: Timer {
    interval: 5000
    repeat: true
    running: !root.fresh
    onTriggered: root.reread()
  }

  readonly property Timer tick: Timer {
    interval: 1000
    repeat: true
    running: root.ticking
    onTriggered: root.now = Date.now()
  }
}
