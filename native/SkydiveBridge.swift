// Only the explicit "send" mode may open or control the Skydive UI.
import AppKit
import ApplicationServices
import Foundation

func stop(_ reason: String) -> Never {
    print(reason)
    exit(2)
}
let mode = CommandLine.arguments.dropFirst().first
if mode == "check" {
    print(AXIsProcessTrusted() ? "ready" : "needs_accessibility")
    exit(0)
}
guard mode == "send", let task = readLine(), !task.isEmpty, task.utf16.count <= 800,
      !task.contains("\r"), task.hasPrefix("仅操作当前 Chrome 测试页") else { stop("invalid_task") }
guard AXIsProcessTrusted() else { stop("needs_accessibility") }
let bundle = "/Applications/ChatGPT.app/Contents/Resources/Skydive.app"
let identifier = "com.openai.sky.dive"
func run(_ path: String, _ args: [String]) -> Bool {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return false }
    p.waitUntilExit()
    return p.terminationStatus == 0
}
let requirement = #"=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and identifier "com.openai.sky.dive""#
guard run("/usr/bin/codesign", ["--verify", "-R", requirement, bundle]) else { stop("app_signature") }
guard run("/usr/bin/open", [bundle]) else { stop("app_unavailable") }
typealias Element = AXUIElement
func attr(_ el: Element, _ key: String) -> CFTypeRef? {
    var stored: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(el, key as CFString, &stored)
    return result == .success ? stored : nil
}
func string(_ el: Element, _ key: String) -> String { (attr(el,key) as? String) ?? "" }
func labels(_ el: Element) -> Set<String> {
    return Set(["AXDescription", "AXTitle", "AXPlaceholderValue"].map { string(el,$0) })
}
func descendants(_ root: Element) -> [Element] {
    var queue = [root], i = 0
    while i < queue.count && queue.count < 256 {
        queue.append(contentsOf: attr(queue[i], "AXChildren") as? [Element] ?? [])
        i += 1
    }
    return queue
}
func isEditor(_ el: Element) -> Bool {
    let names: Set<String> = ["Instructions","指令","说明","What should I do?","操作指令","输入指令"]
    return ["AXTextArea", "AXTextField"].contains(string(el,"AXRole")) && !names.isDisjoint(with: labels(el))
}
func checkIdle(_ elements: [Element]) {
    let busy: Set<String> = ["Working","Listening","Stop Skydive","Mute microphone","Stop listening","正在工作","正在聆听","停止 Skydive","停止聆听"]
    for el in elements where !labels(el).isDisjoint(with: busy) {
        if (attr(el,"AXEnabled") as? Bool) != false { stop("busy") }
    }
}
// Only observe activity indicators. Never read conversation history or task databases.
func isWorking(_ root: Element) -> Bool? {
    let stopTitles: Set<String> = ["Stop Skydive", "停止 Skydive", "停止使用 Skydive"]
    if let menu = attr(root,"AXMenuBar"), CFGetTypeID(menu) == AXUIElementGetTypeID() {
        if let item = descendants(menu as! Element).first(where: { stopTitles.contains(string($0,"AXTitle")) }),
           let enabled = attr(item, "AXEnabled") as? Bool { return enabled }
    }
    let windows = attr(root,"AXWindows") as? [Element] ?? []
    let activeNames = stopTitles.union(["Working","正在工作","正在执行"])
    for win in windows {
        if descendants(win).contains(where: { !labels($0).isDisjoint(with: activeNames) && (attr($0,"AXEnabled") as? Bool) != false }) { return true }
    }
    return windows.contains(where: { descendants($0).contains(where: isEditor) }) ? false : nil
}
func waitForIdle(_ root: Element, _ app: NSRunningApplication) -> Never {
    let seconds = Double(CommandLine.arguments.last ?? "") ?? 90
    let start = ProcessInfo.processInfo.systemUptime
    var running = false
    var quiet = 0
    while !app.isTerminated && ProcessInfo.processInfo.systemUptime - start < seconds {
        Thread.sleep(forTimeInterval: 0.22)
        let state = isWorking(root)
        if state == true { running = true }
        quiet = (running && state == false) ? quiet+1 : 0
        if quiet >= 4 { print("finished"); exit(0) }
        if !running && ProcessInfo.processInfo.systemUptime - start > 15 { break }
    }
    stop("unconfirmed")
}
for _ in 0..<50 {
    Thread.sleep(forTimeInterval: 0.12)
    let copies = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
    guard copies.count == 1, let app = copies.first, app.bundleURL?.path == bundle, app.isActive else { continue }
    let pid = app.processIdentifier
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 1)
    let windows = attr(root,"AXWindows") as? [Element] ?? []
    let candidates = windows.filter { ["Skydive Launcher","Skydive 启动器"].contains(string($0,"AXTitle")) }
    guard candidates.count == 1, let win = candidates.first else { continue }
    let nodes = descendants(win)
    checkIdle(nodes)
    if isWorking(root) == true { stop("busy") }
    var fields = nodes.filter(isEditor)
    // SwiftUI sometimes exposes only the focused control, outside AXChildren.
    if fields.isEmpty, let focus = attr(root, "AXFocusedUIElement"), CFGetTypeID(focus) == AXUIElementGetTypeID() {
        let el = focus as! Element
        if isEditor(el), let owningWindow = attr(el, "AXWindow"), CFEqual(owningWindow, win) { fields = [el] }
    }
    guard fields.count == 1, let field = fields.first else { continue }
    var owner: pid_t = 0
    guard AXUIElementGetPid(field, &owner) == .success, owner == pid,
          attr(field,"AXValue") as? String == "" else { stop("draft") }
    _ = AXUIElementSetAttributeValue(field, "AXFocused" as CFString, kCFBooleanTrue)
    Thread.sleep(forTimeInterval: 0.12)
    func focused() -> Bool {
        guard let focus = attr(root,"AXFocusedUIElement") else { return false }
        return !app.isTerminated && app.isActive && CFEqual(field,focus) &&
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }
    guard focused(), attr(field,"AXValue") as? String == "" else { stop("focus") }
    guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, task as CFString) == .success else { stop("write") }
    Thread.sleep(forTimeInterval: 0.2)
    checkIdle(descendants(win))
    guard focused(), attr(field,"AXValue") as? String == task,
          let down = CGEvent(keyboardEventSource:nil, virtualKey:36, keyDown:true),
          let up = CGEvent(keyboardEventSource:nil, virtualKey:36, keyDown:false) else { stop("verify_draft") }
    down.flags = []
    up.flags = []
    down.postToPid(pid)
    up.postToPid(pid)
    waitForIdle(root,app)
}
stop("no_editor")
