import SwiftUI

/// First run (SYS-02): what syncs, when Saver asks for permissions, then sign-in.
struct OnboardingView: View {
    enum Page: Int, CaseIterable {
        case welcome, permissions, signIn
    }

    @State private var page = Page.welcome

    var body: some View {
        VStack(spacing: 0) {
            switch page {
            case .welcome: WelcomePage()
            case .permissions: PermissionsPage()
            case .signIn: SignInView()
            }
            HStack {
                if page != .welcome {
                    Button(.onboarding("Back")) { move(-1) }
                        .accessibilityIdentifier("onboarding.back")
                }
                Spacer()
                if page != .signIn {
                    Button(.onboarding("Continue")) { move(1) }
                        .keyboardShortcut(.defaultAction)
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("onboarding.continue")
                }
            }
            .padding([.horizontal, .bottom], 24)
        }
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("onboarding")
    }

    private func move(_ step: Int) {
        page = Page(rawValue: page.rawValue + step) ?? page
    }
}

private struct WelcomePage: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text(.onboarding("Welcome to Saver")).font(.largeTitle.bold())
                Text(.onboarding("Save images, links, notes, and files in one library. You see the same library on every device where you sign in with your Google account."))
                SyncList(
                    title: String(localized: .onboarding("What syncs")),
                    lines: [
                        String(localized: .onboarding("Images, with their original and polished versions")),
                        String(localized: .onboarding("Links, bookmarks, and saved articles")),
                        String(localized: .onboarding("Notes, tags, and collections")),
                        String(localized: .onboarding("Item details and reminder settings")),
                    ], systemImage: "arrow.triangle.2.circlepath")
                SyncList(
                    title: String(localized: .onboarding("What stays on this Mac")),
                    lines: [
                        String(localized: .onboarding("Downloaded files. Saver can download them again.")),
                        String(localized: .onboarding("Drafts that you did not save yet")),
                        String(localized: .onboarding("Settings for this Mac, such as the storage limit")),
                    ], systemImage: "desktopcomputer")
            }
            .padding(32)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("onboarding.welcome")
    }
}

private struct SyncList: View {
    let title: String
    let lines: [String]
    let systemImage: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            ForEach(lines, id: \.self) { line in
                Label(line, systemImage: systemImage).labelStyle(.titleAndIcon)
            }
        }
        .accessibilityElement(children: .contain)
    }
}

private struct PermissionsPage: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text(.onboarding("Permissions")).font(.largeTitle.bold())
                Text(.onboarding("Saver asks for a permission only when you use a feature that needs it. It tells you why first."))
                ForEach(MacPermission.allCases) { permission in
                    VStack(alignment: .leading, spacing: 4) {
                        Label(permission.title, systemImage: permission.systemImage).font(.headline)
                        Text(permission.feature).foregroundStyle(.secondary)
                        Text(permission.reason)
                    }
                    .accessibilityElement(children: .combine)
                }
                Text(.onboarding("If you say no, Saver tells you what did not work and how to try again."))
                    .foregroundStyle(.secondary)
            }
            .padding(32)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("onboarding.permissions")
    }
}
