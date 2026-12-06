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
            .appendingPathComponent("formnaro-save-panel-\(ProcessInfo.processInfo.processIdentifier)", isDirectory: true)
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
                "save": ["Save", "Sichern", "Speichern"],
                "open": ["Open", "Öffnen"],
                "keep": ["Cancel", "Abbrechen"],
                "replace": ["Replace", "Ersetzen"]
            ]
            let names = try XCTUnwrap(labels[command.action])
            var result: [String: String] = [:]
            if command.action == "keep" || command.action == "replace" {
                // The overwrite confirmation is a nested sheet.  Its buttons
                // are action-button-1 (Replace) and action-button-2 (Cancel);
                // labels are not reliable on the hosted runner.
                Thread.sleep(forTimeInterval: 2.0)
                if app.sheets.count > 1 {
                    let alert = app.sheets.element(boundBy: 1)
                    let target = command.action == "keep"
                        ? alert.buttons["action-button-2"]
                        : alert.buttons["action-button-1"]
                    if target.exists {
                        result["alertButton"] = target.identifier
                        target.click()
                    } else {
                        let count = alert.buttons.count
                        if count > 0 {
                            let fallback = command.action == "keep" ? count - 1 : 0
                            result["alertButton"] = alert.buttons.element(boundBy: fallback).identifier
                            alert.buttons.element(boundBy: fallback).click()
                        } else {
                            app.typeKey(command.action == "keep" ? XCUIKeyboardKey.escape : XCUIKeyboardKey.return,
                                        modifierFlags: [])
                            result["key"] = command.action
                        }
                    }
                } else {
                    app.typeKey(command.action == "keep" ? XCUIKeyboardKey.escape : XCUIKeyboardKey.return,
                                modifierFlags: [])
                    result["key"] = command.action
                }
                result["request"] = String(requestNumber)
                logResponse(result)
                requestNumber += 1
                continue
            }
            if command.action == "open", let target = command.path {
                navigate(to: target, app: app)
            } else if let directory = command.directory {
                navigate(to: directory, app: app)
            }
            if command.action == "save", let name = command.name {
                enterName(name, app: app)
            }
            if let button = findButton(app: app, labels: names, keepingOverwriteDialog: command.action == "keep") {
                if command.screenshot {
                    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                    attachment.name = "Native Save Panel"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
                result["button"] = button.label
                result["identifier"] = button.identifier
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

    /// The save panel is a sheet with the stable identifier "save-panel"; its
    /// default button is "OKButton".  Querying the whole application also
    /// finds the Touch Bar "Save" button and fails with multiple matches, so
    /// keep the save/cancel lookup inside the sheet.  The overwrite
    /// confirmation is a separate sheet/alert on top and is looked up in the
    /// application scope.
    /// The AppKit driver can set directoryURL, but the visible save panel can
    /// keep the previous folder (for example ~/Documents).  Use the standard
    /// macOS "Go to Folder" shortcut so the visible panel and the returned URL
    /// both point at the requested destination.
    @MainActor
    private func navigate(to directory: String, app: XCUIApplication) {
        app.typeKey("g", modifierFlags: [.command, .shift])
        Thread.sleep(forTimeInterval: 1.5)
        app.typeKey("a", modifierFlags: .command)
        app.typeText(directory)
        Thread.sleep(forTimeInterval: 0.5)
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        Thread.sleep(forTimeInterval: 1.5)
    }

    /// Commit the filename through the panel's field editor.  Setting
    /// nameFieldStringValue through AppKit updates the model, but the visible
    /// field editor can still contain the previous suggestion; clicking OK
    /// would then save that stale name.
    @MainActor
    private func enterName(_ name: String, app: XCUIApplication) {
        let identified = app.sheets.matching(identifier: "save-panel").firstMatch
        let sheet = identified.exists ? identified : app.sheets.firstMatch
        let field = sheet.textFields["saveAsEdit"].exists
            ? sheet.textFields["saveAsEdit"]
            : sheet.textFields.firstMatch
        guard field.waitForExistence(timeout: 10) else { return }
        field.click()
        field.typeKey("a", modifierFlags: .command)
        field.typeText(name)
    }

    @MainActor
    private func findButton(app: XCUIApplication, labels: [String], keepingOverwriteDialog: Bool) -> XCUIElement? {
        if keepingOverwriteDialog {
            guard firstExisting(scope: app, labels: ["Replace", "Ersetzen"], timeout: 45) != nil else {
                return nil
            }
            return firstExisting(scope: app, labels: labels, timeout: 15)
        }
        let identified = app.sheets.matching(identifier: "save-panel").firstMatch
        let sheet = identified.exists ? identified : app.sheets.firstMatch
        if let button = firstExisting(scope: sheet, labels: labels, timeout: 45) {
            return button
        }
        return firstExisting(scope: app, labels: labels, timeout: 5)
    }

    @MainActor
    private func firstExisting(scope: XCUIElement, labels: [String], timeout: TimeInterval) -> XCUIElement? {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            for label in labels {
                let element = scope.buttons[label]
                if element.exists && element.isHittable { return element }
            }
            Thread.sleep(forTimeInterval: 0.5)
        } while Date() < deadline
        for label in labels {
            let element = scope.buttons[label]
            if element.exists { return element }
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
    let name: String?
    let directory: String?
    let path: String?
}
