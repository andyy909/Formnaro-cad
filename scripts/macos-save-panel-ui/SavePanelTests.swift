import AppKit
import XCTest

final class SavePanelTests: XCTestCase {
    @MainActor
    func testNativeSavePanel() throws {
        let root = URL(fileURLWithPath: controlDirectory, isDirectory: true)
        let appPath = try String(contentsOf: root.appendingPathComponent("app.txt"), encoding: .utf8)
        let app = XCUIApplication(url: URL(fileURLWithPath: appPath))
        let request = root.appendingPathComponent("request.json")
        let response = root.appendingPathComponent("response.json")
        try Data().write(to: root.appendingPathComponent("ready"))
        let deadline = Date().addingTimeInterval(600)
        while Date() < deadline {
            guard FileManager.default.fileExists(atPath: request.path) else {
                Thread.sleep(forTimeInterval: 0.15)
                continue
            }
            let data = try Data(contentsOf: request)
            let command = try JSONDecoder().decode(Command.self, from: data)
            try FileManager.default.removeItem(at: request)
            if command.action == "quit" { return }
            if app.state != .runningForeground { app.activate() }
            let labels: [String: [String]] = [
                "save": ["Save", "Sichern"],
                "keep": ["Cancel", "Abbrechen"],
                "replace": ["Replace", "Ersetzen"]
            ]
            let names = try XCTUnwrap(labels[command.action])
            let query = app.buttons.matching(NSPredicate(format: "label IN %@", names))
            let button: XCUIElement
            if command.action == "keep" {
                let replace = app.buttons.matching(NSPredicate(format: "label IN %@", ["Replace", "Ersetzen"]))
                _ = replace.firstMatch.waitForExistence(timeout: 7)
                button = query.allElementsBoundByIndex.reversed().first(where: { $0.isHittable }) ?? query.firstMatch
            } else {
                button = query.firstMatch
            }
            var result: [String: String] = [:]
            if button.waitForExistence(timeout: 7) && button.isHittable {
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
            try JSONEncoder().encode(result).write(to: response, options: .atomic)
        }
        XCTFail("No shutdown message from the runtime test")
    }
}

private struct Command: Decodable {
    let action: String
    let screenshot: Bool
}
