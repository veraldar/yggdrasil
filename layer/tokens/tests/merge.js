// Runs Omarchy's real sync code from Main.qml: the folder scan, the parse and the merge.
// usage: node merge.js <Main.qml> <sync folder> <this computer's record.json>
const fs = require("fs"), { execFileSync } = require("child_process")
const [qml, folder, recordFile] = process.argv.slice(2)
const source = fs.readFileSync(qml, "utf8")
const names = ["safeDeviceId", "cloneValue", "numberValue", "dateString", "recentDateStrings", "emptyTokenBucket",
  "combineNumber", "combineObjectNumbers", "aggregateSnapshots", "providerSnapshot", "parseSyncScanOutput"]
const code = names.map(name => {
  const found = source.match(new RegExp("\\n  function " + name + "\\([^]*?\\n  }\\n"))
  if (!found) throw new Error("Main.qml has no function " + name)
  return found[0]
}).join("\n")
const script = JSON.parse(source.match(/var script = ("dir=\$0.*")\n/)[1])

const omarchy = new Function(
  "var Quickshell={env:()=>''}, root={}, aggregateData=null, syncStatusText='', syncRevision=0;" + code +
  "return {providerSnapshot, scan: text => { parseSyncScanOutput(text); return aggregateData }}")()

// This computer's own snapshot, made by Omarchy's code from its record, beside the layer's files.
const record = JSON.parse(fs.readFileSync(recordFile, "utf8"))
fs.writeFileSync(folder + "/this-computer.json", JSON.stringify({ schemaVersion: 1, deviceId: "this-computer",
  updatedAt: new Date().toISOString(), providers: { [record.id]: omarchy.providerSnapshot(record) } }, null, 2) + "\n")
process.stdout.write(JSON.stringify(omarchy.scan(execFileSync("bash", ["-c", script, folder], { encoding: "utf8" }))))
