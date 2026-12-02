# Apple

- `project.yml`: XcodeGen spec for `Saver.xcodeproj`. The generated project is not committed. Run `make apple-gen` after you change the spec.
- `Saver.xcworkspace`: open this in Xcode. It contains `Saver.xcodeproj`, and the project contains the `SaverCore` package.
- `Packages/SaverCore`: Swift package for all Apple targets. Do not import UIKit or AppKit in its sync engine.
- `SaveriOS`: the iPhone app (WP-1.3). `SaveriOSUITests` (`IOSM1UITests`) drive it on the iOS simulator against the local stack; run them with `make test-apple-ios-ui`. Debug builds read `SAVER_SUPABASE_URL`, `SAVER_SUPABASE_ANON_KEY` and `SAVER_STORE_ROOT` from the launch environment.
- `SaveriOSTests`: XCTest classes hosted in the iPhone app (`@testable import Saver`); stack tests read the app's `SaverSupabase*` values. Run them with `make test-apple-ios`. `Push/` (WP-2.27): APNs registration, wake pushes and `BGAppRefreshTask`.
- `SaveriOS/Settings/` (WP-2.30): Settings, the sign-out sheet, account deletion and the first-run introduction. Strings are in `Settings.xcstrings` (table `Settings`). `SaveriOSTests/Settings` (`IOSSettingsTests`) and `SaveriOSUITests/IOSSettingsUITests` run on the iOS simulator against the local stack.
- `SaveriOS/Library/` (WP-2.24): the library shell. `Views/LibraryView` holds the navigation stack and `LibraryScreen`: collection switcher, grid and list, full-screen detail with the tags and notes sheet, search and filters, item actions, Trash and collections. Strings are in `Library.xcstrings` (table `Library`). Later iPhone WPs plug in through `LibraryExtensions.swift`: add a `LibraryPlugin` type in the WP's own folder and one line to `LibraryExtensions.plugins`. `SaveriOSUITests/IOSLibraryUITests` runs on the iOS simulator against the local stack.

Tests are XCTest classes. `make test-apple` runs the `SaverCore` tests on macOS and on the iOS 18.5 simulator. Tests that need the local Supabase stack go in `APPLE_STACK_TESTS` in the `Makefile`; `make test-apple-scenarios` runs them.
