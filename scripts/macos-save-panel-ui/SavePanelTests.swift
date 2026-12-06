import AppKit
import XCTest

final class SavePanelTests: XCTestCase {
    @MainActor
    func testNativeSavePanel() throws {
        let app = XCUIApplication(url: URL(fileURLWithPath: appBundlePath))
        // XCUITest runs inside a sandbox on hosted macOS runners.  /private/tmp
        // is readable but not writable there, while the runner's own temporary
        // directory is.  Node receives this path in the "ready" event and
        // writes the numbered command files into it.
        let root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("formnaro-save-panel", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        logResponse(["state": "ready", "directory": root.path])

        var requestNumber = 1
        let deadline = Date().addingTimeInterval(600)
        while Date() < deadline {
            let request = root.appendingPathComponent("request-\(requestNumber).json")
            guard FileManager.default.fileExists(atPath: request.path) else {
                Thread.sleep(forTimeInterval: 0.15)
                continue
            }
            let data = try Data(contentsOf: request)
            let command = try JSONDecoder().decode(Command.self, from: data)
            if command.action == "quit" { return }
            if app.state != .runningForeground { app.activate() }

            let labels: [String: [String]] = [
                "save": ["Save", "Sichern"],
                "keep": ["Cancel", "Abbrechen"],
                "replace": ["Replace", "Ersetzen"]
            ]
            let names = try XCTUnwrap(labels[command.action])
            var result: [String: String] = [:]
            if let button = findButton(labels: names, keepingOverwriteDialog: command.action == "keep") {
                if command.screenshot {
                    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                    attachment.name = "Native Save Panel"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
                result["button"] = button.label
                button.click()
            } else {
                result["error"] = "Could not click \(names) in the native panel"
                result["accessibilityTree"] = app.debugDescription
            }
            result["request"] = String(requestNumber)
            logResponse(result)
            requestNumber += 1
        }
        XCTFail("No shutdown message from the runtime test")
    }

    /// The save panel may be exposed through the application under test or
    /// through AppKit's out-of-process panel service.  Try both, and prefer a
    /// hittable element.  The overwrite confirmation is a sheet on top of the
    /// save panel, so its buttons are checked last for the "keep" action.
    @MainActor
    private func findButton(labels: [String], keepingOverwriteDialog: Bool) -> XCUIElement? {
        let predicate = NSPredicate(format: "label IN %@", labels)
        var applications = [XCUIApplication(url: URL(fileURLWithPath: appBundlePath))]
        if NSRunningApplication.runningApplications(
            withBundleIdentifier: "com.apple.appkit.xpc.openAndSavePanelService"
        ).first != nil {
            applications.append(XCUIApplication(
                bundleIdentifier: "com.apple.appkit.xpc.openAndSavePanelService"
            ))
        }
        for application in applications {
            let matches = application.buttons.matching(predicate)
            if keepingOverwriteDialog {
                _ = application.buttons.matching(
                    NSPredicate(format: "label IN %@", ["Replace", "Ersetzen"])
                ).firstMatch.waitForExistence(timeout: 7)
            }
            let ordered = matches.allElementsBoundByIndex
            if let hittable = (keepingOverwriteDialog ? ordered.reversed() : ordered).first(where: { $0.isHittable }) {
                return hittable
            }
            if matches.firstMatch.waitForExistence(timeout: 7) {
                return matches.firstMatch
            }
        }
        return nil
    }

    private func logResponse(_ response: [String: String]) {
        guard let data = try? JSONEncoder().encode(response) else { return }
        FileHandle.standardError.write(Data(("FORMNARO_UI " + String(decoding: data, as: UTF8.self) + "\n").utf8))
    }
}

private struct Command: Decodable {
    let action: String
    let screenshot: Bool
}
