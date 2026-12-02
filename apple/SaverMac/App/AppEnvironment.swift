import Foundation
import SaverCore
import SystemConfiguration

/// Values from Info.plist (build settings in `apple/project.yml`). DEBUG builds accept launch
/// environment overrides, so tests can point the app at the local stack and a fresh store.
struct AppEnvironment: Sendable {
    let remote: RemoteConfiguration
    let container: StoreContainer
    /// Sessions in memory instead of the login Keychain (DEBUG test runs only).
    let inMemorySessions: Bool
    let deviceName: String
    /// The shortest time between two session checks when the app becomes active.
    let sessionCheckInterval: TimeInterval
    /// DEBUG test runs set it to skip first-run onboarding.
    var skipOnboarding = false

    enum Failure: Error, CustomStringConvertible {
        case missing(String)

        var description: String {
            switch self {
            case let .missing(key): "Info.plist value \(key) is missing"
            }
        }
    }

    /// Hosted unit tests run inside the app; the app then starts nothing.
    static var isHostingUnitTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    static func load(bundle: Bundle = .main, environment: [String: String] = ProcessInfo.processInfo.environment)
        throws -> AppEnvironment
    {
        func value(_ key: String, override: String) throws -> String {
            #if DEBUG
                if let value = environment[override], !value.isEmpty { return value }
            #endif
            guard let value = bundle.object(forInfoDictionaryKey: key) as? String, !value.isEmpty else {
                throw Failure.missing(key)
            }
            return value
        }
        guard let url = URL(string: try value("SaverSupabaseURL", override: "SAVER_SUPABASE_URL")) else {
            throw Failure.missing("SaverSupabaseURL")
        }
        let apiKey = try value("SaverSupabaseAnonKey", override: "SAVER_SUPABASE_ANON_KEY")
        var container = try StoreContainer.applicationSupport(folder: "Saver")
        var keychainService = RemoteConfiguration.defaultKeychainService
        var inMemory = false
        var deviceName = SCDynamicStoreCopyComputerName(nil, nil) as String? ?? "Mac"
        var checkInterval: TimeInterval = 60
        var skipOnboarding = false
        #if DEBUG
            // A per-run store, Keychain service and device name, so test runs never share accounts.
            if let root = environment["SAVER_STORE_ROOT"], !root.isEmpty {
                container = StoreContainer(rootURL: URL(fileURLWithPath: root, isDirectory: true))
                keychainService += ".\(URL(fileURLWithPath: root).lastPathComponent)"
            }
            inMemory = environment["SAVER_SESSION_STORAGE"] == "memory"
            if let name = environment["SAVER_DEVICE_NAME"], !name.isEmpty { deviceName = name }
            if let seconds = environment["SAVER_SESSION_CHECK_SECONDS"].flatMap(TimeInterval.init) {
                checkInterval = seconds
            }
            skipOnboarding = environment["SAVER_SKIP_ONBOARDING"] == "1"
        #endif
        return AppEnvironment(
            remote: RemoteConfiguration(url: url, apiKey: apiKey, keychainService: keychainService),
            container: container, inMemorySessions: inMemory, deviceName: deviceName,
            sessionCheckInterval: checkInterval, skipOnboarding: skipOnboarding)
    }
}
