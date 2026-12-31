import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "Tree.js" as Tree

// The open panel: the tree, the pill, the roots by computer, the footer.
PanelKeyCatcher {
  id: root

  required property var host

  readonly property var parsed: host.snapshotData.parsed
  readonly property double now: host.snapshotData.now
  readonly property string mode: host.mode
  readonly property var doc: parsed.doc
  readonly property var tr: host.tr
  readonly property bool listShown: mode === "ok" || mode === "stale"

  readonly property color ink: Commons.Color.popups.text
  readonly property color dim: Util.alpha(ink, 0.66)
  readonly property color accent: Commons.Color.accent
  readonly property color amber: host.amber

  // Rows are rebuilt only when what they list changes, not on every write.
  readonly property string groupsText: listShown ? JSON.stringify(Model.groups(doc)) : "[]"
  readonly property var groups: JSON.parse(groupsText)
  readonly property var ids: Model.order(groups)

  property string cursorId: ""
  property string expandedId: ""
  property Item cursorItem: null
  property bool entered: false

  implicitHeight: body.implicitHeight + (footer.visible ? footer.implicitHeight + Style.space(10) : 0)
  anchors.fill: parent

  function reset() {
    cursorId = ids.length > 0 ? ids[0] : ""
    expandedId = ""
    flick.contentY = 0
  }

  function select(id) {
    cursorId = id
    Qt.callLater(reveal)
  }

  // Scrolls the cursor's row into view; the first row brings the tree back.
  function reveal() {
    if (!cursorItem) return
    var max = Math.max(0, flick.contentHeight - flick.height)
    var top = cursorItem.mapToItem(body, 0, 0).y
    var bottom = top + cursorItem.height
    var y = flick.contentY
    if (cursorId === ids[0]) y = 0
    else if (bottom > y + flick.height) y = Math.min(top, bottom - flick.height)
    else if (top < y) y = top
    flick.contentY = Math.max(0, Math.min(max, y))
  }

  function toggleDetails(id) {
    expandedId = expandedId === id ? "" : id
    Qt.callLater(reveal)
  }

  function openRoot(id) {
    for (var i = 0; i < doc.roots.length; i++)
      if (doc.roots[i].id === id) return host.openUrl(Model.rootUrl(doc.roots[i]))
  }

  onIdsChanged: if (ids.indexOf(cursorId) < 0) cursorId = ids.length > 0 ? ids[0] : ""
  Component.onCompleted: reset()

  Connections {
    target: root.host
    function onOpenedChanged() { if (root.host.opened) root.reset() }
  }

  onMoveRequested: function(dx, dy) { if (dy !== 0 && listShown) select(Model.move(ids, cursorId, dy)) }
  // Enter sends both signals, Space only the second.
  onReturnRequested: {
    entered = true
    if (listShown) openRoot(cursorId)
  }
  onActivateRequested: {
    if (!entered && listShown && cursorId !== "") toggleDetails(cursorId)
    entered = false
  }
  onCloseRequested: host.close()
  onTabRequested: function(direction) { host.switchPanel(direction) }
  onTextKey: function(key) {
    if (key === "r" || key === "R") host.refreshAll()
    else if (listShown) select(Model.pick(ids, key, cursorId))
  }

  component Label: Text {
    textFormat: Text.PlainText
    color: root.ink
    font.family: Style.font.family
    font.pixelSize: Style.font.body
  }

  component Dot: Rectangle {
    implicitWidth: Style.space(7)
    implicitHeight: Style.space(7)
    radius: width / 2
  }

  component Link: Button {
    required property string url
    visible: url !== ""
    bordered: true
    foreground: root.ink
    fontSize: Style.font.bodySmall
    onClicked: root.host.openUrl(url)
  }

  PointerMoveGate { id: pointer }

  Flickable {
    id: flick
    anchors.left: parent.left
    anchors.right: parent.right
    anchors.top: parent.top
    anchors.bottom: footer.visible ? footer.top : parent.bottom
    anchors.bottomMargin: footer.visible ? Style.space(10) : 0
    contentWidth: width
    contentHeight: body.implicitHeight
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    interactive: contentHeight > height

    Column {
      id: body
      width: flick.width
      spacing: Style.space(8)

      Rectangle {
        width: parent.width
        height: Math.round(width * Tree.VIEW_H / Tree.VIEW_W) + Style.space(8)
        color: Util.alpha(root.ink, 0.035)
        radius: Style.cornerRadius

        Image {
          anchors.fill: parent
          anchors.margins: Style.space(4)
          source: "data:image/svg+xml;utf8," + encodeURIComponent(Tree.svg(String(Util.mix(Commons.Color.popups.background, root.accent, 0.62))))
          sourceSize.width: width * 2
          fillMode: Image.PreserveAspectFit
          opacity: root.mode === "ok" ? 1 : 0.5
        }
      }

      Rectangle {
        visible: root.listShown
        anchors.right: parent.right
        width: Math.ceil(pillRow.implicitWidth) + Style.space(16)
        height: Math.ceil(pillRow.implicitHeight) + Style.space(8)
        radius: Style.cornerRadius
        color: "transparent"
        border.width: 1
        border.color: root.mode === "stale" ? root.amber : Util.alpha(root.ink, 0.25)

        Row {
          id: pillRow
          anchors.centerIn: parent
          spacing: Style.space(6)

          Dot {
            anchors.verticalCenter: parent.verticalCenter
            color: root.mode === "stale" ? root.amber
              : (root.listShown && root.doc.counts.working > 0 ? root.accent : Util.alpha(root.ink, 0.35))
          }

          Label {
            text: root.listShown ? Model.pill(root.doc, root.now, new Date(root.doc.at).toLocaleString(Qt.locale(Commons.I18n.formatLocale), "d MMM HH:mm"), root.tr) : ""
            font.pixelSize: Style.font.bodySmall
          }
        }
      }

      Label {
        visible: text !== ""
        width: parent.width
        wrapMode: Text.WordWrap
        horizontalAlignment: Text.AlignHCenter
        topPadding: Style.space(6)
        bottomPadding: Style.space(6)
        text: {
          if (root.mode === "nodata") return root.tr.t("msg.nodata")
          if (root.mode === "mismatch") return Model.fill(root.tr.t("msg.mismatch"), Model.CONTRACT, root.parsed.contract)
          if (root.mode === "paused") return Model.fill(root.tr.t("msg.paused"), root.doc.health.pausedNote || root.tr.t("msg.paused.why"))
          return root.ids.length === 0 ? root.tr.t("msg.noroots") : ""
        }
      }

      Column {
        width: parent.width
        spacing: Style.space(10)
        opacity: root.mode === "stale" ? 0.45 : 1

        Repeater {
          model: root.groups

          Column {
            id: group
            required property var modelData
            width: parent.width
            spacing: Style.space(4)

            Item {
              width: parent.width
              height: groupName.implicitHeight

              Label {
                id: groupName
                anchors.left: parent.left
                width: Math.min(implicitWidth, parent.width - groupHardware.implicitWidth - Style.space(8))
                elide: Text.ElideRight
                text: Model.computerName(group.modelData.computer, root.tr).toUpperCase()
                font.pixelSize: Style.font.caption
                font.bold: true
                font.letterSpacing: 1
                color: root.dim
              }

              Label {
                id: groupHardware
                anchors.right: parent.right
                text: Model.hardware(group.modelData.computer, root.tr)
                font.pixelSize: Style.font.caption
                color: root.dim
              }
            }

            Repeater {
              model: group.modelData.roots

              CursorSurface {
                id: row

                required property var modelData
                readonly property bool current: root.cursorId === modelData.id
                readonly property bool expanded: root.expandedId === modelData.id
                readonly property bool asking: Model.asks(modelData)

                width: parent.width
                height: rowColumn.implicitHeight + Style.space(12)
                foreground: root.ink
                accent: root.accent
                bordered: true
                hasCursor: current

                onCurrentChanged: if (current) root.cursorItem = row
                Component.onCompleted: if (current) root.cursorItem = row

                Rectangle {
                  anchors.left: parent.left
                  anchors.top: parent.top
                  anchors.bottom: parent.bottom
                  width: Style.space(3)
                  color: row.asking ? root.amber : Util.alpha(row.modelData.off ? root.ink : root.accent, 0.5)
                }

                Column {
                  id: rowColumn
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  anchors.leftMargin: Style.space(12)
                  anchors.rightMargin: Style.space(10)
                  spacing: Style.space(3)

                  Item {
                    width: parent.width
                    height: head.implicitHeight + summary.implicitHeight + Style.space(3)
                    // A root that is off is greyed; its opened details stay readable.
                    opacity: row.modelData.off ? 0.55 : 1

                    Item {
                      id: head
                      width: parent.width
                      implicitHeight: name.implicitHeight

                      Label {
                        id: name
                        anchors.left: parent.left
                        width: Math.min(implicitWidth, parent.width - word.implicitWidth - sign.implicitWidth - Style.space(34))
                        elide: Text.ElideRight
                        text: row.modelData.name
                        font.pixelSize: Style.font.subtitle
                        font.bold: true
                      }

                      Dot {
                        visible: row.asking
                        anchors.left: name.right
                        anchors.leftMargin: Style.space(7)
                        anchors.verticalCenter: name.verticalCenter
                        color: root.amber
                      }

                      Label {
                        id: word
                        anchors.right: sign.left
                        anchors.rightMargin: Style.space(10)
                        anchors.baseline: name.baseline
                        text: Model.stateWord(row.modelData, root.tr)
                        font.pixelSize: Style.font.bodySmall
                        color: row.asking ? root.amber : root.dim
                      }

                      Label {
                        id: sign
                        anchors.right: parent.right
                        anchors.baseline: name.baseline
                        width: Style.space(8)
                        horizontalAlignment: Text.AlignRight
                        text: row.expanded ? "−" : "+"
                        color: root.dim
                      }
                    }

                    Label {
                      id: summary
                      anchors.top: head.bottom
                      anchors.topMargin: Style.space(3)
                      width: parent.width
                      elide: Text.ElideRight
                      wrapMode: row.expanded ? Text.Wrap : Text.NoWrap
                      text: Model.line(row.modelData, root.now, root.tr)
                      font.pixelSize: Style.font.bodySmall
                      color: root.dim
                    }

                    MouseArea {
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onPositionChanged: function(mouse) { if (pointer.moved(this, mouse)) root.cursorId = row.modelData.id }
                      onClicked: {
                        root.cursorId = row.modelData.id
                        root.toggleDetails(row.modelData.id)
                      }
                    }
                  }

                  Column {
                    visible: row.expanded
                    width: parent.width
                    spacing: Style.space(3)
                    topPadding: Style.space(4)

                    Repeater {
                      model: row.expanded ? Model.details(row.modelData, group.modelData.computer, root.now, root.tr) : []

                      Item {
                        required property var modelData
                        width: parent.width
                        height: value.implicitHeight

                        Label {
                          text: parent.modelData.label
                          font.pixelSize: Style.font.bodySmall
                          color: root.dim
                        }

                        Label {
                          id: value
                          x: Style.space(90)
                          width: parent.width - x
                          wrapMode: Text.Wrap
                          text: parent.modelData.value
                          font.pixelSize: Style.font.bodySmall
                        }
                      }
                    }

                    Link {
                      url: Model.rootUrl(row.modelData)
                      text: Model.fill(root.tr.t("detail.open"), row.modelData.name) + " ↗"
                      width: Math.min(implicitWidth, parent.width)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  Column {
    id: footer
    visible: !!root.doc
    anchors.left: parent.left
    anchors.right: parent.right
    anchors.bottom: parent.bottom
    spacing: Style.space(6)

    PanelSeparator { foreground: root.ink }

    Label {
      width: parent.width
      wrapMode: Text.WordWrap
      text: footer.visible ? Model.tokenLine(root.doc, root.now, root.tr) : ""
      font.pixelSize: Style.font.bodySmall
    }

    Row {
      id: healthRow
      spacing: Style.space(6)

      readonly property var health: footer.visible ? Model.healthLine(root.doc, root.now, root.tr) : ({ text: "", good: false })

      Dot {
        anchors.verticalCenter: parent.verticalCenter
        color: healthRow.health.good ? root.accent : root.amber
      }

      Label {
        text: healthRow.health.text
        font.pixelSize: Style.font.bodySmall
        color: root.dim
      }
    }

    Row {
      anchors.right: parent.right
      spacing: Style.space(6)

      Link {
        url: footer.visible ? root.doc.links.page : ""
        text: root.tr.t("foot.page") + " ↗"
      }

      Link {
        url: footer.visible ? root.doc.links.trunk : ""
        text: root.tr.t("foot.trunk") + " ↗"
      }
    }
  }
}
