import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Yggdrasil's roots: the bar mark and the panel under it. Read-only: it reads
// the layer's snapshot file (and the brand mark's SVG) and opens links.
Panel {
  id: root
  moduleName: "yggdrasil.roots"
  ipcTarget: "yggdrasil.roots"
  manageIpc: false

  // Read both so every text follows a change of language.
  readonly property var tr: {
    var reload = strings.strings, language = Commons.I18n.language
    return {
      t: function(key) { return strings.t(key) },
      tn: function(key, n) { return strings.tn(key, n) },
      num: function(value, decimals) { return Commons.I18n.formatNumber(value, decimals) }
    }
  }

  readonly property string mode: Model.mode(snapshot.parsed, snapshot.now)
  readonly property var mark: Model.bar(snapshot.parsed, snapshot.now)
  readonly property color amber: Model.amber(String(Commons.Color.warning), String(Commons.Color.background))

  readonly property var snapshotData: snapshot

  function openUrl(url) {
    // An argument list, never a shell; only http(s) links get this far.
    if (Model.safeUrl(url) !== "") Quickshell.execDetached(["omarchy-launch-browser", url])
  }

  function openHomeMain() {
    var doc = snapshot.parsed.doc
    var home = doc ? doc.roots.filter(function(r) { return r.home })[0] : null
    if (home) openUrl(home.mainUrl || home.url)
  }

  function refresh() { snapshot.reread() }

  // Every monitor's bar has its own copy; one of them answers the IPC.
  function refreshAll() {
    var items = bar && typeof bar.moduleWidgets === "function" ? bar.moduleWidgets(moduleName) : []
    if (items.length === 0) items = [root]
    for (var i = 0; i < items.length; i++)
      if (items[i] && typeof items[i].refresh === "function") items[i].refresh()
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  Snapshot {
    id: snapshot
    path: Model.snapshotPath(root.setting("snapshotPath", ""), Quickshell.env("XDG_STATE_HOME"), Quickshell.env("HOME"))
    ticking: root.opened
  }

  WatchedFile {
    id: markFile
    path: Model.homeFile(root.setting("markPath", ""), Quickshell.env("HOME"))
  }

  ShellIpc {
    target: root.ipcTarget

    function open(): void { root.open() }
    function close(): void { root.close() }
    function show(): void { root.open() }
    function hide(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): void { root.refreshAll() }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    labelVisible: false
    hasVisualContent: true
    dimmed: root.mark.dim
    fixedWidth: vertical ? -1 : Math.ceil(face.implicitWidth + Style.spaceReal(7) * 2)
    fixedHeight: vertical ? Math.ceil(face.implicitHeight + Style.spaceReal(5) * 2) : -1
    tooltipText: Model.tooltip(snapshot.parsed, snapshot.now, root.tr)

    onPressed: function(b) {
      if (b === Qt.RightButton) root.openHomeMain()
      else if (b === Qt.MiddleButton) root.refreshAll()
      else root.toggle()
    }

    Grid {
      id: face
      anchors.centerIn: parent
      columns: button.vertical ? 1 : 3
      spacing: Style.space(5)
      horizontalItemAlignment: Grid.AlignHCenter
      verticalItemAlignment: Grid.AlignVCenter

      Item {
        implicitWidth: brand.visible ? Style.bar.iconSize : fallback.implicitWidth
        implicitHeight: brand.visible ? Style.bar.iconSize : fallback.implicitHeight

        Image {
          id: brand
          anchors.fill: parent
          source: Model.svgUrl(markFile.text, String(button.foreground))
          sourceSize.width: Style.bar.iconSize * 3
          sourceSize.height: Style.bar.iconSize * 3
          fillMode: Image.PreserveAspectFit
          visible: status === Image.Ready
        }

        Text {
          id: fallback
          anchors.centerIn: parent
          visible: !brand.visible
          textFormat: Text.PlainText
          text: strings.t("bar.fallback")
          color: button.foreground
          font.family: button.fontFamily
          font.pixelSize: Style.font.body
        }
      }

      Text {
        textFormat: Text.PlainText
        text: button.vertical ? root.mark.text.split(" · ")[0].replace(" v", "\nv") : root.mark.text
        horizontalAlignment: Text.AlignHCenter
        color: root.mark.warn ? root.amber : button.foreground
        font.family: button.fontFamily
        font.pixelSize: button.vertical ? Style.font.caption : Style.font.body
      }

      Rectangle {
        visible: root.mark.dot
        implicitWidth: Style.space(6)
        implicitHeight: Style.space(6)
        radius: width / 2
        color: root.amber
      }
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(380))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)

    content: Content { host: root }
  }
}
