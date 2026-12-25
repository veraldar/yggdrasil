// The shell.qml of a test desktop (desk.py): a top bar with the widget in it,
// given the same narrow bar surface an installed plugin gets, and a "probe"
// IPC target that reads what the widget shows.
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui

ShellRoot {
  id: harness

  property var widget: null
  property var targets: []
  property var switched: []
  property string tooltip: ""

  PanelWindow {
    id: win
    screen: Quickshell.screens[0]
    anchors {
      top: @BAR@ !== "bottom"
      bottom: @BAR@ !== "top"
      left: @BAR@ !== "right"
      right: @BAR@ !== "left"
    }
    readonly property bool vertical: @BAR@ === "left" || @BAR@ === "right"
    implicitHeight: Style.bar.sizeHorizontal
    implicitWidth: Style.bar.sizeVertical
    color: Commons.Color.bar.background

    Item {
      id: host
      anchors.right: parent.right
      anchors.bottom: parent.bottom
      anchors.rightMargin: win.vertical ? 0 : 60
      anchors.bottomMargin: win.vertical ? 60 : 0
      width: harness.widget ? (win.vertical ? win.width : harness.widget.implicitWidth) : 0
      height: harness.widget ? (win.vertical ? harness.widget.implicitHeight : win.height) : 0
    }
  }

  PluginBarApi {
    id: api
    pluginId: "yggdrasil.roots"
    moduleName: "yggdrasil.roots"
    foreground: Commons.Color.bar.text
    barForeground: Commons.Color.bar.text
    background: Commons.Color.bar.background
    urgent: Commons.Color.bar.active
    fontFamily: Style.font.family
    position: @BAR@
    vertical: win.vertical
    barSize: vertical ? Style.bar.sizeVertical : Style.bar.sizeHorizontal
    clickTargets: harness.targets
    _registerClickTarget: function(t) { harness.targets = harness.targets.concat([t]) }
    _unregisterClickTarget: function(t) { harness.targets = harness.targets.filter(function(x) { return x !== t }) }
    _showTooltip: function(t, text) { harness.tooltip = text }
    _targetBelongsToWindow: function() { return true }
    _requestPopout: function(owner) { api.activePopout = owner }
    _releasePopout: function() { api.activePopout = null }
    _switchPanelFrom: function(owner, direction) { harness.switched = harness.switched.concat([direction]); return true }
    _moduleWidgets: function() { return [harness.widget] }
  }

  Component.onCompleted: {
    var component = Qt.createComponent(@PLUGIN@)
    if (component.status !== Component.Ready) return console.log("HARNESS_ERROR " + component.errorString())
    harness.widget = component.createObject(host, { bar: api, settings: @SETTINGS@ })
    if (!harness.widget) return console.log("HARNESS_ERROR " + component.errorString())
    harness.widget.anchors.fill = host
    console.log("HARNESS_READY")
  }

  function content() {
    var data = widget.data
    for (var i = 0; i < data.length; i++)
      if (data[i] && data[i].loadedContent !== undefined) return data[i].loadedContent
    return null
  }

  // Every Text below an item, hidden ones too.
  function collect(item, out) {
    if (!item) return out
    if (item.textFormat !== undefined && item.text !== undefined) {
      var at = item.mapToItem(null, item.width / 2, item.height / 2)
      out.push({ text: String(item.text), plain: item.textFormat === Text.PlainText, visible: item.visible,
                 x: Math.round(at.x), y: Math.round(at.y) })
    }
    var children = item.children
    if (children) for (var i = 0; i < children.length; i++) collect(children[i], out)
    return out
  }

  IpcHandler {
    target: "probe"

    function state(): string {
      var c = harness.content()
      var flick = null
      if (c) for (var i = 0; i < c.children.length; i++)
        if (c.children[i].contentY !== undefined) flick = c.children[i]
      var at = harness.widget.mapToItem(null, 0, 0)
      return JSON.stringify({
        opened: harness.widget.opened,
        focused: !!c && c.activeFocus,
        mode: harness.widget.mode,
        bar: harness.widget.mark,
        amber: String(harness.widget.amber),
        cursor: c ? c.cursorId : "",
        expanded: c ? c.expandedId : "",
        ids: c ? c.ids : [],
        contentY: flick ? Math.round(flick.contentY) : 0,
        contentHeight: flick ? Math.round(flick.contentHeight) : 0,
        height: flick ? Math.round(flick.height) : 0,
        switched: harness.switched,
        tooltip: harness.tooltip,
        widget: { x: Math.round(at.x), y: Math.round(at.y), width: harness.widget.width, height: harness.widget.height }
      })
    }

    function texts(): string {
      return JSON.stringify(harness.collect(harness.content(), harness.collect(harness.widget, [])))
    }
  }
}
