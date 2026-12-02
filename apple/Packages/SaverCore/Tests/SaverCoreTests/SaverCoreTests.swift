import XCTest
@testable import SaverCore

final class SaverCoreTests: XCTestCase {
    func testVersion() {
        XCTAssertEqual(SaverCore.version, "0.0.0")
    }
}
